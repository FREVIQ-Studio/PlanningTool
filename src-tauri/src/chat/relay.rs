//! 로컬 중계 (selfhost-voice-design 3장).
//! WebView는 서버 PC의 사설 CA를 믿지 않는다. 그래서 WebView 안의 클라이언트(LiveKit 신호 등)는
//! 이 PC의 `http://127.0.0.1:<임의 포트>/<세션 비밀>/...`로 붙고, 여기서 메신저와 같은 고정 CA·내부 주소 우회로 서버에 잇는다.
//! - 127.0.0.1에서만 듣는다. 세션 비밀은 다른 웹 페이지가 중계를 쓰지 못하게 하는 장치일 뿐 인증이 아니다(화면 안에 보인다).
//!   실제 권한은 요청에 든 토큰(LiveKit 입장 토큰 등)이 정한다. 중계는 자격 증명을 더하지 않는다.
//! - Host가 127.0.0.1:<포트>가 아니면 거부한다(DNS 재바인딩). Origin이 있으면 앱 자신이어야 한다.
//! - 허용 경로 접두어만 보낸다. 보낼 곳(호스트)은 등록된 연결 정보뿐이다. 화면이 정하지 못한다.
//! - 일반 HTTP는 Connection: close로 한 연결에 한 요청만 지나가게 한다. WebSocket 업그레이드는 101 뒤 양방향 복사.
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::TlsConnector;

use super::endpoint::{authority_of, server_name_of};
use super::http::Transport;

const MAX_HEAD: usize = 16 * 1024;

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
    let _ = tokio::io::copy_bidirectional(&mut tcp, &mut up).await;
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
    /// 받은 요청 머리를 본문으로 돌려주고, WebSocket 업그레이드면 101 뒤 받은 바이트를 그대로 돌려준다
    async fn echo_server() -> (String, u16) {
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
        tokio::spawn(async move {
            loop {
                let Ok((tcp, _)) = listener.accept().await else { return };
                let acceptor = acceptor.clone();
                tokio::spawn(async move {
                    let Ok(mut tls) = acceptor.accept(tcp).await else { return };
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 4096];
                    let (head, rest) = loop {
                        let n = tls.read(&mut tmp).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            break (String::from_utf8_lossy(&buf[..i + 4]).to_string(), buf[i + 4..].to_vec());
                        }
                    };
                    if head.to_ascii_lowercase().contains("upgrade: websocket") {
                        tls.write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n").await.unwrap();
                        if !rest.is_empty() {
                            tls.write_all(&rest).await.unwrap();
                        }
                        loop {
                            let n = tls.read(&mut tmp).await.unwrap_or(0);
                            if n == 0 {
                                return;
                            }
                            tls.write_all(&tmp[..n]).await.unwrap();
                        }
                    }
                    let resp = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{head}", head.len());
                    tls.write_all(resp.as_bytes()).await.unwrap();
                    let _ = tls.shutdown().await;
                });
            }
        });
        (ca_cert.pem(), port)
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
        let (ca, up_port) = echo_server().await;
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
        assert!(r.contains(&format!("Host: 127.0.0.2:{}", up_port + 1)), "{r}");
        assert!(r.contains("Connection: close") && !r.contains("s3cret"), "{r}");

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
        let none = start(cfg_with(Arc::new(|| None))).await.unwrap();
        let q = none.port;
        assert!(send(q, format!("GET /s3cret/rtc HTTP/1.1\r\nHost: 127.0.0.1:{q}\r\n\r\n")).await.starts_with("HTTP/1.1 503"));
    }

    #[tokio::test]
    async fn refuses_a_server_with_another_ca() {
        let (_ca, up_port) = echo_server().await;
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
