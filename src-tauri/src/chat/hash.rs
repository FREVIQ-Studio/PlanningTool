//! 멱등성 도우미 (설계 7.6). messenger/protocol/src/canonical.ts·node.ts와 같은 값을 낸다.
//! - 입력 해시: sha256_hex(op + "\n" + canonical({params, query, body}))
//! - 업로드 파일 ID: UUID v5(FILE_ID_NAMESPACE, 요청 ID 소문자)
use serde_json::Value;
use sha1::Sha1;
use sha2::{Digest, Sha256};

#[allow(dead_code)] // 서버 계약 확인용(시험 벡터). 앱은 서버가 돌려준 파일 ID를 쓴다
pub const FILE_ID_NAMESPACE: &str = "6f1c2b8e-3d4a-5e6f-8a9b-0c1d2e3f4a5b";

/// JSON.stringify와 같은 문자열 표기. serde_json의 문자열 이스케이프는 JSON.stringify와 같다
/// (", \, \b \f \n \r \t, 그 밖의 제어 문자는 \u00xx 소문자, 나머지는 그대로).
fn push_str(out: &mut String, s: &str) {
    out.push_str(&serde_json::to_string(s).expect("문자열 직렬화"));
}

/// JSON.stringify의 숫자 표기. 정수(안전 범위)는 그대로, 정수인 실수는 소수점 없이 쓴다.
fn push_num(out: &mut String, n: &serde_json::Number) {
    if let Some(i) = n.as_i64() {
        out.push_str(&i.to_string());
    } else if let Some(u) = n.as_u64() {
        out.push_str(&u.to_string());
    } else if let Some(f) = n.as_f64() {
        if f.is_finite() && f.fract() == 0.0 && f.abs() < 1e21 {
            out.push_str(&format!("{f:.0}"));
        } else if f.is_finite() {
            // 프로토콜의 값은 정수뿐이다. 실수는 serde_json 표기로 둔다(JS와 다를 수 있는 드문 경우).
            out.push_str(&n.to_string());
        } else {
            out.push_str("null");
        }
    }
}

/// 입력 해시용 정규 JSON: 객체 키를 UTF-16 코드 단위 순서로 정렬한다(JS Array.prototype.sort와 같다).
pub fn canonical(v: &Value) -> String {
    let mut out = String::new();
    write_canonical(&mut out, v);
    out
}

fn write_canonical(out: &mut String, v: &Value) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => push_num(out, n),
        Value::String(s) => push_str(out, s),
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_canonical(out, x);
            }
            out.push(']');
        }
        Value::Object(o) => {
            let mut keys: Vec<&String> = o.keys().collect();
            keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            out.push('{');
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                push_str(out, k);
                out.push(':');
                write_canonical(out, &o[*k]);
            }
            out.push('}');
        }
    }
}

fn or_empty(v: Option<&Value>) -> Value {
    match v {
        Some(Value::Null) | None => Value::Object(Default::default()),
        Some(x) => x.clone(),
    }
}

/// x-pt-input-hash에 넣는 글 (canonical.ts inputHashText)
pub fn input_hash_text(op: &str, params: Option<&Value>, query: Option<&Value>, body: Option<&Value>) -> String {
    let mut o = serde_json::Map::new();
    o.insert("params".into(), or_empty(params));
    o.insert("query".into(), or_empty(query));
    o.insert("body".into(), or_empty(body));
    format!("{op}\n{}", canonical(&Value::Object(o)))
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

pub fn hex(bytes: &[u8]) -> String {
    const H: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push(H[(b >> 4) as usize] as char);
        s.push(H[(b & 15) as usize] as char);
    }
    s
}

/// x-pt-input-hash 값
pub fn input_hash(op: &str, params: Option<&Value>, query: Option<&Value>, body: Option<&Value>) -> String {
    sha256_hex(input_hash_text(op, params, query, body).as_bytes())
}

#[allow(dead_code)]
fn uuid_bytes(s: &str) -> Option<[u8; 16]> {
    let h: String = s.chars().filter(|c| *c != '-').collect();
    if h.len() != 32 {
        return None;
    }
    let mut out = [0u8; 16];
    for i in 0..16 {
        out[i] = u8::from_str_radix(&h[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

#[allow(dead_code)]
fn fmt_uuid(b: &[u8]) -> String {
    let x = hex(&b[..16]);
    format!("{}-{}-{}-{}-{}", &x[0..8], &x[8..12], &x[12..16], &x[16..20], &x[20..32])
}

/// 업로드 요청 ID → 파일 ID (node.ts fileIdFromRequestId)
#[allow(dead_code)]
pub fn file_id_from_request_id(request_id: &str) -> String {
    let ns = uuid_bytes(FILE_ID_NAMESPACE).expect("이름 공간");
    let mut h = Sha1::new();
    h.update(ns);
    h.update(request_id.to_lowercase().as_bytes());
    let mut d = h.finalize().to_vec();
    d[6] = (d[6] & 0x0f) | 0x50;
    d[8] = (d[8] & 0x3f) | 0x80;
    fmt_uuid(&d)
}

pub fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.char_indices().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { c == '-' } else { c.is_ascii_hexdigit() })
}

/// 새 요청 ID (UUID v4, 소문자)
pub fn new_request_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // messenger/protocol/test/contract.test.ts의 "idempotency vectors"와 같은 값
    #[test]
    fn canonical_matches_js() {
        assert_eq!(canonical(&json!({"b": 1, "a": [true, null, "x"]})), r#"{"a":[true,null,"x"],"b":1}"#);
        assert_eq!(canonical(&json!({"s": "줄\n\"따옴표\" \u{1f} \\"})), r#"{"s":"줄\n\"따옴표\" \u001f \\"}"#);
        assert_eq!(canonical(&json!(3.0)), "3");
        assert_eq!(canonical(&json!(-12)), "-12");
        // UTF-16 순서: U+FF5E(～)는 U+1F600(😀, 서로게이트 D83D)보다 뒤다. 코드 포인트 순서와 다르다
        assert_eq!(canonical(&json!({"～": 1, "😀": 2})), r#"{"😀":2,"～":1}"#);
    }

    #[test]
    fn input_hash_vector() {
        let params = json!({"channel_id": 12});
        let body = json!({"body": "안녕", "thread_root_id": null, "file_ids": []});
        assert_eq!(
            input_hash_text("messages.send", Some(&params), None, Some(&body)),
            "messages.send\n{\"body\":{\"body\":\"안녕\",\"file_ids\":[],\"thread_root_id\":null},\"params\":{\"channel_id\":12},\"query\":{}}"
        );
        assert_eq!(
            input_hash("messages.send", Some(&params), None, Some(&body)),
            "9fa2fe646fa66d15dbb05c8b1ee353cf6aaec3adedc9a7f92d3288826b356eb0"
        );
    }

    #[test]
    fn file_id_vector() {
        let a = file_id_from_request_id("8E0F7A1C-0000-4000-8000-000000000001");
        assert_eq!(a, "d21e3401-30fd-5e81-8062-ebbe8c1eac4e");
        assert_eq!(a, file_id_from_request_id("8e0f7a1c-0000-4000-8000-000000000001"));
    }

    #[test]
    fn uuid_check() {
        assert!(is_uuid(&new_request_id()));
        assert!(!is_uuid("8e0f7a1c-0000-4000-8000-00000000000"));
        assert!(!is_uuid("8e0f7a1c+0000-4000-8000-000000000001"));
    }
}
