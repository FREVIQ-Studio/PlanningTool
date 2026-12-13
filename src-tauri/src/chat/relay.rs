//! 로컬 중계 (selfhost-voice-design 3장).
//! WebView는 서버 PC의 사설 CA를 믿지 않는다. 그래서 WebView 안의 클라이언트(LiveKit 신호 등)는
//! 이 PC의 `http://127.0.0.1:<임의 포트>/<세션 비밀>/...`로 붙고, 여기서 메신저와 같은 고정 CA·내부 주소 우회로 서버에 잇는다.
//! - 127.0.0.1에서만 듣는다. 세션 비밀은 다른 웹 페이지가 중계를 쓰지 못하게 하는 장치일 뿐 인증이 아니다(화면 안에 보인다).
//!   실제 권한은 요청에 든 토큰(LiveKit 입장 토큰 등)이 정한다. 중계는 자격 증명을 더하지 않는다.
//! - Host가 127.0.0.1:<포트>가 아니면 거부한다(DNS 재바인딩). Origin이 있으면 앱 자신이어야 한다.
//! - 허용 경로 접두어만 보낸다. 보낼 곳(호스트)은 등록된 연결 정보뿐이다. 화면이 정하지 못한다.
//! - 일반 HTTP: 화면 쪽은 Connection: close로 한 연결에 한 요청만 받는다. 서버 쪽은 메신저 HTTP와 같은 reqwest 풀로
//!   보내 TLS 연결을 다시 쓴다(Folio 서버 설계 4.6). 본문은 Content-Length가 있어야 하고, 1MiB를 넘으면 흘려 보낸다.
//!   OPTIONS(사전 요청)도 다른 요청처럼 그대로 보낸다. 응답 CORS는 서버가 정한다.
//! - WebSocket 업그레이드는 101 뒤 양방향 복사.
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::TlsConnector;

use super::endpoint::{authority_of, server_name_of};
use super::http::{RelayBody, Transport};

const MAX_HEAD: usize = 16 * 1024;
/// 이보다 큰 본문은 다 읽지 않고 흘려 보낸다
const BUFFER_BODY: u64 = 1024 * 1024;
/// 본문 한도(서버 앞단 Caddy의 request_body와 같다)
const MAX_BODY: u64 = 60 * 1024 * 1024;
/// 요청 하나의 전체 시간(큰 파일 내려받기 포함)
const REQUEST_TIMEOUT: Duration = Duration::from_secs(600);

/// Folio 서버(설계 4.6)가 쓰는 경로. 앱 화면의 Supabase 호출이 이 중계로 온다
pub const FOLIO_PREFIXES: &[&str] = &["/rest/v1", "/auth/v1", "/storage/v1", "/realtime/v1", "/functions/v1"];

/// 앱 페이지의 Origin(배포: http://tauri.localhost, 개발: vite)
pub const ALLOWED_ORIGINS: &[&str] = &["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost", "http://localhost:1420"];

/// 업스트림을 고르는 함수: 지금 등록된 연결 정보(없으면 None → 503)
pub type Upstream = Arc<dyn Fn() -> Option<Arc<Transport>> + Send + Sync>;

#[derive(Clone)]
pub struct RelayConfig {
    pub secret: String,
    /// 보낼 수 있는 경로 접두어(예: "/rtc"). 접두어 뒤는 끝이거나 '/' 또는 '?'여야 한다
    pub prefixes: Vec<&'static str>,
    pub upstream: Upstream,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct RelayInfo {
    pub port: u16,
    /// http://127.0.0.1:<포트>/<비밀>
    pub http_base: String,
    /// ws://127.0.0.1:<포트>/<비밀>
    pub ws_base: String,
}

pub fn new_secret() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// 중계를 띄운다(현재 tokio 런타임에서). 듣는 주소를 돌려준다
pub async fn start(cfg: RelayConfig) -> Result<RelayInfo, String> {
    let listener = TcpListener::bind("127.0.0.1:0").await.map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let cfg = Arc::new(cfg);
    let info = RelayInfo {
        port,
        http_base: format!("http://127.0.0.1:{port}/{}", cfg.secret),
        ws_base: format!("ws://127.0.0.1:{port}/{}", cfg.secret),
    };
    tokio::spawn(async move {
        loop {
            let Ok((tcp, peer)) = listener.accept().await else { continue };
            if !peer.ip().is_loopback() {
                continue;
            }
            let cfg = cfg.clone();
            tokio::spawn(async move {
                let _ = tcp.set_nodelay(true);
                let _ = serve(tcp, cfg, port).await;
            });
        }
    });
    Ok(info)
}

#[derive(Debug, PartialEq)]
pub(crate) struct Head {
    pub method: String,
    pub target: String,
    pub headers: Vec<(String, String)>,
}

impl Head {
    fn get(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
    fn is_upgrade(&self) -> bool {
        self.get("upgrade").is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
            && self.get("connection").is_some_and(|v| v.split(',').any(|t| t.trim().eq_ignore_ascii_case("upgrade")))
    }
}

pub(crate) fn parse_head(raw: &[u8]) -> Result<Head, &'static str> {
    let text = std::str::from_utf8(raw).map_err(|_| "bad head")?;
    let mut lines = text.split("\r\n");
    let first = lines.next().ok_or("bad head")?;
    let mut parts = first.split(' ');
    let (Some(method), Some(target), Some(version), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return Err("bad request line");
    };
    if version != "HTTP/1.1" || method.is_empty() || !method.bytes().all(|b| b.is_ascii_uppercase()) {
        return Err("bad request line");
    }
    let mut headers = Vec::new();
    for l in lines {
        if l.is_empty() {
            continue;
        }
        let (k, v) = l.split_once(':').ok_or("bad header")?;
        if k.is_empty() || k.bytes().any(|b| b <= b' ' || b == b':') {
            return Err("bad header");
        }
        headers.push((k.to_string(), v.trim().to_string()));
    }
    Ok(Head { method: method.to_string(), target: target.to_string(), headers })
}

/// 검사 결과: 보낼 경로(비밀을 뺀 것) 또는 거절 상태 코드
pub(crate) fn check(head: &Head, cfg: &RelayConfig, port: u16) -> Result<String, u16> {
    // Host: 127.0.0.1:<포트>만(DNS 재바인딩 막기)
    let host_ok = head.get("host").is_some_and(|h| h == format!("127.0.0.1:{port}") || h == format!("localhost:{port}"));
    if !host_ok {
        return Err(403);
    }
    if let Some(o) = head.get("origin") {
        if !ALLOWED_ORIGINS.contains(&o) {
            return Err(403);
        }
    }
    // 등록 헤더 금지: 요청 밀반입(transfer-encoding + content-length 동시)
    if head.get("transfer-encoding").is_some() && head.get("content-length").is_some() {
        return Err(400);
    }
    let prefix = format!("/{}", cfg.secret);
    let rest = head.target.strip_prefix(&prefix).ok_or(404u16)?;
    if !(rest.starts_with('/')) || rest.contains("://") || rest.contains("..") || rest.contains('\\') {
        return Err(404);
    }
    let allowed = cfg.prefixes.iter().any(|p| {
        rest.strip_prefix(p).is_some_and(|after| after.is_empty() || after.starts_with('/') || after.starts_with('?'))
    });
    if !allowed {
        return Err(404);
    }
    Ok(rest.to_string())
}

/// 서버로 보낼 요청 머리: 경로 바꿈, Host는 공인 주소, 일반 요청은 Connection: close
pub(crate) fn rewrite(head: &Head, path: &str, host: &str) -> String {
    let upgrade = head.is_upgrade();
    let mut out = format!("{} {} HTTP/1.1\r\nHost: {host}\r\n", head.method, path);
    for (k, v) in &head.headers {
        let lk = k.to_ascii_lowercase();
        if lk == "host" || lk == "keep-alive" || lk == "proxy-connection" || lk.starts_with("proxy-") {
            continue;
        }
        if lk == "connection" && !upgrade {
            continue;
        }
        out.push_str(k);
        out.push_str(": ");
        out.push_str(v);
        out.push_str("\r\n");
    }
    if !upgrade {
        out.push_str("Connection: close\r\n");
    }
    out.push_str("\r\n");
    out
}

async fn reply(tcp: &mut TcpStream, status: u16) {
    let text = match status {
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        411 => "Length Required",
        413 => "Content Too Large",
        502 => "Bad Gateway",
        _ => "Service Unavailable",
    };
    let _ = tcp
        .write_all(format!("HTTP/1.1 {status} {text}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").as_bytes())
        .await;
    let _ = tcp.shutdown().await;
}

async fn read_head(tcp: &mut TcpStream) -> Result<(Vec<u8>, Vec<u8>), ()> {
    let mut buf = Vec::with_capacity(2048);
    let mut tmp = [0u8; 4096];
    loop {
        let n = tokio::time::timeout(Duration::from_secs(15), tcp.read(&mut tmp)).await.map_err(|_| ())?.map_err(|_| ())?;
        if n == 0 {
            return Err(());
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let rest = buf.split_off(i + 4);
            buf.truncate(i + 2);
            return Ok((buf, rest));
        }
        if buf.len() > MAX_HEAD {
            return Err(());
        }
    }
}

async fn serve(mut tcp: TcpStream, cfg: Arc<RelayConfig>, port: u16) -> Result<(), ()> {
    let (raw, rest) = read_head(&mut tcp).await?;
    let head = match parse_head(&raw) {
        Ok(h) => h,
        Err(_) => {
            reply(&mut tcp, 400).await;
            return Err(());
        }
    };
    let path = match check(&head, &cfg, port) {
        Ok(p) => p,
        Err(s) => {
            reply(&mut tcp, s).await;
            return Err(());
        }
    };
    let Some(transport) = (cfg.upstream)() else {
        reply(&mut tcp, 503).await;
        return Err(());
    };
    if !head.is_upgrade() {
        return forward_http(tcp, &head, &path, rest, &transport).await;
    }
    let primary = transport.primary().clone();
    let Ok(name) = server_name_of(&primary) else {
        reply(&mut tcp, 502).await;
        return Err(());
    };
    let connector = TlsConnector::from(transport.tls());
    let mut upstream = None;
    for (idx, addr, _) in transport.ws_targets() {
        let attempt = async {
            let t = TcpStream::connect(addr.as_str()).await.map_err(|_| ())?;
            let _ = t.set_nodelay(true);
            connector.connect(name.clone(), t).await.map_err(|_| ())
        };
        if let Ok(Ok(s)) = tokio::time::timeout(Duration::from_secs(10), attempt).await {
            transport.mark_good(idx);
            upstream = Some(s);
            break;
        }
    }
    let Some(mut up) = upstream else {
        reply(&mut tcp, 502).await;
        return Err(());
    };
    let out = rewrite(&head, &path, &authority_of(&primary));
    up.write_all(out.as_bytes()).await.map_err(|_| ())?;
    if !rest.is_empty() {
        up.write_all(&rest).await.map_err(|_| ())?;
    }
    // TLS는 소켓이 막히면 끝 레코드를 안쪽 버퍼에 남긴다. 서버가 요청을 다 받아야 답하므로 여기서 내보낸다
    up.flush().await.map_err(|_| ())?;
    let _ = tokio::io::copy_bidirectional(&mut tcp, &mut up).await;
    Ok(())
}

/// 서버로 넘기지 않는 머리(연결 단위·본문 틀). Host는 Transport가 정한다
fn hop_by_hop(lk: &str) -> bool {
    matches!(lk, "host" | "connection" | "keep-alive" | "te" | "trailer" | "upgrade" | "transfer-encoding" | "content-length" | "expect")
        || lk.starts_with("proxy-")
}

/// 화면이 보낸 본문(rest는 머리 뒤에 이미 읽은 바이트)을 Content-Length만큼 읽는 흐름
fn body_stream(rd: OwnedReadHalf, len: u64, rest: Vec<u8>) -> reqwest::Body {
    let s = futures_util::stream::unfold((rd, len, Some(rest)), |(mut rd, left, first)| async move {
        if let Some(f) = first.filter(|f| !f.is_empty()) {
            let left = left - f.len() as u64;
            return Some((Ok::<Vec<u8>, std::io::Error>(f), (rd, left, None)));
        }
        if left == 0 {
            return None;
        }
        let mut buf = vec![0u8; left.min(64 * 1024) as usize];
        let err = |m: &str| std::io::Error::new(std::io::ErrorKind::UnexpectedEof, m.to_string());
        match tokio::time::timeout(Duration::from_secs(60), rd.read(&mut buf)).await {
            Ok(Ok(0)) => Some((Err(err("본문이 끊겼습니다")), (rd, 0, None))),
            Ok(Ok(n)) => {
                buf.truncate(n);
                Some((Ok(buf), (rd, left - n as u64, None)))
            }
            Ok(Err(e)) => Some((Err(e), (rd, 0, None))),
            Err(_) => Some((Err(err("본문을 기다리다 시간이 지났습니다")), (rd, 0, None))),
        }
    });
    reqwest::Body::wrap_stream(s)
}

async fn reply_half(wr: &mut OwnedWriteHalf, status: u16) {
    let text = match status {
        400 => "Bad Request",
        411 => "Length Required",
        413 => "Content Too Large",
        _ => "Bad Gateway",
    };
    let _ = wr
        .write_all(format!("HTTP/1.1 {status} {text}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").as_bytes())
        .await;
    let _ = wr.shutdown().await;
}

/// 일반 HTTP 한 건: reqwest 풀로 보내고 응답을 흘려 돌려준다
async fn forward_http(tcp: TcpStream, head: &Head, path: &str, mut rest: Vec<u8>, transport: &Transport) -> Result<(), ()> {
    let (mut rd, mut wr) = tcp.into_split();
    let Ok(method) = reqwest::Method::from_bytes(head.method.as_bytes()) else {
        reply_half(&mut wr, 400).await;
        return Err(());
    };
    if head.get("transfer-encoding").is_some() {
        reply_half(&mut wr, 411).await;
        return Err(());
    }
    let len = match head.get("content-length").map(|v| v.parse::<u64>()) {
        None => 0,
        Some(Ok(n)) => n,
        Some(Err(_)) => {
            reply_half(&mut wr, 400).await;
            return Err(());
        }
    };
    if len > MAX_BODY {
        reply_half(&mut wr, 413).await;
        return Err(());
    }
    rest.truncate(len as usize);
    let mut headers: Vec<(String, String)> =
        head.headers.iter().filter(|(k, _)| !hop_by_hop(&k.to_ascii_lowercase())).cloned().collect();
    let body = if len == 0 {
        RelayBody::Empty
    } else if len <= BUFFER_BODY {
        let mut buf = rest;
        let start = buf.len();
        buf.resize(len as usize, 0);
        let read = tokio::time::timeout(Duration::from_secs(60), rd.read_exact(&mut buf[start..])).await;
        if !matches!(read, Ok(Ok(_))) {
            reply_half(&mut wr, 400).await;
            return Err(());
        }
        RelayBody::Bytes(buf)
    } else {
        headers.push(("content-length".into(), len.to_string()));
        RelayBody::Stream(body_stream(rd, len, rest))
    };
    let Ok(resp) = transport.forward(method.clone(), path, &headers, body, REQUEST_TIMEOUT).await else {
        reply_half(&mut wr, 502).await;
        return Err(());
    };
    let status = resp.status();
    let no_body = method == reqwest::Method::HEAD || status.is_informational() || status.as_u16() == 204 || status.as_u16() == 304;
    let known_len = resp.headers().contains_key(reqwest::header::CONTENT_LENGTH);
    let chunked = !no_body && !known_len;
    let mut out = format!("HTTP/1.1 {} {}\r\n", status.as_u16(), status.canonical_reason().unwrap_or("")).into_bytes();
    for (k, v) in resp.headers() {
        let lk = k.as_str();
        if matches!(lk, "connection" | "keep-alive" | "transfer-encoding" | "te" | "trailer" | "upgrade" | "proxy-connection") {
            continue;
        }
        out.extend_from_slice(lk.as_bytes());
        out.extend_from_slice(b": ");
        out.extend_from_slice(v.as_bytes());
        out.extend_from_slice(b"\r\n");
    }
    if chunked {
        out.extend_from_slice(b"transfer-encoding: chunked\r\n");
    }
    out.extend_from_slice(b"connection: close\r\n\r\n");
    wr.write_all(&out).await.map_err(|_| ())?;
    if !no_body {
        let mut s = resp.bytes_stream();
        while let Some(chunk) = s.next().await {
            let Ok(c) = chunk else {
                // 중간에 끊기면 화면도 끊는다(잘린 응답을 온전한 것처럼 보이지 않게)
                return Err(());
            };
            if c.is_empty() {
                continue;
            }
            if chunked {
                wr.write_all(format!("{:x}\r\n", c.len()).as_bytes()).await.map_err(|_| ())?;
                wr.write_all(&c).await.map_err(|_| ())?;
                wr.write_all(b"\r\n").await.map_err(|_| ())?;
            } else {
                wr.write_all(&c).await.map_err(|_| ())?;
            }
        }
        if chunked {
            wr.write_all(b"0\r\n\r\n").await.map_err(|_| ())?;
        }
    }
    let _ = wr.shutdown().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::endpoint::{Endpoint, Tls};
    use tokio_rustls::TlsAcceptor;

    fn cfg_with(upstream: Upstream) -> RelayConfig {
        RelayConfig { secret: "s3cret".into(), prefixes: vec!["/rtc"], upstream }
    }

    fn head(target: &str, extra: &[(&str, &str)], port: u16) -> Head {
        let mut headers = vec![("Host".to_string(), format!("127.0.0.1:{port}"))];
        headers.extend(extra.iter().map(|(k, v)| (k.to_string(), v.to_string())));
        Head { method: "GET".into(), target: target.into(), headers }
    }

    #[test]
    fn parses_and_checks_requests() {
        let h = parse_head(b"GET /s3cret/rtc?access_token=x HTTP/1.1\r\nHost: 127.0.0.1:9\r\nUpgrade: websocket\r\nConnection: keep-alive, Upgrade\r\n").unwrap();
        assert!(h.is_upgrade());
        let cfg = cfg_with(Arc::new(|| None));
        assert_eq!(check(&h, &cfg, 9).unwrap(), "/rtc?access_token=x");
        assert_eq!(check(&head("/s3cret/rtc/validate?x=1", &[], 9), &cfg, 9).unwrap(), "/rtc/validate?x=1");
        // 비밀이 틀림·없는 경로·접두어 흉내
        assert_eq!(check(&head("/wrong/rtc", &[], 9), &cfg, 9), Err(404));
        assert_eq!(check(&head("/s3cret/v1/sync", &[], 9), &cfg, 9), Err(404));
        assert_eq!(check(&head("/s3cret/rtcx", &[], 9), &cfg, 9), Err(404));
        // Folio 경로는 켠 설정에서만
        assert_eq!(check(&head("/s3cret/rest/v1/builds", &[], 9), &cfg, 9), Err(404));
        let folio = folio_cfg(Arc::new(|| None));
        for p in ["/rest/v1/builds?select=id", "/auth/v1/token", "/storage/v1/object/a/b", "/realtime/v1/websocket?vsn=1", "/functions/v1/x"] {
            assert_eq!(check(&head(&format!("/s3cret{p}"), &[], 9), &folio, 9).unwrap(), p);
        }
        assert_eq!(check(&head("/s3cret/rest/v10", &[], 9), &folio, 9), Err(404));
        assert_eq!(check(&head("/s3cret/v1/sync", &[], 9), &folio, 9), Err(404));
        assert_eq!(check(&head("/s3cret/rtc/../v1/sync", &[], 9), &cfg, 9), Err(404));
        assert_eq!(check(&head("/s3cretx/rtc", &[], 9), &cfg, 9), Err(404));
        // Host·Origin
        let mut bad_host = head("/s3cret/rtc", &[], 9);
        bad_host.headers[0].1 = "evil.example:9".into();
        assert_eq!(check(&bad_host, &cfg, 9), Err(403));
        assert_eq!(check(&head("/s3cret/rtc", &[("Origin", "https://evil.example")], 9), &cfg, 9), Err(403));
        assert!(check(&head("/s3cret/rtc", &[("Origin", "http://tauri.localhost")], 9), &cfg, 9).is_ok());
        assert_eq!(check(&head("/s3cret/rtc", &[("Transfer-Encoding", "chunked"), ("Content-Length", "3")], 9), &cfg, 9), Err(400));
        assert!(parse_head(b"GET /a HTTP/1.0\r\n").is_err());
        assert!(parse_head(b"GET /a b HTTP/1.1\r\n").is_err());
        assert!(parse_head(b"GET /a HTTP/1.1\r\nBad Header: x\r\n").is_err());
    }

    #[test]
    fn rewrites_host_and_connection() {
        let h = head("/s3cret/rtc/validate", &[("Connection", "keep-alive"), ("Proxy-Authorization", "x"), ("Origin", "http://tauri.localhost")], 9);
        let out = rewrite(&h, "/rtc/validate", "203.0.113.5:8443");
        assert!(out.starts_with("GET /rtc/validate HTTP/1.1\r\nHost: 203.0.113.5:8443\r\n"));
        assert!(out.contains("Origin: http://tauri.localhost\r\n"));
        assert!(out.ends_with("Connection: close\r\n\r\n"));
        assert!(!out.contains("keep-alive") && !out.contains("Proxy-Authorization") && !out.contains("127.0.0.1"));
        let ws = head("/s3cret/rtc", &[("Connection", "Upgrade"), ("Upgrade", "websocket")], 9);
        let out = rewrite(&ws, "/rtc", "203.0.113.5:8443");
        assert!(out.contains("Connection: Upgrade\r\n") && !out.contains("Connection: close"));
    }

    /// 사설 CA로 127.0.0.2 인증서를 낸 가짜 서버(127.0.0.1에서 듣는다 = 같은 망 주소 역할).
    /// 받은 요청 머리와 본문을 본문으로 돌려주고 연결을 유지한다(keep-alive). 경로에 /chunked가 있으면 chunked로 답한다.
    /// WebSocket 업그레이드면 101 뒤 받은 바이트를 그대로 돌려준다. 받은 TLS 연결 수를 센다.
    /// 쓸 때마다 flush한다: 하지 않으면 PC가 바빠 소켓이 막힌 때 마지막 TLS 레코드가 나가지 않아 받는 쪽이 끝없이 기다린다
    async fn echo_server() -> (String, u16, Arc<std::sync::atomic::AtomicUsize>) {
        let ca_key = rcgen::KeyPair::generate().unwrap();
        let mut ca = rcgen::CertificateParams::new(Vec::<String>::new()).unwrap();
        ca.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
        let ca_cert = ca.self_signed(&ca_key).unwrap();
        let leaf_key = rcgen::KeyPair::generate().unwrap();
        let leaf = rcgen::CertificateParams::new(vec!["127.0.0.2".to_string()]).unwrap().signed_by(&leaf_key, &ca_cert, &ca_key).unwrap();
        let sc = rustls::ServerConfig::builder_with_provider(crate::chat::endpoint::provider())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![leaf.der().clone()], rustls::pki_types::PrivateKeyDer::Pkcs8(leaf_key.serialize_der().into()))
            .unwrap();
        let acceptor = TlsAcceptor::from(Arc::new(sc));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let conns = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = conns.clone();
        tokio::spawn(async move {
            loop {
                let Ok((tcp, _)) = listener.accept().await else { return };
                let acceptor = acceptor.clone();
                let counter = counter.clone();
                tokio::spawn(async move {
                    let Ok(mut tls) = acceptor.accept(tcp).await else { return };
                    counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 65536];
                    loop {
                        let (head, rest) = loop {
                            if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                                let head = String::from_utf8_lossy(&buf[..i + 4]).to_string();
                                let rest = buf[i + 4..].to_vec();
                                buf.clear();
                                break (head, rest);
                            }
                            let n = tls.read(&mut tmp).await.unwrap_or(0);
                            if n == 0 {
                                return;
                            }
                            buf.extend_from_slice(&tmp[..n]);
                        };
                        let lower = head.to_ascii_lowercase();
                        if lower.contains("upgrade: websocket") {
                            tls.write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n").await.unwrap();
                            tls.flush().await.unwrap();
                            if !rest.is_empty() {
                                tls.write_all(&rest).await.unwrap();
                                tls.flush().await.unwrap();
                            }
                            loop {
                                let n = tls.read(&mut tmp).await.unwrap_or(0);
                                if n == 0 {
                                    return;
                                }
                                tls.write_all(&tmp[..n]).await.unwrap();
                                tls.flush().await.unwrap();
                            }
                        }
                        let len: usize = lower
                            .lines()
                            .find_map(|l| l.strip_prefix("content-length:").map(|v| v.trim().parse().unwrap()))
                            .unwrap_or(0);
                        let mut body = rest;
                        while body.len() < len {
                            let n = tls.read(&mut tmp).await.unwrap_or(0);
                            if n == 0 {
                                return;
                            }
                            body.extend_from_slice(&tmp[..n]);
                        }
                        buf = body.split_off(len);
                        let mut payload = head.clone().into_bytes();
                        payload.extend_from_slice(&body);
                        if lower.contains("/chunked") {
                            let half = payload.len() / 2;
                            let mut out = b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n".to_vec();
                            for part in [&payload[..half], &payload[half..]] {
                                out.extend_from_slice(format!("{:x}\r\n", part.len()).as_bytes());
                                out.extend_from_slice(part);
                                out.extend_from_slice(b"\r\n");
                            }
                            out.extend_from_slice(b"0\r\n\r\n");
                            tls.write_all(&out).await.unwrap();
                            tls.flush().await.unwrap();
                        } else {
                            let mut out = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\n\r\n", payload.len()).into_bytes();
                            out.extend_from_slice(&payload);
                            tls.write_all(&out).await.unwrap();
                            tls.flush().await.unwrap();
                        }
                    }
                });
            }
        });
        (ca_cert.pem(), port, conns)
    }

    async fn send(port: u16, req: String) -> String {
        let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        c.write_all(req.as_bytes()).await.unwrap();
        let mut out = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(10), c.read_to_end(&mut out)).await;
        String::from_utf8_lossy(&out).to_string()
    }

    #[tokio::test]
    async fn relays_http_and_websocket_through_pinned_tls() {
        let (ca, up_port, _) = echo_server().await;
        // 첫 주소(127.0.0.2)는 닫혀 있고, 둘째 주소(127.0.0.1)로 붙되 인증서·Host는 첫 주소 이름
        let ep = Endpoint {
            urls: vec![format!("https://127.0.0.2:{}", up_port + 1), format!("https://127.0.0.1:{up_port}")],
            tls: Tls::Pinned { ca_pem: vec![ca] },
            updated_at: "x".into(),
        };
        let transport = Arc::new(Transport::new(&ep, "0.7.0").unwrap());
        let t2 = transport.clone();
        let info = start(cfg_with(Arc::new(move || Some(t2.clone())))).await.unwrap();
        let p = info.port;
        assert_eq!(info.ws_base, format!("ws://127.0.0.1:{p}/s3cret"));

        let r = send(p, format!("GET /s3cret/rtc/validate?access_token=t HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nOrigin: http://tauri.localhost\r\nConnection: keep-alive\r\n\r\n")).await;
        assert!(r.starts_with("HTTP/1.1 200"), "{r}");
        assert!(r.contains("GET /rtc/validate?access_token=t HTTP/1.1"), "{r}");
        assert!(r.to_ascii_lowercase().contains(&format!("host: 127.0.0.2:{}", up_port + 1)), "{r}");
        assert!(r.contains("connection: close\r\n") && !r.contains("s3cret"), "{r}");

        let mut c = TcpStream::connect(("127.0.0.1", p)).await.unwrap();
        c.write_all(format!("GET /s3cret/rtc?access_token=t HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n\r\nhello").as_bytes()).await.unwrap();
        let mut got = Vec::new();
        let mut tmp = [0u8; 1024];
        while !String::from_utf8_lossy(&got).ends_with("hello") {
            let n = tokio::time::timeout(Duration::from_secs(10), c.read(&mut tmp)).await.unwrap().unwrap();
            assert!(n > 0);
            got.extend_from_slice(&tmp[..n]);
        }
        assert!(String::from_utf8_lossy(&got).starts_with("HTTP/1.1 101"));
        c.write_all(b" again").await.unwrap();
        let n = tokio::time::timeout(Duration::from_secs(10), c.read(&mut tmp)).await.unwrap().unwrap();
        assert_eq!(&tmp[..n], b" again");

        // 거절: 비밀 틀림, 등록 정보 없음
        assert!(send(p, format!("GET /nope/rtc HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\n\r\n")).await.starts_with("HTTP/1.1 404"));
        assert!(send(p, format!("GET /s3cret/rest/v1/x HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\n\r\n")).await.starts_with("HTTP/1.1 404"));
        let none = start(cfg_with(Arc::new(|| None))).await.unwrap();
        let q = none.port;
        assert!(send(q, format!("GET /s3cret/rtc HTTP/1.1\r\nHost: 127.0.0.1:{q}\r\n\r\n")).await.starts_with("HTTP/1.1 503"));
    }

    fn folio_cfg(upstream: Upstream) -> RelayConfig {
        let mut prefixes = vec!["/rtc"];
        prefixes.extend_from_slice(FOLIO_PREFIXES);
        RelayConfig { secret: "s3cret".into(), prefixes, upstream }
    }

    /// 응답을 머리와 본문으로(chunked면 풀어서)
    fn split_response(raw: &[u8]) -> (String, Vec<u8>) {
        let i = raw.windows(4).position(|w| w == b"\r\n\r\n").expect("응답 머리");
        let head = String::from_utf8_lossy(&raw[..i + 4]).to_string();
        let mut body = raw[i + 4..].to_vec();
        if head.to_ascii_lowercase().contains("transfer-encoding: chunked") {
            let mut out = Vec::new();
            let mut rest = &body[..];
            loop {
                let j = rest.windows(2).position(|w| w == b"\r\n").unwrap();
                let n = usize::from_str_radix(std::str::from_utf8(&rest[..j]).unwrap(), 16).unwrap();
                if n == 0 {
                    break;
                }
                out.extend_from_slice(&rest[j + 2..j + 2 + n]);
                rest = &rest[j + 4 + n..];
            }
            body = out;
        }
        (head, body)
    }

    async fn send_bytes(port: u16, req: &[u8]) -> Vec<u8> {
        let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        c.write_all(req).await.unwrap();
        let mut out = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(20), c.read_to_end(&mut out)).await;
        out
    }

    /// Folio 경로: 사전 요청, 작은 본문, 흘려 보내는 큰 본문, chunked 응답, 서버 연결 재사용
    #[tokio::test]
    async fn relays_folio_requests_over_a_reused_connection() {
        let (ca, up_port, conns) = echo_server().await;
        let ep = Endpoint { urls: vec![format!("https://127.0.0.2:{up_port}")], tls: Tls::Pinned { ca_pem: vec![ca] }, updated_at: "x".into() };
        // 같은 망 주소(127.0.0.1)로 먼저 붙고, 인증서 이름·Host는 첫 주소(127.0.0.2)
        let lan = url::Url::parse(&format!("https://127.0.0.1:{up_port}")).unwrap();
        let transport = Arc::new(Transport::with_lan(&ep, "0.8.0", Some(&lan)).unwrap());
        let info = start(folio_cfg(Arc::new(move || Some(transport.clone())))).await.unwrap();
        let p = info.port;

        let pre = send(p, format!("OPTIONS /s3cret/rest/v1/builds?select=id HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nOrigin: http://tauri.localhost\r\nAccess-Control-Request-Method: GET\r\n\r\n")).await;
        assert!(pre.starts_with("HTTP/1.1 200"), "{pre}");
        assert!(pre.contains("OPTIONS /rest/v1/builds?select=id HTTP/1.1") && pre.to_ascii_lowercase().contains("origin: http://tauri.localhost"), "{pre}");

        let small = send(p, format!("POST /s3cret/rest/v1/rpc/f HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nContent-Type: application/json\r\nContent-Length: 7\r\n\r\n{{\"a\":1}}")).await;
        assert!(small.starts_with("HTTP/1.1 200") && small.ends_with("{\"a\":1}"), "{small}");
        assert!(small.to_ascii_lowercase().contains("content-length: 7\r\n"), "{small}");

        // 2MiB: 흘려 보낸다(서버가 받은 길이와 끝 바이트가 맞아야 한다)
        let big: Vec<u8> = (0..2 * 1024 * 1024u32).map(|i| (i % 251) as u8).collect();
        let mut req = format!("PUT /s3cret/storage/v1/object/b/x HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nContent-Length: {}\r\n\r\n", big.len()).into_bytes();
        req.extend_from_slice(&big);
        let (head, body) = split_response(&send_bytes(p, &req).await);
        assert!(head.starts_with("HTTP/1.1 200"), "{head}");
        assert!(body.ends_with(&big), "본문 {}바이트", body.len());
        assert!(String::from_utf8_lossy(&body[..body.len() - big.len()]).contains(&format!("content-length: {}", big.len())));

        let (head, body) = split_response(&send_bytes(p, format!("GET /s3cret/functions/v1/chunked HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\n\r\n").as_bytes()).await);
        assert!(head.to_ascii_lowercase().contains("transfer-encoding: chunked"), "{head}");
        assert!(String::from_utf8_lossy(&body).starts_with("GET /functions/v1/chunked HTTP/1.1"));

        // 화면 쪽 chunked 본문은 받지 않는다
        let te = send(p, format!("POST /s3cret/rest/v1/x HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n")).await;
        assert!(te.starts_with("HTTP/1.1 411"), "{te}");
        // 앞의 요청 네 건이 서버 연결 하나를 다시 썼다(차례로 보냈으므로)
        assert_eq!(conns.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn refuses_a_server_with_another_ca() {
        let (_ca, up_port, _) = echo_server().await;
        let ep = Endpoint {
            urls: vec![format!("https://127.0.0.1:{up_port}")],
            tls: Tls::Pinned { ca_pem: vec![crate::chat::endpoint::tests::test_ca()] },
            updated_at: "x".into(),
        };
        let transport = Arc::new(Transport::new(&ep, "0.7.0").unwrap());
        let info = start(cfg_with(Arc::new(move || Some(transport.clone())))).await.unwrap();
        let p = info.port;
        assert!(send(p, format!("GET /s3cret/rtc HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\n\r\n")).await.starts_with("HTTP/1.1 502"));
    }
}
