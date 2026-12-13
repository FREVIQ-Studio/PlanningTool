//! WebSocket 받기 통로 (설계 7.2~7.5, messenger/protocol/src/ws.ts).
//!
//! 흐름
//!   hello {v, token, resume?, client}  →  ready {resumed}
//!   resumed: true  → 번호 있는 이벤트가 순서대로 온다. 커서 이하 번호는 버린다.
//!   resumed: false → 서버는 이벤트를 보내지 않는다. 여기서 GET /v1/sync를 불러 화면에 "sync"로 넘기고
//!                    커서를 (epoch, sync_event_id)로 둔 뒤 같은 연결에 hello를 다시 보낸다.
//!   ping → pong. 60초 동안 아무 프레임이 없으면 끊고 다시 붙는다.
//!
//! 커서는 화면에 넘긴(적용을 맡긴) 이벤트의 id로만 올린다. ready에 든 값으로 올리지 않는다.
//! 다시 붙기: 1초부터 30초까지 늘려 가며 무작위 간격. 1012(서버 재시작)는 짧게. 4003·4009는 멈추고 화면에 알린다.
//! 4001(재확인 기한 지남)은 멈추지 않는다(0.6.3): auth_required를 알리고 auth_retry(60초)마다 커서를 지닌 채 다시 붙어 본다.
//! 화면이 재확인에 성공하면 같은 토큰으로 바로 이어지고, 실패해도 다음 알림 때 다시 시도한다.
//! 0.6.2까지는 여기서 끝나서, 창이 트레이에 숨은 채 잠자기·네트워크 끊김 뒤 재확인이 한 번 실패하면 앱을 다시 켤 때까지 알림이 오지 않았다.
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{Connector, MaybeTlsStream, WebSocketStream};

use super::http::{ChatError, Transport};
use super::routes;

pub const PROTOCOL_VERSION: u64 = 1;
pub const CLOSE_SESSION_EXPIRED: u16 = 4001;
pub const CLOSE_FORBIDDEN: u16 = 4003;
pub const CLOSE_PROTOCOL_TOO_OLD: u16 = 4009;
pub const CLOSE_SERVER_RESTART: u16 = 1012;

/// 화면에 보이는 연결 상태
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Status {
    /// connecting · syncing · live · reconnecting · auth_required · forbidden · too_old · stopped
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_in_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub close_code: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl Status {
    pub fn of(state: &'static str) -> Self {
        Status { state, retry_in_ms: None, close_code: None, detail: None }
    }
}

/// 받은 것을 내보내는 곳(앱: Tauri 이벤트, 시험: 모아 두기)
pub trait Sink: Send + Sync + 'static {
    /// kind: "sync"(GET /v1/sync 응답) · "event"(번호 있는 이벤트) · "ephemeral"(typing·presence·notice·voice.state·call.state·user.status)
    fn frame(&self, kind: &'static str, data: Value);
    fn status(&self, status: Status);
    /// notification 이벤트의 item. 토스트를 띄울지는 받는 쪽이 정한다
    fn notification(&self, item: &Value);
}

pub enum Cmd {
    Typing { channel_id: u64, thread_root_id: Option<u64> },
    Focus { channel_id: Option<u64> },
    Activity,
    /// 기다리는 중이면 바로 다시 붙는다(네트워크 복구·창 활성화)
    Poke,
    Stop,
}

#[derive(Clone)]
pub struct Config {
    pub transport: Arc<Transport>,
    pub token: String,
    pub client_version: String,
    pub backoff_min: Duration,
    pub backoff_max: Duration,
    pub idle_timeout: Duration,
    /// 4001 뒤 다시 붙어 볼 간격(화면에 auth_required를 다시 알린다)
    pub auth_retry: Duration,
    /// 마지막 입력 뒤 지난 시간(자동 자리 비움). 이어 받은 직후와 이 간격마다 서버에 알린다
    pub idle_ms: fn() -> Option<u64>,
    pub idle_every: Duration,
}

impl Config {
    pub fn new(transport: Arc<Transport>, token: String, client_version: String) -> Self {
        Config {
            transport,
            token,
            client_version,
            backoff_min: Duration::from_secs(1),
            backoff_max: Duration::from_secs(30),
            idle_timeout: Duration::from_secs(60),
            auth_retry: Duration::from_secs(60),
            idle_ms: super::idle::idle_ms,
            idle_every: Duration::from_secs(30),
        }
    }
}

pub struct Handle {
    tx: mpsc::UnboundedSender<Cmd>,
    task: tauri::async_runtime::JoinHandle<()>,
}

impl Handle {
    pub fn send(&self, c: Cmd) {
        let _ = self.tx.send(c);
    }
    /// 멈추라고 알리고(닫기 프레임을 보낸다), 2초 안에 끝나지 않으면 버린다
    pub fn stop(self) {
        let _ = self.tx.send(Cmd::Stop);
        let task = self.task;
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(2)).await;
            task.abort();
        });
    }
}

pub fn spawn(cfg: Config, sink: Arc<dyn Sink>) -> Handle {
    let (tx, rx) = mpsc::unbounded_channel();
    let task = tauri::async_runtime::spawn(run(cfg, sink, rx));
    Handle { tx, task }
}

/// 0.5~1.0배 무작위 간격으로 늘어나는 대기 시간
pub fn backoff_delay(attempt: u32, min: Duration, max: Duration) -> Duration {
    let base = min.saturating_mul(1u32 << attempt.min(16)).min(max);
    let r = (uuid::Uuid::new_v4().as_u128() % 1000) as u32; // 0..999
    base.mul_f64(0.5 + r as f64 / 2000.0)
}

enum Outcome {
    Stop,
    Closed(u16, String),
    Failed(String),
}

type Ws = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

/// 주소 순서대로 TCP를 직접 열고, 요청은 첫 주소로 보낸다(같은 망용 둘째 주소도 TLS 이름·Host는 공인 주소, 0단계 결과 2)
async fn connect(cfg: &Config) -> Result<Ws, String> {
    let mut last = String::from("주소 없음");
    for (idx, addr, url) in cfg.transport.ws_targets() {
        let attempt = async {
            let tcp = tokio::net::TcpStream::connect(addr.as_str()).await.map_err(|e| e.to_string())?;
            let _ = tcp.set_nodelay(true);
            let mut req = url.as_str().into_client_request().map_err(|e| e.to_string())?;
            if let Ok(v) = cfg.transport.user_agent().parse() {
                req.headers_mut().insert("user-agent", v);
            }
            let connector = Connector::Rustls(cfg.transport.tls());
            tokio_tungstenite::client_async_tls_with_config(req, tcp, None, Some(connector)).await.map_err(|e| e.to_string())
        };
        match tokio::time::timeout(Duration::from_secs(15), attempt).await {
            Ok(Ok((ws, _))) => {
                cfg.transport.mark_good(idx);
                return Ok(ws);
            }
            Ok(Err(e)) => last = e,
            Err(_) => last = "연결 시간 초과".into(),
        }
    }
    Err(last)
}

fn hello(cfg: &Config, cursor: &Option<(String, u64)>) -> String {
    let resume = cursor.as_ref().map(|(epoch, id)| json!({"epoch": epoch, "last_event_id": id}));
    json!({
        "t": "hello",
        "v": PROTOCOL_VERSION,
        "token": cfg.token,
        "resume": resume,
        "client": {"kind": "app", "version": cfg.client_version, "agent": null, "features": super::http::CLIENT_FEATURES},
    })
    .to_string()
}

async fn sync(cfg: &Config) -> Result<Value, ChatError> {
    let p = Transport::prepare(routes::find("sync").expect("sync 경로"), None, None, None, None, Some(&cfg.token))?;
    cfg.transport.send_json(&p, Duration::from_secs(30)).await
}

async fn run(cfg: Config, sink: Arc<dyn Sink>, mut rx: mpsc::UnboundedReceiver<Cmd>) {
    let mut cursor: Option<(String, u64)> = None;
    let mut attempt: u32 = 0;
    let mut first = true;
    loop {
        sink.status(Status::of(if first { "connecting" } else { "reconnecting" }));
        first = false;
        let outcome = match connect(&cfg).await {
            Ok(mut ws) => {
                let o = session(&cfg, &sink, &mut ws, &mut rx, &mut cursor, &mut attempt).await;
                if matches!(o, Outcome::Stop) {
                    let _ = tokio::time::timeout(Duration::from_secs(1), ws.close(None)).await;
                }
                o
            }
            Err(e) => Outcome::Failed(e),
        };
        let (delay, detail) = match outcome {
            Outcome::Stop => {
                sink.status(Status::of("stopped"));
                return;
            }
            Outcome::Closed(code, reason) => match code {
                CLOSE_SESSION_EXPIRED => {
                    // 화면이 재확인하면(chat_poke 또는 새 연결) 이어진다. 커서는 그대로 둔다
                    attempt = 0;
                    let retry = cfg.auth_retry;
                    sink.status(Status { state: "auth_required", retry_in_ms: Some(retry.as_millis() as u64), close_code: Some(code), detail: Some(reason) });
                    if !wait(&mut rx, retry).await {
                        sink.status(Status::of("stopped"));
                        return;
                    }
                    continue;
                }
                CLOSE_FORBIDDEN | CLOSE_PROTOCOL_TOO_OLD => {
                    let state = if code == CLOSE_FORBIDDEN { "forbidden" } else { "too_old" };
                    sink.status(Status { state, retry_in_ms: None, close_code: Some(code), detail: Some(reason) });
                    return;
                }
                CLOSE_SERVER_RESTART => {
                    attempt = 0;
                    (backoff_delay(0, cfg.backoff_min / 2, cfg.backoff_max), format!("서버 재시작 {reason}"))
                }
                _ => {
                    attempt += 1;
                    (backoff_delay(attempt - 1, cfg.backoff_min, cfg.backoff_max), format!("닫힘 {code} {reason}"))
                }
            },
            Outcome::Failed(e) => {
                attempt += 1;
                (backoff_delay(attempt - 1, cfg.backoff_min, cfg.backoff_max), e)
            }
        };
        sink.status(Status { state: "reconnecting", retry_in_ms: Some(delay.as_millis() as u64), close_code: None, detail: Some(detail) });
        if !wait(&mut rx, delay).await {
            sink.status(Status::of("stopped"));
            return;
        }
    }
}

/// delay만큼 기다린다. Poke면 바로 true, Stop이면 false
async fn wait(rx: &mut mpsc::UnboundedReceiver<Cmd>, delay: Duration) -> bool {
    let sleep = tokio::time::sleep(delay);
    tokio::pin!(sleep);
    loop {
        tokio::select! {
            _ = &mut sleep => return true,
            c = rx.recv() => match c {
                None | Some(Cmd::Stop) => return false,
                Some(Cmd::Poke) => return true,
                Some(_) => {}
            },
        }
    }
}

async fn send_text(ws: &mut Ws, s: String) -> Result<(), String> {
    ws.send(Message::text(s)).await.map_err(|e| e.to_string())
}

async fn session(
    cfg: &Config,
    sink: &Arc<dyn Sink>,
    ws: &mut Ws,
    rx: &mut mpsc::UnboundedReceiver<Cmd>,
    cursor: &mut Option<(String, u64)>,
    attempt: &mut u32,
) -> Outcome {
    if let Err(e) = send_text(ws, hello(cfg, cursor)).await {
        return Outcome::Failed(e);
    }
    // 다시 맞춘 뒤에도 resumed:false가 이어지면 멈추지 않도록 횟수를 센다
    let mut resyncs = 0;
    let mut focus: Option<u64> = None;
    let mut live = false;
    let mut idle_tick = tokio::time::interval(cfg.idle_every);
    // 우리가 보내는 틱이 무응답 판정을 미루지 않도록 마지막으로 받은 때부터 잰다
    let mut last_rx = tokio::time::Instant::now();
    idle_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            msg = tokio::time::timeout_at(last_rx + cfg.idle_timeout, ws.next()) => {
                last_rx = tokio::time::Instant::now();
                let msg = match msg {
                    Err(_) => return Outcome::Failed("60초 동안 받은 것이 없습니다".into()),
                    Ok(None) => return Outcome::Failed("연결이 끊겼습니다".into()),
                    Ok(Some(Err(e))) => return Outcome::Failed(e.to_string()),
                    Ok(Some(Ok(m))) => m,
                };
                let text = match msg {
                    Message::Text(t) => t.to_string(),
                    Message::Close(f) => {
                        let (code, reason) = f.map(|f| (u16::from(f.code), f.reason.to_string())).unwrap_or((1005, String::new()));
                        return Outcome::Closed(code, reason);
                    }
                    _ => continue,
                };
                let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
                let t = v.get("t").and_then(|x| x.as_str()).unwrap_or("");
                match t {
                    "ready" => {
                        if v.get("resumed").and_then(|x| x.as_bool()) == Some(true) {
                            *attempt = 0;
                            resyncs = 0;
                            if let Some(c) = focus {
                                let _ = send_text(ws, json!({"t": "focus", "channel_id": c}).to_string()).await;
                            }
                            sink.status(Status::of("live"));
                            live = true;
                            idle_tick.reset_immediately();
                            continue;
                        }
                        resyncs += 1;
                        if resyncs > 3 {
                            return Outcome::Failed("다시 맞추기가 반복됩니다".into());
                        }
                        sink.status(Status { detail: v.get("resync_reason").and_then(|x| x.as_str()).map(str::to_string), ..Status::of("syncing") });
                        let s = match sync(cfg).await {
                            Ok(s) => s,
                            Err(e) if e.status == Some(401) => return Outcome::Closed(CLOSE_SESSION_EXPIRED, e.message),
                            Err(e) => return Outcome::Failed(e.to_string()),
                        };
                        let epoch = s.get("epoch").and_then(|x| x.as_str()).map(str::to_string);
                        let id = s.get("sync_event_id").and_then(|x| x.as_u64());
                        let (Some(epoch), Some(id)) = (epoch, id) else { return Outcome::Failed("동기화 응답 형식이 틀립니다".into()) };
                        sink.frame("sync", s);
                        *cursor = Some((epoch, id));
                        if let Err(e) = send_text(ws, hello(cfg, cursor)).await {
                            return Outcome::Failed(e);
                        }
                    }
                    "ping" => {
                        if let Err(e) = send_text(ws, r#"{"t":"pong"}"#.to_string()).await {
                            return Outcome::Failed(e);
                        }
                    }
                    "typing" | "presence.changed" | "server.notice" | "voice.state" | "call.state" | "user.status" => sink.frame("ephemeral", v),
                    _ => {
                        let Some(id) = v.get("id").and_then(|x| x.as_u64()) else { continue };
                        let Some((_, last)) = cursor.as_mut() else { continue };
                        if id <= *last {
                            continue; // 이미 적용한 번호
                        }
                        if t == "notification" {
                            if let Some(item) = v.get("d").and_then(|d| d.get("item")) {
                                sink.notification(item);
                            }
                        }
                        sink.frame("event", v);
                        *last = id;
                    }
                }
            }
            // 옛 서버는 idle_ms를 버리고 활동 신호로만 받는다
            _ = idle_tick.tick(), if live => {
                if let Some(ms) = (cfg.idle_ms)() {
                    if let Err(e) = send_text(ws, json!({"t": "activity", "idle_ms": ms}).to_string()).await {
                        return Outcome::Failed(e);
                    }
                }
            }
            c = rx.recv() => {
                let frame = match c {
                    None | Some(Cmd::Stop) => return Outcome::Stop,
                    Some(Cmd::Poke) => continue,
                    Some(Cmd::Typing { channel_id, thread_root_id }) => json!({"t": "typing", "channel_id": channel_id, "thread_root_id": thread_root_id}),
                    Some(Cmd::Focus { channel_id }) => { focus = channel_id; json!({"t": "focus", "channel_id": channel_id}) }
                    Some(Cmd::Activity) => json!({"t": "activity"}),
                };
                if let Err(e) = send_text(ws, frame.to_string()).await {
                    return Outcome::Failed(e);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_grows_and_caps() {
        let (min, max) = (Duration::from_secs(1), Duration::from_secs(30));
        for _ in 0..50 {
            let d0 = backoff_delay(0, min, max);
            assert!(d0 >= Duration::from_millis(500) && d0 <= Duration::from_secs(1));
            let d3 = backoff_delay(3, min, max);
            assert!(d3 >= Duration::from_secs(4) && d3 <= Duration::from_secs(8));
            let d9 = backoff_delay(9, min, max);
            assert!(d9 >= Duration::from_secs(15) && d9 <= max);
        }
    }

    #[test]
    fn hello_carries_cursor_and_client() {
        let ep = super::super::endpoint::Endpoint {
            urls: vec!["https://127.0.0.1:8443".into()],
            tls: super::super::endpoint::Tls::Public,
            updated_at: "x".into(),
        };
        let t = Arc::new(Transport::new(&ep, "0.6.0").unwrap());
        let cfg = Config::new(t.clone(), "fm_sess_abc".into(), "0.6.0".into());
        let h: Value = serde_json::from_str(&hello(&cfg, &Some(("ep1".into(), 18234)))).unwrap();
        assert_eq!(h, json!({"t": "hello", "v": 1, "token": "fm_sess_abc", "resume": {"epoch": "ep1", "last_event_id": 18234}, "client": {"kind": "app", "version": "0.6.0", "agent": null, "features": ["voice_chat"]}}));
        let h: Value = serde_json::from_str(&hello(&cfg, &None)).unwrap();
        assert_eq!(h["resume"], Value::Null);
        assert_eq!(t.ws_targets(), vec![(0, "127.0.0.1:8443".to_string(), "wss://127.0.0.1:8443/v1/ws".to_string())]);
    }
}
