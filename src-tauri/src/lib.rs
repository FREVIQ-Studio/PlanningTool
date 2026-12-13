//! Folio(옛 이름 기획툴·PlanningTool) 데스크톱 셸.
//! - 세션은 Windows 자격 증명 관리자(keyring)에 저장한다 (값이 길면 나눠 저장).
//! - 첨부 캐시는 사용자별 폴더에 첨부 id로 저장한다 (첨부는 불변).
//! - 딥링크 planningtool://open/<코드>, 단일 인스턴스, https 링크만 외부 브라우저로 연다.
//! - v0.3.1: 창을 닫으면 트레이로 숨기고(트레이 메뉴: 열기·종료), 새 알림은 Windows 토스트로 띄운다.
//!   토스트를 누르면 창을 앞으로 가져와 해당 화면으로 이동한다. Windows 시작 시 자동 실행은 설정에서 고른다.
//! - v0.6.3: Windows 토스트 대신 Folio 알림 창(popup.rs)을 띄운다. 방해 금지 모드에서도 보이고 소리를 고를 수 있다.
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

// 메신저 전송 계층(설계 4.6, 9.3). 여기에는 등록만 둔다
mod chat;
mod studio;
mod studio_search;
mod knowledge;
mod story;
// 알림 창과 소리 (0.6.3)
mod popup;
mod sound;
// DM 통화 수신 창·항상 위 통화 막대 (0.7.1)
mod callwin;
// 화면 공유 팝업창: window.open을 Tauri 창으로 연다
mod screenwin;

// 검증용 별도 설치본만 빌드 시 다른 이름을 준다(설치본끼리 로그인 세션을 섞지 않음). 기본은 PlanningTool.
// 0.5.2에 앱 이름을 Folio로 바꿨지만 로그인 세션이 이어지도록 저장 이름은 바꾸지 않는다.
pub(crate) const SERVICE: &str = match option_env!("PLANNINGTOOL_KEYRING_SERVICE") {
    Some(s) => s,
    None => "PlanningTool",
};
// Windows 자격 증명 하나의 최대 크기(2560바이트)보다 작게 나눈다
const CHUNK: usize = 1200;

fn entry(key: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, key).map_err(|e| e.to_string())
}

fn check_key(key: &str) -> Result<(), String> {
    if key.is_empty() || key.len() > 100 || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.') {
        return Err("잘못된 저장 키".into());
    }
    Ok(())
}

fn read_one(key: &str) -> Result<Option<String>, String> {
    match entry(key)?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn delete_one(key: &str) -> Result<(), String> {
    match entry(key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn secure_get(key: String) -> Result<Option<String>, String> {
    check_key(&key)?;
    let Some(head) = read_one(&key)? else { return Ok(None) };
    // 머리 항목: "chunks:<n>" 이면 나눠 저장한 값
    if let Some(n) = head.strip_prefix("chunks:") {
        let n: usize = n.parse().map_err(|_| "손상된 저장 값".to_string())?;
        let mut out = String::new();
        for i in 0..n {
            match read_one(&format!("{key}.{i}"))? {
                Some(part) => out.push_str(&part),
                None => return Ok(None),
            }
        }
        return Ok(Some(out));
    }
    Ok(Some(head))
}

#[tauri::command]
fn secure_set(key: String, value: String) -> Result<(), String> {
    check_key(&key)?;
    secure_delete(key.clone())?;
    if value.len() <= CHUNK {
        return entry(&key)?.set_password(&value).map_err(|e| e.to_string());
    }
    let chars: Vec<char> = value.chars().collect();
    let parts: Vec<String> = chars.chunks(CHUNK).map(|c| c.iter().collect()).collect();
    for (i, p) in parts.iter().enumerate() {
        entry(&format!("{key}.{i}"))?.set_password(p).map_err(|e| e.to_string())?;
    }
    entry(&key)?.set_password(&format!("chunks:{}", parts.len())).map_err(|e| e.to_string())
}

#[tauri::command]
fn secure_delete(key: String) -> Result<(), String> {
    check_key(&key)?;
    if let Some(head) = read_one(&key)? {
        if let Some(n) = head.strip_prefix("chunks:").and_then(|n| n.parse::<usize>().ok()) {
            for i in 0..n {
                delete_one(&format!("{key}.{i}"))?;
            }
        }
    }
    delete_one(&key)
}

fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.chars().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        })
}

fn cache_dir(app: &AppHandle, user_id: &str) -> Result<PathBuf, String> {
    if !is_uuid(user_id) {
        return Err("잘못된 사용자 id".into());
    }
    let base = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    Ok(base.join("attachments").join(user_id.to_ascii_lowercase()))
}

#[tauri::command]
fn cache_get(app: AppHandle, user_id: String, att_id: String) -> Result<Option<Vec<u8>>, String> {
    if !is_uuid(&att_id) {
        return Err("잘못된 첨부 id".into());
    }
    let p = cache_dir(&app, &user_id)?.join(att_id.to_ascii_lowercase());
    match fs::read(p) {
        Ok(b) => Ok(Some(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn cache_put(app: AppHandle, user_id: String, att_id: String, data: Vec<u8>) -> Result<(), String> {
    if !is_uuid(&att_id) {
        return Err("잘못된 첨부 id".into());
    }
    if data.len() > 10 * 1024 * 1024 {
        return Err("첨부가 너무 큽니다".into());
    }
    let dir = cache_dir(&app, &user_id)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("{}.tmp", att_id.to_ascii_lowercase()));
    fs::write(&tmp, data).map_err(|e| e.to_string())?;
    fs::rename(&tmp, dir.join(att_id.to_ascii_lowercase())).map_err(|e| e.to_string())
}

#[tauri::command]
fn cache_clear(app: AppHandle, user_id: String) -> Result<(), String> {
    let dir = cache_dir(&app, &user_id)?;
    match fs::remove_dir_all(dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

// ── 오프라인 읽기 캐시 (DESIGN 21.5) ─────────────────────────────
// 앱이 WebCrypto로 암호화한 덩어리만 받는다. 이름은 해시(16진 24자) 또는 "index"만 허용한다.
const OFFLINE_FILE_LIMIT: usize = 20 * 1024 * 1024;

fn offline_name_ok(name: &str) -> bool {
    name == "index" || (name.len() == 24 && name.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()))
}

fn offline_dir(app: &AppHandle, user_id: &str) -> Result<PathBuf, String> {
    if !is_uuid(user_id) {
        return Err("잘못된 사용자 id".into());
    }
    let base = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    Ok(base.join("offline").join(user_id.to_ascii_lowercase()))
}

#[tauri::command]
fn offline_get(app: AppHandle, user_id: String, name: String) -> Result<Option<Vec<u8>>, String> {
    if !offline_name_ok(&name) {
        return Err("잘못된 이름".into());
    }
    match fs::read(offline_dir(&app, &user_id)?.join(name)) {
        Ok(b) => Ok(Some(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn offline_put(app: AppHandle, user_id: String, name: String, data: Vec<u8>) -> Result<(), String> {
    if !offline_name_ok(&name) {
        return Err("잘못된 이름".into());
    }
    if data.len() > OFFLINE_FILE_LIMIT {
        return Err("너무 큽니다".into());
    }
    let dir = offline_dir(&app, &user_id)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("{name}.tmp"));
    fs::write(&tmp, data).map_err(|e| e.to_string())?;
    fs::rename(&tmp, dir.join(&name)).map_err(|e| e.to_string())
}

#[tauri::command]
fn offline_remove(app: AppHandle, user_id: String, name: String) -> Result<(), String> {
    if !offline_name_ok(&name) {
        return Err("잘못된 이름".into());
    }
    match fs::remove_file(offline_dir(&app, &user_id)?.join(name)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn offline_clear(app: AppHandle, user_id: String) -> Result<(), String> {
    match fs::remove_dir_all(offline_dir(&app, &user_id)?) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

// ── 내보내기 (DESIGN 21.5 빌드 기준 내보내기) ─────────────────────
// 다운로드 폴더에 저장하고 탐색기에서 보여 준다. 파일 이름은 안전한 글자로 바꾸고 확장자는 md/html/csv만.
fn safe_export_name(name: &str) -> Option<String> {
    let (stem, ext) = name.rsplit_once('.')?;
    if !matches!(ext, "md" | "html" | "csv" | "json" | "ics") {
        return None;
    }
    let stem: String = stem
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' || c == ' ' { c } else { '_' })
        .take(80)
        .collect();
    let stem = stem.trim_matches(|c: char| c == '.' || c == ' ').to_string();
    if stem.is_empty() {
        return None;
    }
    Some(format!("{stem}.{ext}"))
}

#[tauri::command]
fn save_export(app: AppHandle, name: String, content: String) -> Result<String, String> {
    let name = safe_export_name(&name).ok_or("잘못된 파일 이름")?;
    if content.len() > 50 * 1024 * 1024 {
        return Err("내보낼 내용이 너무 큽니다".into());
    }
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    let mut path = dir.join(&name);
    // 같은 이름이 있으면 (2), (3)… 을 붙인다
    let mut n = 2;
    while path.exists() && n < 1000 {
        let (stem, ext) = name.rsplit_once('.').unwrap();
        path = dir.join(format!("{stem} ({n}).{ext}"));
        n += 1;
    }
    fs::write(&path, content).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

// ── HTML 첨부 미리보기 (v0.5.0) ────────────────────────────────
// 미리보기는 별도 출처(ptpreview://, Windows는 http://ptpreview.localhost)에서 자체 CSP로 낸다.
// 앱 CSP를 물려받지 않고, 네트워크(connect·img 원격·form)는 막는다. 스크립트는 사용자가 켰을 때만 'unsafe-inline'.
// 앱 쪽 iframe은 sandbox에 allow-same-origin을 주지 않으므로 앱 세션·토큰·Tauri API에 닿지 않는다.
const PREVIEW_LIMIT: usize = 10 * 1024 * 1024;
const PREVIEW_MAX: usize = 8;

struct PreviewEntry {
    html: Vec<u8>,
    scripts: bool,
    at: std::time::Instant,
}

#[derive(Default)]
struct PreviewStore(std::sync::Mutex<std::collections::HashMap<String, PreviewEntry>>);

fn preview_csp(scripts: bool) -> String {
    format!(
        "default-src 'none'; script-src {}; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; \
         connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; \
         frame-ancestors http://tauri.localhost https://tauri.localhost tauri://localhost http://localhost:1420 http://127.0.0.1:1420",
        if scripts { "'unsafe-inline'" } else { "'none'" }
    )
}

fn preview_response(store: &PreviewStore, path: &str) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{header, Response, StatusCode};
    let token = path.trim_start_matches('/').trim_end_matches('/').to_ascii_lowercase();
    let guard = store.0.lock().ok();
    let entry = guard.as_ref().and_then(|m| if is_uuid(&token) { m.get(&token) } else { None });
    let base = Response::builder()
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer");
    match entry {
        Some(e) => base
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header("Content-Security-Policy", preview_csp(e.scripts))
            .body(e.html.clone())
            .unwrap_or_default(),
        None => base.status(StatusCode::NOT_FOUND).header(header::CONTENT_TYPE, "text/plain").body(b"not found".to_vec()).unwrap_or_default(),
    }
}

#[tauri::command]
fn preview_put(state: tauri::State<'_, PreviewStore>, token: String, html: String, scripts: bool) -> Result<(), String> {
    if !is_uuid(&token) {
        return Err("잘못된 미리보기 id".into());
    }
    if html.len() > PREVIEW_LIMIT {
        return Err("HTML이 너무 큽니다".into());
    }
    let mut m = state.0.lock().map_err(|_| "미리보기 상태를 읽지 못했습니다".to_string())?;
    while m.len() >= PREVIEW_MAX {
        let Some(oldest) = m.iter().min_by_key(|(_, e)| e.at).map(|(k, _)| k.clone()) else { break };
        m.remove(&oldest);
    }
    m.insert(token.to_ascii_lowercase(), PreviewEntry { html: html.into_bytes(), scripts, at: std::time::Instant::now() });
    Ok(())
}

#[tauri::command]
fn preview_drop(state: tauri::State<'_, PreviewStore>, token: String) -> Result<(), String> {
    if let Ok(mut m) = state.0.lock() {
        m.remove(&token.to_ascii_lowercase());
    }
    Ok(())
}

/// 외부 브라우저로 열기: 캐시 폴더에 <첨부 id>.html로 쓰고 기본 브라우저로 연다(사용자가 누른 경우만).
#[tauri::command]
fn open_html_external(app: AppHandle, att_id: String, html: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    if !is_uuid(&att_id) {
        return Err("잘못된 첨부 id".into());
    }
    if html.len() > PREVIEW_LIMIT {
        return Err("HTML이 너무 큽니다".into());
    }
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("html-open");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{}.html", att_id.to_ascii_lowercase()));
    fs::write(&path, html).map_err(|e| e.to_string())?;
    app.opener().open_path(path.to_string_lossy().into_owned(), None::<&str>).map_err(|e| e.to_string())
}

// ── CLI 앱 연동 로그인 (v0.5.0, DESIGN-ai-cli 6.2) ─────────────────────
// 사용자가 승인 창에서 허용하면 앱이 받은 1회용 token_hash를 127.0.0.1:<port>의 CLI 수신기로만 보낸다.
fn cli_login_args_ok(port: u16, state: &str, code: &str, token_hash: &str) -> bool {
    let b64 = |s: &str, min: usize, max: usize| s.len() >= min && s.len() <= max && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    let code_ok = code.len() == 9
        && code.chars().enumerate().all(|(i, c)| match i { 0..=3 => c.is_ascii_uppercase(), 4 => c == '-', _ => c.is_ascii_digit() });
    port >= 1024 && b64(state, 32, 128) && code_ok && b64(token_hash, 16, 200)
}

#[tauri::command]
fn cli_login_deliver(port: u16, state: String, code: String, token_hash: String) -> Result<u16, String> {
    use std::io::{Read, Write};
    use std::net::{Ipv4Addr, SocketAddr, TcpStream};
    use std::time::Duration;
    if !cli_login_args_ok(port, &state, &code, &token_hash) {
        return Err("CLI 로그인 요청 형식이 올바르지 않습니다".into());
    }
    let body = serde_json::json!({ "state": state, "code": code, "token_hash": token_hash }).to_string();
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_secs(3)).map_err(|_| "CLI가 기다리고 있지 않습니다. 터미널에서 pt auth login을 다시 실행하세요".to_string())?;
    let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = s.set_write_timeout(Some(Duration::from_secs(5)));
    let req = format!(
        "POST /cli-login HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    s.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    let mut buf = [0u8; 64];
    let n = s.read(&mut buf).map_err(|e| e.to_string())?;
    let head = String::from_utf8_lossy(&buf[..n]);
    head.split_whitespace().nth(1).and_then(|c| c.parse::<u16>().ok()).ok_or_else(|| "CLI 응답을 읽지 못했습니다".to_string())
}

// ── 창·트레이·Windows 알림 (v0.3.1) ──────────────────────────────
const AUTOSTART_ARG: &str = "--autostart";
pub(crate) const OPEN_EVENT: &str = "desktop-notification-open";
static TRAY_HINT_SHOWN: AtomicBool = AtomicBool::new(false);

pub(crate) fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = AsRef::<tauri::Webview>::as_ref(&w).show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// 본 창을 트레이로 숨긴다. WebView도 숨겨 화면이 "안 보임"(document.hidden)을 알게 한다.
/// 창만 숨기면 WebView2는 계속 보이는 것으로 여겨, 트레이에 있는 동안 열린 채널을 읽음 처리했다(0.6.2까지)
fn hide_main(w: &tauri::WebviewWindow) {
    // 화면 공유를 전체화면으로 보던 중이면 먼저 끝낸다. 숨긴 뒤에 끝내면 창이 다시 나타난다
    let _ = w.set_fullscreen(false);
    let _ = w.hide();
    let _ = AsRef::<tauri::Webview>::as_ref(w).hide();
}

/// 토스트 글자: 제어 문자를 빼고 길이를 줄인다
pub(crate) fn clean_text(s: &str, max: usize) -> String {
    let t: String = s.chars().filter(|c| !c.is_control()).take(max).collect();
    t.trim().to_string()
}

/// 앱 안 경로만 허용한다(예: /docs/12?tab=draft, /issues/3, /notifications)
pub(crate) fn app_path_ok(p: &str) -> bool {
    p.len() <= 300
        && p.starts_with('/')
        && !p.starts_with("//")
        && p.chars().all(|c| c.is_ascii_alphanumeric() || "/-_?=&#.%".contains(c))
}

#[cfg(windows)]
fn toast_app_id(app: &AppHandle) -> String {
    // 설치본은 NSIS가 시작 메뉴 바로 가기에 identifier를 AppUserModelID로 붙인다(진단 화면용)
    if cfg!(debug_assertions) {
        "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe".to_string()
    } else {
        app.config().identifier.clone()
    }
}

/// 알림 하나를 Folio 알림 창으로 띄운다(0.6.3부터 Windows 토스트를 쓰지 않는다).
/// 경로가 없으면 안내(소리 없음), 있으면 Folio 알림(보통 소리)
pub(crate) fn show_toast(app: &AppHandle, title: &str, body: &str, path: Option<String>, mention: bool) -> Result<(), String> {
    let kind = if path.is_some() { "folio" } else { "info" };
    popup::show(app, popup::Notice { kind: kind.into(), title: title.into(), body: body.into(), path, mention, ..Default::default() });
    Ok(())
}

#[tauri::command]
fn desktop_notify(app: AppHandle, title: String, body: String, path: String, mention: Option<bool>) -> Result<(), String> {
    // 빈 경로는 창만 앞으로 가져온다(업데이트 알림 등)
    if !path.is_empty() && !app_path_ok(&path) {
        return Err("잘못된 이동 경로".into());
    }
    let title = clean_text(&title, 100);
    if title.is_empty() {
        return Err("제목이 비었습니다".into());
    }
    show_toast(&app, &title, &clean_text(&body, 200), if path.is_empty() { None } else { Some(path) }, mention.unwrap_or(false))
}

/// 이 PC의 Windows 알림 상태(설정 화면 진단용, v0.3.4).
/// setting: enabled | disabled_app | disabled_user | disabled_policy | disabled_manifest | not_registered | unknown
/// mode: unrestricted | priority_only | alarms_only | unknown (방해 금지·집중 모드면 priority_only/alarms_only)
#[derive(serde::Serialize)]
struct NotificationStatus {
    setting: String,
    mode: String,
    app_id: String,
    supported: bool,
}

#[cfg(windows)]
fn notification_status_impl(app: &AppHandle) -> NotificationStatus {
    use windows::core::HSTRING;
    use windows::UI::Notifications::{NotificationSetting, ToastNotificationManager, ToastNotificationMode};
    let app_id = toast_app_id(app);
    let setting = match ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id.as_str())).and_then(|n| n.Setting()) {
        Ok(s) if s == NotificationSetting::Enabled => "enabled",
        Ok(s) if s == NotificationSetting::DisabledForApplication => "disabled_app",
        Ok(s) if s == NotificationSetting::DisabledForUser => "disabled_user",
        Ok(s) if s == NotificationSetting::DisabledByGroupPolicy => "disabled_policy",
        Ok(s) if s == NotificationSetting::DisabledByManifest => "disabled_manifest",
        Ok(_) => "unknown",
        // 0x80070490(요소 없음): 시작 메뉴 바로 가기에 앱 ID가 등록되지 않음
        Err(e) if e.code().0 as u32 == 0x8007_0490 => "not_registered",
        Err(_) => "unknown",
    };
    let mode = match ToastNotificationManager::GetDefault().and_then(|m| m.NotificationMode()) {
        Ok(m) if m == ToastNotificationMode::Unrestricted => "unrestricted",
        Ok(m) if m == ToastNotificationMode::PriorityOnly => "priority_only",
        Ok(m) if m == ToastNotificationMode::AlarmsOnly => "alarms_only",
        _ => "unknown",
    };
    NotificationStatus { setting: setting.into(), mode: mode.into(), app_id, supported: true }
}

#[cfg(not(windows))]
fn notification_status_impl(_app: &AppHandle) -> NotificationStatus {
    NotificationStatus { setting: "unknown".into(), mode: "unknown".into(), app_id: String::new(), supported: false }
}

#[tauri::command]
fn notification_status(app: AppHandle) -> NotificationStatus {
    notification_status_impl(&app)
}

/// Windows 설정 → 알림 화면을 연다
#[tauri::command]
fn open_notification_settings() -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg("ms-settings:notifications")
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        Err("Windows에서만 지원합니다".into())
    }
}

/// 안 읽은 알림 수: 트레이 툴팁과 작업 표시줄 겹침 아이콘(빨간 점)에 보인다
fn badge_tooltip(count: u32) -> String {
    match count {
        0 => "Folio".to_string(),
        n if n > 99 => "Folio · 읽지 않은 알림 99개 이상".to_string(),
        n => format!("Folio · 읽지 않은 알림 {n}개"),
    }
}

/// 트레이 아이콘 오른쪽 아래에 빨간 점을 얹는다(창이 트레이로 숨어 있으면 작업 표시줄 겹침 아이콘이 보이지 않는다)
fn tray_icon_with_dot(base: &tauri::image::Image<'_>) -> tauri::image::Image<'static> {
    let (w, h) = (base.width(), base.height());
    let mut rgba = base.rgba().to_vec();
    let r = (w.min(h) as f32 * 0.25).max(3.0);
    let (cx, cy) = (w as f32 - r - 0.5, h as f32 - r - 0.5);
    for y in 0..h {
        for x in 0..w {
            let d = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
            let px = if d <= r - 1.0 { [220u8, 38, 38, 255] } else if d <= r + 0.5 { [255, 255, 255, 255] } else { continue };
            let i = ((y * w + x) * 4) as usize;
            rgba[i..i + 4].copy_from_slice(&px);
        }
    }
    tauri::image::Image::new_owned(rgba, w, h)
}

static TRAY_DOT: AtomicBool = AtomicBool::new(false);

/// 트레이 아이콘의 빨간 점. 바뀔 때만 아이콘을 다시 그린다
pub(crate) fn set_tray_dot(app: &AppHandle, on: bool) {
    if TRAY_DOT.swap(on, Ordering::SeqCst) == on {
        return;
    }
    let (Some(tray), Some(icon)) = (app.tray_by_id("main"), app.default_window_icon()) else { return };
    let _ = tray.set_icon(Some(if on { tray_icon_with_dot(icon) } else { icon.clone().to_owned() }));
}

fn badge_dot() -> tauri::image::Image<'static> {
    const N: u32 = 16;
    let mut rgba = Vec::with_capacity((N * N * 4) as usize);
    for y in 0..N {
        for x in 0..N {
            let (dx, dy) = (x as f32 - 7.5, y as f32 - 7.5);
            let d = (dx * dx + dy * dy).sqrt();
            let alpha = if d <= 6.5 { 255 } else if d <= 7.5 { ((7.5 - d) * 255.0) as u8 } else { 0 };
            let (r, g, b) = if d <= 5.5 { (220, 38, 38) } else { (255, 255, 255) };
            rgba.extend_from_slice(&[r, g, b, alpha]);
        }
    }
    tauri::image::Image::new_owned(rgba, N, N)
}

#[tauri::command]
fn set_unread_badge(app: AppHandle, count: u32) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(badge_tooltip(count)));
    }
    set_tray_dot(&app, count > 0);
    #[cfg(windows)]
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_overlay_icon(if count > 0 { Some(badge_dot()) } else { None });
    }
    Ok(())
}

#[tauri::command]
fn autostart_get(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn autostart_set(app: AppHandle, enabled: bool) -> Result<(), String> {
    let l = app.autolaunch();
    if enabled { l.enable() } else { l.disable() }.map_err(|e| e.to_string())
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "열기", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "종료", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Folio")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// 업데이트 서명 공개 키가 설정됐을 때만 updater 플러그인을 켠다.
/// 키가 비어 있으면(오너가 아직 키를 만들지 않은 빌드) 업데이트 확인을 건너뛴다.
fn updater_configured(config: Option<&serde_json::Value>) -> bool {
    config
        .and_then(|c| c.get("pubkey"))
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
}

struct UpdaterEnabled(bool);

/// 빠른 버그 신고 전역 단축키 (v0.4.0). 다른 앱을 쓰는 중에도 눌리므로 Ctrl 또는 Alt를 반드시 함께 쓴다.
struct QuickBugShortcut(std::sync::Mutex<Option<Shortcut>>);

fn parse_quick_bug(combo: &str) -> Result<Shortcut, String> {
    let t = combo.trim();
    if t.is_empty() || t.len() > 40 {
        return Err("잘못된 단축키".into());
    }
    let upper = t.to_uppercase();
    let parts: Vec<&str> = upper.split('+').map(str::trim).collect();
    if parts.len() < 2 || !parts.iter().any(|p| matches!(*p, "CTRL" | "CONTROL" | "ALT")) {
        return Err("전역 단축키는 Ctrl 또는 Alt와 함께 눌러야 합니다".into());
    }
    t.parse::<Shortcut>().map_err(|_| "이 키는 전역 단축키로 쓸 수 없습니다".to_string())
}

#[tauri::command]
fn set_quick_bug_shortcut(app: AppHandle, state: tauri::State<'_, QuickBugShortcut>, combo: Option<String>) -> Result<(), String> {
    let next = match combo.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
        Some(c) => Some(parse_quick_bug(c)?),
        None => None,
    };
    let mut cur = state.0.lock().map_err(|_| "단축키 상태를 읽지 못했습니다".to_string())?;
    if *cur == next {
        return Ok(());
    }
    let gs = app.global_shortcut();
    if let Some(old) = cur.take() {
        let _ = gs.unregister(old);
    }
    if let Some(s) = next {
        gs.register(s).map_err(|_| "다른 프로그램이 이미 쓰는 단축키입니다. 다른 키를 고르세요".to_string())?;
        *cur = Some(s);
    }
    Ok(())
}

/// 음성 푸시투톡 전역 단축키 (0.7.x). 누르는 동안 말한다. 글자를 망치지 않게 혼자 쓰는 키는 F1~F24 같은 키만 받는다.
struct PttShortcut(std::sync::Mutex<Option<Shortcut>>);

fn parse_ptt(combo: &str) -> Result<Shortcut, String> {
    let t = combo.trim();
    if t.is_empty() || t.len() > 40 {
        return Err("잘못된 키".into());
    }
    let parts: Vec<&str> = t.split('+').map(str::trim).collect();
    let key = parts.last().copied().unwrap_or("");
    let mods: Vec<String> = parts[..parts.len() - 1].iter().map(|m| m.to_uppercase()).collect();
    if mods.iter().any(|m| !matches!(m.as_str(), "CTRL" | "CONTROL" | "ALT" | "SHIFT" | "SUPER")) {
        return Err("잘못된 키".into());
    }
    let solo = mods.is_empty() || (mods.len() == 1 && mods[0] == "SHIFT");
    if solo && !ptt_solo_ok(key) {
        return Err("글자·숫자·스페이스 키는 Ctrl이나 Alt와 함께 정하세요".into());
    }
    t.parse::<Shortcut>().map_err(|_| "이 키는 전역 단축키로 쓸 수 없습니다".to_string())
}

fn ptt_solo_ok(key: &str) -> bool {
    if let Some(n) = key.strip_prefix('F').and_then(|n| n.parse::<u8>().ok()) {
        return (1..=24).contains(&n);
    }
    matches!(key, "Backquote" | "CapsLock" | "ScrollLock" | "Pause" | "Insert" | "Home" | "End" | "PageUp" | "PageDown")
        || key.starts_with("Numpad") || key.starts_with("Media") || key.starts_with("AudioVolume")
}

#[tauri::command]
fn set_ptt_shortcut(app: AppHandle, state: tauri::State<'_, PttShortcut>, combo: Option<String>) -> Result<(), String> {
    let next = match combo.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
        Some(c) => Some(parse_ptt(c)?),
        None => None,
    };
    let mut cur = state.0.lock().map_err(|_| "단축키 상태를 읽지 못했습니다".to_string())?;
    if *cur == next {
        return Ok(());
    }
    let gs = app.global_shortcut();
    if let Some(old) = cur.take() {
        let _ = gs.unregister(old);
    }
    if let Some(s) = next {
        gs.register(s).map_err(|_| "다른 프로그램이나 다른 기능이 이미 쓰는 키입니다. 다른 키를 고르세요".to_string())?;
        *cur = Some(s);
    }
    Ok(())
}

/// 마이크·헤드셋 끄기 전역 단축키. 음성에 들어가 있는 동안만 본 창이 건다. 키 규칙은 푸시투톡과 같다.
#[derive(Default)]
struct VoiceToggleShortcuts(std::sync::Mutex<VoiceToggleKeys>);

#[derive(Default)]
struct VoiceToggleKeys {
    mute: Option<Shortcut>,
    deafen: Option<Shortcut>,
}

impl VoiceToggleKeys {
    fn slot(&mut self, which: &str) -> Option<&mut Option<Shortcut>> {
        match which {
            "mute" => Some(&mut self.mute),
            "deafen" => Some(&mut self.deafen),
            _ => None,
        }
    }
    fn which(&self, s: &Shortcut) -> Option<&'static str> {
        if self.mute.as_ref() == Some(s) {
            Some("mute")
        } else if self.deafen.as_ref() == Some(s) {
            Some("deafen")
        } else {
            None
        }
    }
}

#[tauri::command]
fn set_voice_toggle_shortcut(app: AppHandle, state: tauri::State<'_, VoiceToggleShortcuts>, which: String, combo: Option<String>) -> Result<(), String> {
    let next = match combo.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
        Some(c) => Some(parse_ptt(c)?),
        None => None,
    };
    let mut keys = state.0.lock().map_err(|_| "단축키 상태를 읽지 못했습니다".to_string())?;
    let cur = keys.slot(&which).ok_or("잘못된 단축키 종류")?;
    if *cur == next {
        return Ok(());
    }
    let gs = app.global_shortcut();
    if let Some(old) = cur.take() {
        let _ = gs.unregister(old);
    }
    if let Some(s) = next {
        gs.register(s).map_err(|_| "다른 프로그램이나 다른 기능이 이미 쓰는 키입니다. 다른 키를 고르세요".to_string())?;
        *cur = Some(s);
    }
    Ok(())
}

#[tauri::command]
fn updater_enabled(state: tauri::State<'_, UpdaterEnabled>) -> bool {
    state.0
}

// 0.5.1: 앱 설치 폴더의 bin\pt.exe(CLI). 설치기 훅이 사용자 PATH에 등록한다.
fn cli_exe(app: &AppHandle) -> Option<PathBuf> {
    let p = app.path().resource_dir().ok()?.join("bin").join("pt.exe");
    p.is_file().then_some(p)
}

// pt.exe 내부 명령(__path, __selftest)을 창 없이 실행해 JSON 한 줄을 받는다
fn run_cli_json(exe: &PathBuf, args: &[&str]) -> Result<serde_json::Value, String> {
    let mut cmd = std::process::Command::new(exe);
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd.output().map_err(|_| "pt.exe를 실행하지 못했습니다".to_string())?;
    parse_cli_json(&out.stdout)
}

fn parse_cli_json(stdout: &[u8]) -> Result<serde_json::Value, String> {
    let text = String::from_utf8_lossy(stdout);
    let line = text.lines().rev().find(|l| l.trim_start().starts_with('{')).ok_or("pt.exe 응답이 없습니다")?;
    serde_json::from_str(line).map_err(|_| "pt.exe 응답을 읽지 못했습니다".to_string())
}

// 설정의 CLI 칸: 설치 여부·경로·버전·PATH 등록 여부. register=true면 PATH 등록부터 한다.
#[tauri::command]
async fn cli_info(app: AppHandle, register: bool) -> Result<serde_json::Value, String> {
    let Some(exe) = cli_exe(&app) else {
        return Ok(serde_json::json!({ "installed": false }));
    };
    let dir = exe.parent().map(|d| d.to_string_lossy().to_string()).unwrap_or_default();
    let status = run_cli_json(&exe, &["__path", if register { "add" } else { "status" }, &dir])?;
    Ok(serde_json::json!({
        "installed": true,
        "exe": exe.to_string_lossy(),
        "dir": dir,
        "version": status.get("cli_version").cloned().unwrap_or(serde_json::Value::Null),
        "on_path": status.get("registered").and_then(|v| v.as_bool()).unwrap_or(false),
        "error": status.get("error").cloned().unwrap_or(serde_json::Value::Null),
    }))
}

/// 본 창을 만든다. 크기·인자는 tauri.conf.json 그대로이고, 화면 공유 팝업창을 여는 새 창 처리만 더한다(설정으로는 달 수 없다)
fn create_main(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let conf = app.config().app.windows.iter().find(|w| w.label == "main").cloned().ok_or("본 창 설정이 없습니다")?;
    let opener = app.clone();
    let loader = app.clone();
    tauri::WebviewWindowBuilder::from_config(app, &conf)?
        .on_new_window(move |url, features| screenwin::on_new_window(&opener, url, features))
        // 본 창 화면이 새로 열리면 앞 화면이 그리던 팝업창은 주인이 없다
        .on_page_load(move |_, p| {
            if p.event() == tauri::webview::PageLoadEvent::Started {
                screenwin::reset(&loader);
            }
        })
        .build()?;
    Ok(())
}

#[cfg(feature="studio-trial")]
pub fn run() {
    let context = tauri::generate_context!();
    assert_eq!(context.config().identifier, "com.planningtool.studiotrial1213");
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_main(app)))
        .on_window_event(|w,e| if matches!(e, WindowEvent::Destroyed) {
            studio::cancel_window(w.label());
            if w.label()=="main" { w.app_handle().exit(0); }
        })
        .invoke_handler(tauri::generate_handler![
            studio::studio_window, studio::studio_cancel,
            studio::local::local_ai, studio::local::local_catalog,
            studio_search::studio_search_model, studio_search::studio_search_cancel,
            studio_search::studio_search_release, studio_search::studio_search_embed,
            knowledge::knowledge_changed_lines
        ])
        .run(context).expect("체험판 시작 실패");
}

#[cfg(not(feature="studio-trial"))]
pub fn run() {
    tauri::Builder::default()
        // 단일 인스턴스는 가장 먼저 등록한다. 두 번째 실행의 딥링크는 deep-link 플러그인으로 전달된다.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_main(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .manage(PreviewStore::default())
        .manage(chat::ChatState::default())
        .manage(popup::PopupState::default())
        .manage(callwin::CallWinState::default())
        .register_uri_scheme_protocol("ptpreview", |ctx, request| {
            let store = ctx.app_handle().state::<PreviewStore>();
            preview_response(&store, request.uri().path())
        })
        .plugin(tauri_plugin_process::init())
        // 전역 단축키를 누르면 창을 앞으로 가져오고 빠른 버그 신고 창을 연다
        .plugin(tauri_plugin_global_shortcut::Builder::new()
            .with_handler(|app, shortcut, event| {
                // 푸시투톡 키: 누름·뗌을 모두 알린다. 창을 앞으로 가져오지 않는다
                let ptt = app.try_state::<PttShortcut>()
                    .and_then(|s| s.0.lock().ok().and_then(|g| *g))
                    .is_some_and(|p| &p == shortcut);
                if ptt {
                    let _ = app.emit_to("main", "voice-ptt", event.state == ShortcutState::Pressed);
                    return;
                }
                // 마이크·헤드셋 끄기: 누를 때 한 번 알린다. 창을 앞으로 가져오지 않는다
                let toggle = app.try_state::<VoiceToggleShortcuts>()
                    .and_then(|s| s.0.lock().ok().and_then(|k| k.which(shortcut)));
                if let Some(which) = toggle {
                    if event.state == ShortcutState::Pressed {
                        let _ = app.emit_to("main", "voice-toggle", which);
                    }
                    return;
                }
                if event.state == ShortcutState::Pressed {
                    show_main(app);
                    let _ = app.emit_to("main", "quick-bug", ());
                }
            })
            .build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_ARG]),
        ))
        // X를 누르면 종료하지 않고 트레이로 숨긴다. 완전 종료는 트레이 메뉴의 "종료".
        .on_window_event(|w, e| {
            if matches!(e, WindowEvent::Destroyed) {
                studio::cancel_window(w.label());
            }
            if let WindowEvent::CloseRequested { api, .. } = e {
                if w.label() == "main" {
                    api.prevent_close();
                    if let Some(main) = w.app_handle().get_webview_window("main") {
                        hide_main(&main);
                    }
                    if !TRAY_HINT_SHOWN.swap(true, Ordering::SeqCst) {
                        let _ = show_toast(w.app_handle(), "Folio가 트레이에서 실행 중입니다",
                            "새 알림을 계속 받습니다. 완전히 끄려면 트레이 아이콘 메뉴에서 종료를 누르세요.", None, false);
                    }
                }
            }
        })
        .setup(|_app| {
            create_main(_app.handle())?;
            build_tray(_app.handle())?;
            // 알림 창은 숨겨 만들어 둔다(트레이에서도 바로 뜨게)
            if let Err(e) = popup::create(_app.handle()) {
                eprintln!("알림 창을 만들지 못했습니다: {e}");
            }
            // 통화 창도 숨겨 만들어 둔다(트레이에 있어도 전화가 오면 바로 뜨게)
            if let Err(e) = callwin::create(_app.handle()) {
                eprintln!("통화 창을 만들지 못했습니다: {e}");
            }
            // Windows 시작 시 자동 실행이면 창 없이 트레이로 시작한다
            if std::env::args().any(|a| a == AUTOSTART_ARG) {
                if let Some(w) = _app.get_webview_window("main") {
                    hide_main(&w);
                }
            }
            let enabled = updater_configured(_app.config().plugins.0.get("updater"));
            if enabled {
                _app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            _app.manage(UpdaterEnabled(enabled));
            _app.manage(QuickBugShortcut(std::sync::Mutex::new(None)));
            _app.manage(PttShortcut(std::sync::Mutex::new(None)));
            _app.manage(VoiceToggleShortcuts::default());
            chat::init(_app.handle());
            // 개발 실행(tauri dev)에서는 설치 없이 스킴을 등록한다. 설치본은 NSIS가 등록한다.
            #[cfg(all(debug_assertions, windows))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if _app.config().identifier == "com.planningtool.desktop" { let _ = _app.deep_link().register_all(); }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            studio::studio_window, studio::cloud::studio_check, studio::cloud::studio_team, studio::studio_generate, studio::studio_reply, studio::studio_retry, studio::local::local_ai, studio::local::local_catalog, studio::studio_cancel,
            studio_search::studio_search_model, studio_search::studio_search_cancel,
            studio_search::studio_search_release, studio_search::studio_search_embed,
            knowledge::knowledge_changed_lines, story::story_media, story::story_cancel,
            secure_get, secure_set, secure_delete, cache_get, cache_put, cache_clear,
            offline_get, offline_put, offline_remove, offline_clear, save_export, updater_enabled,
            desktop_notify, autostart_get, autostart_set, notification_status, open_notification_settings,
            set_unread_badge, set_quick_bug_shortcut, set_ptt_shortcut, set_voice_toggle_shortcut,
            preview_put, preview_drop, open_html_external, cli_login_deliver, cli_info,
            chat::chat_set_endpoint, chat::chat_get_endpoint, chat::chat_set_lan, chat::chat_get_lan, chat::chat_test_endpoint, chat::chat_session, chat::chat_login,
            chat::chat_request, chat::chat_logout, chat::chat_connect, chat::chat_disconnect, chat::chat_poke,
            chat::chat_typing, chat::chat_activity, chat::chat_focus, chat::chat_set_toasts, chat::chat_pick_files,
            chat::chat_upload_picked, chat::chat_upload_bytes, chat::chat_download, chat::chat_image, chat::chat_relay,
            popup::popup_cards, popup::popup_layout, popup::popup_dismiss, popup::popup_open, popup::popup_test,
            popup::notify_set_sound, popup::notify_preview_sound, popup::notify_set_style, popup::notify_set_gate, popup::popup_style, popup::popup_preview, popup::popup_focus,
            chat::popup_reply, chat::popup_mark_read,
            callwin::call_window_show, callwin::call_window_size, callwin::call_window_save_pos, callwin::call_open_main, callwin::call_ring,
            screenwin::screen_window_show, screenwin::screen_main_fullscreen, screenwin::screen_window_fullscreen, screenwin::screen_window_on_top, screenwin::screen_window_close
        ])
        .run(tauri::generate_context!())
        .expect("Folio를 시작하지 못했습니다");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_json_reads_last_json_line() {
        let v = parse_cli_json(b"warning\r\n{\"ok\":true,\"registered\":true,\"cli_version\":\"0.5.1\"}\r\n").unwrap();
        assert_eq!(v["cli_version"], "0.5.1");
        assert_eq!(v["registered"], true);
        assert!(parse_cli_json(b"").is_err());
        assert!(parse_cli_json(b"{not json").is_err());
    }

    #[test]
    fn quick_bug_shortcut_needs_modifier() {
        assert!(parse_quick_bug("Ctrl+Alt+N").is_ok());
        assert!(parse_quick_bug("Alt+Shift+B").is_ok());
        assert!(parse_quick_bug("N").is_err());
        assert!(parse_quick_bug("Shift+N").is_err());
        assert!(parse_quick_bug("").is_err());
        assert!(parse_quick_bug("Ctrl+Alt+NotAKey").is_err());
    }

    #[test]
    fn ptt_shortcut_rules() {
        assert!(parse_ptt("F8").is_ok());
        assert!(parse_ptt("Backquote").is_ok());
        assert!(parse_ptt("Ctrl+Space").is_ok());
        assert!(parse_ptt("Alt+V").is_ok());
        assert!(parse_ptt("Shift+F13").is_ok());
        assert!(parse_ptt("V").is_err());
        assert!(parse_ptt("Space").is_err());
        assert!(parse_ptt("Shift+V").is_err());
        assert!(parse_ptt("F25").is_err());
        assert!(parse_ptt("Hyper+V").is_err());
        assert!(parse_ptt("").is_err());
    }

    #[test]
    fn voice_toggle_keys_are_told_apart() {
        let mut k = VoiceToggleKeys::default();
        let (f9, f10) = (parse_ptt("F9").unwrap(), parse_ptt("Ctrl+F10").unwrap());
        assert!(k.slot("volume").is_none());
        *k.slot("mute").unwrap() = Some(f9);
        *k.slot("deafen").unwrap() = Some(f10);
        assert_eq!(k.which(&f9), Some("mute"));
        assert_eq!(k.which(&f10), Some("deafen"));
        assert_eq!(k.which(&parse_ptt("F10").unwrap()), None);
        *k.slot("mute").unwrap() = None;
        assert_eq!(k.which(&f9), None);
    }

    #[test]
    fn updater_needs_pubkey() {
        assert!(!updater_configured(None));
        assert!(!updater_configured(Some(&serde_json::json!({ "pubkey": "" }))));
        assert!(!updater_configured(Some(&serde_json::json!({ "pubkey": "  " }))));
        assert!(updater_configured(Some(&serde_json::json!({ "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ=" }))));
    }

    #[test]
    fn cli_login_args() {
        let st = "a".repeat(43);
        assert!(cli_login_args_ok(50123, &st, "ABCD-1234", "hash_abcdefghijklmnop"));
        assert!(!cli_login_args_ok(80, &st, "ABCD-1234", "hash_abcdefghijklmnop"));
        assert!(!cli_login_args_ok(50123, "short", "ABCD-1234", "hash_abcdefghijklmnop"));
        assert!(!cli_login_args_ok(50123, &st, "abcd-1234", "hash_abcdefghijklmnop"));
        assert!(!cli_login_args_ok(50123, &st, "ABCD-12345", "hash_abcdefghijklmnop"));
        assert!(!cli_login_args_ok(50123, &st, "ABCD-1234", "bad hash with spaces!!"));
    }

    #[test]
    fn preview_serves_only_known_tokens_with_strict_csp() {
        let store = PreviewStore::default();
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
        store.0.lock().unwrap().insert(id.into(), PreviewEntry { html: b"<p>x</p>".to_vec(), scripts: false, at: std::time::Instant::now() });
        let ok = preview_response(&store, &format!("/{id}"));
        assert_eq!(ok.status(), 200);
        let csp = ok.headers().get("Content-Security-Policy").unwrap().to_str().unwrap().to_string();
        assert!(csp.contains("script-src 'none'"));
        assert!(csp.contains("connect-src 'none'"));
        assert_eq!(preview_response(&store, "/../etc/passwd").status(), 404);
        assert_eq!(preview_response(&store, "/1f8fad5b-d9cb-469f-a165-70867728950e").status(), 404);
        assert!(preview_csp(true).contains("script-src 'unsafe-inline'"));
        assert!(preview_csp(true).contains("connect-src 'none'"));
    }

    #[test]
    fn uuid_check() {
        assert!(is_uuid("0f8fad5b-d9cb-469f-a165-70867728950e"));
        assert!(!is_uuid("../../etc/passwd"));
        assert!(!is_uuid("0f8fad5b-d9cb-469f-a165-70867728950"));
        assert!(!is_uuid("0f8fad5b/d9cb-469f-a165-70867728950e"));
    }

    #[test]
    fn offline_names() {
        assert!(offline_name_ok("index"));
        assert!(offline_name_ok("0123456789abcdef01234567"));
        assert!(!offline_name_ok("../index"));
        assert!(!offline_name_ok("0123456789ABCDEF01234567"));
    }

    #[test]
    fn export_names() {
        assert_eq!(safe_export_name("Build 0.0.3 기준.md").as_deref(), Some("Build 0.0.3 기준.md"));
        assert_eq!(safe_export_name("../../x.html").as_deref(), Some("_.._x.html"));
        assert_eq!(safe_export_name("a.exe"), None);
        assert_eq!(safe_export_name("DT_Skills v3.json").as_deref(), Some("DT_Skills v3.json"));
        assert_eq!(safe_export_name("일정.ics").as_deref(), Some("일정.ics"));
        assert_eq!(safe_export_name(".md"), None);
    }

    #[test]
    fn toast_paths() {
        assert!(app_path_ok("/docs/12?tab=draft"));
        assert!(app_path_ok("/docs/3/v/2#comment-9"));
        assert!(app_path_ok("/issues/41"));
        assert!(app_path_ok("/notifications"));
        assert!(!app_path_ok("https://evil.example"));
        assert!(!app_path_ok("//evil.example"));
        assert!(!app_path_ok("javascript:alert(1)"));
        assert!(!app_path_ok("/docs/<script>"));
        assert!(!app_path_ok(&format!("/{}", "a".repeat(400))));
    }

    #[test]
    fn badge_text() {
        assert_eq!(badge_tooltip(0), "Folio");
        assert_eq!(badge_tooltip(3), "Folio · 읽지 않은 알림 3개");
        assert_eq!(badge_tooltip(150), "Folio · 읽지 않은 알림 99개 이상");
        let dot = badge_dot();
        assert_eq!((dot.width(), dot.height(), dot.rgba().len()), (16, 16, 16 * 16 * 4));
    }

    #[test]
    fn tray_dot_draws_bottom_right() {
        let base = tauri::image::Image::new_owned(vec![10u8; 32 * 32 * 4], 32, 32);
        let dot = tray_icon_with_dot(&base);
        let px = |x: u32, y: u32| dot.rgba()[((y * 32 + x) * 4) as usize..((y * 32 + x) * 4 + 4) as usize].to_vec();
        assert_eq!(px(24, 24), vec![220, 38, 38, 255]);
        assert_eq!(px(2, 2), vec![10, 10, 10, 10]);
        assert_eq!((dot.width(), dot.height()), (32, 32));
    }

    #[test]
    fn toast_text() {
        assert_eq!(clean_text("  멘션 · 민재\n\u{7}  ", 100), "멘션 · 민재");
        assert_eq!(clean_text(&"가".repeat(300), 100).chars().count(), 100);
    }

    #[test]
    fn key_check() {
        assert!(check_key("planningtool-session").is_ok());
        assert!(check_key("a/b").is_err());
        assert!(check_key("").is_err());
    }
}
