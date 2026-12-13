//! Fixed GGUF catalogue. No shell, listening socket or executable model code.
use super::*;
use crate::chat::endpoint::{client_config, Tls};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::path::Path;
use std::sync::atomic::AtomicU64;
use tokio::io::AsyncWriteExt;
struct Model(&'static str, &'static str, u64, &'static str);
const MODELS: [Model; 2] = [
    Model(
        "Qwen3-4B",
        "22c9fc8a8c7700b76a1789366280a6a5a1ad1120",
        2497281312,
        "f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a",
    ),
    Model(
        "Qwen3-1.7B",
        "d7f544eead698dbd1f15126ef60b45a1e1933222",
        1107409472,
        "b139949c5bd74937ad8ed8c8cf3d9ffb1e99c866c823204dc42c0d91fa181897",
    ),
];
const IO: &str = "모델 폴더 쓰기 실패 · 여유 공간과 권한을 확인하세요.";
const HASH: &str = "모델 크기 또는 SHA-256 불일치 · 다시 설치하세요.";
const NET: &str = "Hugging Face 다운로드 실패 · 연결을 확인하고 다시 시도하세요.";
static PROGRESS: AtomicU64 = AtomicU64::new(0);
static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
fn root() -> Result<PathBuf, String> {
    Ok(env::current_exe()
        .map_err(|_| IO)?
        .parent()
        .ok_or(IO)?
        .to_owned())
}
fn dir(w: &WebviewWindow) -> Result<PathBuf, String> {
    let base = if cfg!(feature = "studio-trial")
        || w.app_handle().config().identifier == "com.planningtool.localai1213"
    {
        root()?
    } else {
        w.path().app_local_data_dir().map_err(|_| IO)?
    };
    Ok(base.join("models"))
}
impl Model {
    fn file(&self) -> String {
        format!("{}-Q4_K_M.gguf", self.0)
    }
    fn url(&self) -> String {
        format!(
            "https://huggingface.co/unsloth/{}-GGUF/resolve/{}/{}",
            self.0,
            self.1,
            self.file()
        )
    }
    fn verify(&self, p: &Path, cancel: &AtomicBool) -> Result<(), String> {
        let mut f = fs::File::open(p).map_err(|_| "AI 연결에서 모델을 다운로드하세요.")?;
        if f.metadata().map_err(|_| HASH)?.len() != self.2 {
            return Err(HASH.into());
        }
        let mut h = Sha256::new();
        let mut buf = vec![0; 1024 * 1024];
        loop {
            if cancel.load(Ordering::Acquire) {
                return Err("취소했습니다.".into());
            }
            let n = f.read(&mut buf).map_err(|_| HASH)?;
            if n == 0 {
                break;
            }
            h.update(&buf[..n]);
        }
        if format!("{:x}", h.finalize()) != self.3 {
            return Err(HASH.into());
        }
        Ok(())
    }
    async fn install(&self, path: &Path) -> Result<(), String> {
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            #[link(name = "kernel32")]
            extern "system" {
                fn GetDiskFreeSpaceExW(
                    p: *const u16,
                    free: *mut u64,
                    total: *mut u64,
                    unused: *mut u64,
                ) -> i32;
            }
            let wide: Vec<_> = path
                .parent()
                .ok_or(IO)?
                .as_os_str()
                .encode_wide()
                .chain([0])
                .collect();
            let mut free = 0;
            if unsafe {
                GetDiskFreeSpaceExW(
                    wide.as_ptr(),
                    &mut free,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                )
            } == 0
                || free < self.2 + 67108864
            {
                return Err("모델 용량과 추가 64 MiB의 여유 공간이 필요합니다.".into());
            }
        }
        let tmp = path.with_extension("gguf.part");
        let _ = tokio::fs::remove_file(&tmp).await;
        let mut out = tokio::fs::File::create_new(&tmp).await.map_err(|_| IO)?;
        let tls = client_config(&Tls::Public).map_err(|_| NET)?;
        let mut response = reqwest::Client::builder()
            .use_preconfigured_tls((*tls).clone())
            .https_only(true)
            .timeout(Duration::from_secs(1800))
            .build()
            .map_err(|_| NET)?
            .get(self.url())
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|_| NET)?;
        let mut n = 0;
        let mut hash = Sha256::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| NET)? {
            n += chunk.len() as u64;
            if n > self.2 {
                return Err(HASH.into());
            }
            out.write_all(&chunk).await.map_err(|_| IO)?;
            hash.update(&chunk);
            PROGRESS.store(n, Ordering::Relaxed);
        }
        if n != self.2 || format!("{:x}", hash.finalize()) != self.3 {
            return Err(HASH.into());
        }
        out.sync_all().await.map_err(|_| IO)?;
        drop(out);
        fs::rename(tmp, path).map_err(|_| IO.into())
    }
}
#[tauri::command]
pub fn local_catalog(window: WebviewWindow) -> Result<Value, String> {
    allowed(&window)?;
    let d = dir(&window)?;
    Ok(
        json!({"path":d,"progress":PROGRESS.load(Ordering::Relaxed),"models":MODELS.iter().map(|m|json!({"name":m.0,"size":m.2,"url":m.url(),"installed":d.join(m.file()).is_file()})).collect::<Vec<_>>()}),
    )
}
#[tauri::command]
pub async fn local_ai(
    window: WebviewWindow,
    id: String,
    model: String,
    action: String,
    prompt: String,
    vulkan: bool,
) -> Result<String, String> {
    allowed(&window)?;
    let _lock = BUSY
        .try_lock()
        .map_err(|_| "다른 로컬 AI 작업이 진행 중입니다.")?;
    let m = MODELS
        .iter()
        .find(|m| m.0 == model)
        .ok_or("지원하지 않는 모델")?;
    let d = dir(&window)?;
    fs::create_dir_all(&d).map_err(|_| IO)?;
    let path = d.join(m.file());
    let key = (
        window.label().to_string(),
        Uuid::parse_str(&id).map_err(|_| IO)?,
    );
    let flag = Arc::new(AtomicBool::new(false));
    {
        let mut jobs = JOBS.lock().map_err(|_| IO)?;
        if jobs.contains_key(&key) {
            return Err("중복 요청".into());
        }
        jobs.insert(key.clone(), flag.clone());
    }
    PROGRESS.store(0, Ordering::Relaxed);
    let result = match action.as_str() {
        "delete" => fs::remove_file(path)
            .map(|_| "삭제했습니다.".to_owned())
            .map_err(|_| IO.into()),
        "install" => {
            let r = tokio::select! {
            r=m.install(&path)=>r.map(|_|"SHA-256 검증 및 설치 완료".to_owned()),
            _=async{while !flag.load(Ordering::Acquire){tokio::time::sleep(Duration::from_millis(100)).await}}=>Err("취소했습니다.".into())
            };
            if r.is_err() {
                let _ = tokio::fs::remove_file(path.with_extension("gguf.part")).await;
            }
            r
        }
        "verify" | "generate" => tauri::async_runtime::spawn_blocking(move || {
            m.verify(&path, &flag)?;
            if action == "verify" {
                return Ok("SHA-256 검증 완료".into());
            }
            infer(path, prompt, vulkan, flag)
        })
        .await
        .unwrap_or_else(|_| Err("로컬 실행 실패".into())),
        _ => Err("지원하지 않는 동작".into()),
    };
    JOBS.lock().map_err(|_| IO)?.remove(&key);
    result
}
fn infer(
    path: PathBuf,
    prompt: String,
    vulkan: bool,
    cancel: Arc<AtomicBool>,
) -> Result<String, String> {
    if prompt.trim().is_empty() || prompt.len() > 24000 || prompt.contains('\0') {
        return Err("본문을 줄여 주세요. 로컬 입력 한도는 24 KB입니다.".into());
    }
    let runtime = root()?.join("runtime");
    let temp = Workspace(env::temp_dir().join(Uuid::new_v4().to_string()), None);
    fs::create_dir(&temp.0).map_err(|_| IO)?;
    let input = temp.0.join("input.txt");
    let text=format!("<|im_start|>system\n한국어로 간결하게 답하세요. 지정된 형식만 출력하세요.<|im_end|>\n<|im_start|>user\n{}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n",prompt.replace("<|","< |"));
    fs::write(&input, text).map_err(|_| IO)?;
    let mut cmd = Command::new(runtime.join("llama-completion.exe"));
    cmd.env_clear().current_dir(&runtime);
    for k in [
        "SystemRoot",
        "WINDIR",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "ProgramFiles",
        "ProgramData",
    ] {
        if let Some(v) = env::var_os(k) {
            cmd.env(k, v);
        }
    }
    cmd.arg("-m").arg(path).arg("-f").arg(input).args([
        "-no-cnv",
        "--no-display-prompt",
        "--color",
        "off",
        "--no-escape",
        "--offline",
        "--no-warmup",
        "-ngl",
        if vulkan { "99" } else { "0" },
        "-c",
        "8192",
        "-n",
        "1024",
        "--temp",
        "0",
    ]);
    let bytes = collect(cmd, String::new(), cancel, Duration::from_secs(120)).map_err(|e| {
        if e == FAILED {
            "llama.cpp 실행 실패 · 런타임 또는 입력 길이를 확인하고 CPU로 다시 시도하세요."
                .to_owned()
        } else {
            e
        }
    })?;
    let raw = String::from_utf8(bytes).map_err(|_| OUTPUT)?;
    let answer = clean_output(&raw);
    if answer.is_empty() || answer.len() > 262144 {
        return Err(OUTPUT.into());
    }
    Ok(answer.into())
}
fn clean_output(raw: &str) -> &str {
    raw.trim()
        .trim_start_matches("\x1b[33m\x1b[0m")
        .trim_end_matches("[end of text]")
        .trim()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn console_colors_do_not_break_json() {
        assert_eq!(clean_output("\x1b[33m\x1b[0m{} [end of text]\r\n"), "{}");
    }
    #[test]
    fn bad_gguf() {
        let p = env::temp_dir().join(Uuid::new_v4().to_string());
        fs::write(&p, b"GGUF").unwrap();
        let flag = AtomicBool::new(false);
        assert!(MODELS[0].verify(&p, &flag).is_err());
        assert!(Model("", "", 4, "wrong").verify(&p, &flag).is_err());
        fs::remove_file(p).unwrap();
    }
}
