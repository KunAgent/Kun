//! Conservative scratch-space check. No pruning or fallback to a different volume.
use crate::{Result, MIB};
use std::path::{Path, PathBuf};

#[cfg(unix)]
fn available(path: &Path) -> Result<u64> {
    let stats = rustix::fs::statvfs(path)?;
    Ok(stats.f_bavail.saturating_mul(stats.f_frsize))
}
#[cfg(windows)]
fn available(path: &Path) -> Result<u64> {
    use std::{os::windows::ffi::OsStrExt, ptr::null_mut};
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let path: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0;
    // SAFETY: the directory is NUL-terminated; the output buffer lives across this call.
    if unsafe { GetDiskFreeSpaceExW(path.as_ptr(), &mut free, null_mut(), null_mut()) } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(free)
}
#[cfg(not(any(unix, windows)))]
fn available(_: &Path) -> Result<u64> {
    Err("cannot check space on this platform".into())
}

fn check(free: u64, bytes: u64, files: u64) -> Result<()> {
    // B-trees, WAL, temporary space and slack for unrelated activity. Still
    // fail the import on SQLITE_FULL: this estimate is not a reservation.
    let need = bytes
        .saturating_mul(4)
        .saturating_add(files.saturating_mul(8192))
        .saturating_add(256 * MIB as u64);
    if need >= free {
        return Err(format!("insufficient staging space: need more than {need} bytes").into());
    }
    Ok(())
}

pub(crate) fn preflight(root: &Path, parent: &Path, files: &[PathBuf]) -> Result<()> {
    let mut bytes = 0u64;
    for path in files {
        let metadata = root.join(path).symlink_metadata()?;
        if !metadata.is_file() {
            return Err("source is no longer a regular file".into());
        }
        bytes = bytes.saturating_add(metadata.len());
    }
    check(available(parent)?, bytes, files.len() as u64)
}

#[test]
fn space_exhaustion_including_overflow_is_a_hard_failure() {
    assert!(check(512 * MIB as u64, 128 * MIB as u64, 1).is_err());
    assert!(check(1024 * MIB as u64, 128 * MIB as u64, 1).is_ok());
    assert!(check(u64::MAX, u64::MAX, 1).is_err());
}
