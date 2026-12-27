//! A migration receipt alone cannot detect a dropped invariant or an unexpected
//! trigger. Compare installed DDL with the same bundled SQLite's reference DDL.
use super::*;
use std::sync::OnceLock;

fn schema_digest(db: &Connection) -> Result<[u8; 32]> {
    let mut stmt = db.prepare(
        "SELECT type,name,tbl_name,coalesce(sql,'') FROM sqlite_schema
        WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name,tbl_name",
    )?;
    let mut rows = stmt.query([])?;
    let mut hash = Sha256::new();
    while let Some(row) = rows.next()? {
        for i in 0..4 {
            let value = row.get_ref(i)?.as_str()?;
            hash.update((value.len() as u64).to_be_bytes());
            hash.update(value.as_bytes());
        }
    }
    Ok(hash.finalize().into())
}

pub(super) fn schema(db: &Connection) -> Result<()> {
    static EXPECTED: OnceLock<[u8; 32]> = OnceLock::new();
    if EXPECTED.get().is_none() {
        let reference = Connection::open_in_memory()?;
        reference.execute_batch(SQL)?;
        let _ = EXPECTED.set(schema_digest(&reference)?);
    }
    if Some(&schema_digest(db)?) != EXPECTED.get() {
        return Err("installed SQLite schema differs from migration".into());
    }
    Ok(())
}

pub(super) fn sidecars(path: &Path, allow_existing: bool) -> Result<()> {
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut side = path.as_os_str().to_owned();
        side.push(suffix);
        let side = Path::new(&side);
        match side.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Ok(_) if allow_existing => {
                private_entry(side)?;
            }
            _ => return Err("unexpected or inaccessible SQLite sidecar".into()),
        }
    }
    Ok(())
}

#[cfg(unix)]
fn unix_id(meta: &fs::Metadata) -> String {
    use std::os::unix::fs::MetadataExt;
    format!("{}:{}", meta.dev(), meta.ino())
}

pub(super) fn lock_id(locked: &fs::File) -> Result<String> {
    #[cfg(unix)]
    {
        Ok(unix_id(&locked.metadata()?))
    }
    #[cfg(windows)]
    {
        Ok(format!("{:?}", file_id(locked)?))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = locked;
        Err("unsupported writer ownership".into())
    }
}

fn entry_id(path: &Path) -> Result<String> {
    let meta = private_entry(path)?;
    // On POSIX do not open/close a second descriptor on a live SQLite
    // database: close(2) could release SQLite's process-wide advisory locks.
    #[cfg(unix)]
    {
        Ok(unix_id(&meta))
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        lock_id(&fs::File::open(path)?)
    }
}

pub(super) fn check_lock(dir: &Path, locked: &fs::File) -> Result<()> {
    if locked.metadata()?.len() != 0 || entry_id(&dir.join("writer.lock"))? != lock_id(locked)? {
        return Err("writer ownership file changed".into());
    }
    Ok(())
}

pub(super) struct Ownership {
    dir: std::path::PathBuf,
    store: String,
    lock: fs::File,
    database_id: String,
}

impl Ownership {
    pub(super) fn open(dir: &Path, store: &str) -> Result<(Self, Connection)> {
        if !dir.symlink_metadata()?.is_dir() {
            return Err("not a staging directory".into());
        }
        let dir = dir.canonicalize()?;
        let path = dir.join("writer.lock");
        private_entry(&path)?;
        let lock = fs::OpenOptions::new().read(true).write(true).open(path)?;
        lock.try_lock()?;
        let database_id = entry_id(&dir.join("core.sqlite3"))?;
        let db = checked(&dir, store, true)?;
        let expected: String = db.query_row(
            "SELECT writer_id FROM store_identity WHERE singleton=1",
            [],
            |r| r.get(0),
        )?;
        if lock_id(&lock)? != expected {
            return Err("ownership file does not belong to this database".into());
        }
        let guard = Self {
            dir,
            store: store.to_owned(),
            lock,
            database_id,
        };
        guard.check()?;
        Ok((guard, db))
    }

    pub(super) fn check(&self) -> Result<()> {
        check_marker(&self.dir, &self.store)?;
        check_lock(&self.dir, &self.lock)?;
        if entry_id(&self.dir.join("core.sqlite3"))? != self.database_id {
            return Err("writer database changed".into());
        }
        Ok(())
    }
}

#[cfg(windows)]
pub(super) fn file_id(file: &fs::File) -> Result<(u32, u32, u32)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the file owns a live handle, info is writable for the whole call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    if info.nNumberOfLinks != 1 {
        return Err("aliased candidate file".into());
    }
    Ok((
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}
