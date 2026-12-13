//! 메신저 전송 계층 (설계 4.6, 7, 8.1, 9.3).
//! WebView는 메신저 서버에 직접 붙지 않는다(CSP 고정, 사설 CA). 화면은 이 모듈의 명령만 부른다.
//! - 연결 정보(주소·루트 인증서)는 화면이 app_meta 또는 endpoint.json에서 읽어 넘기고, 여기서 검사해 앱 데이터 폴더에 기억한다.
//! - 세션 토큰(fm_sess_…)은 Windows 자격 증명 관리자에만 둔다. 화면에는 넘기지 않는다.
//! - WebSocket 이벤트는 "chat://frame", 연결 상태는 "chat://status"로 화면에 보낸다.
//! - notification 이벤트는 여기서 바로 Folio 알림 창(popup.rs)으로 띄운다(0.6.3, 이전에는 Windows 토스트).
pub mod endpoint;
pub mod files;
pub mod hash;
pub mod http;
pub mod idle;
pub mod notify;
pub mod relay;
pub mod routes;
pub mod ws;

#[cfg(test)]
mod mock_tests;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use endpoint::Endpoint;
use http::{ChatError, Transport};

pub const FRAME_EVENT: &str = "chat://frame";
pub const STATUS_EVENT: &str = "chat://status";
// 검증용 별도 빌드만: 메신저 서버 주소를 이 endpoint JSON으로 고정하고 세션 토큰을 다른 이름에 둔다
// (빌드할 때 PLANNINGTOOL_CHAT_TEST_ENDPOINT를 준다. 배포 빌드에는 없다. 시험 서버에 붙여 트레이 알림을 시험할 때 쓴다)
const TEST_ENDPOINT: Option<&str> = option_env!("PLANNINGTOOL_CHAT_TEST_ENDPOINT");
const TOKEN_KEY: &str = if TEST_ENDPOINT.is_some() { "messenger-session-test" } else { "messenger-session" };
const PICK_TTL: Duration = Duration::from_secs(600);

// ── 세션 토큰 저장 ─────────────────────────────────
fn token_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(crate::SERVICE, TOKEN_KEY).map_err(|e| e.to_string())
}

/// 저장 형식: {"user_id": "...", "token": "fm_sess_..."}
fn token_load() -> Option<(String, String)> {
    let raw = token_entry().ok()?.get_password().ok()?;
    let v: Value = serde_json::from_str(&raw).ok()?;
    Some((v.get("user_id")?.as_str()?.to_string(), v.get("token")?.as_str()?.to_string()))
}

fn token_save(user_id: &str, token: &str) -> Result<(), String> {
    token_entry()?.set_password(&json!({"user_id": user_id, "token": token}).to_string()).map_err(|e| e.to_string())
}

fn token_delete() {
    if let Ok(e) = token_entry() {
        let _ = e.delete_credential();
    }
}

// ── 상태 ─────────────────────────────────────────
struct Picked {
    path: PathBuf,
    at: Instant,
}

#[derive(Default)]
struct Core {
    endpoint: Option<Endpoint>,
    /// 이 PC에서만 쓰는 같은 망 주소(lan.json). 연결은 이 주소로, 인증서 이름·Host는 공인 주소로(0단계 결과 2)
    lan: Option<url::Url>,
    transport: Option<Arc<Transport>>,
    user_id: Option<String>,
    token: Option<String>,
    ws: Option<ws::Handle>,
    picked: HashMap<String, Picked>,
    status: Option<ws::Status>,
}

#[derive(Default)]
pub struct ChatState {
    core: Mutex<Core>,
    gate: Arc<Mutex<notify::Gate>>,
    /// 로컬 중계(음성 신호). 처음 부를 때 띄운다
    relay: tokio::sync::Mutex<Option<relay::RelayInfo>>,
}

impl ChatState {
    fn lock(&self) -> std::sync::MutexGuard<'_, Core> {
        self.core.lock().unwrap_or_else(|p| p.into_inner())
    }
    fn session(&self) -> Result<(Arc<Transport>, String), ChatError> {
        let c = self.lock();
        let t = c.transport.clone().ok_or_else(|| ChatError::new("config", "메신저 서버 주소가 등록되지 않았습니다."))?;
        let tok = c.token.clone().ok_or_else(|| ChatError::new("auth", "메신저에 로그인되어 있지 않습니다."))?;
        Ok((t, tok))
    }
    fn transport(&self) -> Result<Arc<Transport>, ChatError> {
        self.lock().transport.clone().ok_or_else(|| ChatError::new("config", "메신저 서버 주소가 등록되지 않았습니다."))
    }
    fn stop_ws(&self) {
        if let Some(h) = self.lock().ws.take() {
            h.stop();
        }
    }
}

fn app_version(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

fn endpoint_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("messenger").join("endpoint.json"))
}

fn lan_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("messenger").join("lan.json"))
}

fn build_transport(app: &AppHandle, ep: &Endpoint, lan: Option<&url::Url>) -> Result<Transport, String> {
    Transport::with_lan(ep, &app_version(app), lan)
}

fn image_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_cache_dir().map_err(|e| e.to_string())?.join("messenger").join("files"))
}

/// 앱 시작 때: 기억한 연결 정보를 읽는다(Supabase에 닿지 않아도 붙을 수 있게, 설계 4.6)
pub fn init(app: &AppHandle) {
    let state = app.state::<ChatState>();
    let lan = lan_file(app)
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        .and_then(|v| v.get("url").and_then(Value::as_str).and_then(|s| endpoint::url_ok(s).ok()));
    state.lock().lan = lan.clone();
    let Ok(path) = endpoint_file(app) else { return };
    let Ok(raw) = std::fs::read(&path) else { return };
    let Ok(v) = serde_json::from_slice::<Value>(&raw) else { return };
    if let Ok(ep) = Endpoint::parse(&v) {
        if let Ok(t) = build_transport(app, &ep, lan.as_ref()) {
            let mut c = state.lock();
            c.transport = Some(Arc::new(t));
            c.endpoint = Some(ep);
        }
    }
}

// ── Tauri로 내보내기 ────────────────────────────────
struct TauriSink {
    app: AppHandle,
    gate: Arc<Mutex<notify::Gate>>,
    pending: Arc<Mutex<Vec<notify::Item>>>,
}

impl TauriSink {
    fn window_active(&self) -> bool {
        self.app
            .get_webview_window("main")
            .map(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
            .unwrap_or(false)
    }
}

impl ws::Sink for TauriSink {
    fn frame(&self, kind: &'static str, data: Value) {
        let _ = self.app.emit_to("main", FRAME_EVENT, json!({"kind": kind, "data": data}));
    }
    fn status(&self, status: ws::Status) {
        self.app.state::<ChatState>().lock().status = Some(status.clone());
        let _ = self.app.emit_to("main", STATUS_EVENT, status);
    }
    fn notification(&self, item: &Value) {
        let Some(item) = notify::Item::from_json(item) else { return };
        let active = self.window_active();
        if !self.gate.lock().unwrap_or_else(|p| p.into_inner()).admit(&item, active) {
            return;
        }
        // 잠깐(0.8초) 모아서 3건이 넘으면 요약 한 건으로 띄운다
        let first = {
            let mut p = self.pending.lock().unwrap_or_else(|p| p.into_inner());
            p.push(item);
            p.len() == 1
        };
        if first {
            let pending = self.pending.clone();
            let app = self.app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(800)).await;
                let items = std::mem::take(&mut *pending.lock().unwrap_or_else(|p| p.into_inner()));
                // 멘션·DM은 화면이 수를 셀 때까지 기다리지 않고 트레이 아이콘에 빨간 점을 먼저 얹는다
                if items.iter().any(|i| i.kind == "mention" || i.kind == "dm") {
                    crate::set_tray_dot(&app, true);
                }
                // 화면 공유 등으로 알림을 막는 동안 온 것은 요약에도 넣지 않는다
                let popup = app.state::<crate::popup::PopupState>();
                let items: Vec<_> = items.into_iter().filter(|i| popup.gate().admits(crate::popup::kind_of(&i.kind), false)).collect();
                for t in notify::plan(&items) {
                    crate::popup::show(&app, t.notice());
                }
            });
        }
    }
}

// ── 명령 ─────────────────────────────────────────
#[derive(Serialize)]
pub struct EndpointSet {
    /// 주소나 믿는 인증서가 바뀌었는가(앱은 "메신저 서버 주소가 바뀌었습니다"를 한 번 보인다)
    changed: bool,
    first: bool,
}

/// app_meta.messenger_endpoint(또는 관리자가 넣은 endpoint.json)를 등록한다
#[tauri::command]
pub async fn chat_set_endpoint(app: AppHandle, state: tauri::State<'_, ChatState>, endpoint: Value) -> Result<EndpointSet, ChatError> {
    let endpoint = match TEST_ENDPOINT {
        Some(t) => serde_json::from_str(t).map_err(|e| ChatError::invalid(e.to_string()))?,
        None => endpoint,
    };
    let ep = Endpoint::parse(&endpoint).map_err(ChatError::invalid)?;
    let prev = state.lock().endpoint.clone();
    let first = prev.is_none();
    let changed = prev.as_ref().map(|p| !p.same_target(&ep)).unwrap_or(false);
    if !first && !changed {
        if prev.as_ref() != Some(&ep) {
            // updated_at만 다르면 기억한 값만 바꾼다
            let _ = persist_endpoint(&app, &ep);
            state.lock().endpoint = Some(ep);
        }
        return Ok(EndpointSet { changed: false, first: false });
    }
    let lan = state.lock().lan.clone();
    let t = build_transport(&app, &ep, lan.as_ref()).map_err(ChatError::invalid)?;
    persist_endpoint(&app, &ep).map_err(|e| ChatError::new("config", e))?;
    let had_ws = {
        let mut c = state.lock();
        c.transport = Some(Arc::new(t));
        c.endpoint = Some(ep);
        c.ws.is_some()
    };
    if had_ws {
        state.stop_ws();
        start_ws(&app, &state)?;
    }
    Ok(EndpointSet { changed, first })
}

fn persist_endpoint(app: &AppHandle, ep: &Endpoint) -> Result<(), String> {
    let path = endpoint_file(app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    files::write_atomic(&path, &serde_json::to_vec_pretty(ep).map_err(|e| e.to_string())?)
}

/// 이 PC의 같은 망 주소를 정하거나(문자열) 지운다(null). 정한 주소를 돌려준다.
/// 사무실 안 PC가 공유기 사정(헤어핀 NAT)으로 공인 주소에 못 붙을 때 쓴다
#[tauri::command]
pub fn chat_set_lan(app: AppHandle, state: tauri::State<'_, ChatState>, lan: Option<String>) -> Result<Option<String>, ChatError> {
    let ep = state.lock().endpoint.clone();
    let url = match lan.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => None,
        Some(s) => {
            let primary = ep.as_ref().and_then(|e| e.base_urls().into_iter().next())
                .ok_or_else(|| ChatError::new("config", "메신저 서버 주소가 아직 없습니다."))?;
            Some(endpoint::parse_lan(s, &primary).map_err(ChatError::invalid)?)
        }
    };
    let path = lan_file(&app).map_err(|e| ChatError::new("config", e))?;
    match &url {
        Some(u) => {
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir).map_err(|e| ChatError::new("config", e.to_string()))?;
            }
            files::write_atomic(&path, &serde_json::to_vec_pretty(&json!({ "url": u.as_str() })).unwrap_or_default())
                .map_err(|e| ChatError::new("config", e))?;
        }
        None => {
            let _ = std::fs::remove_file(&path);
        }
    }
    let had_ws = {
        let mut c = state.lock();
        c.lan = url.clone();
        if let Some(ep) = &ep {
            c.transport = Some(Arc::new(build_transport(&app, ep, url.as_ref()).map_err(ChatError::invalid)?));
        }
        c.ws.is_some()
    };
    if had_ws {
        state.stop_ws();
        start_ws(&app, &state)?;
    }
    Ok(url.map(|u| u.as_str().trim_end_matches('/').to_string()))
}

#[tauri::command]
pub fn chat_get_lan(state: tauri::State<'_, ChatState>) -> Option<String> {
    state.lock().lan.as_ref().map(|u| u.as_str().trim_end_matches('/').to_string())
}

/// 기억한 연결 정보(없으면 null). 공개 값이다
#[tauri::command]
pub fn chat_get_endpoint(state: tauri::State<'_, ChatState>) -> Option<Endpoint> {
    state.lock().endpoint.clone()
}

/// 등록 전 접속 시험: 이 연결 정보로 GET /v1/meta(주소·인증서 확인). 기억하지 않는다
#[tauri::command]
pub async fn chat_test_endpoint(app: AppHandle, state: tauri::State<'_, ChatState>, endpoint: Value) -> Result<Value, ChatError> {
    let ep = Endpoint::parse(&endpoint).map_err(ChatError::invalid)?;
    let lan = state.lock().lan.clone();
    let t = build_transport(&app, &ep, lan.as_ref()).map_err(ChatError::invalid)?;
    let p = Transport::prepare(routes::find("meta").expect("meta"), None, None, None, None, None)?;
    t.send_json(&p, Duration::from_secs(15)).await
}

#[derive(Serialize)]
pub struct SessionInfo {
    has_session: bool,
    endpoint: bool,
    status: Option<ws::Status>,
}

/// 이 Folio 사용자의 메신저 세션이 저장돼 있는가. 다른 사용자의 것이면 지운다(계정 전환)
#[tauri::command]
pub fn chat_session(state: tauri::State<'_, ChatState>, user_id: String) -> SessionInfo {
    let mut c = state.lock();
    if c.user_id.as_deref() != Some(user_id.as_str()) || c.token.is_none() {
        c.token = None;
        c.user_id = None;
        match token_load() {
            Some((uid, tok)) if uid == user_id => {
                c.user_id = Some(uid);
                c.token = Some(tok);
            }
            Some(_) => token_delete(),
            None => {}
        }
    }
    SessionInfo { has_session: c.token.is_some(), endpoint: c.transport.is_some(), status: c.status.clone() }
}

/// 첫 로그인: Edge Function messenger-ticket이 준 티켓·명부를 POST /v1/auth/ticket에 낸다.
/// 응답의 session_token은 자격 증명 관리자에 넣고 화면에는 빼고 돌려준다
#[tauri::command]
pub async fn chat_login(app: AppHandle, state: tauri::State<'_, ChatState>, user_id: String, ticket: Value, directory: Value) -> Result<Value, ChatError> {
    if !hash::is_uuid(&user_id) {
        return Err(ChatError::invalid("사용자 ID가 틀립니다."));
    }
    let t = state.transport()?;
    let body = json!({"ticket": ticket, "directory": directory, "client": {"kind": "app", "version": app_version(&app), "agent": null}});
    let p = Transport::prepare(routes::find("authTicket").expect("authTicket"), None, None, Some(&body), None, None)?;
    let mut v = t.send_json(&p, Duration::from_secs(30)).await?;
    let token = v
        .as_object_mut()
        .and_then(|o| o.remove("session_token"))
        .and_then(|x| x.as_str().map(str::to_string))
        .filter(|s| s.starts_with("fm_sess_"))
        .ok_or_else(|| ChatError::new("network", "메신저 서버 응답에 세션이 없습니다."))?;
    let got = v.get("user").and_then(|u| u.get("id")).and_then(|x| x.as_str()).unwrap_or("");
    if got != user_id {
        return Err(ChatError::new("auth", "메신저 서버가 다른 사용자로 응답했습니다."));
    }
    token_save(&user_id, &token).map_err(|e| ChatError::new("config", format!("세션을 저장하지 못했습니다: {e}")))?;
    state.stop_ws();
    let mut c = state.lock();
    c.user_id = Some(user_id);
    c.token = Some(token);
    Ok(v)
}

/// 경로 이름으로 요청한다(ROUTES의 키). 로그인·로그아웃·파일은 전용 명령을 쓴다
#[tauri::command]
pub async fn chat_request(
    state: tauri::State<'_, ChatState>,
    route: String,
    params: Option<Value>,
    query: Option<Value>,
    body: Option<Value>,
    request_id: Option<String>,
) -> Result<Value, ChatError> {
    let r = routes::find(&route).ok_or_else(|| ChatError::invalid(format!("모르는 경로입니다: {route}")))?;
    if matches!(r.name, "authTicket" | "authLogout" | "fileUpload" | "fileGet") {
        return Err(ChatError::invalid("이 경로는 전용 명령을 씁니다."));
    }
    let (t, token) = if r.auth == routes::Auth::None { (state.transport()?, None) } else {
        let (t, tok) = state.session()?;
        (t, Some(tok))
    };
    let p = Transport::prepare(r, params.as_ref(), query.as_ref(), body.as_ref(), request_id.as_deref(), token.as_deref())?;
    let res = t.send_json(&p, Duration::from_secs(30)).await;
    if let Err(e) = &res {
        // 세션이 끝났으면 저장한 토큰을 지운다(재확인 필요는 지우지 않는다: 새 티켓으로 reverify하면 이어진다)
        if e.status == Some(401) && matches!(e.reason(), Some("session_missing" | "session_expired" | "session_revoked" | "user_inactive")) {
            forget_session(&state);
        }
    }
    res
}

// ── 알림 창(소프트 모던)의 빠른 답장·읽음 처리 ─────────────
// 창은 카드 ID만 보낸다. 채널·메시지는 Rust가 띄운 카드에서 꺼낸다(창이 아무 채널에나 쓰게 하지 않는다)
fn popup_chat(popup: &crate::popup::PopupState, id: u64) -> Result<crate::popup::ChatRef, ChatError> {
    let card = popup.get(id).ok_or_else(|| ChatError::invalid("알림이 이미 닫혔습니다."))?;
    card.chat.filter(|_| !card.test).ok_or_else(|| ChatError::invalid("이 알림에서는 할 수 없습니다."))
}

/// 빠른 답장: 스레드 답글이면 그 스레드에, 아니면 그 채널(DM)에 보낸다. 메신저 화면과 같은 messageSend 경로다
#[tauri::command]
pub async fn popup_reply(
    state: tauri::State<'_, ChatState>,
    popup: tauri::State<'_, crate::popup::PopupState>,
    id: u64,
    text: String,
) -> Result<(), ChatError> {
    let c = popup_chat(&popup, id)?;
    let text = text.trim();
    if text.is_empty() {
        return Err(ChatError::invalid("보낼 내용이 없습니다."));
    }
    let body = json!({ "body": text, "thread_root_id": c.thread_root_id, "file_ids": [] });
    chat_request(state, "messageSend".into(), Some(json!({ "channel_id": c.channel_id })), None, Some(body), Some(hash::new_request_id())).await?;
    popup.take(id);
    Ok(())
}

/// 읽음 처리: 채널을 끝까지 읽음으로 올린다(스레드 답글이면 그 스레드도). 수는 서버 read.updated 이벤트로 화면과 트레이에 반영된다
#[tauri::command]
pub async fn popup_mark_read(
    state: tauri::State<'_, ChatState>,
    popup: tauri::State<'_, crate::popup::PopupState>,
    id: u64,
) -> Result<(), ChatError> {
    let c = popup_chat(&popup, id)?;
    if let Some(root) = c.thread_root_id {
        let body = json!({ "last_read_reply_id": c.message_id });
        chat_request(state.clone(), "threadRead".into(), Some(json!({ "message_id": root })), None, Some(body), None).await?;
    }
    chat_request(state, "markRead".into(), Some(json!({ "channel_id": c.channel_id })), None, Some(json!({})), None).await?;
    popup.take(id);
    Ok(())
}

fn forget_session(state: &ChatState) {
    state.stop_ws();
    let mut c = state.lock();
    c.token = None;
    c.user_id = None;
    token_delete();
}

/// 로그아웃·계정 전환·권한 회수(설계 5.5): 서버에 알리고, 연결을 닫고, 토큰과 이미지 캐시를 지운다.
/// 서버에 닿지 않아도 로컬 정리는 한다
#[tauri::command]
pub async fn chat_logout(app: AppHandle, state: tauri::State<'_, ChatState>) -> Result<(), ChatError> {
    if let Ok((t, token)) = state.session() {
        if let Ok(p) = Transport::prepare(routes::find("authLogout").expect("authLogout"), None, None, None, None, Some(&token)) {
            let _ = tokio::time::timeout(Duration::from_secs(5), t.send_json(&p, Duration::from_secs(5))).await;
        }
    }
    forget_session(&state);
    {
        let mut c = state.lock();
        c.picked.clear();
        c.status = None;
    }
    *state.gate.lock().unwrap_or_else(|p| p.into_inner()) = notify::Gate::default();
    if let Ok(dir) = image_cache_dir(&app) {
        let _ = std::fs::remove_dir_all(dir);
    }
    Ok(())
}

fn start_ws(app: &AppHandle, state: &ChatState) -> Result<(), ChatError> {
    let (t, token) = state.session()?;
    let sink = Arc::new(TauriSink { app: app.clone(), gate: state.gate.clone(), pending: Arc::new(Mutex::new(Vec::new())) });
    let h = ws::spawn(ws::Config::new(t, token, app_version(app)), sink);
    state.lock().ws = Some(h);
    Ok(())
}

/// WebSocket을 (다시) 연다. 커서 없이 시작하므로 서버가 resumed:false를 주고, 여기서 /v1/sync를 불러
/// "sync" 프레임으로 넘긴다. 화면은 이 명령 전에 chat://frame을 듣고 있어야 한다
#[tauri::command]
pub fn chat_connect(app: AppHandle, state: tauri::State<'_, ChatState>) -> Result<(), ChatError> {
    state.stop_ws();
    start_ws(&app, &state)
}

#[tauri::command]
pub fn chat_disconnect(state: tauri::State<'_, ChatState>) {
    state.stop_ws();
}

/// 네트워크 복구·창 활성화: 기다리는 중이면 바로 다시 붙는다
#[tauri::command]
pub fn chat_poke(state: tauri::State<'_, ChatState>) {
    if let Some(h) = state.lock().ws.as_ref() {
        h.send(ws::Cmd::Poke);
    }
}

#[tauri::command]
pub fn chat_typing(state: tauri::State<'_, ChatState>, channel_id: u64, thread_root_id: Option<u64>) {
    if let Some(h) = state.lock().ws.as_ref() {
        h.send(ws::Cmd::Typing { channel_id, thread_root_id });
    }
}

#[tauri::command]
pub fn chat_activity(state: tauri::State<'_, ChatState>) {
    if let Some(h) = state.lock().ws.as_ref() {
        h.send(ws::Cmd::Activity);
    }
}

/// 지금 보고 있는 채널(그 채널이면서 창이 앞에 있으면 토스트를 띄우지 않는다)
#[tauri::command]
pub fn chat_focus(state: tauri::State<'_, ChatState>, channel_id: Option<u64>) {
    state.gate.lock().unwrap_or_else(|p| p.into_inner()).focus_channel = channel_id;
    if let Some(h) = state.lock().ws.as_ref() {
        h.send(ws::Cmd::Focus { channel_id });
    }
}

/// 이 PC에서 메신저 토스트를 띄울지(설정 화면의 Windows 알림 켜기·끄기)
#[tauri::command]
pub fn chat_set_toasts(state: tauri::State<'_, ChatState>, enabled: bool) {
    state.gate.lock().unwrap_or_else(|p| p.into_inner()).disabled = !enabled;
}

#[derive(Serialize)]
pub struct PickedFile {
    token: String,
    name: String,
    size: u64,
    content_type: &'static str,
}

/// 파일 고르기 창. 경로 대신 이 창에서 고른 파일만 가리키는 1회용 표를 돌려준다
/// (화면에 스크립트가 주입돼도 아무 경로의 파일을 올리지 못한다)
#[tauri::command]
pub async fn chat_pick_files(state: tauri::State<'_, ChatState>) -> Result<Vec<PickedFile>, ChatError> {
    #[cfg(windows)]
    let picked = rfd::AsyncFileDialog::new().set_title("메신저에 올릴 파일").pick_files().await;
    #[cfg(not(windows))]
    let picked: Option<Vec<std::path::PathBuf>> = None;
    let mut out = Vec::new();
    let mut c = state.lock();
    c.picked.retain(|_, p| p.at.elapsed() < PICK_TTL);
    for f in picked.unwrap_or_default() {
        #[cfg(windows)]
        let path = f.path().to_path_buf();
        #[cfg(not(windows))]
        let path = f;
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        if !meta.is_file() {
            continue;
        }
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let token = hash::new_request_id();
        out.push(PickedFile { token: token.clone(), content_type: files::guess_type(&name), name, size: meta.len() });
        c.picked.insert(token, Picked { path, at: Instant::now() });
    }
    Ok(out)
}

/// 고른 파일 올리기. 같은 요청 ID로 다시 부르면 서버가 같은 파일을 돌려준다
#[tauri::command]
pub async fn chat_upload_picked(state: tauri::State<'_, ChatState>, token: String, request_id: Option<String>) -> Result<Value, ChatError> {
    let path = {
        let c = state.lock();
        c.picked.get(&token).filter(|p| p.at.elapsed() < PICK_TTL).map(|p| p.path.clone())
    }
    .ok_or_else(|| ChatError::invalid("고른 파일을 찾지 못했습니다. 다시 골라 주세요."))?;
    let meta = tokio::fs::metadata(&path).await.map_err(|e| ChatError::invalid(e.to_string()))?;
    if meta.len() as usize > files::FILE_BYTES_MAX {
        return Err(ChatError::invalid("25MB를 넘는 파일은 올릴 수 없습니다. 큰 원본은 NAS·드라이브 링크를 붙이세요."));
    }
    let data = tokio::fs::read(&path).await.map_err(|e| ChatError::invalid(format!("파일을 읽지 못했습니다: {e}")))?;
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let (t, tok) = state.session()?;
    let p = files::prepare_upload(&name, files::guess_type(&name), data, request_id.as_deref(), &tok)?;
    let r = files::upload(&t, &p).await?;
    state.lock().picked.remove(&token);
    Ok(r)
}

/// 붙여넣기·끌어 놓기·줄인 이미지: 이진 IPC 본문 + 헤더 x-chat-name(encodeURIComponent), x-chat-type, x-chat-request-id
#[tauri::command]
pub async fn chat_upload_bytes(state: tauri::State<'_, ChatState>, request: tauri::ipc::Request<'_>) -> Result<Value, ChatError> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err(ChatError::invalid("파일 바이트가 없습니다."));
    };
    let h = request.headers();
    let get = |k: &str| h.get(k).and_then(|v| v.to_str().ok()).map(str::to_string);
    let name = get("x-chat-name").map(|n| percent_decode(&n)).ok_or_else(|| ChatError::invalid("파일 이름이 없습니다."))?;
    let ctype = get("x-chat-type").unwrap_or_default();
    let rid = get("x-chat-request-id");
    let (t, tok) = state.session()?;
    let p = files::prepare_upload(&name, &ctype, data.clone(), rid.as_deref(), &tok)?;
    files::upload(&t, &p).await
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(x) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(x);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// 내려받기: 다운로드 폴더에 바로 쓴다. 쓴 경로를 돌려준다
#[tauri::command]
pub async fn chat_download(app: AppHandle, state: tauri::State<'_, ChatState>, file_id: String, name: String) -> Result<String, ChatError> {
    let (t, tok) = state.session()?;
    let data = files::fetch(&t, &file_id, &tok).await?;
    let dir = app.path().download_dir().map_err(|e| ChatError::new("config", e.to_string()))?;
    std::fs::create_dir_all(&dir).map_err(|e| ChatError::new("config", e.to_string()))?;
    let path = files::unique_path(&dir, &files::safe_local_name(&name));
    files::write_atomic(&path, &data).map_err(|e| ChatError::new("config", e))?;
    Ok(path.to_string_lossy().to_string())
}

/// 화면에 보일 첨부(이미지·영상·소리)의 바이트(이진 응답). 파일 ID로 캐시한다(내용 불변). sha256이 맞지 않으면 버린다
#[tauri::command]
pub async fn chat_image(app: AppHandle, state: tauri::State<'_, ChatState>, file_id: String, sha256: String) -> Result<tauri::ipc::Response, ChatError> {
    if !hash::is_uuid(&file_id) || sha256.len() != 64 {
        return Err(ChatError::invalid("파일 ID가 틀립니다."));
    }
    let id = file_id.to_lowercase();
    let dir = image_cache_dir(&app).map_err(|e| ChatError::new("config", e))?;
    let path = dir.join(&id);
    if let Ok(b) = tokio::fs::read(&path).await {
        if hash::sha256_hex(&b) == sha256 {
            return Ok(tauri::ipc::Response::new(b));
        }
    }
    let (t, tok) = state.session()?;
    let data = files::fetch(&t, &id, &tok).await?;
    if hash::sha256_hex(&data) != sha256.to_lowercase() {
        return Err(ChatError::new("network", "받은 파일이 손상됐습니다."));
    }
    let _ = std::fs::create_dir_all(&dir);
    if files::write_atomic(&path, &data).is_ok() {
        tauri::async_runtime::spawn_blocking(move || files::prune_cache(&dir, files::CACHE_BYTES_MAX, &path));
    }
    Ok(tauri::ipc::Response::new(data))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_percent() {
        assert_eq!(percent_decode("%ED%99%94%EB%A9%B4%201.png"), "화면 1.png");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("a%2"), "a%2");
    }
}

/// 로컬 중계 주소(selfhost-voice-design 3장). 음성(LiveKit) 신호와, 서버 모드 빌드의 Supabase 호출(Folio 서버 설계 4.6)이 쓴다.
/// 처음 부를 때 띄우고 앱이 끝날 때까지 둔다. 로그인과 상관없이 연결 정보만 있으면 된다.
/// 보낼 곳은 지금 등록된 메신저 연결 정보(고정 CA·같은 망 주소)다
fn relay_prefixes() -> Vec<&'static str> {
    let mut p = vec!["/rtc"];
    p.extend_from_slice(relay::FOLIO_PREFIXES);
    p
}

#[tauri::command]
pub async fn chat_relay(app: AppHandle, state: tauri::State<'_, ChatState>) -> Result<relay::RelayInfo, ChatError> {
    let mut slot = state.relay.lock().await;
    if let Some(info) = slot.as_ref() {
        return Ok(info.clone());
    }
    let handle = app.clone();
    let upstream: relay::Upstream = Arc::new(move || handle.state::<ChatState>().transport().ok());
    let info = relay::start(relay::RelayConfig { secret: relay::new_secret(), prefixes: relay_prefixes(), upstream })
        .await
        .map_err(|e| ChatError::new("network", format!("로컬 중계를 열지 못했습니다: {e}")))?;
    *slot = Some(info.clone());
    Ok(info)
}
