use std::ffi::c_void;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::os::unix::io::{FromRawFd, RawFd};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const AF_UNIX: i32 = 1;
const SOCK_STREAM: i32 = 1;
const F_SETFD: i32 = 2;
const FD_CLOEXEC: i32 = 1;
const SIGINT: i32 = 2;
const SIGKILL: i32 = 9;
const SIGPIPE: i32 = 13;
const SIGTERM: i32 = 15;
const SIG_IGN: usize = 1;

static SHUTDOWN_SIGNALED: AtomicBool = AtomicBool::new(false);
static TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

extern "C" {
    fn signal(sig: i32, handler: usize) -> usize;
    fn socketpair(domain: i32, kind: i32, protocol: i32, sv: *mut i32) -> i32;
    fn fcntl(fd: i32, cmd: i32, ...) -> i32;
    fn dup(fd: i32) -> i32;
    fn dup2(oldfd: i32, newfd: i32) -> i32;
    fn close(fd: i32) -> i32;
    fn poll(fds: *mut PollFd, nfds: usize, timeout_ms: i32) -> i32;
    fn kill(pid: i32, sig: i32) -> i32;
    #[cfg(target_os = "macos")]
    fn mach_task_self() -> u32;
    #[cfg(target_os = "macos")]
    fn task_info(target_task: u32, flavor: u32, info_out: *mut c_void, count: *mut u32) -> i32;
    #[cfg(target_os = "macos")]
    fn malloc_zone_pressure_relief(zone: *mut c_void, goal: usize) -> usize;
    #[cfg(target_os = "linux")]
    fn sysconf(name: i32) -> isize;
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    fn malloc_trim(pad: usize) -> i32;
}

extern "C" fn handle_termination_signal(_sig: i32) {
    SHUTDOWN_SIGNALED.store(true, Ordering::SeqCst);
}

pub fn install_signal_handlers() {
    unsafe {
        signal(SIGPIPE, SIG_IGN);
        signal(SIGTERM, handle_termination_signal as *const () as usize);
        signal(SIGINT, handle_termination_signal as *const () as usize);
    }
}

pub fn termination_signaled() -> bool {
    SHUTDOWN_SIGNALED.load(Ordering::SeqCst)
}

#[repr(C)]
struct PollFd {
    fd: i32,
    events: i16,
    revents: i16,
}

pub fn wait_fd_readable(fd: RawFd, timeout_ms: i32) -> bool {
    const POLLIN: i16 = 1;
    let mut pfd = PollFd { fd, events: POLLIN, revents: 0 };
    unsafe { poll(&mut pfd, 1, timeout_ms) > 0 }
}

pub fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (&a, &b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    std::hint::black_box(diff) == 0
}

pub fn set_cloexec(fd: RawFd, enabled: bool) -> io::Result<()> {
    let flag = if enabled { FD_CLOEXEC } else { 0 };
    let rc = unsafe { fcntl(fd, F_SETFD, flag) };
    if rc < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub fn socketpair_unix() -> io::Result<(RawFd, RawFd)> {
    let mut fds = [-1i32; 2];
    let rc = unsafe { socketpair(AF_UNIX, SOCK_STREAM, 0, fds.as_mut_ptr()) };
    if rc < 0 {
        return Err(io::Error::last_os_error());
    }
    if let Err(err) = set_cloexec(fds[0], true).and_then(|_| set_cloexec(fds[1], true)) {
        close_fd(fds[0]);
        close_fd(fds[1]);
        return Err(err);
    }
    Ok((fds[0], fds[1]))
}

pub fn split_fd_reader_writer(fd: RawFd) -> io::Result<(File, File)> {
    let cloned = unsafe { dup(fd) };
    if cloned < 0 {
        return Err(io::Error::last_os_error());
    }
    if let Err(err) = set_cloexec(cloned, true) {
        close_fd(cloned);
        return Err(err);
    }
    let reader = unsafe { File::from_raw_fd(fd) };
    let writer = unsafe { File::from_raw_fd(cloned) };
    Ok((reader, writer))
}

/// Async-signal-safe helper invoked strictly inside `CommandExt::pre_exec`.
pub unsafe fn bind_child_ipc_fd(child_fd: RawFd, target_fd: RawFd) -> io::Result<()> {
    if child_fd == target_fd {
        if fcntl(target_fd, F_SETFD, 0) < 0 {
            return Err(io::Error::last_os_error());
        }
        return Ok(());
    }
    if dup2(child_fd, target_fd) < 0 {
        return Err(io::Error::last_os_error());
    }
    if fcntl(target_fd, F_SETFD, 0) < 0 {
        return Err(io::Error::last_os_error());
    }
    close(child_fd);
    Ok(())
}

pub fn close_fd(fd: RawFd) {
    if fd >= 0 {
        unsafe {
            close(fd);
        }
    }
}

pub fn send_sigterm(pid: u32) {
    if pid > 0 && pid <= i32::MAX as u32 {
        unsafe {
            kill(pid as i32, SIGTERM);
        }
    }
}

pub fn send_sigkill(pid: u32) {
    if pid > 0 && pid <= i32::MAX as u32 {
        unsafe {
            kill(pid as i32, SIGKILL);
        }
    }
}

#[cfg(target_os = "macos")]
pub fn current_rss_bytes() -> u64 {
    #[repr(C)]
    struct TimeValue {
        seconds: i32,
        microseconds: i32,
    }
    #[repr(C)]
    struct MachTaskBasicInfo {
        virtual_size: u64,
        resident_size: u64,
        resident_size_max: u64,
        user_time: TimeValue,
        system_time: TimeValue,
        policy: i32,
        suspend_count: i32,
    }
    const MACH_TASK_BASIC_INFO: u32 = 20;
    let mut info = std::mem::MaybeUninit::<MachTaskBasicInfo>::zeroed();
    let mut count = (std::mem::size_of::<MachTaskBasicInfo>() / std::mem::size_of::<u32>()) as u32;
    let kr = unsafe {
        task_info(
            mach_task_self(),
            MACH_TASK_BASIC_INFO,
            info.as_mut_ptr().cast::<c_void>(),
            &mut count,
        )
    };
    if kr == 0 {
        unsafe { info.assume_init().resident_size }
    } else {
        0
    }
}

#[cfg(target_os = "linux")]
pub fn current_rss_bytes() -> u64 {
    const SC_PAGESIZE: i32 = 30;
    let Ok(text) = fs::read_to_string("/proc/self/statm") else {
        return 0;
    };
    let Some(pages) = text.split_whitespace().nth(1).and_then(|v| v.parse::<u64>().ok()) else {
        return 0;
    };
    let page_size = unsafe { sysconf(SC_PAGESIZE) };
    if page_size <= 0 {
        return 0;
    }
    pages.saturating_mul(page_size as u64)
}

pub fn release_unused_memory() {
    #[cfg(target_os = "macos")]
    unsafe {
        malloc_zone_pressure_relief(std::ptr::null_mut(), 0);
    }
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    unsafe {
        malloc_trim(0);
    }
}

pub fn format_utc_iso_now() -> String {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let total_secs = duration.as_secs() as i64;
    let millis = duration.subsec_millis();
    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

// Howard Hinnant's Gregorian conversion relative to 1970-01-01.
fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (y + if m <= 2 { 1 } else { 0 }, m as u32, d as u32)
}

pub fn make_private_dir(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
}

pub fn atomic_write_private_file(path: &Path, content: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no parent"))?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let pid = std::process::id();
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(".{name}.{pid}.{seq}.tmp"));
    let write_res = (|| -> io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp)?;
        file.write_all(content)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

/// Resolves the deepest existing ancestor so missing leaves match `canonicalSessionPath`.
pub fn canonical_or_abs_path(path: &Path) -> io::Result<PathBuf> {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()?.join(path)
    };
    match fs::canonicalize(&abs) {
        Ok(resolved) => Ok(resolved),
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            let parent = abs.parent().ok_or(err)?;
            let leaf = abs
                .file_name()
                .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "missing leaf"))?;
            Ok(canonical_or_abs_path(parent)?.join(leaf))
        }
        Err(err) => Err(err),
    }
}

pub fn path_with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut raw = path.as_os_str().as_bytes().to_vec();
    raw.extend_from_slice(suffix.as_bytes());
    PathBuf::from(std::ffi::OsStr::from_bytes(&raw))
}
