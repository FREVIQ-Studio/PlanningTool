//! 작은 가짜 메신저 서버로 전송 계층을 시험한다(서버 구현 전, 계약 messenger/protocol 기준).
//! - 사설 CA(rcgen)로 127.0.0.2("공인 주소" 역할) 인증서를 내고, 서버는 127.0.0.1("같은 망 주소")에서만 듣는다.
//!   앱은 첫 주소(127.0.0.2)에 못 붙으면 127.0.0.1로 붙되 인증서 이름과 Host는 127.0.0.2로 둔다(0단계 결과 2).
//! - 사설 CA(rcgen), 앱은 그 루트 하나만 믿는다(pinned).
//! - HTTP: 멱등 헤더, 오류 본문, 업로드 헤더, 주소 넘김(첫 주소가 닫혀 있을 때)
//! - WebSocket: hello → ready(resumed:false) → /v1/sync → 같은 연결에 hello(커서) → 이벤트(중복·과거 번호 버림),
//!   ping/pong, 1012 뒤 커서로 다시 붙기, 4001 뒤 auth_retry마다 커서를 지닌 채 다시 붙기(0.6.3)
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use super::endpoint::{Endpoint, Tls};
use super::http::{ChatError, Transport};
use super::{files, routes, ws};

const TS: &str = "2026-12-11T05:02:00.000Z";
const U1: &str = "11111111-1111-4111-8111-111111111111";

struct Pki {
    ca_pem: String,
    acceptor: TlsAcceptor,
}

fn pki() -> Pki {
    let ca_key = rcgen::KeyPair::generate().unwrap();
    let mut ca = rcgen::CertificateParams::new(Vec::<String>::new()).unwrap();
    ca.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
    ca.distinguished_name.push(rcgen::DnType::CommonName, "Folio Messenger Test Root");
    let ca_cert = ca.self_signed(&ca_key).unwrap();
    let leaf_key = rcgen::KeyPair::generate().unwrap();
    let leaf = rcgen::CertificateParams::new(vec!["127.0.0.2".to_string()]).unwrap();
    let leaf_cert = leaf.signed_by(&leaf_key, &ca_cert, &ca_key).unwrap();
    let cfg = rustls::ServerConfig::builder_with_provider(super::endpoint::provider())
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![leaf_cert.der().clone()],
            rustls::pki_types::PrivateKeyDer::Pkcs8(leaf_key.serialize_der().into()),
        )
        .unwrap();
    Pki { ca_pem: ca_cert.pem(), acceptor: TlsAcceptor::from(Arc::new(cfg)) }
}

#[derive(Clone, Debug)]
struct Req {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

#[derive(Default)]
struct Log {
    http: Vec<Req>,
    ws_in: Vec<Vec<Value>>, // 연결마다 받은 프레임
    ws_hosts: Vec<String>,
    receipts: HashMap<String, String>,
    silent: bool, // WebSocket이 ready만 주고 말이 없다
}

type Shared = Arc<Mutex<Log>>;

async fn read_head<S: tokio::io::AsyncRead + Unpin>(s: &mut S) -> Option<(Req, Vec<u8>)> {
    let mut buf = Vec::new();
    let mut tmp = [0u8; 4096];
    loop {
        let n = s.read(&mut tmp).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..i]).to_string();
            let rest = buf[i + 4..].to_vec();
            let mut lines = head.split("\r\n");
            let first = lines.next()?;
            let mut parts = first.split(' ');
            let method = parts.next()?.to_string();
            let path = parts.next()?.to_string();
            let headers = lines
                .filter_map(|l| l.split_once(':'))
                .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
                .collect();
            return Some((Req { method, path, headers, body: Vec::new() }, rest));
        }
    }
}

fn respond(status: u16, body: &Value) -> Vec<u8> {
    let b = body.to_string();
    format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{b}", b.len()).into_bytes()
}

fn message(id: u64, seq: u64, body: &str) -> Value {
    json!({"id": id, "channel_id": 12, "seq": seq, "thread_root_id": null, "user_id": U1, "kind": "user", "body": body,
        "client_msg_id": null, "via": {"route": "app", "agent": null}, "is_ai": false, "created_at": TS, "edited_at": null,
        "deleted_at": null, "reply_count": 0, "last_reply_at": null, "mentions": [], "files": [], "reactions": []})
}

fn handle_http(log: &Shared, req: &Req) -> (u16, Value) {
    let mut l = log.lock().unwrap();
    l.http.push(req.clone());
    if req.headers.contains_key("origin") {
        return (403, json!({"code": "PT403", "message": "Origin", "details": {"reason": "origin_forbidden"}}));
    }
    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/v1/meta") => (200, json!({"server_version": "0.1.0", "protocol_version": 1, "epoch": "ep1", "aud": "folio-messenger:test"})),
        ("GET", "/v1/sync") => (200, json!({"epoch": "ep1", "sync_event_id": 10, "channels": [], "users": [], "server_time": TS})),
        ("POST", "/v1/channels/99/messages") => (409, json!({"code": "PT409", "message": "요청 ID가 다른 요청에 쓰였습니다.", "details": {"reason": "request_id_reused"}})),
        ("POST", "/v1/channels/12/messages") | ("POST", "/v1/files") => {
            let rid = req.headers.get("x-pt-request-id").cloned().unwrap_or_default();
            let h = req.headers.get("x-pt-input-hash").cloned().unwrap_or_default();
            let dup = match l.receipts.get(&rid) {
                Some(prev) if *prev == h => true,
                Some(_) => return (409, json!({"code": "PT409", "message": "x", "details": {"reason": "request_id_reused"}})),
                None => {
                    l.receipts.insert(rid.clone(), h);
                    false
                }
            };
            if req.path == "/v1/files" {
                (200, json!({"file": {"id": super::hash::file_id_from_request_id(&rid), "sha256": req.headers.get("x-pt-file-sha256"), "size": req.body.len()}, "duplicate": dup}))
            } else {
                (200, json!({"message": message(101, 7, "hi"), "duplicate": dup}))
            }
        }
        _ => (404, json!({"code": "PT404", "message": "없음", "details": {"reason": "not_found"}})),
    }
}

async fn recv_json(ws: &mut WebSocketStream<tokio_rustls::server::TlsStream<tokio::net::TcpStream>>, log: &Shared, conn: usize) -> Option<Value> {
    loop {
        match tokio::time::timeout(Duration::from_secs(5), ws.next()).await.ok()?? {
            Ok(Message::Text(t)) => {
                let v: Value = serde_json::from_str(&t).ok()?;
                log.lock().unwrap().ws_in[conn].push(v.clone());
                return Some(v);
            }
            Ok(Message::Close(_)) | Err(_) => return None,
            _ => continue,
        }
    }
}

/// 연결 0: no_resume → sync 뒤 hello → 이벤트들 → 1012로 닫기
/// 연결 1 이후: 커서로 이어 받기 → 4001로 닫기
async fn ws_script(mut ws: WebSocketStream<tokio_rustls::server::TlsStream<tokio::net::TcpStream>>, log: Shared, conn: usize) {
    let send = |v: Value| Message::text(v.to_string());
    let _hello = recv_json(&mut ws, &log, conn).await;
    if log.lock().unwrap().silent {
        ws.send(send(json!({"t": "ready", "v": 1, "epoch": "ep1", "heartbeat_ms": 25000, "resumed": true, "resync_reason": null}))).await.unwrap();
        while recv_json(&mut ws, &log, conn).await.is_some() {}
        return;
    }
    if conn == 0 {
        ws.send(send(json!({"t": "ready", "v": 1, "epoch": "ep1", "heartbeat_ms": 25000, "resumed": false, "resync_reason": "no_resume"}))).await.unwrap();
        let _hello2 = recv_json(&mut ws, &log, conn).await;
        ws.send(send(json!({"t": "ready", "v": 1, "epoch": "ep1", "heartbeat_ms": 25000, "resumed": true, "resync_reason": null}))).await.unwrap();
        let _activity = recv_json(&mut ws, &log, conn).await;
        // sync_event_id(10) 이하 번호는 버려야 한다
        ws.send(send(json!({"id": 9, "t": "message.created", "ch": 12, "ts": TS, "d": {"message": message(90, 1, "old")}}))).await.unwrap();
        ws.send(send(json!({"id": 11, "t": "message.created", "ch": 12, "ts": TS, "d": {"message": message(101, 7, "new")}}))).await.unwrap();
        ws.send(send(json!({"id": 11, "t": "message.created", "ch": 12, "ts": TS, "d": {"message": message(101, 7, "new")}}))).await.unwrap();
        ws.send(send(json!({"t": "ping"}))).await.unwrap();
        let _pong = recv_json(&mut ws, &log, conn).await;
        ws.send(send(json!({"id": 12, "t": "notification", "ch": 12, "ts": TS, "d": {"item": {"kind": "mention", "channel_id": 12, "channel_kind": "public",
            "channel_name": "일반", "message_id": 101, "thread_root_id": null, "author_id": U1, "author_name": "김기획", "author_is_ai": false,
            "preview": "new", "created_at": TS}}}))).await.unwrap();
        ws.send(send(json!({"t": "typing", "ch": 12, "d": {"user_id": U1, "thread_root_id": null}}))).await.unwrap();
        ws.send(send(json!({"t": "user.status", "d": {"full": true, "statuses": []}}))).await.unwrap();
        ws.send(send(json!({"t": "some.new.frame", "d": {}}))).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let _ = ws.close(Some(CloseFrame { code: CloseCode::Restart, reason: "restart".into() })).await;
    } else {
        ws.send(send(json!({"t": "ready", "v": 1, "epoch": "ep1", "heartbeat_ms": 25000, "resumed": true, "resync_reason": null}))).await.unwrap();
        ws.send(send(json!({"id": 13, "t": "read.updated", "ch": 12, "ts": TS, "d": {"channel_id": 12, "last_read_seq": 7, "unread_count": 0, "mention_count": 0}}))).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let _ = ws.close(Some(CloseFrame { code: CloseCode::from(4001), reason: "reverify".into() })).await;
    }
    // 닫기 응답을 읽어 마무리한다
    let _ = tokio::time::timeout(Duration::from_secs(2), ws.next()).await;
}

async fn serve(pki: &Pki, log: Shared) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let acceptor = pki.acceptor.clone();
    let ws_conns = Arc::new(Mutex::new(0usize));
    tokio::spawn(async move {
        loop {
            let Ok((tcp, _)) = listener.accept().await else { return };
            let acceptor = acceptor.clone();
            let log = log.clone();
            let ws_conns = ws_conns.clone();
            tokio::spawn(async move {
                let Ok(mut tls) = acceptor.accept(tcp).await else { return };
                let Some((mut req, rest)) = read_head(&mut tls).await else { return };
                if req.path == "/v1/ws" {
                    let key = req.headers.get("sec-websocket-key").cloned().unwrap_or_default();
                    let accept = tokio_tungstenite::tungstenite::handshake::derive_accept_key(key.as_bytes());
                    let resp = format!("HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: {accept}\r\n\r\n");
                    tls.write_all(resp.as_bytes()).await.unwrap();
                    let ws = WebSocketStream::from_raw_socket(tls, Role::Server, None).await;
                    let conn = {
                        let mut n = ws_conns.lock().unwrap();
                        let mut l = log.lock().unwrap();
                        l.ws_in.push(Vec::new());
                        l.ws_hosts.push(req.headers.get("host").cloned().unwrap_or_default());
                        drop(l);
                        *n += 1;
                        *n - 1
                    };
                    if req.headers.contains_key("origin") {
                        return;
                    }
                    ws_script(ws, log, conn).await;
                    return;
                }
                let len: usize = req.headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
                let mut body = rest;
                while body.len() < len {
                    let mut tmp = vec![0u8; 65536];
                    let n = tls.read(&mut tmp).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    body.extend_from_slice(&tmp[..n]);
                }
                req.body = body;
                let (status, v) = handle_http(&log, &req);
                let _ = tls.write_all(&respond(status, &v)).await;
                let _ = tls.shutdown().await;
            });
        }
    });
    port
}

fn endpoint(urls: Vec<String>, ca_pem: &str) -> Endpoint {
    Endpoint { urls, tls: Tls::Pinned { ca_pem: vec![ca_pem.to_string()] }, updated_at: TS.into() }
}

/// 첫 주소는 아무도 듣지 않는 127.0.0.2, 둘째 주소가 실제로 듣는 127.0.0.1
fn lan_urls(port: u16) -> Vec<String> {
    vec![format!("https://127.0.0.2:{port}"), format!("https://127.0.0.1:{port}")]
}

#[tokio::test]
async fn http_through_pinned_ca_with_idempotency_and_failover() {
    let pki = pki();
    let log: Shared = Default::default();
    let port = serve(&pki, log.clone()).await;
    let ep = endpoint(lan_urls(port), &pki.ca_pem);
    let t = Transport::new(&ep, "0.6.0").unwrap();

    // 인증 전 경로, 첫 주소가 닫혀 있으면 둘째 주소로
    let meta = Transport::prepare(routes::find("meta").unwrap(), None, None, None, None, None).unwrap();
    let v = t.send_json(&meta, Duration::from_secs(5)).await.unwrap();
    assert_eq!(v["epoch"], "ep1");
    assert_eq!(t.base_order()[0], 1, "성공한 주소를 먼저 쓴다");

    // 같은 요청 ID로 다시 보내면 서버가 duplicate: true
    let rid = "8e0f7a1c-0000-4000-8000-000000000001";
    let body = json!({"body": "안녕", "thread_root_id": null, "file_ids": []});
    let send = Transport::prepare(routes::find("messageSend").unwrap(), Some(&json!({"channel_id": 12})), None, Some(&body), Some(rid), Some("fm_sess_test")).unwrap();
    assert_eq!(t.send_json(&send, Duration::from_secs(5)).await.unwrap()["duplicate"], false);
    assert_eq!(t.send_json(&send, Duration::from_secs(5)).await.unwrap()["duplicate"], true);

    // 오류 본문(details 객체)
    let bad = Transport::prepare(routes::find("messageSend").unwrap(), Some(&json!({"channel_id": 99})), None, Some(&body), None, Some("fm_sess_test")).unwrap();
    let e: ChatError = t.send_json(&bad, Duration::from_secs(5)).await.unwrap_err();
    assert_eq!((e.status, e.code.as_deref(), e.reason()), (Some(409), Some("PT409"), Some("request_id_reused")));

    // 업로드: 바이트와 헤더
    let up = files::prepare_upload("화면.png", "image/png", b"\x89PNG....".to_vec(), Some(rid.replace("0001", "0002").as_str()), "fm_sess_test").unwrap();
    let r = files::upload(&t, &up).await.unwrap();
    assert_eq!(r["file"]["size"], 8);

    let l = log.lock().unwrap();
    let posted = l.http.iter().find(|r| r.path == "/v1/channels/12/messages").unwrap();
    assert_eq!(posted.headers["x-pt-request-id"], rid);
    assert_eq!(posted.headers["x-pt-input-hash"], "9fa2fe646fa66d15dbb05c8b1ee353cf6aaec3adedc9a7f92d3288826b356eb0");
    assert_eq!(posted.headers["authorization"], "Bearer fm_sess_test");
    assert!(l.http.iter().all(|r| !r.headers.contains_key("origin")), "Origin 헤더를 보내지 않는다");
    let host = format!("127.0.0.2:{port}");
    assert!(l.http.iter().all(|r| r.headers.get("host") == Some(&host)), "같은 망 주소로 붙어도 Host는 첫 주소");
    let file = l.http.iter().find(|r| r.path == "/v1/files").unwrap();
    assert_eq!(file.headers["x-pt-file-name"], "%ED%99%94%EB%A9%B4.png");
    assert_eq!(file.headers["content-type"], "image/png");
    assert_eq!(file.body, b"\x89PNG....");
}

/// 등록된 주소는 공인 주소 하나뿐이고, 이 PC에만 같은 망 주소를 따로 정한 경우(lan.json)
#[tokio::test]
async fn lan_override_connects_locally_but_verifies_public_name() {
    let pki = pki();
    let log: Shared = Default::default();
    let port = serve(&pki, log.clone()).await;
    let ep = endpoint(vec![format!("https://127.0.0.2:{port}")], &pki.ca_pem);
    let lan = super::endpoint::parse_lan("127.0.0.1", &url::Url::parse(&ep.urls[0]).unwrap()).unwrap();
    assert_eq!(lan.port(), Some(port), "포트가 없으면 공인 주소의 포트");
    let t = Transport::with_lan(&ep, "0.6.0", Some(&lan)).unwrap();
    assert_eq!(t.base_order()[0], 1, "같은 망 주소를 먼저 시도한다");
    let meta = Transport::prepare(routes::find("meta").unwrap(), None, None, None, None, None).unwrap();
    assert_eq!(t.send_json(&meta, Duration::from_secs(5)).await.unwrap()["epoch"], "ep1");
    assert_eq!(t.ws_targets()[0], (1, format!("127.0.0.1:{port}"), format!("wss://127.0.0.2:{port}/v1/ws")));
    let l = log.lock().unwrap();
    assert_eq!(l.http[0].headers["host"], format!("127.0.0.2:{port}"));
}

#[tokio::test]
async fn rejects_server_outside_pinned_root() {
    let pki = pki();
    let other = pki_other_root();
    let port = serve(&pki, Default::default()).await;
    let t = Transport::new(&endpoint(lan_urls(port), &other), "0.6.0").unwrap();
    let meta = Transport::prepare(routes::find("meta").unwrap(), None, None, None, None, None).unwrap();
    let e = t.send_json(&meta, Duration::from_secs(5)).await.unwrap_err();
    assert_eq!(e.kind, "tls", "{e:?}");
}

fn pki_other_root() -> String {
    super::endpoint::tests::test_ca()
}

#[derive(Default)]
struct TestSink {
    frames: Mutex<Vec<(&'static str, Value)>>,
    statuses: Mutex<Vec<ws::Status>>,
    notes: Mutex<Vec<Value>>,
}

impl ws::Sink for TestSink {
    fn frame(&self, kind: &'static str, data: Value) {
        self.frames.lock().unwrap().push((kind, data));
    }
    fn status(&self, status: ws::Status) {
        self.statuses.lock().unwrap().push(status);
    }
    fn notification(&self, item: &Value) {
        self.notes.lock().unwrap().push(item.clone());
    }
}

#[tokio::test]
async fn websocket_resync_resume_and_close_codes() {
    let pki = pki();
    let log: Shared = Default::default();
    let port = serve(&pki, log.clone()).await;
    let t = Arc::new(Transport::new(&endpoint(lan_urls(port), &pki.ca_pem), "0.6.0").unwrap());
    let mut cfg = ws::Config::new(t, "fm_sess_test".into(), "0.6.0".into());
    cfg.backoff_min = Duration::from_millis(20);
    cfg.backoff_max = Duration::from_millis(100);
    cfg.auth_retry = Duration::from_millis(150);
    cfg.idle_ms = || Some(1234);
    let sink = Arc::new(TestSink::default());
    let h = ws::spawn(cfg, sink.clone());

    // 4001을 두 번 받을 때까지 기다린다(멈추지 않고 다시 붙는다)
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        if sink.statuses.lock().unwrap().iter().filter(|s| s.state == "auth_required").count() >= 2 {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "4001 뒤 다시 붙지 않았습니다: {:?}", sink.statuses.lock().unwrap());
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let frames = sink.frames.lock().unwrap().clone();
    let kinds: Vec<_> = frames.iter().map(|(k, v)| (*k, v.get("id").and_then(|x| x.as_u64()), v.get("t").and_then(|x| x.as_str()).map(str::to_string))).collect();
    assert_eq!(kinds, vec![
        ("sync", None, None),
        ("event", Some(11), Some("message.created".into())),
        ("event", Some(12), Some("notification".into())),
        ("ephemeral", None, Some("typing".into())),
        ("ephemeral", None, Some("user.status".into())),
        ("event", Some(13), Some("read.updated".into())),
    ]);
    assert_eq!(sink.notes.lock().unwrap().len(), 1);
    let states: Vec<_> = sink.statuses.lock().unwrap().iter().map(|s| s.state).collect();
    assert_eq!(states.first(), Some(&"connecting"));
    assert!(states.contains(&"syncing") && states.contains(&"live") && states.contains(&"reconnecting"));
    let auth = sink.statuses.lock().unwrap().iter().find(|s| s.state == "auth_required").cloned().unwrap();
    assert_eq!((auth.close_code, auth.retry_in_ms), (Some(4001), Some(150)));
    assert!(!states.contains(&"stopped"));

    let l = log.lock().unwrap();
    // 연결 0: hello(커서 없음) → hello(sync 커서) → pong
    assert!(l.ws_hosts.iter().all(|h| *h == format!("127.0.0.2:{port}")), "{:?}", l.ws_hosts);
    assert_eq!(l.ws_in[0][0]["t"], "hello");
    assert_eq!(l.ws_in[0][0]["resume"], Value::Null);
    assert_eq!(l.ws_in[0][0]["token"], "fm_sess_test");
    assert_eq!(l.ws_in[0][1]["resume"], json!({"epoch": "ep1", "last_event_id": 10}));
    // 이어 받자마자 마지막 입력 뒤 지난 시간을 알린다(자동 자리 비움)
    assert_eq!(l.ws_in[0][2], json!({"t": "activity", "idle_ms": 1234}));
    assert_eq!(l.ws_in[0][3], json!({"t": "pong"}));
    // 연결 1(1012 뒤): 마지막으로 넘긴 번호(12)부터 이어 받는다
    assert_eq!(l.ws_in[1][0]["resume"], json!({"epoch": "ep1", "last_event_id": 12}));
    // 연결 2(4001 뒤 다시): 커서를 지닌 채 이어 받는다(13 이하는 다시 넘기지 않는다)
    assert_eq!(l.ws_in[2][0]["resume"], json!({"epoch": "ep1", "last_event_id": 13}));
    assert_eq!(sink.frames.lock().unwrap().iter().filter(|(_, v)| v.get("id").and_then(|x| x.as_u64()) == Some(13)).count(), 1);
    assert!(l.http.iter().filter(|r| r.path == "/v1/sync").count() == 1);
    assert_eq!(l.http.iter().find(|r| r.path == "/v1/sync").unwrap().headers["authorization"], "Bearer fm_sess_test");
    drop(l);
    h.stop();
}

/// 우리가 보내는 활동 신호가 무응답 판정을 미루지 않는다(서버가 말없이 죽으면 다시 붙는다)
#[tokio::test]
async fn silent_server_is_dropped_while_activity_ticks() {
    let pki = pki();
    let log: Shared = Default::default();
    log.lock().unwrap().silent = true;
    let port = serve(&pki, log.clone()).await;
    let t = Arc::new(Transport::new(&endpoint(lan_urls(port), &pki.ca_pem), "0.6.0").unwrap());
    let mut cfg = ws::Config::new(t, "fm_sess_test".into(), "0.6.0".into());
    cfg.backoff_min = Duration::from_millis(20);
    cfg.backoff_max = Duration::from_millis(50);
    cfg.idle_timeout = Duration::from_millis(400);
    cfg.idle_ms = || Some(0);
    cfg.idle_every = Duration::from_millis(50);
    let sink = Arc::new(TestSink::default());
    let h = ws::spawn(cfg, sink.clone());
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while !sink.statuses.lock().unwrap().iter().any(|s| s.state == "reconnecting" && s.detail.as_deref().is_some_and(|d| d.contains("받은 것이 없습니다"))) {
        assert!(tokio::time::Instant::now() < deadline, "{:?}", sink.statuses.lock().unwrap());
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(log.lock().unwrap().ws_in[0].iter().filter(|v| v["t"] == "activity").count() > 2);
    h.stop();
}
