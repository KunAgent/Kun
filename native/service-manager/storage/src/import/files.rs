//! Stream files into the candidate, never open an exported database with SQLite.
//! All file names come from strict allowlists. No path stored in an imported
//! record (including localFilePath) is followed.
use super::*;
use std::io::Write;

pub(super) fn safe_name(s: &str) -> bool {
    s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

pub(super) fn directory(root: &Path, relative: &Path) -> Result<PathBuf> {
    let mut dir = root.to_path_buf();
    for part in relative.components() {
        let std::path::Component::Normal(name) = part else {
            return Err("invalid path component".into());
        };
        dir.push(name);
        match dir.symlink_metadata() {
            Ok(m) if m.is_dir() => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let mut builder = fs::DirBuilder::new();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::DirBuilderExt;
                    builder.mode(0o700);
                }
                builder.create(&dir)?;
                sync(dir.parent().ok_or("missing parent")?)?;
            }
            _ => return Err("unsafe staging path".into()),
        }
    }
    Ok(dir)
}

pub(super) fn sync(dir: &Path) -> Result<()> {
    #[cfg(unix)]
    fs::File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

fn transfer(mut src: fs::File, mut out: impl Write, hash: &mut Sha256) -> Result<i64> {
    let mut bytes = 0i64;
    let mut buf = [0u8; 65536];
    loop {
        let n = src.read(&mut buf)?;
        if n == 0 {
            break;
        }
        bytes = bytes.checked_add(n as i64).ok_or("oversized file")?;
        hash.update(&buf[..n]);
        out.write_all(&buf[..n])?;
    }
    Ok(bytes)
}

pub(super) fn copy(
    input: fs::File,
    dir: &Path,
    path: &Path,
    hash: &mut Sha256,
) -> Result<(i64, String)> {
    let parent = directory(dir, path.parent().ok_or("invalid path")?)?;
    let mut dst = private_file(&dir.join(path))?;
    let bytes = transfer(input, &mut dst, hash)?;
    dst.sync_all()?;
    sync(&parent)?;
    Ok((bytes, format!("{:x}", hash.clone().finalize())))
}

pub(super) fn checksum(path: &Path) -> Result<(i64, String)> {
    private_entry(path)?;
    let mut hash = Sha256::new();
    let len = transfer(open_input(path)?, std::io::sink(), &mut hash)?;
    Ok((len, format!("{:x}", hash.finalize())))
}

pub(super) fn verify(dir: &Path, path: &Path, bytes: i64, digest: &str) -> Result<()> {
    let full = dir.join(path);
    if !full.canonicalize()?.starts_with(dir) {
        return Err("payload outside candidate".into());
    }
    let (size, actual) = checksum(&full)?;
    if size != bytes || actual != digest {
        return Err("payload verification failed".into());
    }
    Ok(())
}
