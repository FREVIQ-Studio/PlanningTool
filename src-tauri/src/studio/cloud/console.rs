use super::*;
use std::os::windows::ffi::OsStrExt;
use windows::{core::Owned, Win32::Foundation::HANDLE};

type Job = Owned<HANDLE>;

struct Console(Owned<HANDLE>);
impl Console {
    fn try_wait(&self) -> Result<Option<u32>, String> {
        use windows::Win32::{
            Foundation::WAIT_TIMEOUT,
            System::Threading::{GetExitCodeProcess, WaitForSingleObject},
        };
        unsafe {
            if WaitForSingleObject(*self.0, 0) == WAIT_TIMEOUT {
                return Ok(None);
            }
            let mut code = 0;
            GetExitCodeProcess(*self.0, &mut code).map_err(|_| FAILED)?;
            Ok(Some(code))
        }
    }
}

// Quote for CommandLineToArgvW. No shell or caller-controlled switches.
fn quote(arg: &std::ffi::OsStr) -> Vec<u16> {
    let mut result = vec![34];
    let mut slashes = 0;
    for c in arg.encode_wide() {
        if c == 92 {
            slashes += 1;
            continue;
        }
        result.extend(std::iter::repeat(92).take(if c == 34 { 2 * slashes + 1 } else { slashes }));
        slashes = 0;
        result.push(c);
    }
    result.extend(std::iter::repeat(92).take(2 * slashes));
    result.push(34);
    result
}

fn spawn(cmd: Command) -> Result<(Console, Job), String> {
    use windows::{
        core::{PCWSTR, PWSTR},
        Win32::System::Threading::{
            CreateProcessW, ResumeThread, TerminateProcess, CREATE_NEW_CONSOLE, CREATE_SUSPENDED,
            PROCESS_INFORMATION, STARTUPINFOW,
        },
    };
    // CreateProcess defaults allocate console handles even when Folio itself was
    // launched with redirected IO. Bind the whole tree before its first instruction.
    let exe: Vec<_> = cmd.get_program().encode_wide().chain([0]).collect();
    let dir: Vec<_> = cmd
        .get_current_dir()
        .ok_or(FAILED)?
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect();
    let mut line = quote(cmd.get_program());
    for arg in cmd.get_args() {
        line.push(32);
        line.extend(quote(arg))
    }
    line.push(0);
    let startup = STARTUPINFOW {
        cb: std::mem::size_of::<STARTUPINFOW>() as u32,
        ..Default::default()
    };
    let mut info = PROCESS_INFORMATION::default();
    unsafe {
        CreateProcessW(
            PCWSTR(exe.as_ptr()),
            Some(PWSTR(line.as_mut_ptr())),
            None,
            None,
            false,
            CREATE_NEW_CONSOLE | CREATE_SUSPENDED,
            None,
            PCWSTR(dir.as_ptr()),
            &startup,
            &mut info,
        )
        .map_err(|_| FAILED)?;
        let child = Console(Owned::new(info.hProcess));
        let thread = Owned::new(info.hThread);
        let job = bind_handle(*child.0).map_err(|_| {
            let _ = TerminateProcess(*child.0, 1);
            FAILED
        })?;
        if ResumeThread(*thread) == u32::MAX {
            return Err(FAILED.into());
        }
        Ok((child, job))
    }
}

pub(super) fn login(exe: &Path, p: Provider, flag: &AtomicBool) -> Result<(), String> {
    let mut cmd = Command::new(exe);
    cmd.current_dir(env::temp_dir()).args(p.login());
    let (child, _job) = spawn(cmd)?;
    loop {
        if flag.load(Ordering::Acquire) {
            return Err(CANCEL.into());
        }
        if let Some(status) = child.try_wait().map_err(|_| FAILED)? {
            return if status == 0 {
                Ok(())
            } else {
                Err(LOGIN.into())
            };
        }
        thread::sleep(Duration::from_millis(100));
    }
}
