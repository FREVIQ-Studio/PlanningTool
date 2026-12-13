use super::*;
use std::io::{BufRead, BufReader};
use tauri_plugin_opener::OpenerExt;

fn program(base: &std::path::Path) -> Option<Command> {
    for name in [
        "AppData/Local/Programs/OpenAI/Codex/bin/codex.exe",
        ".local/bin/codex.exe",
    ] {
        let exe = base.join(name);
        if exe.is_file() {
            return Some(Command::new(exe));
        }
    }
    let node = PathBuf::from(env::var_os("ProgramFiles")?).join("nodejs/node.exe");
    let script = base.join("AppData/Roaming/npm/node_modules/@openai/codex/bin/codex.js");
    if !node.is_absolute() || !node.is_file() || !script.is_file() {
        return None;
    }
    let mut cmd = Command::new(node);
    cmd.arg(script);
    Some(cmd)
}
fn isolate(cmd: &mut Command, dir: &std::path::Path) -> Result<(), String> {
    cmd.env_clear();
    let empty = dir.join("empty");
    let tmp = dir.join("tmp");
    fs::create_dir_all(&tmp).map_err(|_| FAILED)?;
    fs::create_dir_all(&empty).map_err(|_| FAILED)?;
    cmd.env("TEMP", &tmp).env("TMP", &tmp);

    for key in [
        "SystemRoot",
        "WINDIR",
        "ProgramFiles",
        "COMSPEC",
        "PROCESSOR_ARCHITECTURE",
    ] {
        if let Some(v) = env::var_os(key) {
            cmd.env(key, v);
        }
    }
    for key in [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "CODEX_HOME",
    ] {
        cmd.env(key, dir);
    }
    cmd.current_dir(empty).env("RUST_LOG", "off").args([
        "-c",
        r#"cli_auth_credentials_store="keyring""#,
        "-c",
        "history.persistence=\"none\"",
        "-c",
        "project_doc_max_bytes=0",
        "-c",
        "analytics.enabled=false",
        "-c",
        "feedback.enabled=false",
    ]);
    Ok(())
}
fn command(profile: Uuid) -> Result<Option<Command>, String> {
    let base = home()?;
    let Some(mut cmd) = program(&base) else {
        return Ok(None);
    };
    isolate(
        &mut cmd,
        &base
            .join("AppData/Local/Folio/AI")
            .join(profile.to_string()),
    )?;
    Ok(Some(cmd))
}

pub(super) fn generate(
    profile: Uuid,
    model: String,
    prompt: String,
    flag: Arc<AtomicBool>,
) -> Result<String, String> {
    let mut cmd = command(profile)?.ok_or("설정에서 Codex CLI 설치 방법을 확인하세요.")?;
    cmd.args([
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
        "--model",
        &model,
        "-",
    ]);
    let bytes = collect(cmd, prompt, flag, Duration::from_secs(120))?;
    let mut answer = None;
    let mut completed = false;
    for line in std::str::from_utf8(&bytes).map_err(|_| OUTPUT)?.lines() {
        let obj: Value = serde_json::from_str(line).map_err(|_| OUTPUT)?;
        match obj["type"].as_str() {
            Some("turn.completed") => completed = true,
            Some("thread.started" | "turn.started") => (),
            Some("item.completed" | "item.started") => match obj["item"]["type"].as_str() {
                Some("agent_message") => answer = obj["item"]["text"].as_str().map(str::to_owned),
                Some("reasoning") => (),
                _ => return Err(OUTPUT.into()),
            },
            _ => return Err(FAILED.into()),
        }
    }
    answer
        .filter(|s| completed && !s.trim().is_empty() && s.len() <= 262144 && !s.contains('\0'))
        .ok_or(OUTPUT.into())
}

pub(super) fn connect(
    window: WebviewWindow,
    profile: Uuid,
    action: &str,
    flag: Arc<AtomicBool>,
) -> Result<Value, String> {
    let Some(mut cmd) = command(profile)? else {
        return Ok(json!({"installed":false,"connected":false}));
    };
    cmd.arg("app-server");
    session(
        cmd,
        action,
        flag,
        Duration::from_secs(if action == "login" { 120 } else { 25 }),
        |url| {
            window
                .opener()
                .open_url(url, None::<&str>)
                .map_err(|_| "브라우저를 열 수 없습니다.".into())
        },
    )
}

fn session(
    mut cmd: Command,
    action: &str,
    flag: Arc<AtomicBool>,
    timeout: Duration,
    open: impl Fn(&str) -> Result<(), String>,
) -> Result<Value, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| FAILED)?;
    #[cfg(windows)]
    let _job = bind_job(&child).map_err(|_| {
        let _ = child.kill();
        let _ = child.wait();
        FAILED
    })?;
    let mut input = child.stdin.take().unwrap();
    let output = child.stdout.take().unwrap();
    let (tx, rx) = std::sync::mpsc::sync_channel(8);
    thread::spawn(move || {
        for line in BufReader::new(output.take(LIMIT as u64))
            .lines()
            .map_while(Result::ok)
        {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                if tx.send(v).is_err() {
                    break;
                }
            }
        }
    });
    let start = Instant::now();
    let result = (|| {
        let mut send = |v: Value| writeln!(input, "{v}").map_err(|_| FAILED);
        let receive = |id: i32| loop {
            if flag.load(Ordering::Acquire) {
                return Err("취소했습니다.".to_string());
            }
            if start.elapsed() >= timeout {
                return Err("시간이 초과됐습니다. 다시 시도하세요.".into());
            }
            match rx.recv_timeout(Duration::from_millis(60)) {
                Ok(v) if id == 0 && v["method"] == "account/login/completed" => {
                    return Ok(v["params"].clone())
                }
                Ok(v) if v["id"] == id => return v.get("result").cloned().ok_or(EXPIRED.into()),
                Ok(_) | Err(std::sync::mpsc::RecvTimeoutError::Timeout) => (),
                Err(_) => return Err(FAILED.into()),
            }
        };
        send(
            json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"folio","title":"Folio","version":env!("CARGO_PKG_VERSION")}}}),
        )?;
        receive(1)?;
        send(json!({"method":"initialized"}))?;
        if action == "logout" {
            send(json!({"id":2,"method":"account/logout","params":null}))?;
            receive(2)?;
            return Ok(json!({"installed":true,"connected":false}));
        }
        if action == "login" {
            send(json!({"id":2,"method":"account/login/start","params":{"type":"chatgpt"}}))?;
            let r = receive(2)?;
            let url = r["authUrl"]
                .as_str()
                .filter(|s| s.starts_with("https://auth.openai.com/"))
                .ok_or(FAILED)?;
            open(url)?;
            let done = receive(0)?;
            if done["success"] != true || done["loginId"] != r["loginId"] {
                return Err(EXPIRED.into());
            }
        }
        send(json!({"id":3,"method":"account/read","params":{"refreshToken":action=="check"}}))?;
        let account = receive(3)?;
        let email = account["account"]["email"].as_str();
        if action != "status" && email.is_none() {
            return Err(EXPIRED.into());
        }
        let mut status = json!({"installed":true,"connected":email.is_some(),"account":email});
        if email.is_some() && action != "status" {
            send(json!({"id":4,"method":"model/list","params":{}}))?;
            status["models"] = json!(models(Provider::Codex, &receive(4)?)?);
        }
        Ok(status)
    })();
    let _ = child.kill();
    let _ = child.wait();
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fake_server() {
        let Ok(mode) = env::var("FOLIO_LOGIN_TEST") else {
            return;
        };
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            let v: Value = serde_json::from_str(&line).unwrap();
            match v["method"].as_str().unwrap() {
                "initialize" => println!("{}", json!({"id":1,"result":{}})),
                "account/login/start" => {
                    if mode == "wait" {
                        thread::sleep(Duration::from_secs(10))
                    }
                    println!(
                        "{}",
                        json!({"id":2,"result":{"authUrl":"https://auth.openai.com/test","loginId":"fake"}})
                    );
                    println!(
                        "{}",
                        json!({"method":"account/login/completed","params":{"loginId":"fake","success":mode=="ok"}})
                    );
                }
                "account/read" => println!(
                    "{}",
                    json!({"id":3,"result":{"account":{"email":"fixture@example.invalid"}}})
                ),
                "model/list" => println!(
                    "{}",
                    json!({"id":4,"result":{"data":[{"model":"test-model"}]}})
                ),
                _ => (),
            }
        }
    }
    #[test]
    fn isolated_login() {
        let dir = Workspace(env::temp_dir().join(Uuid::new_v4().to_string()), None);
        assert!(program(&dir.0).is_none());
        let run = |mode: &str, cancel: bool, ms: u64| {
            let mut cmd = Command::new(env::current_exe().unwrap());
            fs::create_dir_all(&dir.0).unwrap();
            cmd.current_dir(&dir.0)
                .env("CODEX_HOME", &dir.0)
                .env("HOME", &dir.0);
            cmd.args(["fake_server", "--nocapture"])
                .env("FOLIO_LOGIN_TEST", mode);
            session(
                cmd,
                "login",
                Arc::new(AtomicBool::new(cancel)),
                Duration::from_millis(ms),
                |_| Ok(()),
            )
        };
        assert_eq!(run("ok", false, 5000).unwrap()["models"][0], "test-model");
        assert_eq!(run("expired", false, 5000).unwrap_err(), EXPIRED);
        assert!(run("wait", true, 5000).unwrap_err().contains("취소"));
        assert!(run("wait", false, 150).unwrap_err().contains("초과"));
    }
}
