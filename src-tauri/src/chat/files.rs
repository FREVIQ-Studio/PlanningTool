//! 파일 올리기·내려받기 (설계 4.6, 6.5, 7.6). 파일 바이트는 WebView를 지나지 않는다
//! (고르기 창으로 고른 파일은 Rust가 디스크에서 읽는다. 붙여넣기·끌어 놓기는 화면이 이진 IPC로 넘긴다).
//! POST /v1/files: 본문 = 파일 바이트. 헤더 content-type, x-pt-file-name(encodeURIComponent), x-pt-file-sha256,
//!   멱등 헤더. 입력 해시의 body = { name, content_type, size, sha256 }.
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};

use super::hash;
use super::http::{encode_component, http_error, net_error, Body, ChatError, Prepared, Transport, HDR_FILE_NAME, HDR_FILE_SHA256, HDR_INPUT_HASH, HDR_REQUEST_ID};
use super::routes::{self, Method};

pub const FILE_BYTES_MAX: usize = 25 * 1024 * 1024;
/// 첨부 캐시 상한. 영상이 쌓여 PC 저장 공간을 채우지 않게 오래된 것부터 지운다
pub const CACHE_BYTES_MAX: u64 = 1024 * 1024 * 1024;
const NAME_MAX: usize = 255;

/// 확장자로 고른 형식. 서버가 내용으로 다시 판별한다
pub fn guess_type(name: &str) -> &'static str {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "pdf" => "application/pdf",
        "txt" | "log" | "md" => "text/plain",
        "csv" => "text/csv",
        "json" => "application/json",
        "zip" => "application/zip",
        "html" | "htm" => "text/html",
        "svg" => "image/svg+xml",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        _ => "application/octet-stream",
    }
}

/// 보낼 파일 이름: 경로 글자·제어 문자를 빼고 255자로
pub fn clean_name(name: &str) -> Option<String> {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let n: String = base.chars().filter(|c| !c.is_control()).take(NAME_MAX).collect();
    let n = n.trim().to_string();
    if n.is_empty() || n == "." || n == ".." {
        None
    } else {
        Some(n)
    }
}

/// 다운로드 폴더에 쓸 이름: Windows에서 쓸 수 없는 글자를 _로
pub fn safe_local_name(name: &str) -> String {
    let n: String = clean_name(name)
        .unwrap_or_else(|| "file".into())
        .chars()
        .map(|c| if "<>:\"/\\|?*".contains(c) { '_' } else { c })
        .collect();
    let n = n.trim_end_matches(['.', ' ']).to_string();
    let stem = n.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "LPT1", "LPT2", "LPT3"];
    if n.is_empty() || reserved.contains(&stem.as_str()) {
        format!("_{n}")
    } else {
        n
    }
}

/// 같은 이름이 있으면 "이름 (1).확장자"
pub fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")),
        _ => (name.to_string(), String::new()),
    };
    for i in 1..1000 {
        let p = dir.join(format!("{stem} ({i}){ext}"));
        if !p.exists() {
            return p;
        }
    }
    dir.join(format!("{stem} ({}){ext}", hash::new_request_id()))
}

pub fn prepare_upload(name: &str, content_type: &str, data: Vec<u8>, request_id: Option<&str>, token: &str) -> Result<Prepared, ChatError> {
    let route = routes::find("fileUpload").expect("fileUpload 경로");
    let name = clean_name(name).ok_or_else(|| ChatError::invalid("파일 이름이 없습니다."))?;
    if data.is_empty() {
        return Err(ChatError::invalid("빈 파일은 올릴 수 없습니다."));
    }
    if data.len() > FILE_BYTES_MAX {
        return Err(ChatError::invalid("25MB를 넘는 파일은 올릴 수 없습니다. 큰 원본은 NAS·드라이브 링크를 붙이세요."));
    }
    let content_type = if content_type.is_empty() || content_type.len() > 128 || content_type.contains(['\r', '\n']) {
        guess_type(&name).to_string()
    } else {
        content_type.to_string()
    };
    let rid = match request_id {
        Some(r) if hash::is_uuid(r) => r.to_lowercase(),
        Some(_) => return Err(ChatError::invalid("요청 ID는 UUID여야 합니다.")),
        None => hash::new_request_id(),
    };
    let sha = hash::sha256_hex(&data);
    let body = json!({"name": name, "content_type": content_type, "size": data.len(), "sha256": sha});
    let ih = hash::input_hash(route.op, None, None, Some(&body));
    Ok(Prepared {
        method: Method::Post,
        path_and_query: route.path.to_string(),
        headers: vec![
            ("authorization", format!("Bearer {token}")),
            (HDR_REQUEST_ID, rid),
            (HDR_INPUT_HASH, ih),
            (HDR_FILE_NAME, encode_component(&name)),
            (HDR_FILE_SHA256, sha),
        ],
        body: Body::Bytes { data, content_type },
    })
}

pub async fn upload(t: &Transport, p: &Prepared) -> Result<Value, ChatError> {
    t.send_json(p, Duration::from_secs(300)).await
}

/// GET /v1/files/{id} 바이트. 크기 상한을 넘으면 멈춘다
pub async fn fetch(t: &Transport, file_id: &str, token: &str) -> Result<Vec<u8>, ChatError> {
    if !hash::is_uuid(file_id) {
        return Err(ChatError::invalid("파일 ID가 틀립니다."));
    }
    let route = routes::find("fileGet").expect("fileGet 경로");
    let p = Transport::prepare(route, Some(&json!({"file_id": file_id.to_lowercase()})), None, None, None, Some(token))?;
    let mut r = t.send_raw(&p, Duration::from_secs(300)).await?;
    let status = r.status().as_u16();
    if !(200..300).contains(&status) {
        let b = r.bytes().await.map_err(|e| net_error(&e))?;
        return Err(http_error(status, &b));
    }
    let mut out = Vec::new();
    while let Some(chunk) = r.chunk().await.map_err(|e| net_error(&e))? {
        if out.len() + chunk.len() > FILE_BYTES_MAX + 1024 {
            return Err(ChatError::new("network", "파일이 너무 큽니다."));
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

/// 임시 이름으로 쓴 뒤 옮긴다(받다가 끊기면 반쪽 파일이 남지 않게)
pub fn write_atomic(path: &Path, data: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension(format!("{}.part", hash::new_request_id()));
    std::fs::write(&tmp, data).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// 캐시 폴더가 상한을 넘으면 먼저 받은 것부터 지운다. 방금 받은 keep은 남긴다
pub fn prune_cache(dir: &Path, max: u64, keep: &Path) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut all: Vec<(std::time::SystemTime, u64, PathBuf)> = rd
        .flatten()
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            m.is_file().then(|| (m.modified().unwrap_or(std::time::UNIX_EPOCH), m.len(), e.path()))
        })
        .collect();
    let mut total: u64 = all.iter().map(|x| x.1).sum();
    all.sort();
    for (_, len, path) in all {
        if total <= max {
            break;
        }
        // 다른 받기가 쓰고 있는 임시 파일(.part)은 건드리지 않는다
        if path == keep || path.extension().is_some_and(|e| e == "part") {
            continue;
        }
        if std::fs::remove_file(&path).is_ok() {
            total -= len;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(clean_name("C:\\Users\\me\\기획서.pdf").as_deref(), Some("기획서.pdf"));
        assert_eq!(clean_name("../.."), None);
        assert_eq!(safe_local_name("a<b>:c?.txt"), "a_b__c_.txt");
        assert_eq!(safe_local_name("CON.txt"), "_CON.txt");
        assert_eq!(safe_local_name("x. "), "x");
        assert_eq!(guess_type("A.PNG"), "image/png");
        assert_eq!(guess_type("noext"), "application/octet-stream");
    }

    #[test]
    fn unique_names() {
        let dir = std::env::temp_dir().join(format!("folio-chat-test-{}", hash::new_request_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = unique_path(&dir, "a.txt");
        write_atomic(&a, b"1").unwrap();
        assert_eq!(unique_path(&dir, "a.txt").file_name().unwrap(), "a (1).txt");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn cache_is_pruned_oldest_first() {
        let dir = std::env::temp_dir().join(format!("folio-chat-cache-{}", hash::new_request_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let at = |s: u64| std::time::UNIX_EPOCH + Duration::from_secs(1_000_000 + s);
        for (name, t) in [("old", 1), ("mid", 2), ("new", 3)] {
            let p = dir.join(name);
            std::fs::write(&p, [0u8; 10]).unwrap();
            std::fs::File::options().write(true).open(&p).unwrap().set_modified(at(t)).unwrap();
        }
        prune_cache(&dir, 30, &dir.join("new"));
        assert!(dir.join("old").exists());
        prune_cache(&dir, 20, &dir.join("new"));
        assert!(!dir.join("old").exists() && dir.join("mid").exists());
        prune_cache(&dir, 0, &dir.join("new"));
        assert!(!dir.join("mid").exists() && dir.join("new").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn upload_headers_and_hash() {
        let rid = "8e0f7a1c-0000-4000-8000-000000000001";
        let p = prepare_upload("화면 1.png", "", b"abc".to_vec(), Some(rid), "fm_sess_x").unwrap();
        let h: std::collections::HashMap<_, _> = p.headers.iter().cloned().collect();
        let sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert_eq!(h[HDR_FILE_SHA256], sha);
        assert_eq!(h[HDR_FILE_NAME], "%ED%99%94%EB%A9%B4%201.png");
        let body = json!({"name": "화면 1.png", "content_type": "image/png", "size": 3, "sha256": sha});
        assert_eq!(h[HDR_INPUT_HASH], hash::input_hash("files.upload", None, None, Some(&body)));
        assert!(matches!(p.body, Body::Bytes { ref content_type, .. } if content_type == "image/png"));
        assert!(prepare_upload("a.bin", "", vec![0; FILE_BYTES_MAX + 1], None, "t").is_err());
        assert!(prepare_upload("a.bin", "", vec![], None, "t").is_err());
    }
}
