//! Interactive vendor programs own the console and authentication. Only the
//! bundled pt child can read a reviewed request or submit a draft over IPC.
use super::*;
use serde_json::json;
use std::path::Path;
#[cfg(windows)]
mod console;

const INSTALL: &str = "AI 연결 설정에서 공식 프로그램을 설치하세요.";
const LOGIN: &str = "AI 연결 설정에서 구독 계정으로 로그인하세요.";
const CANCEL: &str = "취소했습니다.";
const TIMEOUT: &str = "120초가 지났습니다. 다시 시도하세요.";
const TEAM: &str =
    "현재 팀 계정과 연결할 수 없습니다. Folio에 다시 로그인하고 같은 버전의 pt를 확인하세요.";

impl Provider {
    fn binary(self) -> &'static str {
        match self {
            Self::Claude => "claude.exe",
            Self::Codex => "codex.exe",
            Self::Gemini => "agy.exe",
        }
    }
    fn program(self) -> Option<PathBuf> {
        let local = PathBuf::from(env::var_os("LOCALAPPDATA")?);
        let base = home().ok()?;
        let paths = [
            base.join(".local/bin").join(self.binary()),
            local.join(match self {
                Self::Claude => "Programs/Claude/claude.exe",
                Self::Codex => "Programs/OpenAI/Codex/bin/codex.exe",
                Self::Gemini => "agy/bin/agy.exe",
            }),
        ];
        paths
            .into_iter()
            .find(|p| p.is_absolute() && p.is_file())
            .or_else(|| {
                env::split_paths(&env::var_os("PATH")?)
                    .filter(|d| d.is_absolute())
                    .map(|d| d.join(self.binary()))
                    .find(|p| p.is_file() && signed(p, self))
            })
    }
    fn status(self) -> &'static [&'static str] {
        match self {
            Self::Claude => &["auth", "status", "--json"],
            Self::Codex => &["login", "status"],
            Self::Gemini => &["login", "--status"],
        }
    }
    fn login(self) -> &'static [&'static str] {
        match self {
            Self::Claude => &["auth", "login"],
            _ => &["login"],
        }
    }
}
fn hidden(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
}
fn signed(path: &Path, p: Provider) -> bool {
    let Some(root) = env::var_os("SystemRoot") else {
        return false;
    };
    let mut cmd =
        Command::new(PathBuf::from(root).join("System32/WindowsPowerShell/v1.0/powershell.exe"));
    let publisher = match p {
        Provider::Claude => "Anthropic, PBC",
        Provider::Codex => "OpenAI OpCo, LLC",
        Provider::Gemini => "Google LLC",
    };
    hidden(&mut cmd);
    cmd.env("FOLIO_CANDIDATE",path).env("FOLIO_PUBLISHER",publisher)
 .args(["-NoProfile","-NonInteractive","-Command",r#"$s=Get-AuthenticodeSignature -LiteralPath $env:FOLIO_CANDIDATE; if($s.Status -ne 'Valid' -or $s.SignerCertificate.GetNameInfo('SimpleName',$false) -ne $env:FOLIO_PUBLISHER){exit 1}"#])
 .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s|s.success())
}
fn status(p: Provider, exe: &Path, flag: &AtomicBool) -> Result<Value, String> {
    let mut cmd = Command::new(exe);
    hidden(&mut cmd);
    let mut child = cmd
        .args(p.status())
        .current_dir(env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| FAILED)?;
    let start = Instant::now();
    loop {
        if flag.load(Ordering::Acquire) || start.elapsed() > Duration::from_secs(15) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(if flag.load(Ordering::Acquire) {
                CANCEL
            } else {
                "로그인 확인 시간이 초과됐습니다."
            }
            .into());
        }
        if child.try_wait().map_err(|_| FAILED)?.is_some() {
            break;
        }
        thread::sleep(Duration::from_millis(60));
    }
    let out = child.wait_with_output().map_err(|_| FAILED)?;
    parse_status(p, out.status.success(), &out.stdout, &out.stderr)
}
fn parse_status(p: Provider, success: bool, stdout: &[u8], stderr: &[u8]) -> Result<Value, String> {
    // Never propagate vendor output, including diagnostics that can contain credentials.
    let mut account = None;
    let connected = success
        && match p {
            Provider::Gemini => true,
            Provider::Codex => [stdout, stderr].iter().any(|v| {
                String::from_utf8_lossy(v)
                    .to_ascii_lowercase()
                    .contains("chatgpt")
            }),
            Provider::Claude => {
                let v: Value = serde_json::from_slice(stdout).map_err(|_| FAILED)?;
                account = v["email"]
                    .as_str()
                    .filter(|s| s.contains('@') && s.len() <= 254)
                    .map(str::to_owned);
                v["loggedIn"] == true && v["authMethod"] == "claude.ai"
            }
        };
    Ok(json!({"installed":true,"connected":connected,"account":account.filter(|_|connected)}))
}

#[tauri::command]
pub async fn studio_check(
    window: WebviewWindow,
    id: String,
    provider: Provider,
    action: String,
) -> Result<Value, String> {
    if window.label() != "main"
        || window.app_handle().config().identifier == "com.planningtool.localai1213"
        || !matches!(action.as_str(), "status" | "login")
    {
        return Err(FAILED.into());
    }
    let key = (
        window.label().to_owned(),
        Uuid::parse_str(&id).map_err(|_| FAILED)?,
    );
    let flag = Arc::new(AtomicBool::new(false));
    {
        let mut jobs = JOBS.lock().map_err(|_| FAILED)?;
        if jobs.contains_key(&key) {
            return Err(FAILED.into());
        }
        jobs.insert(key.clone(), flag.clone());
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        let Some(exe) = provider.program() else {
            return Ok(json!({"installed":false,"connected":false}));
        };
        if action == "login" {
            #[cfg(windows)]
            console::login(&exe, provider, &flag)?;
            #[cfg(not(windows))]
            return Err(INSTALL.into());
        }
        status(provider, &exe, &flag)
    })
    .await;
    JOBS.lock().map_err(|_| FAILED)?.remove(&key);
    result.map_err(|_| FAILED)?
}

#[cfg(windows)]
pub(super) async fn generate(
    window: &WebviewWindow,
    p: Provider,
    profile: Uuid,
    origin: String,
    prompt: String,
    flag: Arc<AtomicBool>,
) -> Result<String, String> {
    let pt = crate::cli_exe(window.app_handle()).ok_or(TEAM)?;
    tauri::async_runtime::spawn_blocking(move || {
        let exe = p.program().ok_or(INSTALL)?;
        if status(p, &exe, &flag)?["connected"] != true {
            return Err(LOGIN.to_string());
        }
        let info = crate::run_cli_json(&pt, &["__folio-origin"]).map_err(|_| TEAM)?;
        check_origin(&info, &origin, profile)?;
        let storage = if info["server"] == true {
            "folio-server-session"
        } else {
            "planningtool-session"
        };
        if !active(storage, profile) {
            return Err(TEAM.into());
        }
        tauri::async_runtime::block_on(console::run(
            exe, pt, p, profile, storage, origin, prompt, flag,
        ))
    })
    .await
    .map_err(|_| FAILED)?
}

fn active(storage: &str, profile: Uuid) -> bool {
    crate::secure_get(storage.to_owned())
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .is_some_and(|s| s["user"]["id"] == profile.to_string())
}
#[cfg(not(windows))]
pub(super) async fn generate(
    _: &WebviewWindow,
    _: Provider,
    _: Uuid,
    _: String,
    _: String,
    _: Arc<AtomicBool>,
) -> Result<String, String> {
    Err(INSTALL.into())
}

#[tauri::command]
pub async fn studio_team(
    window: WebviewWindow,
    profile: String,
    origin: String,
) -> Result<bool, String> {
    allowed(&window)?;
    let profile = Uuid::parse_str(&profile).map_err(|_| TEAM)?;
    let pt = crate::cli_exe(window.app_handle()).ok_or(TEAM)?;
    tauri::async_runtime::spawn_blocking(move || {
        let info = crate::run_cli_json(&pt, &["__folio-origin"]).map_err(|_| TEAM)?;
        check_origin(&info, &origin, profile)
    })
    .await
    .map_err(|_| FAILED)?
}

fn check_origin(info: &Value, origin: &str, profile: Uuid) -> Result<bool, String> {
    if info["origin"] != origin || !origin.starts_with("https://") {
        return Err(TEAM.into());
    }
    Ok(info["other"] == true
        || info["user"]
            .as_str()
            .is_some_and(|user| user != profile.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_wrong_bundle_and_detect_stale_profile() {
        let id = Uuid::new_v4();
        let root = "https://team.invalid";
        assert!(check_origin(&json!({"origin":"https://old.invalid"}), root, id).is_err());
        assert!(check_origin(&json!({"origin":root,"other":true}), root, id).unwrap());
        assert!(check_origin(&json!({"origin":root,"user":"someone-else"}), root, id).unwrap());
        assert!(!check_origin(&json!({"origin":root,"user":id.to_string()}), root, id).unwrap());
    }
    #[test]
    fn subscription_status_only() {
        let p = Provider::Claude;
        let signed = br#"{"loggedIn":true,"authMethod":"claude.ai","ignored":"private"}"#;
        let v = parse_status(p, true, signed, b"").unwrap();
        assert_eq!(v["connected"], true);
        assert!(!v.to_string().contains("private"));
        assert_eq!(
            parse_status(p, false, signed, b"").unwrap()["connected"],
            false
        );
        assert_eq!(
            parse_status(Provider::Codex, true, b"", b"Logged in using ChatGPT").unwrap()
                ["connected"],
            true
        );
        assert_eq!(
            parse_status(Provider::Codex, true, b"", b"other").unwrap()["connected"],
            false
        );
        assert_eq!(
            parse_status(Provider::Gemini, false, b"", b"expired").unwrap()["connected"],
            false
        );
    }
}
