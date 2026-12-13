//! HTTPS 요청 (설계 4.6, 7.1, 7.6).
//! - 화면은 경로 이름과 인자만 넘긴다. 호스트는 등록된 연결 정보에서만 온다.
//! - 세션 토큰은 여기서 붙인다. 화면에는 넘기지 않는다.
//! - 쓰기에는 x-pt-request-id와 x-pt-input-hash를 붙인다. 같은 요청을 다시 보낼 때는 같은 요청 ID를 쓴다.
//! - 첫 주소에 닿지 않으면 둘째 주소(같은 망용 내부 주소)로 보낸다. 같은 요청 ID라 두 번 실행되지 않는다.
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use rustls::ClientConfig;
use serde::Serialize;
use serde_json::{Map, Value};
use url::Url;

use super::endpoint::{authority_of, client_config, client_config_verifying_as, server_name_of, Endpoint};
use super::hash;
use super::routes::{Method, Route};

pub const HDR_REQUEST_ID: &str = "x-pt-request-id";
pub const HDR_INPUT_HASH: &str = "x-pt-input-hash";
pub const HDR_FILE_NAME: &str = "x-pt-file-name";
pub const HDR_FILE_SHA256: &str = "x-pt-file-sha256";
pub const HDR_CLIENT_FEATURES: &str = "x-folio-client-features";
/// 이 앱이 안다고 서버에 알리는 기능(protocol CLIENT_FEATURES). 옛 서버는 무시한다
pub const CLIENT_FEATURES: &[&str] = &["voice_chat"];

/// 경로 인자 가운데 숫자인 것(서버는 숫자로 읽어 해시한다)
const NUMERIC_PARAMS: &[&str] = &["channel_id", "message_id"];

/// 화면에 넘기는 오류. 토큰·본문을 담지 않는다.
/// kind: config(연결 정보 없음) · auth(로그인 필요) · invalid(잘못된 인자) · network · tls · timeout · http(서버 오류 본문)
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ChatError {
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

impl ChatError {
    pub fn new(kind: &'static str, message: impl Into<String>) -> Self {
        ChatError { kind, status: None, code: None, message: message.into(), details: None }
    }
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid", message)
    }
    pub fn reason(&self) -> Option<&str> {
        self.details.as_ref()?.get("reason")?.as_str()
    }
}

impl std::fmt::Display for ChatError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match (&self.code, self.status) {
            (Some(c), _) => write!(f, "{c}: {}", self.message),
            (None, Some(s)) => write!(f, "HTTP {s}: {}", self.message),
            _ => write!(f, "{}: {}", self.kind, self.message),
        }
    }
}

/// 오류 원인 사슬에 TLS 오류가 있는가(인증서 불일치 등). 관리 화면의 접속 시험에 보인다
fn is_tls_error(e: &(dyn std::error::Error + 'static)) -> bool {
    let mut cur: Option<&(dyn std::error::Error + 'static)> = Some(e);
    while let Some(x) = cur {
        if x.downcast_ref::<rustls::Error>().is_some() {
            return true;
        }
        // io::Error(Custom)는 source()가 안쪽 오류를 건너뛰므로 직접 들어간다
        if let Some(inner) = x.downcast_ref::<std::io::Error>().and_then(|io| io.get_ref()) {
            cur = Some(inner as &(dyn std::error::Error + 'static));
            continue;
        }
        cur = x.source();
    }
    false
}

pub fn net_error(e: &reqwest::Error) -> ChatError {
    if is_tls_error(e) {
        return ChatError::new("tls", "메신저 서버 인증서를 확인하지 못했습니다. 등록된 연결 정보가 맞는지 확인하세요.");
    }
    if e.is_timeout() {
        return ChatError::new("timeout", "메신저 서버가 응답하지 않습니다.");
    }
    ChatError::new("network", "메신저 서버에 연결하지 못했습니다.")
}

/// 오류 응답 본문 { code, message, details(객체) }을 읽는다. JSON이 아니면 상태 코드만 쓴다
pub fn http_error(status: u16, body: &[u8]) -> ChatError {
    let parsed: Option<Value> = serde_json::from_slice(body).ok();
    let obj = parsed.as_ref().and_then(|v| v.as_object());
    let code = obj.and_then(|o| o.get("code")).and_then(|v| v.as_str()).map(str::to_string);
    let message = obj
        .and_then(|o| o.get("message"))
        .and_then(|v| v.as_str())
        .map(|s| s.chars().take(500).collect::<String>())
        .unwrap_or_else(|| format!("메신저 서버 오류({status})"));
    // details는 객체다(설계 7.1). 예전 형식(JSON 문자열)도 읽는다
    let details = obj.and_then(|o| o.get("details")).and_then(|d| match d {
        Value::Object(_) => Some(d.clone()),
        Value::String(s) => serde_json::from_str::<Value>(s).ok().filter(|v| v.is_object()),
        _ => None,
    });
    ChatError { kind: "http", status: Some(status), code, message, details }
}

/// encodeURIComponent와 같은 인코딩
pub fn encode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// 경로 인자를 검사해 정규화한다(숫자 자리는 숫자로). 경로에 없는 인자는 받지 않는다
pub fn normalize_params(route: &Route, params: Option<&Value>) -> Result<Value, ChatError> {
    let holes = super::routes::placeholders(route.path);
    let given = match params {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(o)) => o.clone(),
        Some(_) => return Err(ChatError::invalid("params는 객체여야 합니다.")),
    };
    for k in given.keys() {
        if !holes.contains(&k.as_str()) {
            return Err(ChatError::invalid(format!("경로에 없는 인자입니다: {k}")));
        }
    }
    let mut out = Map::new();
    for h in holes {
        let v = given.get(h).ok_or_else(|| ChatError::invalid(format!("경로 인자 {h}가 없습니다.")))?;
        let norm = if NUMERIC_PARAMS.contains(&h) {
            let n = match v {
                Value::Number(n) => n.as_u64(),
                Value::String(s) if !s.is_empty() && s.len() <= 16 && s.bytes().all(|b| b.is_ascii_digit()) => s.parse().ok(),
                _ => None,
            };
            match n {
                Some(n) if n > 0 && n <= (1u64 << 53) - 1 => Value::from(n),
                _ => return Err(ChatError::invalid(format!("{h}는 양의 정수여야 합니다."))),
            }
        } else {
            match v {
                Value::String(s) if !s.is_empty() && s.chars().count() <= 100 => Value::String(s.clone()),
                _ => return Err(ChatError::invalid(format!("{h}는 1~100자 글자여야 합니다."))),
            }
        };
        out.insert(h.to_string(), norm);
    }
    Ok(Value::Object(out))
}

pub fn build_path(route: &Route, params: &Value) -> String {
    let mut path = route.path.to_string();
    if let Value::Object(o) = params {
        for (k, v) in o {
            let s = match v {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            path = path.replace(&format!("{{{k}}}"), &encode_component(&s));
        }
    }
    path
}

/// 질의 값: 글자·숫자·참거짓만. null은 뺀다
pub fn query_pairs(query: Option<&Value>) -> Result<Vec<(String, String)>, ChatError> {
    let mut out = Vec::new();
    match query {
        None | Some(Value::Null) => {}
        Some(Value::Object(o)) => {
            for (k, v) in o {
                let s = match v {
                    Value::Null => continue,
                    Value::String(s) => s.clone(),
                    Value::Number(n) => n.to_string(),
                    Value::Bool(b) => b.to_string(),
                    _ => return Err(ChatError::invalid(format!("질의 {k}는 글자·숫자·참거짓이어야 합니다."))),
                };
                out.push((k.clone(), s));
            }
        }
        Some(_) => return Err(ChatError::invalid("query는 객체여야 합니다.")),
    }
    Ok(out)
}

/// 요청 하나. 몸은 JSON 또는 바이트
pub enum Body {
    None,
    Json(Value),
    Bytes { data: Vec<u8>, content_type: String },
}

/// 중계 요청 본문: 없음, 다 읽은 것, 흘려 보내는 것(큰 올리기)
pub enum RelayBody {
    Empty,
    Bytes(Vec<u8>),
    Stream(reqwest::Body),
}

pub struct Prepared {
    pub method: Method,
    pub path_and_query: String,
    pub headers: Vec<(&'static str, String)>,
    pub body: Body,
}

/// 주소 하나: 붙는 주소, 그 주소용 클라이언트, 보낼 Host(둘째 주소면 첫 주소의 것)
struct Base {
    url: Url,
    client: reqwest::Client,
    host: Option<String>,
}

pub struct Transport {
    bases: Vec<Base>,
    preferred: AtomicUsize,
    /// 첫 주소 이름으로 검증하는 설정(WebSocket은 어느 주소로 붙든 이 설정과 첫 주소 이름을 쓴다)
    tls: Arc<ClientConfig>,
    primary: Url,
    user_agent: String,
}

fn build_client(tls: &Arc<ClientConfig>, user_agent: &str) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .use_preconfigured_tls((**tls).clone())
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .user_agent(user_agent)
        .build()
        .map_err(|e| e.to_string())
}

impl Transport {
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn new(ep: &Endpoint, app_version: &str) -> Result<Transport, String> {
        Transport::with_lan(ep, app_version, None)
    }

    /// lan: 이 PC에서만 쓰는 같은 망 주소(선택). 먼저 시도하고, 인증서 이름·Host는 공인 주소(첫 주소)로 둔다
    pub fn with_lan(ep: &Endpoint, app_version: &str, lan: Option<&Url>) -> Result<Transport, String> {
        ep.validate()?;
        let mut urls = ep.base_urls();
        // 같은 망 주소를 처음부터 먼저 시도한다(실패하면 다음 주소, 붙은 주소를 기억)
        let mut first_try = 0;
        if let Some(l) = lan {
            match urls.iter().position(|u| authority_of(u) == authority_of(l)) {
                Some(i) => first_try = i,
                None if !urls.is_empty() => {
                    urls.push(l.clone());
                    first_try = urls.len() - 1;
                }
                None => {}
            }
        }
        let primary = urls.first().cloned().ok_or("주소가 없습니다.")?;
        let tls = client_config(&ep.tls)?;
        let user_agent = format!("Folio/{app_version}");
        let mut bases = Vec::new();
        for (i, url) in urls.into_iter().enumerate() {
            if i == 0 {
                bases.push(Base { url, client: build_client(&tls, &user_agent)?, host: None });
            } else {
                // 같은 망용 둘째 주소: 그 주소로 붙고, 인증서·Host는 첫 주소 것(0단계 결과 2)
                let cfg = client_config_verifying_as(&ep.tls, server_name_of(&primary)?)?;
                bases.push(Base { url, client: build_client(&cfg, &user_agent)?, host: Some(authority_of(&primary)) });
            }
        }
        Ok(Transport { bases, preferred: AtomicUsize::new(first_try), tls, primary, user_agent })
    }

    pub fn tls(&self) -> Arc<ClientConfig> {
        self.tls.clone()
    }

    /// 첫 주소(공인 주소). 인증서 이름과 Host는 늘 이 주소다
    pub fn primary(&self) -> &Url {
        &self.primary
    }

    pub fn user_agent(&self) -> &str {
        &self.user_agent
    }

    /// 지금 먼저 쓰는 주소부터 차례로(번호)
    pub fn base_order(&self) -> Vec<usize> {
        let n = self.bases.len();
        let p = self.preferred.load(Ordering::Relaxed) % n.max(1);
        (0..n).map(|i| (p + i) % n).collect()
    }

    pub fn mark_good(&self, idx: usize) {
        self.preferred.store(idx, Ordering::Relaxed);
    }

    /// 경로 이름·인자로 요청을 만든다
    pub fn prepare(
        route: &'static Route,
        params: Option<&Value>,
        query: Option<&Value>,
        body: Option<&Value>,
        request_id: Option<&str>,
        token: Option<&str>,
    ) -> Result<Prepared, ChatError> {
        let params = normalize_params(route, params)?;
        let pairs = query_pairs(query)?;
        let mut path_and_query = build_path(route, &params);
        if !pairs.is_empty() {
            let mut u = Url::parse("https://x.invalid/").expect("기준 주소");
            u.query_pairs_mut().extend_pairs(pairs.iter().map(|(k, v)| (k.as_str(), v.as_str())));
            path_and_query.push('?');
            path_and_query.push_str(u.query().unwrap_or(""));
        }
        let mut headers: Vec<(&'static str, String)> = Vec::new();
        if route.auth != super::routes::Auth::None {
            let t = token.ok_or_else(|| ChatError::new("auth", "메신저에 로그인되어 있지 않습니다."))?;
            headers.push(("authorization", format!("Bearer {t}")));
        }
        let json_body = match (route.method, body) {
            (_, Some(Value::Null)) | (_, None) => None,
            (Method::Get, Some(_)) => return Err(ChatError::invalid("GET 요청에는 본문이 없습니다.")),
            (_, Some(b)) if !b.is_object() => return Err(ChatError::invalid("본문은 객체여야 합니다.")),
            (_, Some(b)) => Some(b.clone()),
        };
        if route.write {
            let rid = match request_id {
                Some(r) if hash::is_uuid(r) => r.to_lowercase(),
                Some(_) => return Err(ChatError::invalid("요청 ID는 UUID여야 합니다.")),
                None => hash::new_request_id(),
            };
            // 입력 해시: 보낸 그대로의 params·query·body(없으면 {})
            let query_obj = Value::Object(pairs.iter().map(|(k, v)| (k.clone(), Value::String(v.clone()))).collect());
            let h = hash::input_hash(route.op, Some(&params), Some(&query_obj), json_body.as_ref());
            headers.push((HDR_REQUEST_ID, rid));
            headers.push((HDR_INPUT_HASH, h));
        }
        // 본문 없는 POST·PUT·PATCH는 {}를 보낸다(서버가 JSON 본문을 기대한다). GET·DELETE는 본문 없음
        let body = match (json_body, route.method) {
            (Some(b), _) => Body::Json(b),
            (None, Method::Post | Method::Put | Method::Patch) => Body::Json(Value::Object(Map::new())),
            (None, _) => Body::None,
        };
        Ok(Prepared { method: route.method, path_and_query, headers, body })
    }

    fn request(&self, base: &Base, p: &Prepared, timeout: Duration) -> reqwest::RequestBuilder {
        let url = format!("{}{}", base.url.as_str().trim_end_matches('/'), p.path_and_query);
        let m = match p.method {
            Method::Get => reqwest::Method::GET,
            Method::Post => reqwest::Method::POST,
            Method::Patch => reqwest::Method::PATCH,
            Method::Put => reqwest::Method::PUT,
            Method::Delete => reqwest::Method::DELETE,
        };
        let mut rb = base.client.request(m, url).timeout(timeout).header(HDR_CLIENT_FEATURES, CLIENT_FEATURES.join(","));
        if let Some(h) = &base.host {
            rb = rb.header("host", h);
        }
        for (k, v) in &p.headers {
            rb = rb.header(*k, v);
        }
        match &p.body {
            Body::None => rb,
            Body::Json(v) => rb.header("content-type", "application/json").body(serde_json::to_vec(v).unwrap_or_default()),
            Body::Bytes { data, content_type } => rb.header("content-type", content_type).body(data.clone()),
        }
    }

    /// 보내고 응답을 그대로 돌려준다(상태 코드 확인 전). 닿지 않으면 다음 주소로
    pub async fn send_raw(&self, p: &Prepared, timeout: Duration) -> Result<reqwest::Response, ChatError> {
        let mut last = ChatError::new("config", "메신저 서버 주소가 없습니다.");
        for idx in self.base_order() {
            match self.request(&self.bases[idx], p, timeout).send().await {
                Ok(r) => {
                    self.mark_good(idx);
                    return Ok(r);
                }
                Err(e) => {
                    last = net_error(&e);
                    // 연결 전 단계(연결·TLS·시간 초과)만 다음 주소로 넘긴다
                    if !(e.is_connect() || e.is_timeout() || last.kind == "tls") {
                        return Err(last);
                    }
                }
            }
        }
        Err(last)
    }

    /// JSON 응답을 읽는다. 2xx가 아니면 오류 본문을 읽어 ChatError로
    pub async fn send_json(&self, p: &Prepared, timeout: Duration) -> Result<Value, ChatError> {
        let r = self.send_raw(p, timeout).await?;
        let status = r.status().as_u16();
        let bytes = r.bytes().await.map_err(|e| net_error(&e))?;
        if !(200..300).contains(&status) {
            return Err(http_error(status, &bytes));
        }
        if bytes.is_empty() {
            return Ok(Value::Object(Map::new()));
        }
        serde_json::from_slice(&bytes).map_err(|_| ChatError::new("network", "메신저 서버 응답을 읽지 못했습니다."))
    }

    /// 중계(relay.rs)가 넘기는 일반 HTTP 요청. 연결은 reqwest 풀에서 다시 쓴다(요청마다 TLS를 새로 맺지 않는다).
    /// 본문을 다 가진 요청은 닿지 않으면 다음 주소로 넘기고, 흘려 보내는 본문은 지금 먼저 쓰는 주소로만 보낸다
    pub async fn forward(
        &self,
        method: reqwest::Method,
        path_and_query: &str,
        headers: &[(String, String)],
        body: RelayBody,
        timeout: Duration,
    ) -> Result<reqwest::Response, ChatError> {
        let build = |base: &Base, body: Option<reqwest::Body>| {
            let url = format!("{}{}", base.url.as_str().trim_end_matches('/'), path_and_query);
            let mut rb = base.client.request(method.clone(), url).timeout(timeout);
            if let Some(h) = &base.host {
                rb = rb.header("host", h);
            }
            for (k, v) in headers {
                rb = rb.header(k.as_str(), v.as_str());
            }
            match body {
                Some(b) => rb.body(b),
                None => rb,
            }
        };
        let bytes = match body {
            RelayBody::Stream(b) => {
                let idx = self.base_order().first().copied().unwrap_or(0);
                let base = self.bases.get(idx).ok_or_else(|| ChatError::new("config", "메신저 서버 주소가 없습니다."))?;
                return build(base, Some(b)).send().await.map_err(|e| net_error(&e));
            }
            RelayBody::Bytes(v) => Some(v),
            RelayBody::Empty => None,
        };
        let mut last = ChatError::new("config", "메신저 서버 주소가 없습니다.");
        for idx in self.base_order() {
            match build(&self.bases[idx], bytes.clone().map(reqwest::Body::from)).send().await {
                Ok(r) => {
                    self.mark_good(idx);
                    return Ok(r);
                }
                Err(e) => {
                    last = net_error(&e);
                    if !(e.is_connect() || e.is_timeout() || last.kind == "tls") {
                        return Err(last);
                    }
                }
            }
        }
        Err(last)
    }

    /// WebSocket: (번호, 붙을 주소 host:port, 요청 주소). 요청 주소는 늘 첫 주소라 TLS 이름과 Host가 첫 주소 것이다
    pub fn ws_targets(&self) -> Vec<(usize, String, String)> {
        let request = format!("wss://{}/v1/ws", authority_of(&self.primary));
        self.base_order()
            .into_iter()
            .map(|i| {
                let u = &self.bases[i].url;
                let mut addr = authority_of(u);
                if u.port().is_none() {
                    addr.push_str(":443");
                }
                (i, addr, request.clone())
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::super::routes::find;
    use super::*;
    use serde_json::json;

    #[test]
    fn prepares_write_with_idempotency_headers() {
        let r = find("messageSend").unwrap();
        let rid = "8e0f7a1c-0000-4000-8000-000000000001";
        let body = json!({"body": "안녕", "thread_root_id": null, "file_ids": []});
        let p = Transport::prepare(r, Some(&json!({"channel_id": "12"})), None, Some(&body), Some(rid), Some("fm_sess_x")).unwrap();
        assert_eq!(p.path_and_query, "/v1/channels/12/messages");
        let h: std::collections::HashMap<_, _> = p.headers.iter().cloned().collect();
        assert_eq!(h["authorization"], "Bearer fm_sess_x");
        assert_eq!(h[HDR_REQUEST_ID], rid);
        // contract.test.ts 벡터와 같은 해시(문자열 "12"도 숫자 12로 정규화)
        assert_eq!(h[HDR_INPUT_HASH], "9fa2fe646fa66d15dbb05c8b1ee353cf6aaec3adedc9a7f92d3288826b356eb0");
    }

    #[test]
    fn reads_and_bodyless_writes() {
        let p = Transport::prepare(find("messageList").unwrap(), Some(&json!({"channel_id": 3})),
            Some(&json!({"before_seq": 40, "limit": 20, "after_seq": null})), None, None, Some("t")).unwrap();
        assert_eq!(p.path_and_query, "/v1/channels/3/messages?before_seq=40&limit=20");
        assert!(p.headers.iter().all(|(k, _)| *k != HDR_REQUEST_ID));
        assert!(matches!(p.body, Body::None));

        let p = Transport::prepare(find("reactionRemove").unwrap(), Some(&json!({"message_id": 3, "emoji": "👍"})), None, None, None, Some("t")).unwrap();
        assert_eq!(p.path_and_query, "/v1/messages/3/reactions/%F0%9F%91%8D");
        assert!(matches!(p.body, Body::None));
        let h: std::collections::HashMap<_, _> = p.headers.iter().cloned().collect();
        assert!(hash::is_uuid(&h[HDR_REQUEST_ID]));
        assert_eq!(h[HDR_INPUT_HASH], hash::input_hash("reactions.remove", Some(&json!({"message_id": 3, "emoji": "👍"})), None, None));

        let p = Transport::prepare(find("channelJoin").unwrap(), Some(&json!({"channel_id": 3})), None, None, None, Some("t")).unwrap();
        assert!(matches!(p.body, Body::Json(ref v) if v == &json!({})));
    }

    #[test]
    fn rejects_bad_input() {
        let send = find("messageSend").unwrap();
        let err = |r: Result<Prepared, ChatError>| r.err().map(|e| e.kind);
        assert_eq!(err(Transport::prepare(send, Some(&json!({})), None, None, None, Some("t"))), Some("invalid"));
        assert_eq!(err(Transport::prepare(send, Some(&json!({"channel_id": -1})), None, None, None, Some("t"))), Some("invalid"));
        assert_eq!(err(Transport::prepare(send, Some(&json!({"channel_id": 1, "x": 2})), None, None, None, Some("t"))), Some("invalid"));
        assert_eq!(err(Transport::prepare(send, Some(&json!({"channel_id": 1})), None, None, Some("nope"), Some("t"))), Some("invalid"));
        assert_eq!(err(Transport::prepare(send, Some(&json!({"channel_id": 1})), None, None, None, None)), Some("auth"));
        assert_eq!(err(Transport::prepare(find("sync").unwrap(), None, None, Some(&json!({})), None, Some("t"))), Some("invalid"));
        // 인증 전 경로는 토큰 없이 된다
        assert!(Transport::prepare(find("meta").unwrap(), None, None, None, None, None).is_ok());
    }

    #[test]
    fn parses_error_bodies() {
        let e = http_error(409, br#"{"code":"PT409","message":"x","details":{"reason":"request_id_reused","extra":1}}"#);
        assert_eq!(e.code.as_deref(), Some("PT409"));
        assert_eq!(e.reason(), Some("request_id_reused"));
        let e = http_error(422, br#"{"code":"PT422","message":"m","details":"{\"reason\":\"validation\"}"}"#);
        assert_eq!(e.reason(), Some("validation"));
        let e = http_error(502, b"<html>bad gateway</html>");
        assert_eq!((e.status, e.code.clone(), e.kind), (Some(502), None, "http"));
    }

    #[test]
    fn encodes_like_encode_uri_component() {
        assert_eq!(encode_component("a b/c?d&é'()*!~"), "a%20b%2Fc%3Fd%26%C3%A9'()*!~");
    }
}
