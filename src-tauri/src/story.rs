//! User-initiated requests only. No redirects, disk files, credentials in URLs or provider error bodies.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tokio::sync::oneshot;
use url::Url;

static JOBS: LazyLock<Mutex<HashMap<String, oneshot::Sender<()>>>> =
    LazyLock::new(Default::default);
type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize)]
pub struct Request {
    id: String,
    kind: String,
    endpoint: String,
    model: String,
    key: String,
    input: String,
}
fn target(endpoint: &str, kind: &str) -> Result<Url> {
    let u = Url::parse(endpoint).map_err(|_| "주소를 확인하세요.")?;
    let local = matches!(u.host_str(), Some("127.0.0.1" | "[::1]"));
    let path = match kind {
        "speech" => "/audio/transcriptions",
        "image" => "/images/generations",
        "sd" => "/sdapi/v1/txt2img",
        _ => return Err("지원하지 않는 형식입니다.".into()),
    };
    if !(u.scheme() == "https" || (u.scheme() == "http" && local))
        || u.query().is_some()
        || u.fragment().is_some()
        || !u.username().is_empty()
        || u.password().is_some()
        || !u.path().ends_with(path)
    {
        return Err(format!(
            "HTTPS 또는 이 PC의 HTTP 주소를 사용하세요. 경로 끝은 {path}입니다."
        ));
    }
    Ok(u)
}
fn speech(model: &str, input: &str) -> Result<(String, Vec<u8>)> {
    if input.len() > 16 * 1024 * 1024 || model.contains(['\r', '\n']) {
        return Err("녹음 크기 또는 모델 이름을 확인하세요.".into());
    }
    let audio = STANDARD
        .decode(input)
        .map_err(|_| "녹음을 읽을 수 없습니다.")?;
    if !audio.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        return Err("WebM 녹음이 필요합니다.".into());
    }
    let b = uuid::Uuid::new_v4().to_string();
    let mut body=format!("--{b}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{model}\r\n--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"voice.webm\"\r\nContent-Type: audio/webm\r\n\r\n").into_bytes();
    body.extend(audio);
    body.extend(format!("\r\n--{b}--\r\n").bytes());
    Ok((format!("multipart/form-data; boundary={b}"), body))
}
async fn request(r: Request) -> Result<String> {
    use crate::chat::endpoint::{client_config, Tls};
    let u = target(&r.endpoint, &r.kind)?;
    let tls = client_config(&Tls::Public).map_err(|_| "인증서 설정 오류")?;
    let client = reqwest::Client::builder()
        .use_preconfigured_tls((*tls).clone())
        .connect_timeout(Duration::from_secs(10))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|_| "연결 설정 오류")?;
    let mut post = client.post(u);
    if !r.key.is_empty() {
        post = post.bearer_auth(&r.key)
    }
    if r.kind == "speech" {
        let (mime, body) = speech(&r.model, &r.input)?;
        post = post.header("Content-Type", mime).body(body)
    } else {
        if r.input.trim().is_empty() || r.input.len() > 32000 {
            return Err("이미지 설명 길이를 확인하세요.".into());
        }
        let payload = if r.kind == "sd" {
            json!({"prompt":r.input,"batch_size":1,"steps":24})
        } else {
            let mut v = json!({"model":r.model,"prompt":r.input,"n":1});
            if !r.model.starts_with("gpt-image") {
                v["response_format"] = json!("b64_json");
            }
            v
        };
        post = post.json(&payload);
    }
    let mut res = post
        .send()
        .await
        .map_err(|_| "연결 실패 또는 시간 초과입니다. 주소와 서버 상태를 확인하세요.")?;
    if !res.status().is_success() {
        return Err(format!(
            "공급자 오류 {} · 주소, 키, 모델 및 한도를 확인하세요.",
            res.status().as_u16()
        ));
    }
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| "응답 수신 실패")? {
        if data.len() + chunk.len() > 24 * 1024 * 1024 {
            return Err("응답이 24MB를 넘습니다.".into());
        }
        data.extend(chunk);
    }
    let value: Value = serde_json::from_slice(&data).map_err(|_| "JSON 응답이 필요합니다.")?;
    let pointer = match r.kind.as_str() {
        "speech" => "/text",
        "sd" => "/images/0",
        _ => "/data/0/b64_json",
    };
    let result = value
        .pointer(pointer)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or("받아쓰기 또는 Base64 그림이 없습니다. 응답 형식을 확인하세요.")?;
    if !r.key.is_empty() && result.contains(&r.key) && r.kind == "speech" {
        return Err("응답을 표시할 수 없습니다.".into());
    }
    Ok(result.to_owned())
}
#[tauri::command]
pub async fn story_media(window: tauri::WebviewWindow, request_data: Request) -> Result<String> {
    if tauri::Manager::app_handle(&window).config().identifier=="com.planningtool.localai1213" {
        return Err("외부 미디어 요청은 이 빌드에서 사용할 수 없습니다.".into());
    }
    if !matches!(window.label(), "main" | "studio-story") {
        return Err("집필 창에서만 가능합니다.".into());
    }
    let id = request_data.id.clone();
    let (tx, rx) = oneshot::channel();
    {
        let mut jobs = JOBS.lock().map_err(|_| "잠금 오류")?;
        if jobs.contains_key(&id) || jobs.len() >= 4 {
            return Err("다른 작업을 마친 뒤 다시 시도하세요.".into());
        }
        jobs.insert(id.clone(), tx);
    }
    let result = tokio::select! {value=request(request_data)=>value,_=rx=>Err("취소됨".into())};
    JOBS.lock().map_err(|_| "잠금 오류")?.remove(&id);
    result
}
#[tauri::command]
pub fn story_cancel(window: tauri::WebviewWindow, id: String) {
    if matches!(window.label(), "main" | "studio-story") {
        if let Ok(mut jobs) = JOBS.lock() {
            jobs.remove(&id);
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn local_media() {
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpListener,
        };
        for (kind, path, input, expected, body, result) in [
            (
                "speech",
                "v1/audio/transcriptions",
                "GkXfow==",
                "voice.webm",
                r#"{"text":"가상 음성"}"#,
                "가상 음성",
            ),
            (
                "sd",
                "sdapi/v1/txt2img",
                "forest",
                "forest",
                r#"{"images":["iVBORw0KGgo="]}"#,
                "iVBORw0KGgo=",
            ),
            (
                "image",
                "v1/images/generations",
                "sea",
                "sea",
                r#"{"data":[{"b64_json":"iVBORw0KGgo="}]}"#,
                "iVBORw0KGgo=",
            ),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let endpoint = format!("http://{}/{path}", listener.local_addr().unwrap());
            let server = tokio::spawn(async move {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buf = Vec::new();
                while !String::from_utf8_lossy(&buf).contains(expected) {
                    assert!(stream.read_buf(&mut buf).await.unwrap() > 0);
                }
                let reply = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(reply.as_bytes()).await.unwrap();
            });
            let task = request(Request {
                id: String::new(),
                kind: kind.into(),
                endpoint,
                model: "local".into(),
                key: String::new(),
                input: input.into(),
            });
            assert_eq!(
                tokio::time::timeout(Duration::from_secs(10), task)
                    .await
                    .unwrap()
                    .unwrap(),
                result
            );
            server.await.unwrap();
        }
    }
    #[test]
    fn destination() {
        assert!(target("http://127.0.0.1:7860/sdapi/v1/txt2img", "sd").is_ok());
        for u in [
            "http://example.org/images/generations",
            "https://user@example.org/images/generations",
            "https://example.org/images/generations?q=1",
            "https://example.org/wrong",
        ] {
            assert!(target(u, "image").is_err())
        }
    }
    #[test]
    fn audio_body() {
        let (_, body) = speech("local", "GkXfow==").unwrap();
        assert!(body.windows(4).any(|s| s == [26, 69, 223, 163]));
        assert!(speech("local", "AAAA").is_err());
    }
}
