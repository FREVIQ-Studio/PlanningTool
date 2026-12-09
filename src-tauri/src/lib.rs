//! 기획툴 데스크톱 셸.
//! - 세션은 Windows 자격 증명 관리자(keyring)에 저장한다 (값이 길면 나눠 저장).
//! - 첨부 캐시는 사용자별 폴더에 첨부 id로 저장한다 (첨부는 불변).
//! - 딥링크 planningtool://open/<코드>, 단일 인스턴스, https 링크만 외부 브라우저로 연다.
use std::fs;
use std::path::PathBuf;

use tauri::{AppHandle, Manager};

const SERVICE: &str = "PlanningTool";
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
    if !matches!(ext, "md" | "html" | "csv") {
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

#[tauri::command]
fn updater_enabled(state: tauri::State<'_, UpdaterEnabled>) -> bool {
    state.0
}

pub fn run() {
    tauri::Builder::default()
        // 단일 인스턴스는 가장 먼저 등록한다. 두 번째 실행의 딥링크는 deep-link 플러그인으로 전달된다.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .setup(|_app| {
            let enabled = updater_configured(_app.config().plugins.0.get("updater"));
            if enabled {
                _app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            _app.manage(UpdaterEnabled(enabled));
            // 개발 실행(tauri dev)에서는 설치 없이 스킴을 등록한다. 설치본은 NSIS가 등록한다.
            #[cfg(all(debug_assertions, windows))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let _ = _app.deep_link().register_all();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            secure_get, secure_set, secure_delete, cache_get, cache_put, cache_clear,
            offline_get, offline_put, offline_remove, offline_clear, save_export, updater_enabled
        ])
        .run(tauri::generate_context!())
        .expect("기획툴을 시작하지 못했습니다");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updater_needs_pubkey() {
        assert!(!updater_configured(None));
        assert!(!updater_configured(Some(&serde_json::json!({ "pubkey": "" }))));
        assert!(!updater_configured(Some(&serde_json::json!({ "pubkey": "  " }))));
        assert!(updater_configured(Some(&serde_json::json!({ "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ=" }))));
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
        assert_eq!(safe_export_name(".md"), None);
    }

    #[test]
    fn key_check() {
        assert!(check_key("planningtool-session").is_ok());
        assert!(check_key("a/b").is_err());
        assert!(check_key("").is_err());
    }
}
