//! Studio only accepts fixed provider profiles. No shell, caller-supplied paths or flags.
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    env, fs,
    io::{Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, LazyLock, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use uuid::Uuid;

const PANELS: &[&str] = &["search", "story", "knowledge", "source", "assistant"];
fn allowed(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main"
        || window
            .label()
            .strip_prefix("studio-")
            .is_some_and(|id| PANELS.contains(&id))
    {
        Ok(())
    } else {
        Err("허용되지 않은 창입니다.".into())
    }
}

#[tauri::command]
pub async fn studio_window(
    window: WebviewWindow,
    panel: String,
    action: String,
) -> Result<bool, String> {
    allowed(&window)?;
    let label = format!("studio-{panel}");
    if !PANELS.contains(&panel.as_str())
        || (window.label() != "main" && (window.label() != label || action != "close"))
    {
        return Err("허용되지 않은 패널입니다.".into());
    }
    let app = window.app_handle();
    let existing = app.get_webview_window(&label);
    match action.as_str() {
        "status" => return Ok(existing.is_some()),
        "close" => {
            if let Some(w) = existing {
                w.close().map_err(|_| "창 닫기 실패")?;
            }
            return Ok(false);
        }
        "open" => {}
        _ => return Err("지원하지 않는 작업입니다.".into()),
    }
    if let Some(w) = existing {
        let _ = w.set_focus();
    } else {
        WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
            .initialization_script(format!("location.hash = '#/studio-window/{panel}';"))
            .title("Folio · AI 스튜디오")
            .inner_size(690., 770.)
            .min_inner_size(400., 360.)
            .disable_drag_drop_handler()
            .build()
            .map_err(|_| "창 생성 실패")?;
    }
    Ok(true)
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Codex,
    Claude,
    Gemini,
}

pub mod cloud;
const FAILED: &str = "AI 실행 실패. 설치 버전, 로그인 및 사용 한도를 확인하세요.";
const OUTPUT: &str = "AI 응답 형식 또는 크기가 올바르지 않습니다.";
const LIMIT: usize = 1024 * 1024;
type Jobs = HashMap<(String, Uuid), Arc<AtomicBool>>;
static JOBS: LazyLock<Mutex<Jobs>> = LazyLock::new(Default::default);

pub fn cancel_window(label: &str) {
    if let Ok(jobs) = JOBS.lock() {
        for ((owner, _), flag) in jobs.iter() {
            if owner == label {
                flag.store(true, Ordering::Release);
            }
        }
    }
}

fn home() -> Result<PathBuf, String> {
    env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or_else(|| "Windows 사용자 폴더가 필요합니다.".into())
}
#[tauri::command]
pub fn studio_cancel(window: WebviewWindow, id: String) -> Result<(), String> {
    allowed(&window)?;
    let key = (
        window.label().to_owned(),
        Uuid::parse_str(&id).map_err(|_| FAILED)?,
    );
    if let Some(flag) = JOBS.lock().map_err(|_| FAILED)?.get(&key) {
        flag.store(true, Ordering::Release)
    }
    Ok(())
}

type Response = tokio::sync::oneshot::Sender<Value>;
static REPLIES: LazyLock<Mutex<HashMap<(String, Uuid), Response>>> =
    LazyLock::new(Default::default);
struct PendingReply(String, Uuid);
impl Drop for PendingReply {
    fn drop(&mut self) {
        if let Ok(mut map) = REPLIES.lock() {
            map.remove(&(self.0.clone(), self.1));
        }
    }
}
type RetryMap = HashMap<(String, Uuid), Arc<tokio::sync::Notify>>;
static RETRIES: LazyLock<Mutex<RetryMap>> = LazyLock::new(Default::default);
#[tauri::command]
pub fn studio_retry(window: WebviewWindow, id: String) -> Result<(), String> {
    allowed(&window)?;
    let key = (
        window.label().to_owned(),
        Uuid::parse_str(&id).map_err(|_| FAILED)?,
    );
    RETRIES
        .lock()
        .map_err(|_| FAILED)?
        .get(&key)
        .ok_or(FAILED)?
        .notify_one();
    Ok(())
}

pub(super) struct Bridge {
    retry: Arc<tokio::sync::Notify>,
    label: String,
    read_team: bool,
    events: tauri::ipc::Channel<Value>,
}
#[tauri::command]
pub fn studio_reply(
    window: WebviewWindow,
    request: String,
    text: String,
    error: bool,
) -> Result<(), String> {
    allowed(&window)?;
    let key = (
        window.label().to_owned(),
        Uuid::parse_str(&request).map_err(|_| FAILED)?,
    );
    let tx = REPLIES
        .lock()
        .map_err(|_| FAILED)?
        .remove(&key)
        .ok_or(FAILED)?;
    if text.len() > 262144 {
        return Err(OUTPUT.into());
    }
    tx.send(serde_json::json!({"text":text,"error":error}))
        .map_err(|_| FAILED.into())
}

#[tauri::command]
pub async fn studio_generate(
    window: WebviewWindow,
    id: String,
    provider: Provider,
    origin: String,
    profile: String,
    prompt: String,
    consent: bool,
    read_team: bool,
    events: tauri::ipc::Channel<Value>,
) -> Result<(), String> {
    allowed(&window)?;
    if window.app_handle().config().identifier == "com.planningtool.localai1213" {
        return Err("이 빌드에서는 로컬 AI만 사용할 수 있습니다.".into());
    }
    let profile = Uuid::parse_str(&profile).map_err(|_| FAILED)?;
    if !consent || prompt.trim().is_empty() || prompt.len() > 131072 || prompt.contains('\0') {
        return Err("전송 동의와 본문을 확인하세요.".into());
    }
    let key = (
        window.label().to_owned(),
        Uuid::parse_str(&id).map_err(|_| FAILED)?,
    );
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut jobs = JOBS.lock().map_err(|_| FAILED)?;
        if jobs.keys().any(|k| k.0 == key.0) {
            return Err("이미 실행 중입니다.".into());
        }
        jobs.insert(key.clone(), cancel.clone());
    }
    let retry = Arc::new(tokio::sync::Notify::new());
    RETRIES
        .lock()
        .map_err(|_| FAILED)?
        .insert(key.clone(), retry.clone());
    let result = cloud::generate(
        &window,
        provider,
        profile,
        origin,
        prompt,
        cancel,
        Bridge {
            retry,
            label: key.0.clone(),
            read_team,
            events,
        },
    )
    .await;
    RETRIES.lock().map_err(|_| FAILED)?.remove(&key);
    JOBS.lock().map_err(|_| FAILED)?.remove(&key);
    result
}

struct Workspace(PathBuf, Option<fs::File>);
impl Drop for Workspace {
    fn drop(&mut self) {
        drop(self.1.take());
        let _ = fs::remove_dir_all(&self.0);
    }
}
#[cfg(windows)]
fn bind_job(
    child: &std::process::Child,
) -> windows::core::Result<windows::core::Owned<windows::Win32::Foundation::HANDLE>> {
    use std::os::windows::io::AsRawHandle;
    bind_handle(windows::Win32::Foundation::HANDLE(child.as_raw_handle()))
}
#[cfg(windows)]
fn bind_handle(
    child: windows::Win32::Foundation::HANDLE,
) -> windows::core::Result<windows::core::Owned<windows::Win32::Foundation::HANDLE>> {
    use windows::{core::Owned, Win32::System::JobObjects::*};
    // The handle lives for the request. Closing it also stops npm launcher descendants.
    unsafe {
        let job = Owned::new(CreateJobObjectW(None, None)?);
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            *job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as _,
            std::mem::size_of_val(&info) as u32,
        )?;
        AssignProcessToJobObject(*job, child)?;
        Ok(job)
    }
}

fn collect(
    mut cmd: Command,
    prompt: String,
    cancel: Arc<AtomicBool>,
    timeout: Duration,
) -> Result<Vec<u8>, String> {
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    if cancel.load(Ordering::Acquire) {
        return Err("취소했습니다.".into());
    }
    let mut child = cmd.spawn().map_err(|_| FAILED)?;
    #[cfg(windows)]
    let job = bind_job(&child).map_err(|_| {
        let _ = child.kill();
        let _ = child.wait();
        FAILED
    })?;
    let mut input = child.stdin.take().unwrap();
    let output = child.stdout.take().unwrap();
    let writer = thread::spawn(move || input.write_all(prompt.as_bytes()));
    let reader = thread::spawn(move || {
        let mut buf = Vec::new();
        output
            .take((LIMIT + 1) as u64)
            .read_to_end(&mut buf)
            .map(|_| buf)
    });
    let start = Instant::now();
    let status = loop {
        if cancel.load(Ordering::Acquire) {
            break Err("취소했습니다.");
        }
        if start.elapsed() >= timeout {
            break Err("120초 제한 시간을 초과했습니다.");
        }
        match child.try_wait() {
            Ok(Some(s)) if s.success() => break Ok(()),
            Ok(None) => thread::sleep(Duration::from_millis(60)),
            _ => break Err(FAILED),
        }
    };
    #[cfg(windows)]
    drop(job);
    if status.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let sent = writer.join();
    let read = reader.join();
    status?;
    sent.map_err(|_| FAILED)?.map_err(|_| FAILED)?;
    Ok(read.map_err(|_| OUTPUT)?.map_err(|_| OUTPUT)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn closing_window_cancels_its_jobs_and_drops_waiting_replies() {
        let key = ("studio-fixture".to_owned(), Uuid::new_v4());
        let cancel = Arc::new(AtomicBool::new(false));
        JOBS.lock().unwrap().insert(key.clone(), cancel.clone());
        cancel_window("other");
        assert!(!cancel.load(Ordering::Acquire));
        let pending = PendingReply(key.0.clone(), key.1);
        let (tx, mut rx) = tokio::sync::oneshot::channel();
        REPLIES.lock().unwrap().insert(key.clone(), tx);
        cancel_window(&key.0);
        assert!(cancel.load(Ordering::Acquire));
        drop(pending);
        assert!(matches!(
            rx.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Closed)
        ));
        assert!(!REPLIES.lock().unwrap().contains_key(&key));
        JOBS.lock().unwrap().remove(&key);
    }

    #[test]
    fn child_fixture() {
        if env::var("FOLIO_SYNTHETIC_CHILD").is_ok() {
            let mut text = String::new();
            std::io::stdin().read_to_string(&mut text).unwrap();
            if text == "wait" {
                thread::sleep(Duration::from_secs(15))
            }
            println!("echo={text}");
        }
    }
    #[test]
    fn stdin_and_process_limits() {
        let run_child = |text: &str, timeout: Duration, cancel: Arc<AtomicBool>| {
            let mut cmd = Command::new(env::current_exe().unwrap());
            cmd.args(["child_fixture", "--nocapture"])
                .env("FOLIO_SYNTHETIC_CHILD", "1");
            collect(cmd, text.into(), cancel, timeout)
        };
        let flag = Arc::new(AtomicBool::new(false));
        let bytes = run_child("synthetic", Duration::from_secs(5), flag.clone()).unwrap();
        assert!(String::from_utf8_lossy(&bytes).contains("echo=synthetic"));
        assert!(run_child("wait", Duration::from_millis(100), flag.clone())
            .unwrap_err()
            .contains("120"));
        let signal = flag.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(100));
            signal.store(true, Ordering::Release);
        });
        assert!(run_child("wait", Duration::from_secs(4), flag)
            .unwrap_err()
            .contains("취소"));
    }
}
pub mod local;
