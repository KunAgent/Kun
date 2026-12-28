//! Checksummed compatibility snapshots and closed, standalone domain exports.
//! Never open the source via SQLite (even a read-only WAL open can create sidecars).
use super::*;
use std::collections::BTreeSet;

const SNAPSHOT_FILES: [&str; 4] = [
    "messages.jsonl",
    "events.jsonl",
    "metadata.jsonl",
    "session.json",
];
fn tables(name: &str) -> Result<&'static [&'static str]> {
    match name {
        "rooms.sqlite" => Ok(&[
            "room_documents",
            "room_events",
            "room_requests",
            "room_metadata",
        ]),
        "todos.sqlite" => Ok(&[
            "todo_state",
            "todo_entries",
            "documents",
            "file_journal",
            "recovery",
            "uploaded_attachments",
            "agent_edits",
        ]),
        "sync.sqlite" => Ok(&[
            "dida_meta",
            "dida_project_links",
            "dida_task_links",
            "dida_conflicts",
            "dida_recovery",
        ]),
        "memory-index.sqlite" => Ok(&[
            "memory_index_meta",
            "memory_records",
            "memory_sources",
            "memory_reconciliation",
            "memory_fts",
        ]),
        _ => Err(
            "only checkpointed standalone domain exports are supported; do not omit a WAL".into(),
        ),
    }
}

pub(super) fn list_domains(root: &Path, paths: &mut Vec<PathBuf>) -> Result<()> {
    for name in entries(&root.join("domains"))? {
        tables(&name)?;
        paths.push(PathBuf::from("domains").join(name));
    }
    Ok(())
}

// Only checkpointed, independently copied domain files qualify. Never use
// immutable=1 for core.sqlite3: its WAL may contain acknowledged writes.
pub(super) fn open_sealed(dir: &Path, name: &str) -> Result<Connection> {
    use std::fmt::Write as _;
    tables(name)?;
    let parent = dir.join("domains");
    if !parent.symlink_metadata()?.is_dir() {
        return Err("unexpected domain directory".into());
    }
    let path = parent.canonicalize()?.join(name);
    private_entry(&path)?;
    identity::sidecars(&path, false)?;
    // A URI is required for immutable mode. No path byte may become a URI
    // parameter, fragment, or existing escape (including literal %3F).
    #[cfg(windows)]
    let path = {
        let local = path.to_str().ok_or("invalid domain path")?;
        let local = local.strip_prefix(r"\\?\").unwrap_or(local);
        if !local.as_bytes()[0].is_ascii_alphabetic() || local.as_bytes().get(1) != Some(&b':') {
            return Err("domain copy must use a local drive".into());
        }
        PathBuf::from(format!("/{}", local.replace('\\', "/")))
    };
    let mut uri = String::from("file:");
    for &byte in path.as_os_str().as_encoded_bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~/:".contains(&byte) {
            uri.push(char::from(byte));
        } else {
            write!(&mut uri, "%{byte:02X}")?;
        }
    }
    uri.push_str("?mode=ro&immutable=1");
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY
        | OpenFlags::SQLITE_OPEN_URI
        | OpenFlags::SQLITE_OPEN_NOFOLLOW
        | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    configure(Connection::open_with_flags(uri, flags)?, false)
}

fn inspect(dir: &Path, name: &str) -> Result<Value> {
    let required = tables(name)?;
    let db = open_sealed(dir, name)?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version != if name == "rooms.sqlite" { 5 } else { 0 } {
        return Err("unrecognized domain schema version".into());
    }
    let mut counts = serde_json::Map::new();
    for &table in required {
        if !db
            .prepare_cached("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?1")?
            .exists([table])?
        {
            return Err(format!("missing required table: {table}").into());
        }
        // Only constant, allowlisted identifiers reach the query text.
        let count: i64 =
            db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))?;
        counts.insert(table.into(), Value::from(count));
    }
    match name {
        "memory-index.sqlite" => {
            let version: String = db.query_row(
                "SELECT value FROM memory_index_meta WHERE key='schema_version'",
                [],
                |r| r.get(0),
            )?;
            if version != "2"
                || db
                    .prepare("SELECT 1 FROM memory_reconciliation LIMIT 1")?
                    .exists([])?
            {
                return Err("unsupported memory index or reconciliation required".into());
            }
        }
        "todos.sqlite"
            if db
                .prepare("SELECT 1 FROM file_journal LIMIT 1")?
                .exists([])? =>
        {
            return Err("account journal requires recovery".into())
        }
        _ => (),
    }
    integrity(&db)?;
    Ok(Value::Object(counts))
}

pub(super) fn list_snapshots(root: &Path, thread: &str, paths: &mut Vec<PathBuf>) -> Result<()> {
    let base = PathBuf::from("threads").join(thread).join("snapshots");
    for id in entries(&root.join(&base))? {
        if !files::safe_name(&id) {
            return Err("incomplete or unsafe snapshot".into());
        }
        let dir = base.join(id);
        let names = entries(&root.join(&dir))?;
        if !names.iter().any(|v| v == "manifest.json") {
            return Err("missing snapshot manifest".into());
        }
        paths.push(dir.join("manifest.json"));
        for name in names {
            if name == "manifest.json" {
                continue;
            }
            if !SNAPSHOT_FILES.contains(&name.as_str()) {
                return Err("unexpected snapshot file".into());
            }
            paths.push(dir.join(name));
        }
    }
    Ok(())
}

fn validate<'a>(manifest: &'a Value, thread: &str, id: &str) -> Result<&'a [Value]> {
    if !files::safe_name(thread)
        || !files::safe_name(id)
        || manifest["schemaVersion"] != 1
        || manifest["snapshotId"] != id
        || manifest["threadId"] != thread
        || !matches!(
            field(manifest, "reason")?,
            "prune" | "restore" | "scheduled" | "manual"
        )
    {
        return Err("snapshot identity or version mismatch".into());
    }
    field(manifest, "createdAt")?;
    for key in ["threadRevision", "itemRevision", "eventHighWaterSeq"] {
        number(&manifest[key])?;
    }
    let list = manifest["files"]
        .as_array()
        .ok_or("missing snapshot inventory")?;
    let mut seen = BTreeSet::new();
    for file in list {
        let name = field(file, "name")?;
        let sum = field(file, "sha256")?;
        number(&file["bytes"])?;
        if !SNAPSHOT_FILES.contains(&name)
            || !seen.insert(name)
            || sum.len() != 64
            || !sum
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err("invalid snapshot inventory".into());
        }
    }
    Ok(list)
}

pub(super) fn load(
    db: &Connection,
    input: fs::File,
    dir: &Path,
    path: &Path,
    hash: &mut Sha256,
) -> Result<()> {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("missing filename")?;
    if path.starts_with("domains") {
        let (bytes, sum) = files::copy(input, dir, path, hash)?;
        let counts = inspect(dir, name)?;
        db.execute(
            "INSERT INTO domain_copies VALUES(?1,?2,?3,?4)",
            params![name, sum, bytes, counts.to_string()],
        )?;
        return Ok(());
    }
    let mut parts = path.iter().filter_map(|s| s.to_str());
    let thread = parts.nth(1).ok_or("missing snapshot thread")?;
    let id = parts.nth(1).ok_or("missing snapshot id")?;
    if name == "manifest.json" {
        let doc = document(input, MIB, hash)?;
        validate(&doc, thread, id)?;
        db.execute(
            "INSERT INTO snapshots VALUES(?1,?2,?3)",
            params![thread, id, doc.to_string()],
        )?;
    } else {
        let doc: String = db.query_row(
            "SELECT manifest FROM snapshots WHERE thread=?1 AND id=?2",
            params![thread, id],
            |r| r.get(0),
        )?;
        let doc: Value = serde_json::from_str(&doc)?;
        let file = validate(&doc, thread, id)?
            .iter()
            .find(|v| v["name"] == name)
            .ok_or("undeclared snapshot file")?;
        let (bytes, sum) = files::copy(input, dir, path, hash)?;
        if file["bytes"] != bytes || file["sha256"] != sum {
            return Err("snapshot checksum mismatch".into());
        }
        // Also protect attachments referenced only by older snapshots.
        let copy = open_input(&dir.join(path))?;
        let mut checked = Sha256::new();
        if name == "session.json" {
            let v = document(copy, 64 * MIB, &mut checked)?;
            if v["threadId"] != thread {
                return Err("foreign session in snapshot".into());
            }
            blobs::reference(db, thread, &v)?;
        } else {
            lines(copy, 64 * MIB, &mut checked, |_, v| {
                match name {
                    "messages.jsonl" => validate_item(&v, thread)?,
                    "events.jsonl" => {
                        validate_event(&v, thread)?;
                    }
                    "metadata.jsonl"
                        if v["version"] == 1
                            && v["kind"] == "thread_metadata"
                            && v["thread"]["id"] == thread => {}
                    _ => return Err("invalid snapshot record".into()),
                }
                blobs::reference(db, thread, &v)
            })?;
        }
    }
    Ok(())
}

pub(super) fn verify(db: &Connection, dir: &Path) -> Result<()> {
    let mut stmt = db.prepare("SELECT name,digest,bytes,inventory FROM domain_copies")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let name = r.get_ref(0)?.as_str()?;
        tables(name)?;
        files::verify(
            dir,
            &Path::new("domains").join(name),
            r.get(2)?,
            r.get_ref(1)?.as_str()?,
        )?;
        let inventory: Value = serde_json::from_str(r.get_ref(3)?.as_str()?)?;
        if inspect(dir, name)? != inventory {
            return Err("domain inventory mismatch".into());
        }
    }
    let mut stmt = db.prepare("SELECT thread,id,manifest FROM snapshots")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let thread = r.get_ref(0)?.as_str()?;
        let id = r.get_ref(1)?.as_str()?;
        let doc: Value = serde_json::from_str(r.get_ref(2)?.as_str()?)?;
        for file in validate(&doc, thread, id)? {
            let path = Path::new("threads")
                .join(thread)
                .join("snapshots")
                .join(id)
                .join(field(file, "name")?);
            files::verify(dir, &path, number(&file["bytes"])?, field(file, "sha256")?)?;
        }
    }
    Ok(())
}
