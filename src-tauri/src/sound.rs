//! 알림 소리 (0.6.3). 소리 파일은 scripts/gen-notify-sounds.mjs가 합성한 24 kHz 16비트 모노 WAV다.
//! Windows PlaySound로 비동기 재생한다. 창이 숨어 있어도(트레이) WebView와 상관없이 소리가 난다.
//! 크기는 샘플에 곱해 맞춘다. PlaySound(SND_MEMORY|SND_ASYNC)는 재생이 끝날 때까지 버퍼를 읽으므로
//! 만든 버퍼는 (소리, 5% 단위 크기)마다 한 번 만들어 프로그램이 끝날 때까지 둔다(많아야 6×21개, 각 60KB 아래).
use std::collections::HashMap;
use std::sync::Mutex;

pub const NONE: &str = "none";

pub const SOUNDS: &[(&str, &[u8])] = &[
    ("chime", include_bytes!("../sounds/chime.wav")),
    ("pop", include_bytes!("../sounds/pop.wav")),
    ("ping", include_bytes!("../sounds/ping.wav")),
    ("bell", include_bytes!("../sounds/bell.wav")),
    ("marimba", include_bytes!("../sounds/marimba.wav")),
    ("knock", include_bytes!("../sounds/knock.wav")),
    // 통화 벨(0.7.1). 알림 소리 선택지에는 없다(app/src/notify/soundPrefs.ts)
    ("ring", include_bytes!("../sounds/ring.wav")),
];

const HEADER: usize = 44;

pub fn known(id: &str) -> bool {
    id == NONE || SOUNDS.iter().any(|(n, _)| *n == id)
}

/// 크기를 5% 단위로 맞춘다(0~100)
pub fn step(volume: u8) -> u8 {
    ((volume.min(100) as u16 + 2) / 5 * 5) as u8
}

/// 크기를 곱한 WAV. 없는 소리·"none"·크기 0이면 None
pub fn scaled(id: &str, volume: u8) -> Option<Vec<u8>> {
    let v = step(volume);
    if v == 0 {
        return None;
    }
    let raw = SOUNDS.iter().find(|(n, _)| *n == id)?.1;
    if raw.len() < HEADER || &raw[0..4] != b"RIFF" || &raw[36..40] != b"data" {
        return None;
    }
    let mut out = raw.to_vec();
    let gain = v as f32 / 100.0;
    for chunk in out[HEADER..].chunks_exact_mut(2) {
        let s = i16::from_le_bytes([chunk[0], chunk[1]]) as f32 * gain;
        chunk.copy_from_slice(&(s.round().clamp(-32768.0, 32767.0) as i16).to_le_bytes());
    }
    Some(out)
}

static CACHE: Mutex<Option<HashMap<(&'static str, u8), &'static [u8]>>> = Mutex::new(None);

fn buffer(id: &str, volume: u8) -> Option<&'static [u8]> {
    let name = SOUNDS.iter().find(|(n, _)| *n == id)?.0;
    let key = (name, step(volume));
    let mut cache = CACHE.lock().unwrap_or_else(|p| p.into_inner());
    let map = cache.get_or_insert_with(HashMap::new);
    if let Some(b) = map.get(&key) {
        return Some(b);
    }
    let b: &'static [u8] = Box::leak(scaled(id, volume)?.into_boxed_slice());
    map.insert(key, b);
    Some(b)
}

/// 비동기로 재생한다. 앞 소리가 아직 나고 있으면 끊고 새로 낸다
pub fn play(id: &str, volume: u8) {
    let Some(_b) = buffer(id, volume) else { return };
    #[cfg(windows)]
    unsafe {
        use windows::core::PCWSTR;
        use windows::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_MEMORY, SND_NODEFAULT};
        let _ = PlaySoundW(PCWSTR(_b.as_ptr() as *const u16), None, SND_MEMORY | SND_ASYNC | SND_NODEFAULT);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sounds_are_small_mono_wavs() {
        for (id, raw) in SOUNDS {
            assert_eq!(&raw[0..4], b"RIFF", "{id}");
            assert_eq!(u16::from_le_bytes([raw[22], raw[23]]), 1, "{id} 모노");
            assert_eq!(u32::from_le_bytes([raw[24], raw[25], raw[26], raw[27]]), 24000, "{id} 24kHz");
            assert!(raw.len() < 64 * 1024, "{id} {}바이트", raw.len());
        }
        assert!(known("none") && known("chime") && !known("../x"));
    }

    #[test]
    fn volume_scales_samples() {
        assert_eq!(step(0), 0);
        assert_eq!(step(52), 50);
        assert_eq!(step(98), 100);
        assert_eq!(step(255), 100);
        assert!(scaled("chime", 0).is_none());
        assert!(scaled("nope", 50).is_none());
        let full = scaled("chime", 100).unwrap();
        let half = scaled("chime", 50).unwrap();
        assert_eq!(full.len(), half.len());
        let peak = |b: &[u8]| b[HEADER..].chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]).unsigned_abs()).max().unwrap();
        let (pf, ph) = (peak(&full), peak(&half));
        assert!((ph as i32 - pf as i32 / 2).abs() <= 1, "{pf} {ph}");
    }
}
