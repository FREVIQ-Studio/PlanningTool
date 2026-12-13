use super::*;
use std::io::{BufRead, BufReader};
use std::sync::mpsc::{sync_channel, RecvTimeoutError};

const DENIED: &str = "공식 프로그램이 외부 도구를 요청해 중지했습니다.";
const QUOTA: &str = "사용량 한도에 도달했습니다. 다른 모델을 고르거나 잠시 후 다시 시도하세요.";
fn failure(raw: &str) -> &'static str {
    let s = raw.to_ascii_lowercase();
    if [
        "quota",
        "usage limit",
        "usage_limit",
        "rate limit",
        "rate_limit",
        "429",
        "capacity",
    ]
    .iter()
    .any(|x| s.contains(x))
    {
        QUOTA
    } else if ["login", "log in", "auth", "expired", "401"]
        .iter()
        .any(|x| s.contains(x))
    {
        LOGIN
    } else {
        FAILED
    }
}
fn command(exe: &Path, p: Provider, model: &str, dir: &Path, home: &Path) -> Command {
    let mut cmd = Command::new(exe);
    hidden(&mut cmd);
    cmd.current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // Do not let a shell's environment override subscription login or endpoints.
    for key in [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_BASE_URL",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "OPENAI_API_KEY",
        "CODEX_API_KEY",
        "OPENAI_BASE_URL",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "CLAUDECODE",
    ] {
        cmd.env_remove(key);
    }
    match p {
        Provider::Claude => {
            cmd.args([
                "-p",
                "--safe-mode",
                "--restricted",
                "--no-session-persistence",
                "--tools",
                "",
                "--strict-mcp-config",
                "--permission-mode",
                "dontAsk",
                "--verbose",
                "--include-partial-messages",
                "--output-format",
                "stream-json",
                "--input-format",
                "stream-json",
            ]);
        }
        Provider::Codex => {
            cmd.args([
                "exec",
                "--ignore-user-config",
                "--ignore-rules",
                "--ephemeral",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "--json",
                "-c",
                "web_search=\"disabled\"",
            ]);
            for name in [
                "shell_tool",
                "unified_exec",
                "apps",
                "plugins",
                "hooks",
                "multi_agent",
                "multi_agent_v2",
                "view_image",
                "image_generation",
                "code_mode_host",
                "skill_mcp_dependency_install",
            ] {
                cmd.args(["--disable", name]);
            }
        }
        Provider::Gemini => {
            for key in ["USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA"] {
                cmd.env(key, home);
            }
            let settings = json!({"toolPermission":"strict","allowNonWorkspaceAccess":false,"permissions":{"deny":["read_file(*)","write_file(*)","read_url(*)","execute_url(*)","download_url(*)","command(*)","mcp(*)"]}});
            cmd.args([
                "--settings",
                &settings.to_string(),
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--disable-slash-commands",
            ]);
        }
    }
    if !model.is_empty() {
        cmd.args(["--model", model]);
    }
    if matches!(p, Provider::Codex) {
        cmd.arg("-");
    }
    cmd
}

#[derive(Default)]
struct Reply {
    started: bool,
    done: bool,
    text: String,
}
impl Reply {
    fn accept(&mut self, p: Provider, v: &Value) -> Result<Option<String>, String> {
        let kind = v["type"].as_str().unwrap_or("");
        let mut part = None;
        let mut final_text = None;
        match p {
            Provider::Claude => match kind {
                "system" if v["subtype"] == "init" => {
                    if !["tools", "mcp_servers"]
                        .iter()
                        .all(|k| v[k].as_array().is_some_and(Vec::is_empty))
                    {
                        return Err(DENIED.into());
                    }
                    self.started = true;
                }
                "stream_event" => {
                    let e = &v["event"];
                    if e["content_block"]["type"] == "tool_use" {
                        return Err(DENIED.into());
                    }
                    if e["delta"]["type"] == "text_delta" {
                        part = e["delta"]["text"].as_str()
                    }
                }
                "result" => {
                    if v["is_error"] == true || v["subtype"] != "success" {
                        return Err(failure(&v.to_string()).into());
                    }
                    final_text = v["result"].as_str();
                    self.done = true;
                }
                _ => {}
            },
            Provider::Codex => match kind {
                "thread.started" => self.started = true,
                "item.started" | "item.completed" => match v["item"]["type"].as_str() {
                    Some("agent_message") if kind == "item.completed" => {
                        part = v["item"]["text"].as_str()
                    }
                    Some(
                        "command_execution" | "file_change" | "web_search" | "mcp_tool_call"
                        | "collab_tool_call",
                    ) => return Err(DENIED.into()),
                    _ => {}
                },
                "turn.completed" => self.done = true,
                "error" | "turn.failed" => return Err(failure(&v.to_string()).into()),
                _ => {}
            },
            Provider::Gemini => match v["event"].as_str() {
                Some("init") => {
                    if v["init"]["permission_mode"] != "strict" {
                        return Err(DENIED.into());
                    }
                    self.started = true;
                }
                Some("step_update") => {
                    let step = &v["step_update"];
                    if step["step_type"] == "tool" {
                        return Err(DENIED.into());
                    }
                    if step["step_type"] == "agent_response" && step["state"] == "ACTIVE" {
                        part = step["text_delta"].as_str()
                    }
                }
                Some("result") => {
                    if v["result"]["status"] != "SUCCESS" {
                        return Err(failure(&v.to_string()).into());
                    }
                    final_text = v["result"]["response"].as_str();
                    self.done = true;
                }
                _ => {}
            },
        }
        if let Some(s) = final_text {
            if self.text.is_empty() {
                part = Some(s)
            } else {
                self.text = s.to_string()
            }
        }
        if let Some(s) = part {
            self.text.push_str(s)
        }
        if self.text.len() > 262144 {
            return Err(OUTPUT.into());
        }
        Ok(part.map(str::to_string))
    }
}
pub(super) fn run(
    exe: &Path,
    p: Provider,
    model: &str,
    prompt: &str,
    cancel: impl Fn() -> bool,
    active: impl Fn() -> bool,
    deliver: impl Fn(String) -> bool,
) -> Result<String, String> {
    let work = Workspace(
        env::temp_dir().join(format!("folio-chat-{}", Uuid::new_v4())),
        None,
    );
    let dir = work.0.join("work");
    let home = work.0.join("home");
    fs::create_dir(&work.0).map_err(|_| FAILED)?;
    for path in [&dir, &home] {
        fs::create_dir(path).map_err(|_| FAILED)?
    }
    let mut child = command(exe, p, model, &dir, &home)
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
    let (tx, rx) = sync_channel(8);
    let reader = thread::spawn(move || {
        let mut buf = BufReader::new(output);
        loop {
            let mut line = String::new();
            if !matches!(Read::take(&mut buf,LIMIT as u64).read_line(&mut line),Ok(n)if n>0&&line.ends_with('\n'))
                || tx.send(line).is_err()
            {
                break;
            }
        }
    });
    let message = match p {
        Provider::Claude => {
            json!({"type":"user","message":{"role":"user","content":prompt}}).to_string()
        }
        Provider::Gemini => json!({"event":"user","message":{"content":prompt}}).to_string(),
        Provider::Codex => prompt.to_string(),
    };
    let writer = thread::spawn(move || writeln!(input, "{message}"));
    let mut reply = Reply::default();
    let mut last = Instant::now();
    let result = (|| loop {
        if cancel() {
            return Err(CANCEL.into());
        }
        if last.elapsed() >= Duration::from_secs(5) {
            if !active() {
                return Err(TEAM.into());
            }
            last = Instant::now()
        }
        match rx.recv_timeout(Duration::from_millis(80)) {
            Ok(line) => {
                let v = serde_json::from_str(&line).map_err(|_| OUTPUT)?;
                if let Some(part) = reply.accept(p, &v)? {
                    if !reply.started || !deliver(part) {
                        return Err(CANCEL.into());
                    }
                }
                if reply.done {
                    if !reply.started || reply.text.trim().is_empty() {
                        return Err(FAILED.into());
                    }
                    return Ok(reply.text);
                }
            }
            Err(RecvTimeoutError::Timeout) => continue,
            Err(_) => {
                return Err(
                    "공식 프로그램이 응답을 마치기 전에 종료됐습니다. 연결을 확인하세요.".into(),
                )
            }
        }
    })();
    drop(rx);
    #[cfg(windows)]
    drop(_job);
    let _ = child.kill();
    let _ = child.wait();
    let _ = writer.join();
    let _ = reader.join();
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_external_actions_and_classifies_errors() {
        for (p, msg) in [
            (
                Provider::Claude,
                json!({"type":"system","subtype":"init","tools":["Bash"],"mcp_servers":[]}),
            ),
            (
                Provider::Codex,
                json!({"type":"item.started","item":{"type":"command_execution"}}),
            ),
            (
                Provider::Gemini,
                json!({"event":"step_update","step_update":{"step_type":"tool"}}),
            ),
        ] {
            assert_eq!(Reply::default().accept(p, &msg).unwrap_err(), DENIED);
        }
        assert_eq!(failure("authentication expired"), LOGIN);
        assert_eq!(failure("rate_limit"), QUOTA);
    }
    #[test]
    fn only_structured_output_and_isolated_flags() {
        let dir = Path::new("empty");
        for p in [Provider::Claude, Provider::Codex, Provider::Gemini] {
            let cmd = command(Path::new("fake.exe"), p, "", dir, dir);
            let args = cmd
                .get_args()
                .map(|s| s.to_string_lossy())
                .collect::<Vec<_>>()
                .join(" ");
            assert!(!args.contains("dangerously"));
            match p {
                Provider::Claude => {
                    assert!(args.contains("--safe-mode") && args.contains("--tools  --strict"))
                }
                Provider::Codex => assert!(
                    args.contains("--ignore-user-config") && args.contains("--disable shell_tool")
                ),
                Provider::Gemini => assert!(args.contains("strict") && args.contains("command(*)")),
            }
        }
    }
    #[test]
    fn combines_deltas_without_duplicating_final_message() {
        let mut reply = Reply::default();
        let p = Provider::Claude;
        reply
            .accept(
                p,
                &json!({"type":"system","subtype":"init","tools":[],"mcp_servers":[]}),
            )
            .unwrap();
        for t in ["파", "랑"] {
            reply.accept(p,&json!({"type":"stream_event","event":{"delta":{"type":"text_delta","text":t}}})).unwrap();
        }
        assert_eq!(reply.text, "파랑");
        reply
            .accept(
                p,
                &json!({"type":"result","subtype":"success","result":"파랑"}),
            )
            .unwrap();
        assert!(reply.done && reply.text == "파랑");
    }
}
