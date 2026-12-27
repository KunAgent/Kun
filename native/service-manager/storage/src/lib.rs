//! Offline storage for the native Manager. Not linked to the shipping gateway.
//! The only creation path is an explicit rehearsal in a new directory.
mod capacity;
mod identity;
mod import;
mod live;
mod operations;
mod reader;
mod transaction;
mod window;
mod writer;

pub use import::{rehearse, HistoryReport, MemoryReport, Report};
pub use transaction::Mutation;
pub use window::{Records, Window};
pub use writer::{Domain, Fence, Flavor, PowerPhase, Receipt, Runtime, Ticket, Writer};

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{fs, path::Path, time::Duration};

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const SQL: &str = include_str!("../migrations/0001_core.sql");
const MAX_SAFE: i64 = 9_007_199_254_740_991;
const MIB: usize = 1024 * 1024;
const APPLICATION_ID: i64 = 0x4B554E31;
const MARKER: &str = ".kun-native-store";

// A second path to a WAL database can have a different lock and sidecars.
// Never open one, even through a nominally read-only SQLite connection.
fn private_entry(path: &Path) -> Result<fs::Metadata> {
    let meta = path.symlink_metadata()?;
    if !meta.is_file() {
        return Err("not a regular candidate file".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() != 1 {
            return Err("aliased candidate file".into());
        }
    }
    #[cfg(windows)]
    {
        identity::file_id(&fs::File::open(path)?)?;
    }
    Ok(meta)
}

fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

fn open_file(path: &Path, writable: bool) -> Result<Connection> {
    // Create is deliberately absent, even on the writer. A missing database is
    // not an empty profile. Canonicalize the parent only (macOS /tmp is a link).
    private_entry(path)?;
    identity::sidecars(path, true)?;
    let access = if writable {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let parent = path.parent().ok_or("missing parent")?.canonicalize()?;
    let db = Connection::open_with_flags(
        parent.join(path.file_name().ok_or("missing filename")?),
        access | OpenFlags::SQLITE_OPEN_NOFOLLOW | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    configure(db, writable)
}

fn configure(db: Connection, writable: bool) -> Result<Connection> {
    db.busy_timeout(Duration::from_millis(500))?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA mmap_size=0; PRAGMA cache_size=-1536;")?;
    if writable {
        db.execute_batch("PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=512; PRAGMA journal_size_limit=8388608;")?;
    } else {
        db.execute_batch("PRAGMA query_only=ON;")?;
    }
    Ok(db)
}

fn check_marker(dir: &Path, id: &str) -> Result<()> {
    // A crash between link and unlink must not expose the same SQLite inode
    // under two names (WAL files are selected by pathname, not by inode).
    if !dir.symlink_metadata()?.is_dir() {
        return Err("invalid candidate directory".into());
    }
    match dir.join("import.partial").symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        _ => return Err("unfinished import, retry in a fresh directory".into()),
    }
    let marker = dir.join(MARKER);
    if id.len() != 32 || private_entry(&marker)?.len() != 32 || fs::read(marker)? != id.as_bytes() {
        return Err("missing or mismatched candidate identity".into());
    }
    Ok(())
}

fn checked(dir: &Path, id: &str, writable: bool) -> Result<Connection> {
    check_marker(dir, id)?;
    let db = open_file(&dir.join("core.sqlite3"), writable)?;
    identity::schema(&db)?;
    let valid: bool = db.query_row(
        "SELECT (SELECT application_id FROM pragma_application_id)=?1
        AND (SELECT user_version FROM pragma_user_version)=1
        AND (SELECT journal_mode FROM pragma_journal_mode)='wal'
        AND (SELECT count(*) FROM schema_migrations)=1
        AND EXISTS(SELECT 1 FROM schema_migrations WHERE version=1 AND digest=?2)
        AND EXISTS(SELECT 1 FROM store_identity WHERE singleton=1 AND id=?3 AND phase='verified')",
        params![APPLICATION_ID, digest(SQL.as_bytes()), id],
        |r| r.get(0),
    )?;
    if !valid {
        return Err("database identity, phase, WAL or schema mismatch".into());
    }
    Ok(db)
}

fn integrity(db: &Connection) -> Result<()> {
    let status: String = db.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    if status != "ok" || db.prepare("PRAGMA foreign_key_check")?.exists([])? {
        return Err("SQLite integrity or foreign key check failed".into());
    }
    Ok(())
}

/// Keyset cursor is the last emitted first-occurrence ordinal, not an OFFSET.
#[derive(Debug)]
pub struct Page {
    pub items: Vec<Value>,
    pub next: Option<i64>,
}

pub struct Candidate(Connection, std::path::PathBuf);
impl Candidate {
    pub fn open(dir: &Path, id: &str) -> Result<Self> {
        Ok(Self(checked(dir, id, false)?, dir.canonicalize()?))
    }
    pub fn verify(&self) -> Result<()> {
        let tx = self.0.unchecked_transaction()?;
        import::verify(&tx, &self.1).map(|_| ())
    }

    pub fn thread(&self, thread: &str) -> Result<Option<Value>> {
        let tx = self.0.unchecked_transaction()?;
        let record: Option<String> = tx
            .query_row("SELECT metadata FROM threads WHERE id=?1", [thread], |r| {
                r.get(0)
            })
            .optional()?;
        let Some(record) = record else {
            return Ok(None);
        };
        let mut result: Value = serde_json::from_str(&record)?;
        let mut turns = Vec::new();
        let mut size = record.len();
        let mut stmt =
            tx.prepare_cached("SELECT body FROM turns WHERE thread=?1 ORDER BY ordinal")?;
        for row in stmt.query_map([thread], |r| r.get::<_, String>(0))? {
            let body = row?;
            size += body.len();
            if size > 64 * MIB {
                return Err("thread exceeds read budget".into());
            }
            turns.push(serde_json::from_str(&body)?);
        }
        if tx
            .prepare_cached("SELECT 1 FROM hybrid_threads WHERE thread=?1")?
            .exists([thread])?
        {
            reader::hydrate(&tx, thread, &mut turns, size)?;
        }
        if result.get("turns").is_some() || !turns.is_empty() {
            result["turns"] = Value::Array(turns);
        }
        Ok(Some(result))
    }

    pub fn receipt(&self, thread: &str, request: &str) -> Result<Option<i64>> {
        Ok(self
            .0
            .query_row(
                "SELECT result FROM mutation_receipts WHERE thread=?1 AND request=?2",
                params![thread, request],
                |r| r.get(0),
            )
            .optional()?)
    }
}

fn private_file(path: &Path) -> Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.create_new(true).read(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    Ok(options.open(path)?)
}
