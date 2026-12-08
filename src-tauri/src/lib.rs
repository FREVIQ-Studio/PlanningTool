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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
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
        .setup(|_app| {
            // 개발 실행(tauri dev)에서는 설치 없이 스킴을 등록한다. 설치본은 NSIS가 등록한다.
            #[cfg(all(debug_assertions, windows))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let _ = _app.deep_link().register_all();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![secure_get, secure_set, secure_delete, cache_get, cache_put, cache_clear])
        .run(tauri::generate_context!())
        .expect("기획툴을 시작하지 못했습니다");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uuid_check() {
        assert!(is_uuid("0f8fad5b-d9cb-469f-a165-70867728950e"));
        assert!(!is_uuid("../../etc/passwd"));
        assert!(!is_uuid("0f8fad5b-d9cb-469f-a165-70867728950"));
        assert!(!is_uuid("0f8fad5b/d9cb-469f-a165-70867728950e"));
    }

    #[test]
    fn key_check() {
        assert!(check_key("planningtool-session").is_ok());
        assert!(check_key("a/b").is_err());
        assert!(check_key("").is_err());
    }
}
