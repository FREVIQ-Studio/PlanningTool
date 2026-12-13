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

const LOGIN: &str =
    "공식 CLI에 로그인한 뒤 다시 시도하세요. 기본 위치의 파일 기반 로그인이 필요합니다.";
const FAILED: &str = "CLI 실행 실패. 설치 버전, 로그인 및 사용 한도를 확인하세요.";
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
impl Provider {
    fn model(self) -> &'static str {
        match self {
            Self::Codex => "gpt-5.4",
            Self::Claude => "claude-sonnet-4-6",
            Self::Gemini => "gemini-2.5-pro",
        }
    }
    fn auth(self) -> &'static str {
        match self {
            Self::Codex => ".codex/auth.json",
            Self::Claude => ".claude/.credentials.json",
            Self::Gemini => ".gemini/oauth_creds.json",
        }
    }
    fn program(self) -> Result<Command, String> {
        let base = home()?;
        let npm = base.join("AppData/Roaming/npm/node_modules");
        let (native, script) = match self {
            Self::Codex => (".local/bin/codex.exe", "@openai/codex/bin/codex.js"),
            Self::Claude => (".local/bin/claude.exe", "@anthropic-ai/claude-code/cli.js"),
            Self::Gemini => (".local/bin/gemini.exe", "@google/gemini-cli/dist/index.js"),
        };
        let exe = base.join(native);
        if exe.is_file() {
            return Ok(Command::new(exe));
        }
        let node = env::var_os("ProgramFiles")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .ok_or(FAILED)?
            .join("nodejs/node.exe");
        let entry = npm.join(script);
        if !entry.is_file() || !node.is_file() {
            return Err("기본 위치에 공식 CLI가 없습니다. 사용자 npm 전역 설치 또는 .local/bin 설치를 확인하세요.".into());
        }
        let mut command = Command::new(node);
        command.arg(entry);
        Ok(command)
    }
    fn args(self) -> &'static [&'static str] {
        match self {
            Self::Codex => &[
                "exec",
                "--ephemeral",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "--json",
                "-c",
                "approval_policy=\"never\"",
                "-c",
                "web_search=\"disabled\"",
                "-c",
                "features.shell_tool=false",
                "-c",
                "features.view_image=false",
                "-c",
                "features.multi_agent=false",
                "-c",
                "features.image_generation=false",
                "-c",
                "features.shell_snapshot=false",
                "-c",
                "project_doc_max_bytes=0",
                "-",
            ],
            Self::Claude => &[
                "-p",
                "--tools",
                "",
                "--strict-mcp-config",
                "--mcp-config",
                "{\"mcpServers\":{}}",
                "--no-session-persistence",
                "--disable-slash-commands",
                "--output-format",
                "json",
            ],
            Self::Gemini => &[
                "--output-format",
                "json",
                "-p",
                "Respond only to the supplied text without tools.",
            ],
        }
    }
    fn parse(self, bytes: &[u8]) -> Result<String, String> {
        if bytes.len() > LIMIT {
            return Err(OUTPUT.into());
        }
        let raw = std::str::from_utf8(bytes).map_err(|_| OUTPUT)?;
        let mut answer = None;
        let mut completed = false;
        for line in if matches!(self, Self::Codex) {
            raw.lines().collect::<Vec<_>>()
        } else {
            vec![raw]
        } {
            let obj: Value = serde_json::from_str(line).map_err(|_| OUTPUT)?;
            if obj.get("error").is_some() || obj["is_error"] == true {
                return Err(FAILED.into());
            }
            match self {
                Self::Codex => match obj["type"].as_str() {
                    Some("turn.completed") => completed = true,
                    Some("thread.started" | "turn.started") => {}
                    Some("item.completed" | "item.started") => match obj["item"]["type"].as_str() {
                        Some("agent_message") => {
                            answer = obj["item"]["text"].as_str().map(str::to_owned)
                        }
                        Some("reasoning") => {}
                        _ => return Err(OUTPUT.into()),
                    },
                    _ => return Err(OUTPUT.into()),
                },
                Self::Claude => {
                    completed = obj["subtype"] == "success";
                    answer = obj["result"].as_str().map(str::to_owned)
                }
                Self::Gemini => {
                    completed = obj
                        .pointer("/stats/tools/totalCalls")
                        .and_then(Value::as_u64)
                        .unwrap_or(0)
                        == 0;
                    answer = obj["response"].as_str().map(str::to_owned)
                }
            }
        }
        answer
            .filter(|s| completed && !s.trim().is_empty() && s.len() <= 262144 && !s.contains('\0'))
            .ok_or_else(|| OUTPUT.into())
    }
}

#[tauri::command]
pub fn studio_check(window: WebviewWindow, provider: Provider) -> Result<String, String> {
    allowed(&window)?;
    provider.program()?;
    if !home()?.join(provider.auth()).is_file() {
        return Err(LOGIN.into());
    }
    Ok("CLI와 로그인 파일을 찾았습니다. 로그인 유효성은 전송할 때 확인합니다.".into())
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

#[tauri::command]
pub async fn studio_generate(
    window: WebviewWindow,
    id: String,
    provider: Provider,
    model: String,
    prompt: String,
    consent: bool,
) -> Result<String, String> {
    allowed(&window)?;
    if window.app_handle().config().identifier=="com.planningtool.localai1213" {
        return Err("이 빌드에서는 로컬 AI만 사용할 수 있습니다.".into());
    }
    if !consent
        || model != provider.model()
        || prompt.trim().is_empty()
        || prompt.len() > 131072
        || prompt.contains('\0')
    {
        return Err("전송 동의와 본문을 확인하세요.".into());
    }
    if matches!(provider, Provider::Gemini) && prompt.contains('@') {
        return Err("Gemini 파일 참조 방지를 위해 @ 문자를 제거하세요.".into());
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
    let result = tauri::async_runtime::spawn_blocking(move || run(provider, prompt, cancel)).await;
    JOBS.lock().map_err(|_| FAILED)?.remove(&key);
    result.map_err(|_| FAILED)?
}

struct Workspace(PathBuf, Option<fs::File>);
impl Drop for Workspace {
    fn drop(&mut self) {
        drop(self.1.take());
        let _ = fs::remove_dir_all(&self.0);
    }
}
impl Workspace {
    fn prepare(provider: Provider) -> Result<Self, String> {
        Self::prepare_in(home()?, provider)
    }
    fn prepare_in(base: PathBuf, provider: Provider) -> Result<Self, String> {
        let path = base
            .join("AppData/Local")
            .join(format!("folio-ai-{}", Uuid::new_v4()));
        fs::create_dir(&path).map_err(|_| FAILED)?;
        let mut work = Self(path, None);
        let auth = work.0.join(provider.auth());
        fs::create_dir(auth.parent().unwrap()).map_err(|_| FAILED)?;
        fs::create_dir(work.0.join("empty")).map_err(|_| FAILED)?;
        // Keep the original login untouched. Windows removes the temporary
        // copy when the final handle closes, even on abnormal app shutdown.
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.custom_flags(0x04000000); // FILE_FLAG_DELETE_ON_CLOSE
        }
        let mut file = options.open(auth).map_err(|_| FAILED)?;
        let mut original = fs::File::open(base.join(provider.auth())).map_err(|_| LOGIN)?;
        if matches!(provider, Provider::Codex) {
            // The consent dialog names ChatGPT. Never fall back to API-key billing.
            let login: Value =
                serde_json::from_reader(original.take(1024 * 1024)).map_err(|_| LOGIN)?;
            if login["OPENAI_API_KEY"]
                .as_str()
                .is_some_and(|s| !s.is_empty())
                || !login
                    .pointer("/tokens/access_token")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.is_empty())
            {
                return Err("Codex에서 ChatGPT 계정으로 로그인하세요.".into());
            }
            serde_json::to_writer(&mut file, &login).map_err(|_| LOGIN)?;
        } else {
            std::io::copy(&mut original, &mut file).map_err(|_| LOGIN)?;
        }
        work.1 = Some(file);
        if matches!(provider, Provider::Gemini) {
            let settings = serde_json::json!({
                "security":{"auth":{"selectedType":"oauth-personal"}},
                "tools":{"core":["__folio_no_tools__"]},
                "hooksConfig":{"enabled":false},
                "telemetry":{"enabled":false},
                "general":{"enableAutoUpdate":false}
            });
            fs::write(work.0.join(".gemini/settings.json"), settings.to_string())
                .map_err(|_| FAILED)?;
            let policies = work.0.join(".gemini/policies");
            fs::create_dir(&policies).map_err(|_| FAILED)?;
            let deny = [
                "run_shell_command",
                "read_file",
                "read_many_files",
                "write_file",
                "list_directory",
                "replace",
                "glob",
                "grep_search",
                "search_file_content",
                "web_fetch",
                "google_web_search",
                "save_memory",
                "write_todos",
                "mcp_*",
            ]
            .map(|name| {
                format!("[[rule]]\ntoolName = \"{name}\"\ndecision = \"deny\"\npriority = 999\n")
            })
            .join("\n");
            fs::write(policies.join("folio.toml"), deny).map_err(|_| FAILED)?;
        }
        if matches!(provider, Provider::Claude) {
            fs::write(
                work.0.join(".claude/.claude.json"),
                r#"{"hasCompletedOnboarding":true}"#,
            )
            .map_err(|_| FAILED)?;
        }
        Ok(work)
    }
}

#[cfg(windows)]
fn bind_job(
    child: &std::process::Child,
) -> windows::core::Result<windows::core::Owned<windows::Win32::Foundation::HANDLE>> {
    use std::os::windows::io::AsRawHandle;
    use windows::{
        core::Owned,
        Win32::{Foundation::HANDLE, System::JobObjects::*},
    };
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
        AssignProcessToJobObject(*job, HANDLE(child.as_raw_handle()))?;
        Ok(job)
    }
}

fn run(provider: Provider, prompt: String, cancel: Arc<AtomicBool>) -> Result<String, String> {
    let mut cmd = provider.program()?;
    let work = Workspace::prepare(provider)?;
    cmd.env_clear();
    for key in [
        "SystemRoot",
        "WINDIR",
        "ProgramFiles",
        "COMSPEC",
        "PROCESSOR_ARCHITECTURE",
    ] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    for key in [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
    ] {
        cmd.env(key, &work.0);
    }
    cmd.env("CODEX_HOME", work.0.join(".codex"))
        .env("GEMINI_CLI_HOME", &work.0)
        .env("CLAUDE_CONFIG_DIR", work.0.join(".claude"))
        .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
        .env("CI", "true")
        .current_dir(work.0.join("empty"))
        .args(provider.args())
        .args(["--model", provider.model()]);
    let bytes = collect(cmd, prompt, cancel, Duration::from_secs(120))?;
    provider.parse(&bytes)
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
    fn temporary_login_is_readable_and_removed() {
        let base = env::current_dir()
            .unwrap()
            .join(format!("fixture-{}", Uuid::new_v4()));
        fs::create_dir_all(base.join("AppData/Local")).unwrap();
        let fixture = Workspace(base.clone(), None);
        for provider in [Provider::Claude, Provider::Gemini, Provider::Codex] {
            let auth = fixture.0.join(provider.auth());
            fs::create_dir(auth.parent().unwrap()).unwrap();
            let sample = r#"{"tokens":{"access_token":"synthetic"}}"#;
            fs::write(&auth, sample).unwrap();
            let work = Workspace::prepare_in(base.clone(), provider).unwrap();
            let path = work.0.clone();
            assert_eq!(
                fs::read_to_string(path.join(provider.auth())).unwrap(),
                sample
            );
            drop(work);
            assert!(!path.exists());
            assert!(auth.exists());
        }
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
    #[test]
    fn validates_results() {
        assert_eq!(Provider::Codex.parse(b"{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"ok\"}}\n{\"type\":\"turn.completed\"}").unwrap(),"ok");
        assert!(Provider::Codex
            .parse(br#"{"type":"item.started","item":{"type":"command_execution"}}"#)
            .is_err());
        assert!(Provider::Claude
            .parse(br#"{"subtype":"success","result":"ok"}"#)
            .is_ok());
        assert!(Provider::Gemini.parse(br#"{"response":"ok"}"#).is_ok());
        for provider in [Provider::Claude, Provider::Gemini, Provider::Codex] {
            assert!(provider.parse(b"{}").is_err());
            assert!(provider.parse(&vec![1; LIMIT + 1]).is_err());
            assert!(provider.parse(b"not json").is_err());
        }
        assert!(serde_json::from_str::<Provider>("\"cmd\"").is_err());
    }
}

pub mod local;
