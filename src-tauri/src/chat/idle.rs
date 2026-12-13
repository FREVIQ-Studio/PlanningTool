//! 이 PC에 마지막으로 입력(키보드·마우스)한 뒤 지난 시간. 자동 자리 비움에 쓴다.
//! 무엇을 눌렀는지는 보지 않고 지난 시간만 읽는다. 잰 값은 메신저 서버에 activity 프레임으로 보낸다(ws.rs).

#[cfg(windows)]
pub fn idle_ms() -> Option<u64> {
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    // SAFETY: 크기를 채운 구조체 하나를 넘기고, 실패하면 값을 쓰지 않는다
    let now = unsafe {
        if !GetLastInputInfo(&mut info).as_bool() {
            return None;
        }
        GetTickCount()
    };
    Some(since(now, info.dwTime))
}

#[cfg(not(windows))]
pub fn idle_ms() -> Option<u64> {
    None
}

/// 32비트 밀리초 시계는 49.7일마다 0으로 돌아간다
#[cfg_attr(not(windows), allow(dead_code))]
fn since(now: u32, last: u32) -> u64 {
    now.wrapping_sub(last) as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tick_count_wraps() {
        assert_eq!(since(5_000, 2_000), 3_000);
        assert_eq!(since(500, u32::MAX - 499), 1_000);
    }
}
