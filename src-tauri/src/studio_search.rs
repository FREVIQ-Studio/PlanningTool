//! minishlab/potion-multilingual-128M (MIT), opt-in CPU inference.
//! Only public model files live on disk. No query or document is stored here.
use crate::chat::endpoint::{client_config, Tls};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::{fs, io::AsyncWriteExt};

const BASE:&str="https://huggingface.co/minishlab/potion-multilingual-128M/resolve/73908c3438cf03b6a01bcb9611d62b23d0726f08";
const FILES: [(&str, usize, &str); 2] = [
    (
        "tokenizer.json",
        18616131,
        "19f1909063da3cfe3bd83a782381f040dccea475f4816de11116444a73e1b6a1",
    ),
    (
        "model.safetensors",
        512361560,
        "14b5eb39cb4ce5666da8ad1f3dc6be4346e9b2d601c073302fa0a31bf7943397",
    ),
];
const ERROR: &str = "모델을 확인할 수 없습니다. 저장 공간과 네트워크를 확인하세요.";
static BUSY: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);
static MODEL: Mutex<Option<Arc<Model>>> = Mutex::new(None);
struct Unlock;
impl Drop for Unlock {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

fn verified(data: &[u8], size: usize, hash: &str) -> bool {
    data.len() == size && format!("{:x}", Sha256::digest(data)) == hash
}
async fn fetch(
    dir: &Path,
    name: &str,
    size: usize,
    hash: &str,
    install: bool,
) -> Result<Option<Vec<u8>>, String> {
    let path = dir.join(name);
    if fs::metadata(&path)
        .await
        .is_ok_and(|m| m.len() == size as u64)
    {
        let data = fs::read(&path).await.map_err(|_| ERROR)?;
        if verified(&data, size, hash) {
            return Ok(Some(data));
        }
    }
    if !install {
        return Ok(None);
    }
    let tls = client_config(&Tls::Public).map_err(|_| ERROR)?;
    let client = reqwest::Client::builder()
        .use_preconfigured_tls((*tls).clone())
        .https_only(true)
        .timeout(Duration::from_secs(1200))
        .build()
        .map_err(|_| ERROR)?;
    let mut response = client
        .get(format!("{BASE}/{name}"))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| ERROR)?;
    let mut data = Vec::with_capacity(size);
    while let Some(chunk) = response.chunk().await.map_err(|_| ERROR)? {
        if data.len() + chunk.len() > size {
            return Err(ERROR.into());
        }
        data.extend_from_slice(&chunk);
    }
    if !verified(&data, size, hash) {
        return Err("모델 SHA-256 검증 실패".into());
    }
    fs::create_dir_all(dir).await.map_err(|_| ERROR)?;
    let tmp = path.with_extension("part");
    let mut file = fs::File::create(&tmp).await.map_err(|_| ERROR)?;
    file.write_all(&data).await.map_err(|_| ERROR)?;
    file.flush().await.map_err(|_| ERROR)?;
    drop(file);
    fs::rename(tmp, path).await.map_err(|_| ERROR)?;
    Ok(Some(data))
}
#[tauri::command]
pub fn studio_search_cancel() {
    STOP.store(true, Ordering::SeqCst);
}
#[tauri::command]
pub fn studio_search_release() {
    if let Ok(mut model) = MODEL.lock() {
        *model = None;
    }
}
#[tauri::command]
pub async fn studio_search_model(app: AppHandle, install: bool) -> Result<bool, String> {
    if MODEL.lock().map_err(|_| ERROR)?.is_some() {
        return Ok(true);
    }
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("모델 준비 중".into());
    }
    let _guard = Unlock;
    STOP.store(false, Ordering::SeqCst);
    let base = if app.config().identifier == "com.planningtool.localai1213" {
        std::env::current_exe().map_err(|_| ERROR)?.parent().ok_or(ERROR)?.to_owned()
    } else {
        app.path().app_local_data_dir().map_err(|_| ERROR)?
    };
    let dir = base.join("potion-73908c34");
    let load = async {
        let mut files = Vec::new();
        for (name, size, hash) in FILES {
            let Some(bytes) = fetch(&dir, name, size, hash, install).await? else {
                return Ok(false);
            };
            files.push(bytes);
        }
        let model = tokio::task::spawn_blocking(move || {
            let weights = files.pop().ok_or(ERROR)?;
            Model::new(&files[0], weights)
        })
        .await
        .map_err(|_| ERROR)??;
        *MODEL.lock().map_err(|_| ERROR)? = Some(Arc::new(model));
        Ok(true)
    };
    let cancel = async {
        while !STOP.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    tokio::select! { result=load=>result, _=cancel=>Err("취소했습니다.".into()) }
}
#[tauri::command]
pub async fn studio_search_embed(texts: Vec<String>) -> Result<Vec<Vec<f32>>, String> {
    if texts.len() > 64 || texts.iter().any(|t| t.len() > 16000) {
        return Err(ERROR.into());
    }
    let model = MODEL.lock().map_err(|_| ERROR)?.clone().ok_or(ERROR)?;
    tokio::task::spawn_blocking(move || texts.iter().map(|s| model.embed(s)).collect())
        .await
        .map_err(|_| ERROR.into())
}

#[derive(serde::Deserialize)]
struct Tokenizer {
    model: Vocab,
}
#[derive(serde::Deserialize)]
struct Vocab {
    vocab: Vec<(String, f32)>,
}
struct Model {
    tokens: HashMap<String, (usize, f32)>,
    weights: Vec<u8>,
    max: usize,
}
impl Model {
    fn new(json: &[u8], weights: Vec<u8>) -> Result<Self, String> {
        let vocab = serde_json::from_slice::<Tokenizer>(json)
            .map_err(|_| ERROR)?
            .model
            .vocab;
        // Fixed F32 [500353, 256], header length 80. Both inputs already SHA-256 pinned.
        if vocab.len() != 500353 || weights.len() != 88 + vocab.len() * 1024 {
            return Err(ERROR.into());
        }
        let max = vocab.iter().map(|p| p.0.len()).max().unwrap_or_default();
        let tokens = vocab
            .into_iter()
            .enumerate()
            .map(|(i, (s, p))| (s, (i, p)))
            .collect();
        Ok(Self {
            tokens,
            weights,
            max,
        })
    }
    // Unigram maximum log probability path, metaspace and ASCII punctuation.
    fn embed(&self, input: &str) -> Vec<f32> {
        let mut s = String::new();
        let mut space = true;
        for c in input.chars() {
            if c.is_whitespace() {
                space = true;
                continue;
            }
            if space || c.is_ascii_punctuation() {
                s.push('▁')
            }
            s.push(c);
            space = c.is_ascii_punctuation();
        }
        let mut best = vec![(f32::NEG_INFINITY, 0, 1); s.len() + 1];
        best[0].0 = 0.;
        for (i, c) in s.char_indices() {
            let start = i + c.len_utf8();
            for end in start..=s.len().min(i + self.max) {
                let Some(part) = s.get(i..end) else { continue };
                let (id, p) = match self.tokens.get(part) {
                    Some(pair) => *pair,
                    None if end == start => (1, -100.),
                    None => continue,
                };
                let score = best[i].0 + p;
                if score > best[end].0 {
                    best[end] = (score, i, id)
                }
            }
        }
        let mut out = vec![0f32; 256];
        let mut end = s.len();
        while end > 0 {
            let (_, prev, id) = best[end];
            end = prev;
            if id <= 1 {
                continue;
            }
            let offset = 88 + id * 1024;
            for (x, b) in out.iter_mut().zip(self.weights[offset..].chunks_exact(4)) {
                *x += f32::from_le_bytes([b[0], b[1], b[2], b[3]]);
            }
        }
        let norm = out
            .iter()
            .map(|v| v * v)
            .sum::<f32>()
            .sqrt()
            .max(f32::EPSILON);
        for v in &mut out {
            *v /= norm
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sha256_rejects_corruption_and_truncation() {
        let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(verified(b"abc", 3, hash));
        assert!(!verified(b"abd", 3, hash));
        assert!(!verified(b"abc", 4, hash));
    }

    #[test]
    fn korean_unigram_uses_normalized_vectors() {
        let mut weights = vec![0; 88 + 4 * 1024];
        weights[88 + 2 * 1024..92 + 2 * 1024].copy_from_slice(&3f32.to_le_bytes());
        weights[92 + 3 * 1024..96 + 3 * 1024].copy_from_slice(&4f32.to_le_bytes());
        let model = Model {
            tokens: HashMap::from([
                ("▁체력".to_owned(), (2, -1.)),
                ("▁회복".to_owned(), (3, -1.)),
            ]),
            max: 9,
            weights,
        };
        assert_eq!(model.embed("체력 회복")[..2], [0.6, 0.8]);
    }
}
