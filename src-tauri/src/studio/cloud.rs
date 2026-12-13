use super::*;
use serde_json::json;
mod codex;

const VAULT: &str = "Windows 자격 증명 관리자에 접근할 수 없습니다.";
const EXPIRED: &str = "인증이 만료됐거나 권한이 없습니다. 설정에서 다시 연결하세요.";
const EMPTY: &str = "사용 가능한 텍스트 모델이 없습니다.";
pub(super) fn valid(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b))
}
fn entry(provider: Provider, profile: Uuid) -> Result<keyring::Entry, String> {
    if !cfg!(windows) {
        return Err(VAULT.into());
    }
    let name = match provider {
        Provider::Claude => "Claude",
        Provider::Gemini => "Gemini",
        _ => return Err(FAILED.into()),
    };
    keyring::Entry::new("Folio.AI", &format!("{name}-{profile}")).map_err(|_| VAULT.into())
}
fn read(e: &keyring::Entry) -> Result<Option<String>, String> {
    match e.get_password() {
        Ok(s) => Ok(Some(s)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(VAULT.into()),
    }
}
fn forget(e: &keyring::Entry) -> Result<(), String> {
    match e.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(VAULT.into()),
    }
}
async fn api(p: Provider, key: &str, query: Option<(&str, String)>) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(if query.is_some() { 120 } else { 20 }))
        .build()
        .map_err(|_| FAILED)?;
    let mut auth = reqwest::header::HeaderValue::from_str(key).map_err(|_| EXPIRED)?;
    auth.set_sensitive(true);
    let req = match p {
        Provider::Claude => {
            let request =
                match query {
                    None => client.get("https://api.anthropic.com/v1/models?limit=100"),
                    Some((model, prompt)) => client
                        .post("https://api.anthropic.com/v1/messages")
                        .json(&json!({
                            "model": model,
                            "max_tokens": 8192,
                            "messages": [{"role":"user","content": prompt}]
                        })),
                };
            request
                .header("anthropic-version", "2023-06-01")
                .header("x-api-key", auth)
        }
        Provider::Gemini => {
            let request = match query {
                None => client.get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000"),
                Some((model,prompt)) => client
                    .post(format!("https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"))
                    .json(&json!({"contents":[{"parts":[{"text":prompt}]}]})),
            };
            request.header("x-goog-api-key", auth)
        }
        _ => return Err(FAILED.into()),
    };
    let mut r = req.send().await.map_err(|e| {
        if e.is_timeout() {
            "연결 시간이 초과됐습니다."
        } else {
            FAILED
        }
    })?;
    match r.status().as_u16() {
        200 => (),
        400 => return Err("API 키와 선택한 모델을 확인하세요.".into()),
        401 | 403 => return Err(EXPIRED.into()),
        429 => return Err("사용 한도를 확인하세요.".into()),
        _ => return Err(FAILED.into()),
    }
    let mut bytes = vec![];
    while let Some(chunk) = r.chunk().await.map_err(|_| FAILED)? {
        if bytes.len() + chunk.len() > LIMIT {
            return Err(OUTPUT.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| OUTPUT.into())
}
fn models(p: Provider, v: &Value) -> Result<Vec<String>, String> {
    let mut ids = vec![];
    for m in v["data"]
        .as_array()
        .or(v["models"].as_array())
        .ok_or(OUTPUT)?
    {
        let id = match p {
            Provider::Claude => m["id"].as_str().filter(|s| s.starts_with("claude-")),
            Provider::Gemini
                if m["supportedGenerationMethods"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|x| x == "generateContent")) =>
            {
                m["name"]
                    .as_str()
                    .and_then(|n| n.strip_prefix("models/"))
                    .filter(|n| {
                        n.starts_with("gemini-")
                            && !["image", "tts", "audio", "robotics"]
                                .iter()
                                .any(|s| n.contains(s))
                    })
            }
            Provider::Codex if m["hidden"] != true => m["model"].as_str(),
            _ => None,
        };
        if let Some(s) = id.filter(|s| valid(s)) {
            if m["isDefault"] == true {
                ids.insert(0, s.to_owned())
            } else {
                ids.push(s.to_owned())
            }
        }
    }
    if ids.is_empty() {
        Err(EMPTY.into())
    } else {
        Ok(ids)
    }
}
async fn cancellable<T>(
    flag: Arc<AtomicBool>,
    f: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    let cancelled = async {
        while !flag.load(Ordering::Acquire) {
            tokio::time::sleep(Duration::from_millis(60)).await
        }
    };
    tokio::select! {
        r=f=>r,
        _=cancelled=>Err("취소했습니다.".into())
    }
}
pub(super) async fn generate(
    p: Provider,
    profile: Uuid,
    model: String,
    prompt: String,
    flag: Arc<AtomicBool>,
) -> Result<String, String> {
    if matches!(p, Provider::Codex) {
        return tauri::async_runtime::spawn_blocking(move || {
            codex::generate(profile, model, prompt, flag)
        })
        .await
        .map_err(|_| FAILED)?;
    }
    let key = read(&entry(p, profile)?)?.ok_or(EXPIRED)?;
    let v = cancellable(flag, api(p, &key, Some((&model, prompt)))).await?;
    let parts = v
        .pointer(if matches!(p, Provider::Claude) {
            "/content"
        } else {
            "/candidates/0/content/parts"
        })
        .and_then(Value::as_array)
        .ok_or(OUTPUT)?;
    let text: String = parts
        .iter()
        .filter(|x| x["thought"] != true)
        .filter_map(|x| x["text"].as_str())
        .collect();
    if text.trim().is_empty() || text.len() > 262144 || text.contains('\0') || text.contains(&key) {
        return Err(OUTPUT.into());
    }
    Ok(text)
}

#[tauri::command]
pub async fn studio_check(
    window: WebviewWindow,
    id: String,
    provider: Provider,
    profile: String,
    action: String,
    secret: Option<String>,
) -> Result<Value, String> {
    if window.label() != "main"
        || window.app_handle().config().identifier == "com.planningtool.localai1213"
        || !matches!(action.as_str(), "status" | "login" | "logout" | "check")
    {
        return Err(FAILED.into());
    }
    let profile = Uuid::parse_str(&profile).map_err(|_| FAILED)?;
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
    let result = async {
        if matches!(provider, Provider::Codex) {
            return tauri::async_runtime::spawn_blocking(move || {
                codex::connect(window, profile, &action, flag)
            })
            .await
            .map_err(|_| FAILED)?;
        }
        let e = entry(provider, profile)?;
        if action == "logout" {
            forget(&e)?;
            return Ok(json!({"installed":true,"connected":false}));
        }
        if action == "status" {
            return Ok(json!({"installed":true,"connected":read(&e)?.is_some()}));
        }
        let value = if action == "login" {
            secret
                .filter(|s| {
                    s.len() >= 12 && s.len() <= 1000 && s.bytes().all(|b| b.is_ascii_graphic())
                })
                .ok_or("API 키를 확인하세요.")?
        } else {
            read(&e)?.ok_or(EXPIRED)?
        };
        let list = models(
            provider,
            &cancellable(flag.clone(), api(provider, &value, None)).await?,
        )?;
        if list.iter().any(|id| id.contains(&value)) {
            return Err(OUTPUT.into());
        }
        if flag.load(Ordering::Acquire) {
            return Err("취소했습니다.".into());
        }
        if action == "login" {
            e.set_password(&value).map_err(|_| VAULT)?
        }
        Ok(json!({"installed":true,"connected":true,"models":list}))
    }
    .await;
    JOBS.lock().map_err(|_| FAILED)?.remove(&key);
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filters_models() {
        let catalog = json!({"models":[
            {"name":"models/gemini-text","supportedGenerationMethods":["generateContent"]},
            {"name":"models/gemini-image","supportedGenerationMethods":["generateContent"]}
        ]});
        assert_eq!(models(Provider::Gemini, &catalog).unwrap(), ["gemini-text"]);
        assert!(!valid("../bad"));
        assert!(!valid("--help"));
    }
    #[cfg(windows)]
    #[test]
    fn vault_round_trip() {
        let e = entry(Provider::Claude, Uuid::new_v4()).unwrap();
        e.set_password("synthetic").unwrap();
        let saved = read(&e).unwrap();
        forget(&e).unwrap();
        assert_eq!(saved.as_deref(), Some("synthetic"));
        assert!(read(&e).unwrap().is_none());
    }
}
