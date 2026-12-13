//! Folio 알림 창 (0.6.3). Windows 토스트 대신 Folio가 직접 띄우는 작은 창이다.
//! - 화면 오른쪽 아래(작업 표시줄 위)에 뜨고, 항상 위에 있고, 테두리가 없고, 누르기 전에는 초점을 가져가지 않는다.
//! - 여러 건은 위로 쌓인다(최대 MAX_CARDS). 몇 초 뒤 사라지고, 마우스를 올리면 남는다(창 쪽 notify.html이 맡는다).
//! - 모양은 세 가지(글래스·소프트 모던·미니멀 슬릭, 이 PC·사용자 설정). 소프트 모던의 빠른 답장·읽음 처리는 chat 모듈 명령이 한다.
//! - 누르면 본 창을 앞으로 가져와 그 경로로 이동한다(desktop-notification-open, 토스트와 같은 이벤트).
//! - Windows 방해 금지·집중 모드에 막히지 않는다. 0.6.2까지 토스트는 방해 금지가 켜진 PC에서 알림 센터에만 쌓였다.
//! - 본 창이 트레이로 숨어 있어도 뜬다: 창은 시작할 때 따로 만들어 두고, 보이기·자리 잡기는 Rust가 Win32로 직접 한다.
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::sound;

pub const LABEL: &str = "notify";
pub const ADD_EVENT: &str = "popup://add";
pub const STYLE_EVENT: &str = "popup://style";
pub const CLEAR_EVENT: &str = "popup://clear";
pub const MAX_CARDS: usize = 5;
/// 창 너비(CSS px). 카드 376px + 양쪽 8px. 창은 투명하고 창 그림자도 없다(카드 바깥 그림자도 두지 않는다). 높이는 창 안 내용이 알려 준다
pub const WIDTH: f64 = 392.0;
const MARGIN: f64 = 8.0;
const CARD_GUESS: f64 = 104.0;
pub const STYLES: [&str; 3] = ["glass", "soft", "minimal"];
/// 알림 창 색: 앱 테마 따라가기 · 화이트 · 다크
pub const TONES: [&str; 3] = ["app", "light", "dark"];

/// 메신저 알림이 가리키는 메시지(빠른 답장·읽음 처리에 쓴다)
#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
pub struct ChatRef {
    pub channel_id: u64,
    pub message_id: u64,
    pub thread_root_id: Option<u64>,
}

/// 띄울 알림. kind: mention · dm · reply(스레드 답글) · message(채널) · folio(Folio 알림함) · info(안내, 소리 없음)
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Notice {
    pub kind: String,
    pub title: String,
    pub body: String,
    pub path: Option<String>,
    /// 아바타 글자(보낸 사람). 없으면 Folio 표시
    pub author: Option<String>,
    /// 채널 표시("#기획", "DM", "#기획 · 스레드")
    pub channel: Option<String>,
    pub chat: Option<ChatRef>,
    /// 설정 화면의 미리 보기(답장·읽음 처리를 보내지 않는다)
    pub test: bool,
    /// Folio 알림함의 @멘션(카드 종류는 folio 그대로). 막는 동안 멘션만 통과시킬 때 본다
    pub mention: bool,
}

/// 알림을 지금 띄울지. 정하는 곳은 app/src/notify/gate.ts 하나이고 여기서는 그 결과만 지킨다(true면 통과)
#[derive(Debug, Clone, Copy, PartialEq, serde::Deserialize)]
pub struct Gate {
    pub popup: bool,
    pub mention: bool,
    pub ring: bool,
    /// 이미 떠 있는 카드도 내린다
    pub clear: bool,
}

impl Default for Gate {
    fn default() -> Self {
        Gate { popup: true, mention: true, ring: true, clear: false }
    }
}

impl Gate {
    pub fn admits(&self, kind: &str, mention: bool) -> bool {
        self.popup || (self.mention && (mention || kind == "mention"))
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Card {
    pub id: u64,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub path: Option<String>,
    pub author: Option<String>,
    pub channel: Option<String>,
    pub chat: Option<ChatRef>,
    pub test: bool,
    pub at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, serde::Deserialize)]
pub struct SoundPrefs {
    /// 채널 메시지·스레드 답글·Folio 알림
    pub regular: String,
    /// 멘션·DM
    pub important: String,
    pub volume: u8,
}

impl Default for SoundPrefs {
    fn default() -> Self {
        SoundPrefs { regular: "pop".into(), important: "chime".into(), volume: 70 }
    }
}

/// 이 카드에 낼 소리. None이면 소리 없음
pub fn sound_for<'a>(kind: &str, p: &'a SoundPrefs) -> Option<&'a str> {
    let id = match kind {
        "mention" | "dm" => p.important.as_str(),
        "message" | "reply" | "folio" => p.regular.as_str(),
        _ => return None,
    };
    (id != sound::NONE && sound::known(id) && p.volume > 0).then_some(id)
}

/// 서버 알림 종류 → 카드 종류
pub fn kind_of(notification_kind: &str) -> &'static str {
    match notification_kind {
        "mention" => "mention",
        "dm" => "dm",
        "thread_reply" => "reply",
        _ => "message",
    }
}

#[derive(Default)]
pub struct PopupState {
    next: AtomicU64,
    /// 창 쪽이 마지막으로 알린 높이(CSS px, f64 비트). 0이면 숨어 있다
    height: AtomicU64,
    cards: Mutex<VecDeque<Card>>,
    sound: Mutex<SoundPrefs>,
    style: Mutex<Option<String>>,
    tone: Mutex<Option<String>>,
    /// 지금 사용자 이름. 서버 미리보기는 멘션의 @를 빼므로 알림 창이 이 이름을 멘션 칩으로 보인다
    me: Mutex<Option<String>>,
    gate: Mutex<Gate>,
}

/// 알림 창 모양·색과 사용자 이름(popup_style)
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Look {
    pub style: String,
    pub tone: String,
    pub me: Option<String>,
}

impl PopupState {
    fn cards(&self) -> std::sync::MutexGuard<'_, VecDeque<Card>> {
        self.cards.lock().unwrap_or_else(|p| p.into_inner())
    }
    pub fn sound(&self) -> SoundPrefs {
        self.sound.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }
    pub fn gate(&self) -> Gate {
        *self.gate.lock().unwrap_or_else(|p| p.into_inner())
    }
    /// 막을지를 바꾼다. 떠 있는 카드를 내려야 하면 비우고 true
    pub fn set_gate(&self, gate: Gate) -> bool {
        *self.gate.lock().unwrap_or_else(|p| p.into_inner()) = gate;
        if gate.clear {
            self.cards().clear();
        }
        gate.clear
    }
    /// 카드를 더한다. 넘치면 오래된 것부터 뺀다
    pub fn push(&self, n: Notice) -> Card {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let at_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let card = Card {
            id,
            kind: n.kind,
            title: crate::clean_text(&n.title, 100),
            body: crate::clean_text(&n.body, 200),
            path: n.path.filter(|p| crate::app_path_ok(p)),
            author: n.author.map(|a| crate::clean_text(&a, 40)).filter(|a| !a.is_empty()),
            channel: n.channel.map(|c| crate::clean_text(&c, 60)).filter(|c| !c.is_empty()),
            chat: n.chat,
            test: n.test,
            at_ms,
        };
        let mut cards = self.cards();
        cards.push_back(card.clone());
        while cards.len() > MAX_CARDS {
            cards.pop_front();
        }
        card
    }
    pub fn take(&self, id: u64) -> Option<Card> {
        let mut cards = self.cards();
        let i = cards.iter().position(|c| c.id == id)?;
        cards.remove(i)
    }
    pub fn list(&self) -> Vec<Card> {
        self.cards().iter().cloned().collect()
    }
    pub fn get(&self, id: u64) -> Option<Card> {
        self.cards().iter().find(|c| c.id == id).cloned()
    }
    pub fn look(&self) -> Look {
        Look {
            style: self.style.lock().unwrap_or_else(|p| p.into_inner()).clone().unwrap_or_else(|| STYLES[0].to_string()),
            tone: self.tone.lock().unwrap_or_else(|p| p.into_inner()).clone().unwrap_or_else(|| TONES[0].to_string()),
            me: self.me.lock().unwrap_or_else(|p| p.into_inner()).clone(),
        }
    }
    pub fn set_look(&self, style: &str, tone: &str, me: Option<&str>) -> Result<Look, String> {
        if !STYLES.contains(&style) {
            return Err("모르는 알림 모양입니다".into());
        }
        if !TONES.contains(&tone) {
            return Err("모르는 알림 색입니다".into());
        }
        *self.style.lock().unwrap_or_else(|p| p.into_inner()) = Some(style.to_string());
        *self.tone.lock().unwrap_or_else(|p| p.into_inner()) = Some(tone.to_string());
        *self.me.lock().unwrap_or_else(|p| p.into_inner()) = me.map(|m| crate::clean_text(m, 40)).filter(|m| !m.is_empty());
        Ok(self.look())
    }
}

/// 작업 영역(물리 px) 오른쪽 아래에 놓을 창 자리 (x, y, 너비, 높이)
pub fn layout(work: (i32, i32, u32, u32), scale: f64, height_css: f64) -> (i32, i32, i32, i32) {
    let (wx, wy, ww, wh) = work;
    let w = (WIDTH * scale).round() as i32;
    let max_h = wh as i32 - (2.0 * MARGIN * scale) as i32;
    let h = ((height_css * scale).round() as i32).clamp(1, max_h.max(1));
    let m = (MARGIN * scale).round() as i32;
    (wx + ww as i32 - w - m, wy + wh as i32 - h - m, w, h)
}

/// 시작할 때 숨은 알림 창을 만든다. 본 창과 같은 WebView2 환경 인자를 써야 한다(다르면 만들지 못한다)
pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let args = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .and_then(|w| w.additional_browser_args.clone());
    let mut b = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("notify.html".into()))
        .title("Folio 알림")
        .inner_size(WIDTH, CARD_GUESS)
        .visible(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .focusable(false);
    if let Some(a) = args {
        b = b.additional_browser_args(&a);
    }
    b.build()?;
    Ok(())
}

/// 알림 하나를 띄운다(어느 스레드에서 불러도 된다)
pub fn show(app: &AppHandle, n: Notice) {
    show_with(app, n, true);
}

fn show_with(app: &AppHandle, n: Notice, with_sound: bool) {
    let state = app.state::<PopupState>();
    // 설정 화면에서 직접 누른 미리 보기는 막지 않는다
    if !n.test && !state.gate().admits(&n.kind, n.mention) {
        return;
    }
    let (kind, test) = (n.kind.clone(), n.test);
    let card = state.push(n);
    let n = state.list().len();
    let _ = app.emit_to(LABEL, ADD_EVENT, &card);
    // 창 쪽이 높이를 알려 오기 전에 어림 높이로 먼저 보인다(창이 늦게 그려도 알림은 뜬다)
    let last = f64::from_bits(state.height.load(Ordering::Relaxed));
    place(app, if last > 0.0 { (last + CARD_GUESS).min(n as f64 * (CARD_GUESS + 40.0)) } else { n as f64 * CARD_GUESS + 8.0 });
    // 띄우는 사이에 화면 공유가 시작됐으면 도로 내린다
    if !test && state.gate().clear {
        state.take(card.id);
        take_down(app);
        return;
    }
    let prefs = state.sound();
    if let Some(id) = sound_for(&kind, &prefs).filter(|_| with_sound) {
        sound::play(id, prefs.volume);
    }
}

fn work_area(app: &AppHandle) -> Option<((i32, i32, u32, u32), f64)> {
    let m = app.primary_monitor().ok().flatten()?;
    let a = m.work_area();
    Some(((a.position.x, a.position.y, a.size.width, a.size.height), m.scale_factor()))
}

/// 높이(CSS px)에 맞춰 오른쪽 아래에 보인다. 0이면 숨긴다. 초점은 가져가지 않는다
pub fn place(app: &AppHandle, height_css: f64) {
    let Some(w) = app.get_webview_window(LABEL) else { return };
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE};
        let Ok(raw) = w.hwnd() else { return };
        let hwnd = HWND(raw.0 as _);
        unsafe {
            if height_css <= 0.0 {
                let _ = ShowWindow(hwnd, SW_HIDE);
                return;
            }
            let Some((work, scale)) = work_area(app) else { return };
            let (x, y, cw, ch) = layout(work, scale, height_css);
            let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), x, y, cw, ch, SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (w, height_css);
    }
}

// ── 명령(알림 창 notify.html이 부른다. 설정 화면은 소리 명령만) ──────────────
#[tauri::command]
pub fn popup_cards(state: tauri::State<'_, PopupState>) -> Vec<Card> {
    state.list()
}

/// 창 안 내용 높이(CSS px). 0이면 숨긴다
#[tauri::command]
pub fn popup_layout(app: AppHandle, state: tauri::State<'_, PopupState>, height: f64) {
    if height.is_finite() {
        // 카드를 막 내렸는데 그 전에 보낸 높이가 늦게 오면 빈 창이 다시 뜬다
        let h = if state.gate().clear && state.cards().is_empty() { 0.0 } else { height.clamp(0.0, 2000.0) };
        state.height.store(h.to_bits(), Ordering::Relaxed);
        place(&app, h);
    }
}

#[tauri::command]
pub fn popup_dismiss(state: tauri::State<'_, PopupState>, id: u64) {
    state.take(id);
}

/// 카드를 누름: 본 창을 앞으로 가져와 그 경로로 이동한다
#[tauri::command]
pub fn popup_open(app: AppHandle, state: tauri::State<'_, PopupState>, id: u64) {
    let card = state.take(id);
    crate::show_main(&app);
    if let Some(p) = card.and_then(|c| c.path) {
        let _ = app.emit_to("main", crate::OPEN_EVENT, p);
    }
}

/// 알림 소리 설정(이 PC·이 사용자). 화면이 시작할 때와 바꿀 때 보낸다
#[tauri::command]
pub fn notify_set_sound(state: tauri::State<'_, PopupState>, prefs: SoundPrefs) -> Result<(), String> {
    if !sound::known(&prefs.regular) || !sound::known(&prefs.important) {
        return Err("모르는 소리입니다".into());
    }
    *state.sound.lock().unwrap_or_else(|p| p.into_inner()) = SoundPrefs { volume: prefs.volume.min(100), ..prefs };
    Ok(())
}

/// 미리 듣기
#[tauri::command]
pub fn notify_preview_sound(id: String, volume: u8) -> Result<(), String> {
    if !sound::known(&id) {
        return Err("모르는 소리입니다".into());
    }
    sound::play(&id, volume);
    Ok(())
}

/// 알림 창 모양과 색(이 PC·이 사용자). 화면이 시작할 때와 바꿀 때 보낸다. 떠 있는 카드도 바로 바뀐다
#[tauri::command]
pub fn notify_set_style(app: AppHandle, state: tauri::State<'_, PopupState>, style: String, tone: String, me: Option<String>) -> Result<(), String> {
    let look = state.set_look(&style, &tone, me.as_deref())?;
    let _ = app.emit_to(LABEL, STYLE_EVENT, look);
    Ok(())
}

/// 알림을 막을지(본 창이 정해 바뀔 때마다 보낸다). 화면 공유가 시작되면 떠 있는 카드도 바로 내린다
#[tauri::command]
pub fn notify_set_gate(app: AppHandle, state: tauri::State<'_, PopupState>, gate: Gate) {
    if state.set_gate(gate) {
        take_down(&app);
    }
}

/// 떠 있는 알림 창을 바로 숨긴다(카드 목록은 이미 비웠다)
fn take_down(app: &AppHandle) {
    let _ = app.emit_to(LABEL, CLEAR_EVENT, ());
    app.state::<PopupState>().height.store(0, Ordering::Relaxed);
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.set_focusable(false); // 답장을 쓰던 중이었을 수 있다
    }
    place(app, 0.0);
}

#[tauri::command]
pub fn popup_style(state: tauri::State<'_, PopupState>) -> Look {
    state.look()
}

/// 빠른 답장 입력: 그동안만 알림 창이 초점을 받는다(평소에는 초점을 가져가지 않는다)
#[tauri::command]
pub fn popup_focus(app: AppHandle, on: bool) {
    let Some(w) = app.get_webview_window(LABEL) else { return };
    let _ = w.set_focusable(on);
    if on {
        // 초점을 가져가지 않는 창(WS_EX_NOACTIVATE)을 눌러도 Windows는 이 프로세스에 앞으로 나설 권한을 주지 않는다.
        // 앞 창의 입력 스레드에 잠깐 붙어서 앞으로 가져온 다음 웹뷰에 초점을 준다(이렇게 하지 않으면 타자가 앞 창으로 간다)
        #[cfg(windows)]
        bring_to_front(&w);
        let _ = w.set_focus();
    }
}

#[cfg(windows)]
fn bring_to_front(w: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::WindowsAndMessaging::{BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow};
    let Ok(raw) = w.hwnd() else { return };
    let hwnd = HWND(raw.0 as _);
    unsafe {
        let fg = GetForegroundWindow();
        let me = GetCurrentThreadId();
        let theirs = GetWindowThreadProcessId(fg, None);
        let attached = theirs != 0 && theirs != me && AttachThreadInput(me, theirs, true).as_bool();
        let _ = BringWindowToTop(hwnd);
        let _ = SetForegroundWindow(hwnd);
        if attached {
            let _ = AttachThreadInput(me, theirs, false);
        }
    }
}

/// 설정 화면의 "테스트 알림"
#[tauri::command]
pub fn popup_test(app: AppHandle) {
    show(&app, Notice {
        kind: "folio".into(),
        title: "Folio 알림 테스트".into(),
        body: "이렇게 오른쪽 아래에 뜹니다. 누르면 알림함이 열립니다.".into(),
        path: Some("/notifications".into()),
        test: true,
        ..Default::default()
    });
}

/// 미리 보기 카드(멘션·DM·스레드 답글). 답장·읽음 처리는 보내지 않는다
pub fn samples(me: &str) -> Vec<Notice> {
    let me = if me.trim().is_empty() { "나".to_string() } else { crate::clean_text(me, 40) };
    let s = |kind: &str, channel: &str, body: String| Notice {
        kind: kind.into(),
        title: "알림 미리 보기".into(),
        body,
        path: Some("/chat".into()),
        author: Some("Folio".into()),
        channel: Some(channel.into()),
        chat: None,
        test: true,
        mention: false,
    };
    vec![
        s("reply", "#알림-미리보기 · 스레드", format!("@{me} 남겨 주신 스레드에 새 답글이 왔습니다. 눌러서 바로 확인하세요.")),
        s("dm", "DM", "이렇게 1:1 메시지가 화면 오른쪽 아래에 뜹니다.".into()),
        s("mention", "#알림-미리보기", format!("@{me} 이 모양으로 멘션 알림이 뜹니다. 마우스를 올리면 사라지지 않습니다.")),
    ]
}

/// 설정 화면의 "알림 모양 미리 보기": 세 종류를 차례로 쌓는다(소리는 한 번)
#[tauri::command]
pub fn popup_preview(app: AppHandle, me: Option<String>) {
    for (i, n) in samples(me.as_deref().unwrap_or("")).into_iter().enumerate() {
        show_with(&app, n, i == 0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stack_keeps_newest_and_cleans_text() {
        let s = PopupState::default();
        let chat = ChatRef { channel_id: 1, message_id: 2, thread_root_id: None };
        for n in 0..8 {
            s.push(Notice {
                kind: "message".into(), title: format!("제목{n}\n"), body: "본문".into(), path: Some("/chat/c/1?m=2".into()),
                author: Some("김기획".into()), channel: Some("#기획\n".into()), chat: Some(chat), ..Default::default()
            });
        }
        let l = s.list();
        assert_eq!(l.len(), MAX_CARDS);
        assert_eq!(l[0].title, "제목3");
        assert_eq!(l[0].channel.as_deref(), Some("#기획"));
        assert_eq!(l[4].id, 8);
        assert_eq!(s.get(8).unwrap().chat, Some(chat));
        assert_eq!(s.take(8).unwrap().path.as_deref(), Some("/chat/c/1?m=2"));
        assert!(s.take(8).is_none() && s.get(8).is_none());
        let bad = s.push(Notice { kind: "folio".into(), title: "t".into(), body: "b".into(), path: Some("https://evil".into()), author: Some("  ".into()), ..Default::default() });
        assert_eq!(bad.path, None);
        assert_eq!(bad.author, None);
        assert_eq!(bad.chat, None);
    }

    #[test]
    fn sounds_follow_kind_and_prefs() {
        let p = SoundPrefs::default();
        assert_eq!(sound_for("mention", &p), Some("chime"));
        assert_eq!(sound_for("dm", &p), Some("chime"));
        assert_eq!(sound_for("message", &p), Some("pop"));
        assert_eq!(sound_for("folio", &p), Some("pop"));
        assert_eq!(sound_for("info", &p), None);
        let off = SoundPrefs { regular: "none".into(), ..p.clone() };
        assert_eq!(sound_for("message", &off), None);
        assert_eq!(sound_for("dm", &off), Some("chime"));
        assert_eq!(sound_for("dm", &SoundPrefs { volume: 0, ..p.clone() }), None);
        assert_eq!(sound_for("reply", &p), Some("pop"));
        assert_eq!(kind_of("thread_reply"), "reply");
        assert_eq!(kind_of("channel_all"), "message");
        assert_eq!(kind_of("dm"), "dm");
    }

    #[test]
    fn gate_blocks_and_clears() {
        let s = PopupState::default();
        assert!(s.gate().admits("dm", false) && s.gate().ring);
        s.push(Notice { kind: "dm".into(), title: "t".into(), ..Default::default() });
        // 멘션만 통과(떠 있는 카드는 그대로)
        assert!(!s.set_gate(Gate { popup: false, mention: true, ring: true, clear: false }));
        assert!(s.gate().admits("mention", false) && s.gate().admits("folio", true));
        assert!(!s.gate().admits("dm", false) && !s.gate().admits("folio", false) && !s.gate().admits("info", false));
        assert_eq!(s.list().len(), 1);
        // 화면 공유: 모두 막고 떠 있는 카드도 비운다
        let g: Gate = serde_json::from_str(r#"{"popup":false,"mention":false,"ring":false,"clear":true}"#).unwrap();
        assert!(s.set_gate(g));
        assert!(s.list().is_empty() && !s.gate().admits("mention", true) && !s.gate().ring);
        assert!(!s.set_gate(Gate::default()) && s.gate().admits("folio", false));
    }

    #[test]
    fn sits_bottom_right_of_work_area() {
        // 1920x1040 작업 영역(작업 표시줄 40px), 배율 1
        assert_eq!(layout((0, 0, 1920, 1040), 1.0, 200.0), (1920 - 392 - 8, 1040 - 200 - 8, 392, 200));
        // 배율 1.5, 왼쪽 모니터가 음수 자리
        let (x, y, w, h) = layout((-2560, 0, 2560, 1400), 1.5, 100.0);
        assert_eq!((w, h), (588, 150));
        assert_eq!(x, -2560 + 2560 - 588 - 12);
        assert_eq!(y, 1400 - 150 - 12);
        // 너무 높으면 작업 영역 안으로 줄인다
        assert_eq!(layout((0, 0, 1920, 600), 1.0, 5000.0).3, 600 - 16);
    }

    #[test]
    fn previews_cover_three_kinds_without_chat() {
        let v = samples("김민성");
        assert_eq!(v.iter().map(|n| n.kind.as_str()).collect::<Vec<_>>(), ["reply", "dm", "mention"]);
        assert!(v.iter().all(|n| n.test && n.chat.is_none()));
        assert!(v[2].body.starts_with("@김민성 "));
        assert!(samples("")[0].body.starts_with("@나 "));
        let s = PopupState::default();
        assert_eq!(s.look(), Look { style: "glass".into(), tone: "app".into(), me: None });
        assert_eq!(s.set_look("minimal", "light", Some(" 김민성\n")).unwrap(), Look { style: "minimal".into(), tone: "light".into(), me: Some("김민성".into()) });
        assert!(s.set_look("neon", "dark", None).is_err());
        assert!(s.set_look("soft", "neon", None).is_err());
        assert_eq!((s.look().style.as_str(), s.look().tone.as_str()), ("minimal", "light"));
        assert_eq!(s.set_look("soft", "dark", Some("  ")).unwrap().me, None);
    }

    #[test]
    fn popup_window_uses_main_window_browser_args() {
        // 같은 프로세스의 WebView2는 환경 인자가 같아야 한다. 알림 창은 본 창 설정을 그대로 읽는다
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let args = conf["app"]["windows"][0]["additionalBrowserArgs"].as_str().unwrap();
        // Tauri 기본 인자를 지키고, 숨은 창의 타이머를 늦추지 않는다(재확인·동기화). 가려진 창을 보이는 것으로 치는
        // --disable-backgrounding-occluded-windows는 쓰지 않는다: 트레이에 숨은 채 열린 채널을 읽음 처리하게 된다
        assert!(args.starts_with("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,IntensiveWakeUpThrottling "));
        assert!(args.contains("--disable-background-timer-throttling"));
        assert!(!args.contains("occluded"));
    }
}
