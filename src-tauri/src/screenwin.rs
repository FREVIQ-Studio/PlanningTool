//! 화면 공유 팝업창. 본 창의 화면이 window.open으로 연 창을 Tauri 창으로 만든다.
//! - 영상 트랙은 본 창(LiveKit 연결이 있는 웹뷰)에만 있다. window.open으로 연 창은 본 창과 같은 스크립트 문맥을 써서
//!   진짜 영상을 그대로 붙일 수 있다. Tauri는 새 창 요청을 기본으로 막으므로(0.7.1~0.8.0에서 팝아웃이 열리지 않던 까닭)
//!   본 창에 새 창 처리를 단다.
//! - 여는 주소는 `about:blank#folio-screen-<토큰>` 하나만 받는다. 나머지 새 창 요청은 지금까지처럼 막는다.
//! - 창은 숨긴 채로 만들고, 본 창이 내용을 채운 뒤 `screen_window_show`로 보인다.
use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const LABEL_PREFIX: &str = "screen-";
const HASH_PREFIX: &str = "folio-screen-";

/// 창 토큰: 본 창이 만든 짧은 소문자·숫자
fn token_ok(t: &str) -> bool {
    (8..=32).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

/// 화면 공유 팝업창을 여는 주소면 창 라벨
pub fn label_for(url: &Url) -> Option<String> {
    if url.scheme() != "about" || url.path() != "blank" || url.query().is_some() {
        return None;
    }
    let token = url.fragment()?.strip_prefix(HASH_PREFIX)?;
    token_ok(token).then(|| format!("{LABEL_PREFIX}{token}"))
}

/// 본 창의 새 창 요청 처리
pub fn on_new_window(app: &AppHandle, url: Url, features: NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    let Some(label) = label_for(&url) else { return NewWindowResponse::Deny };
    let built = WebviewWindowBuilder::new(app, label, WebviewUrl::External(Url::parse("about:blank").expect("about:blank")))
        .window_features(features)
        .title("화면 공유")
        .on_document_title_changed(|w, title| {
            let _ = w.set_title(&crate::clean_text(&title, 120));
        })
        // 빈 문서 말고는 열지 않는다
        .on_navigation(|u| u.scheme() == "about")
        .min_inner_size(320.0, 180.0)
        .background_color(tauri::window::Color(0, 0, 0, 255))
        .visible(false)
        .build();
    match built {
        Ok(window) => NewWindowResponse::Create { window },
        Err(e) => {
            eprintln!("화면 공유 창을 만들지 못했습니다: {e}");
            NewWindowResponse::Deny
        }
    }
}

/// 모니터 작업 영역(물리 px) 한가운데. 창이 더 크면 왼쪽 위에 맞춘다
pub fn centered(area: (i32, i32, u32, u32), size: (u32, u32)) -> (i32, i32) {
    let (ax, ay, aw, ah) = area;
    (ax + (aw as i32 - size.0 as i32).max(0) / 2, ay + (ah as i32 - size.1 as i32).max(0) / 2)
}

fn find(app: &AppHandle, token: &str) -> Option<WebviewWindow> {
    if !token_ok(token) {
        return None;
    }
    app.get_webview_window(&format!("{LABEL_PREFIX}{token}"))
}

/// 내용을 채운 창을 보인다. from(main·call) 창이 있는 모니터 한가운데에 둔다. full이면 전체화면으로 시작한다
#[tauri::command]
pub async fn screen_window_show(app: AppHandle, token: String, from: String, full: bool) -> Result<(), String> {
    let w = find(&app, &token).ok_or("화면 공유 창이 없습니다")?;
    let source = matches!(from.as_str(), "main" | "call").then(|| app.get_webview_window(&from)).flatten();
    let monitor = source
        .and_then(|s| s.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    if let (Some(m), Ok(size)) = (monitor, w.outer_size()) {
        let a = m.work_area();
        let (x, y) = centered((a.position.x, a.position.y, a.size.width, a.size.height), (size.width, size.height));
        let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
    }
    if full {
        let _ = w.set_fullscreen(true);
    }
    w.show().map_err(|e| e.to_string())?;
    let _ = w.set_focus();
    Ok(())
}

/// 전체화면 켜고 끄기. 끄면 원래 크기와 자리로 돌아간다
#[tauri::command]
pub async fn screen_window_fullscreen(app: AppHandle, token: String, on: bool) -> Result<(), String> {
    let w = find(&app, &token).ok_or("화면 공유 창이 없습니다")?;
    w.set_fullscreen(on).map_err(|e| e.to_string())?;
    if on {
        let _ = w.set_focus();
    }
    Ok(())
}

/// 본 창 전체화면(통화 화면에서 바로 볼 때). 웹의 requestFullscreen은 쓰지 않는다:
/// 팝업창을 한 번 열고 나면 WebView2가 본 창의 요청을 계속 거절한다("not granted")
#[tauri::command]
pub async fn screen_main_fullscreen(app: AppHandle, on: bool) -> Result<(), String> {
    app.get_webview_window("main").ok_or("본 창이 없습니다")?.set_fullscreen(on).map_err(|e| e.to_string())
}

/// 항상 위 켜고 끄기
#[tauri::command]
pub async fn screen_window_on_top(app: AppHandle, token: String, on: bool) -> Result<(), String> {
    find(&app, &token).ok_or("화면 공유 창이 없습니다")?.set_always_on_top(on).map_err(|e| e.to_string())
}

/// 창을 닫는다(되돌리기, 공유·통화가 끝남). 이미 없으면 아무 일도 없다
#[tauri::command]
pub async fn screen_window_close(app: AppHandle, token: String) {
    if let Some(w) = find(&app, &token) {
        let _ = w.destroy();
    }
}

/// 본 창 화면이 새로 열릴 때: 남은 팝업창을 닫고 본 창 전체화면을 끝낸다
pub fn reset(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.set_fullscreen(false);
    }
    for (label, w) in app.webview_windows() {
        if label.starts_with(LABEL_PREFIX) {
            let _ = w.destroy();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn label(u: &str) -> Option<String> {
        label_for(&Url::parse(u).unwrap())
    }

    #[test]
    fn opens_only_screen_windows() {
        assert_eq!(label("about:blank#folio-screen-abc12345").as_deref(), Some("screen-abc12345"));
        assert_eq!(label("about:blank"), None);
        assert_eq!(label("about:blank#folio-screen-"), None);
        assert_eq!(label("about:blank#folio-screen-../main00"), None);
        assert_eq!(label("about:blank#folio-screen-ABCDEFGH"), None);
        assert_eq!(label("about:srcdoc#folio-screen-abc12345"), None);
        assert_eq!(label("https://example.com/#folio-screen-abc12345"), None);
    }

    #[test]
    fn centers_on_the_monitor() {
        assert_eq!(centered((0, 0, 1920, 1040), (1100, 680)), (410, 180));
        assert_eq!(centered((-2560, 0, 2560, 1400), (1100, 680)), (-2560 + 730, 360));
        assert_eq!(centered((0, 0, 1000, 600), (1100, 680)), (0, 0));
    }

    #[test]
    fn main_window_is_built_with_the_new_window_handler() {
        // 본 창은 setup에서 만든다(새 창 처리를 달아야 한다). 설정이 자동으로 만들면 처리가 빠진다
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["app"]["windows"][0]["label"], "main");
        assert_eq!(conf["app"]["windows"][0]["create"], false);
    }
}
