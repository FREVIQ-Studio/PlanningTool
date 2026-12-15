//! 통화 창 (0.7.1). DM 통화 수신 창과 '항상 위' 플로팅 통화 막대를 띄우는 작은 창 하나다(call.html).
//! - 테두리가 없고 투명하고 항상 위에 있다. 작업 표시줄에 나오지 않고, 보일 때 초점을 가져가지 않는다.
//! - 본 창이 트레이로 숨어 있어도 뜬다: 시작할 때 숨은 채로 만들어 두고 보이기는 Win32로 한다(popup.rs와 같다).
//! - 무엇을 그릴지는 본 창(음성 연결이 있는 곳)이 정해 이벤트로 보낸다. 이 모듈은 보이기·크기·자리·벨소리만 맡는다.
//! - 끌어서 옮긴 자리는 파일(앱 설정 폴더/call-window.json)에 기억한다. 화면 밖이면 기본 자리(오른쪽 위)로 돌아간다.
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::popup::PopupState;
use crate::sound;

pub const LABEL: &str = "call";
const MARGIN: f64 = 16.0;
const POS_FILE: &str = "call-window.json";
/// 벨: 2.5초마다, 많아야 60초
const RING_EVERY: Duration = Duration::from_millis(2500);
const RING_MAX: u32 = 24;

#[derive(Default)]
pub struct CallWinState {
    /// 지금 창 크기(CSS px)
    size: Mutex<(f64, f64)>,
    /// 기억한 자리(물리 px)
    pos: Mutex<Option<(i32, i32)>>,
    ring_gen: AtomicU64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SavedPos {
    pub x: i32,
    pub y: i32,
}

/// 창(물리 px 사각형)이 작업 영역 중 하나에 충분히 걸쳐 있는가(제목 대신 쓰는 위쪽 40px이 보여야 다시 끌 수 있다)
pub fn visible_on(areas: &[(i32, i32, u32, u32)], x: i32, y: i32, w: i32) -> bool {
    areas.iter().any(|&(ax, ay, aw, ah)| {
        let (ax2, ay2) = (ax + aw as i32, ay + ah as i32);
        let overlap = (x + w).min(ax2) - x.max(ax);
        overlap >= 60.min(w) && y >= ay && y + 40 <= ay2
    })
}

/// 기본 자리: 주 화면 작업 영역 오른쪽 위
pub fn default_pos(work: (i32, i32, u32, u32), scale: f64, width_css: f64) -> (i32, i32) {
    let (wx, wy, ww, _) = work;
    let w = (width_css * scale).round() as i32;
    let m = (MARGIN * scale).round() as i32;
    (wx + ww as i32 - w - m, wy + m)
}

fn pos_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(POS_FILE))
}

fn load_pos(app: &AppHandle) -> Option<(i32, i32)> {
    let raw = std::fs::read_to_string(pos_path(app)?).ok()?;
    let p: SavedPos = serde_json::from_str(&raw).ok()?;
    Some((p.x, p.y))
}

/// 시작할 때 숨은 통화 창을 만든다. 본 창과 같은 WebView2 환경 인자를 써야 한다
pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let args = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .and_then(|w| w.additional_browser_args.clone());
    let mut b = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("call.html".into()))
        .title("Folio 통화")
        .inner_size(300.0, 120.0)
        .visible(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false);
    if let Some(a) = args {
        b = b.additional_browser_args(&a);
    }
    b.build()?;
    let st = app.state::<CallWinState>();
    *st.pos.lock().unwrap_or_else(|p| p.into_inner()) = load_pos(app);
    *st.size.lock().unwrap_or_else(|p| p.into_inner()) = (300.0, 120.0);
    Ok(())
}

fn areas(app: &AppHandle) -> Vec<(i32, i32, u32, u32)> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            let a = m.work_area();
            (a.position.x, a.position.y, a.size.width, a.size.height)
        })
        .collect()
}

/// 보일 자리(물리 px): 기억한 자리가 화면 안이면 그 자리, 아니면 기본 자리
fn target_pos(app: &AppHandle, st: &CallWinState) -> Option<(i32, i32)> {
    let (w_css, _) = *st.size.lock().unwrap_or_else(|p| p.into_inner());
    let m = app.primary_monitor().ok().flatten()?;
    let scale = m.scale_factor();
    if let Some((x, y)) = *st.pos.lock().unwrap_or_else(|p| p.into_inner()) {
        if visible_on(&areas(app), x, y, (w_css * scale).round() as i32) {
            return Some((x, y));
        }
    }
    let a = m.work_area();
    Some(default_pos((a.position.x, a.position.y, a.size.width, a.size.height), scale, w_css))
}

/// 초점을 가져가지 않고 맨 위에 보이거나 숨긴다
fn apply(app: &AppHandle, show: bool) {
    let Some(w) = app.get_webview_window(LABEL) else { return };
    let st = app.state::<CallWinState>();
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, ShowWindow, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE};
        let Ok(raw) = w.hwnd() else { return };
        let hwnd = HWND(raw.0 as _);
        unsafe {
            if !show {
                let _ = ShowWindow(hwnd, SW_HIDE);
                return;
            }
            let (x, y) = target_pos(app, &st).unwrap_or((100, 100));
            let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), x, y, 0, 0, SWP_NOACTIVATE | SWP_NOSIZE | SWP_SHOWWINDOW);
        }
    }
    #[cfg(not(windows))]
    {
        if show {
            if let Some((x, y)) = target_pos(app, &st) {
                let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
            }
            let _ = w.show();
        } else {
            let _ = w.hide();
        }
    }
}

// ── 명령 ───────────────────────────────────────────

/// 본 창이 부른다: 통화 창을 보이거나 숨긴다
#[tauri::command]
pub fn call_window_show(app: AppHandle, visible: bool) {
    apply(&app, visible);
}

/// 통화 창이 부른다: 내용 크기(CSS px)에 맞춘다. 왼쪽 위 자리는 그대로 둔다
#[tauri::command]
pub fn call_window_size(app: AppHandle, state: tauri::State<'_, CallWinState>, width: f64, height: f64) {
    if !(width.is_finite() && height.is_finite()) {
        return;
    }
    // 0.7.2: 화면 공유를 크게 볼 때 넓어진다
    let (w, h) = (width.clamp(120.0, 1000.0), height.clamp(36.0, 900.0));
    *state.size.lock().unwrap_or_else(|p| p.into_inner()) = (w, h);
    if let Some(win) = app.get_webview_window(LABEL) {
        let _ = win.set_size(tauri::LogicalSize::new(w, h));
    }
}

/// 통화 창이 부른다: 끌어서 옮긴 뒤 지금 자리를 기억한다
#[tauri::command]
pub fn call_window_save_pos(app: AppHandle, state: tauri::State<'_, CallWinState>) {
    let Some(w) = app.get_webview_window(LABEL) else { return };
    let Ok(p) = w.outer_position() else { return };
    *state.pos.lock().unwrap_or_else(|p| p.into_inner()) = Some((p.x, p.y));
    if let Some(path) = pos_path(&app) {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(path, serde_json::to_string(&SavedPos { x: p.x, y: p.y }).unwrap_or_default());
    }
}

/// 통화 창의 "Folio 열기": 본 창을 앞으로 가져오고 그 경로로 간다
#[tauri::command]
pub fn call_open_main(app: AppHandle, path: Option<String>) {
    crate::show_main(&app);
    if let Some(p) = path.filter(|p| crate::app_path_ok(p)) {
        let _ = app.emit_to("main", crate::OPEN_EVENT, p);
    }
}

/// 벨을 울리거나 멈춘다(본 창이 부른다). 크기는 알림 소리 크기를 따른다
#[tauri::command]
pub fn call_ring(app: AppHandle, state: tauri::State<'_, CallWinState>, on: bool) {
    let gen = state.ring_gen.fetch_add(1, Ordering::SeqCst) + 1;
    if !on {
        return;
    }
    let volume = app.state::<PopupState>().sound().volume.max(30);
    let handle = app.clone();
    std::thread::spawn(move || {
        for _ in 0..RING_MAX {
            if handle.state::<CallWinState>().ring_gen.load(Ordering::SeqCst) != gen {
                return;
            }
            // 화면 공유 등으로 벨을 막는 동안은 소리만 쉰다(풀리면 남은 시간 동안 다시 울린다)
            if handle.state::<PopupState>().gate().ring {
                sound::play("ring", volume);
            }
            std::thread::sleep(RING_EVERY);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_sits_top_right() {
        assert_eq!(default_pos((0, 0, 1920, 1040), 1.0, 300.0), (1920 - 300 - 16, 16));
        assert_eq!(default_pos((-2560, 0, 2560, 1400), 1.5, 300.0), (-2560 + 2560 - 450 - 24, 24));
    }

    #[test]
    fn saved_pos_must_stay_on_a_screen() {
        let areas = [(0, 0, 1920, 1040), (1920, 0, 1280, 1024)];
        assert!(visible_on(&areas, 100, 100, 300));
        assert!(visible_on(&areas, 1800, 10, 300)); // 두 화면에 걸침
        assert!(!visible_on(&areas, 3300, 10, 300)); // 오른쪽 화면 밖
        assert!(!visible_on(&areas, 100, -50, 300)); // 위쪽 손잡이가 가려짐
        assert!(!visible_on(&areas, 100, 1020, 300)); // 아래로 빠짐
        assert!(!visible_on(&[], 0, 0, 300));
    }

    #[test]
    fn saved_pos_round_trips() {
        let s = serde_json::to_string(&SavedPos { x: -10, y: 20 }).unwrap();
        assert_eq!(serde_json::from_str::<SavedPos>(&s).unwrap(), SavedPos { x: -10, y: 20 });
    }

    #[test]
    fn ring_sound_is_known() {
        assert!(sound::known("ring"));
    }
}
