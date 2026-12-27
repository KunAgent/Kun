//! Import a quiescent *copy*, never an active profile. Refuse unexplained data
//! rather than allowing an incomplete candidate to look like a successful import.
use super::*;
mod archives;
pub(crate) mod blobs;
mod files;
mod history;
mod hybrid;
pub use history::HistoryReport;
mod memory;
pub use memory::MemoryReport;
#[cfg(test)]
mod interruption;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;

#[derive(Debug, serde::Serialize)]
pub struct Report {
    pub id: String,
    pub source_digest: String,
    pub threads: i64,
    pub turns: i64,
    pub items: i64,
    pub events: i64,
    pub live: i64,
    pub blobs: i64,
    pub blob_references: i64,
    pub snapshots: i64,
    pub domains: i64,
    pub memory: MemoryReport,
    pub history: HistoryReport,
}

pub(crate) fn field<'a>(v: &'a Value, name: &str) -> Result<&'a str> {
    v.get(name)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && !s.contains('\0'))
        .ok_or_else(|| format!("missing or invalid {name}").into())
}

fn number(v: &Value) -> Result<i64> {
    v.as_i64()
        .filter(|i| (0..=MAX_SAFE).contains(i))
        .ok_or_else(|| "invalid safe integer".into())
}

fn entries(dir: &Path) -> Result<Vec<String>> {
    if !dir.symlink_metadata()?.is_dir() {
        return Err("expected a real directory".into());
    }
    let mut names = vec![];
    for entry in dir.read_dir()? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if !kind.is_file() && !kind.is_dir() {
            return Err("link or non-regular input".into());
        }
        names.push(
            entry
                .file_name()
                .into_string()
                .map_err(|_| "invalid input name")?,
        );
    }
    names.sort();
    Ok(names)
}

fn manifest(root: &Path) -> Result<Vec<PathBuf>> {
    let mut paths = vec![];
    for name in entries(root)? {
        match name.as_str() {
            "threads" => (),
            "history-references" => history::list(root, &mut paths)?,
            "memory" => memory::list(root, &mut paths)?,
            "attachments" | "artifacts" => blobs::list(root, &name, &mut paths)?,
            "domains" => archives::list_domains(root, &mut paths)?,
            "manager-state.json" => paths.push(PathBuf::from(name)),
            _ => return Err("unsupported profile data: expected an offline thread export".into()),
        }
    }
    let threads = root.join("threads");
    for id in entries(&threads)? {
        let dir = threads.join(&id);
        if dir.is_file() && matches!(id.as_str(), "index.json" | "index.json.bak") {
            continue;
        }
        if !files::safe_name(&id) {
            return Err("unsafe thread id".into());
        }
        let names = entries(&dir)?;
        if !names
            .iter()
            .any(|s| s == "thread.json" || s == "metadata.jsonl")
        {
            return Err("thread metadata missing".into());
        }
        for name in &names {
            if name == "snapshots" {
                continue;
            }
            if !matches!(
                name.as_str(),
                "thread.json"
                    | "metadata.jsonl"
                    | "messages.jsonl"
                    | "events.jsonl"
                    | "events.cursor"
                    | "live-items.json"
                    | "session.json"
                    | "messages.jsonl.generation"
                    | "messages-index.jsonl"
                    | "messages-index.state.json"
                    | "usage-index.jsonl"
                    | "usage-index.state.json"
                    | "events-index.bin"
                    | "events-index.state.json"
            ) || !dir.join(name).is_file()
            {
                return Err(
                    "unsupported thread data; export all referenced domains before migration"
                        .into(),
                );
            }
        }
        // This order is part of the digest: metadata first, then canonical items, then overlay.
        for name in [
            "metadata.jsonl",
            "thread.json",
            "session.json",
            "messages.jsonl.generation",
            "messages.jsonl",
            "live-items.json",
            "events.jsonl",
            "events.cursor",
        ] {
            if names.iter().any(|s| s == name) {
                paths.push(PathBuf::from("threads").join(&id).join(name));
            }
        }
        if names.iter().any(|s| s == "snapshots") {
            archives::list_snapshots(root, &id, &mut paths)?;
        }
    }
    Ok(paths)
}

fn open_input(path: &Path) -> Result<fs::File> {
    if !path.symlink_metadata()?.is_file() {
        return Err("input must be a regular file".into());
    }
    let file = fs::File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err("input changed during import".into());
    }
    Ok(file)
}

// Hash length-delimited relative names and fixed-length file digests. Re-read
// after the transaction to detect concurrent edits, deletions and additions.
fn record(hash: &mut Sha256, path: &Path, content: Sha256) -> Result<()> {
    let name = path
        .to_str()
        .ok_or("invalid source path")?
        .replace(std::path::MAIN_SEPARATOR, "/");
    hash.update((name.len() as u64).to_be_bytes());
    hash.update(name.as_bytes());
    hash.update(content.finalize());
    Ok(())
}

fn validate_source(root: &Path, dir: &Path, expected: &str) -> Result<()> {
    let mut hash = Sha256::new();
    let mut buf = [0u8; 65536];
    for path in manifest(root)? {
        let mut input = open_input(&root.join(&path))?;
        let mut file = Sha256::new();
        let mut bytes = 0i64;
        loop {
            let n = input.read(&mut buf)?;
            if n == 0 {
                break;
            }
            file.update(&buf[..n]);
            bytes = bytes.checked_add(n as i64).ok_or("oversized source file")?;
        }
        // The staged database seal does not cover external files. Compare
        // them to this final source pass, not just to their earlier metadata.
        if path.starts_with("domains") {
            identity::sidecars(&dir.join(&path), false)?;
        }
        if path.starts_with("domains")
            || path.extension().is_some_and(|v| v == "bin")
            || (path.components().count() == 5 && !path.ends_with("manifest.json"))
        {
            files::verify(dir, &path, bytes, &format!("{:x}", file.clone().finalize()))?;
        }
        record(&mut hash, &path, file)?;
    }
    if format!("{:x}", hash.finalize()) != expected {
        return Err("source changed during import".into());
    }
    Ok(())
}

fn document(input: fs::File, max: usize, hash: &mut Sha256) -> Result<Value> {
    let mut bytes = Vec::new();
    input.take(max as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > max {
        return Err("document exceeds import budget".into());
    }
    hash.update(&bytes);
    Ok(serde_json::from_slice(&bytes).map_err(|_| "malformed JSON document")?)
}

fn lines(
    input: fs::File,
    max: usize,
    hash: &mut Sha256,
    mut apply: impl FnMut(i64, Value) -> Result<()>,
) -> Result<()> {
    let mut reader = BufReader::with_capacity(64 * 1024, input);
    let mut buf = Vec::new();
    let mut line = 0;
    loop {
        buf.clear();
        if (&mut reader)
            .take(max as u64 + 3)
            .read_until(b'\n', &mut buf)?
            == 0
        {
            break;
        }
        hash.update(&buf);
        if buf.last() == Some(&b'\n') {
            buf.pop();
        }
        if buf.last() == Some(&b'\r') {
            buf.pop();
        }
        if buf.len() > max {
            return Err(format!("oversized record at line {}", line + 1).into());
        }
        let v = serde_json::from_slice(&buf)
            .map_err(|_| format!("malformed or torn record at line {}", line + 1))?;
        apply(line, v).map_err(|e| format!("line {}: {e}", line + 1))?;
        line += 1;
    }
    Ok(())
}

fn metadata(db: &Connection, id: &str, mut meta: Value) -> Result<()> {
    if field(&meta, "id")? != id
        || !matches!(
            field(&meta, "status")?,
            "idle" | "archived" | "deleted" | "running"
        )
        || !matches!(field(&meta, "mode")?, "agent" | "plan")
    {
        return Err("mismatched or active thread".into());
    }
    for key in ["title", "workspace", "model", "createdAt", "updatedAt"] {
        if !meta[key].is_string() {
            return Err("invalid thread metadata".into());
        }
    }
    let revision = meta.get("revision").map(number).transpose()?.unwrap_or(0);
    let turns = match meta.get_mut("turns") {
        None => vec![],
        Some(Value::Array(list)) => std::mem::take(list),
        _ => return Err("invalid turn list".into()),
    };
    if meta["status"] == "running" && !turns.iter().any(|t| t["status"] == "queued") {
        return Err("unexplained running thread".into());
    }
    if let Some(control) = meta.get("queueControl") {
        if !matches!(field(control, "reason")?, "user_stop" | "restart_recovery")
            || !control["pausedAt"].is_string()
        {
            return Err("invalid queue control".into());
        }
        field(control, "sourceTurnId")?;
    }
    let activity = meta
        .get("activityAt")
        .unwrap_or(&meta["updatedAt"])
        .as_str()
        .ok_or("invalid activity time")?;
    db.execute(
        "INSERT INTO threads VALUES(?1,?2,?3,?4)",
        params![id, revision, activity, meta.to_string()],
    )?;
    blobs::reference(db, id, &meta)?;
    let mut insert = db.prepare_cached("INSERT INTO turns VALUES(?1,?2,?3,?4,?5)")?;
    for (pos, turn) in turns.iter().enumerate() {
        if field(turn, "threadId")? != id
            || turn["status"] == "running"
            || turn.get("admissionPending").is_some()
            || !turn["prompt"].is_string()
        {
            return Err("turn is invalid or needs reconciliation".into());
        }
        blobs::reference(db, id, turn)?;
        if turn.get("historyRefId").is_some() || !turn["createdAt"].is_string() {
            return Err("invalid turn or unresolved attachment".into());
        }
        if turn["status"] == "queued" {
            crate::transaction::validate_queue(turn)?;
        }
        if let Some(items) = turn.get("items") {
            for item in items.as_array().ok_or("invalid embedded items")? {
                validate_item(item, id)?;
                if item["turnId"] != turn["id"] {
                    return Err("wrong embedded item turn".into());
                }
            }
        }
        insert.execute(params![
            id,
            field(turn, "id")?,
            pos as i64,
            field(turn, "status")?,
            turn.to_string()
        ])?;
    }
    Ok(())
}

pub(crate) fn validate_item(item: &Value, thread: &str) -> Result<()> {
    if field(item, "threadId")? != thread
        || (item.get("historyRefId").is_some()
            && (item["kind"] != "user_message" || item["role"] != "user"))
    {
        return Err("wrong thread or unresolved item reference".into());
    }
    for key in ["id", "turnId", "kind", "role", "status", "createdAt"] {
        field(item, key)?;
    }
    let kind = field(item, "kind")?;
    let status = field(item, "status")?;
    // These two discriminated variants override TurnItemBase.status in TS.
    let valid = match kind {
        "approval" => {
            field(item, "approvalId")?;
            field(item, "toolName")?;
            item["summary"].is_string()
                && matches!(status, "pending" | "allowed" | "denied" | "expired")
        }
        "user_input" => {
            field(item, "inputId")?;
            item["prompt"].is_string()
                && matches!(status, "pending" | "submitted" | "cancelled" | "timeout")
        }
        _ => matches!(
            status,
            "pending" | "running" | "completed" | "failed" | "aborted"
        ),
    };
    if !valid
        || !matches!(
            field(item, "role")?,
            "user" | "assistant" | "tool" | "system"
        )
    {
        return Err("invalid item role or status".into());
    }
    public_kind(kind)?;
    match kind {
        "user_message" if item["role"] != "user" || !item["text"].is_string() => {
            return Err("invalid user item".into())
        }
        "assistant_text" | "assistant_reasoning"
            if item["role"] != "assistant" || !item["text"].is_string() =>
        {
            return Err("invalid assistant item".into())
        }
        _ => (),
    }
    Ok(())
}

pub(crate) fn public_kind(kind: &str) -> Result<bool> {
    match kind {
        "goal_context" | "model_context" | "runtime_context_source" | "interruption_note" => {
            Ok(false)
        }
        "user_message"
        | "assistant_text"
        | "assistant_reasoning"
        | "tool_call"
        | "tool_result"
        | "approval"
        | "user_input"
        | "compaction"
        | "context_window"
        | "review"
        | "error" => Ok(true),
        _ => Err("unknown item visibility".into()),
    }
}

fn checkpoint(db: &Connection, thread: &str, live: Value) -> Result<()> {
    if live["version"] != 1 {
        return Err("unsupported live checkpoint version".into());
    }
    blobs::reference(db, thread, &live)?;
    let mut ordinal: i64 = db.query_row(
        "SELECT coalesce(max(ordinal)+1,0) FROM items WHERE thread=?1",
        [thread],
        |r| r.get(0),
    )?;
    for entry in live["entries"]
        .as_array()
        .ok_or("invalid live checkpoint list")?
    {
        let item = &entry["item"];
        validate_item(item, thread)?;
        let (id, turn, seq) = (
            field(item, "id")?,
            field(item, "turnId")?,
            number(&entry["representedSeq"])?,
        );
        let body = item.to_string();
        if body.len() > 16 * MIB {
            return Err("oversized live item".into());
        }
        let old:Option<(String,String,String,String)>=db.query_row("SELECT turn,json_extract(body,'$.status'),json_extract(body,'$.role'),json_extract(body,'$.kind') FROM items WHERE thread=?1 AND id=?2",
            params![thread,id],|r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?;
        if let Some((old_turn, status, role, kind)) = old {
            if old_turn != turn || item["role"] != role || item["kind"] != kind {
                return Err("live item changed turns".into());
            }
            if matches!(status.as_str(), "completed" | "failed" | "aborted") {
                continue;
            }
        } else {
            db.execute(
                "INSERT INTO items VALUES(?1,?2,?3,?4,?5)",
                params![thread, id, turn, ordinal, body],
            )?;
            ordinal += 1;
        }
        db.execute(
            "INSERT INTO live_checkpoints VALUES(?1,?2,?3,?4)",
            params![thread, id, seq, body],
        )?;
    }
    Ok(())
}

fn validate_event(event: &Value, thread: &str) -> Result<i64> {
    if field(event, "threadId")? != thread || !event["timestamp"].is_string() {
        return Err("invalid event scope".into());
    }
    let kind = field(event, "kind")?;
    if kind == "usage" {
        validate_usage(event)?;
    }
    if let Some(item) = event.get("item") {
        validate_item(item, thread)?;
        if event.get("itemId").is_some_and(|id| id != &item["id"])
            || event.get("turnId").is_some_and(|id| id != &item["turnId"])
        {
            return Err("event/item scope mismatch".into());
        }
    } else if matches!(
        kind,
        "assistant_text_delta"
            | "assistant_reasoning_delta"
            | "item_created"
            | "item_completed"
            | "item_updated"
    ) {
        return Err("missing event item".into());
    }
    if let Some(offset) = event.get("deltaOffset") {
        number(offset)?;
    }
    number(&event["seq"])
}

fn retired_fences(db: &Connection, state: Value) -> Result<()> {
    let version = number(&state["version"])?;
    if !(1..=5).contains(&version) {
        return Err("unsupported Manager version".into());
    }
    let allowed = [
        ("version", 1),
        ("slots", 1),
        ("leases", 1),
        ("resourceLeases", 1),
        ("resourceFenceHighWater", 2),
        ("threadLeaseFenceHighWater", 3),
        ("pendingExpiredLeases", 4),
        ("hostLiveness", 5),
    ];
    if state.as_object().ok_or("invalid manager state")?.len()
        != allowed.iter().filter(|(_, v)| *v <= version).count()
        || allowed
            .iter()
            .any(|(key, v)| state.get(key).is_some() != (version >= *v))
    {
        return Err("wrong Manager state layout".into());
    }
    if version == 5 {
        let host = &state["hostLiveness"];
        if host.as_object().map(|m| m.len()) != Some(6)
            || host.get("suspendedAtMs") != Some(&Value::Null)
            || !host
                .get("lastReportPhase")
                .is_some_and(|v| v.is_null() || v == "resume")
            || !host.get("lastReportSourceId").is_some_and(|v| {
                v.is_null()
                    || v.as_str()
                        .is_some_and(|s| !s.is_empty() && s.encode_utf16().count() <= 256)
            })
        {
            return Err("invalid or suspended host".into());
        }
        let host_time = |key: &str| -> Result<Option<i64>> {
            match host.get(key).ok_or("missing host time")? {
                Value::Null => Ok(None),
                t => Ok(Some(number(t)?)),
            }
        };
        host_time("lastReconcileAtMs")?;
        let reported = host_time("lastReportObservedAtMs")?;
        let sequences = host["sequences"]
            .as_object()
            .ok_or("invalid host sequences")?;
        for (source, seq) in sequences {
            if source.trim().is_empty()
                || source.contains('\0')
                || source.encode_utf16().count() > 256
                || number(seq)? == 0
            {
                return Err("invalid host sequence".into());
            }
            db.execute(
                "INSERT INTO host_sources VALUES(?1,?2)",
                params![source, number(seq)?],
            )?;
        }
        let source = host["lastReportSourceId"].as_str();
        if source.is_some_and(|s| !sequences.contains_key(s)) {
            return Err("missing last host sequence".into());
        }
        db.execute(
            "UPDATE host_clock SET report_ms=?1,source=?2 WHERE singleton=1",
            params![reported, source],
        )?;
    }
    db.execute(
        "INSERT INTO manager_snapshot VALUES(1,?1)",
        [state.to_string()],
    )?;
    for key in ["slots", "leases", "resourceLeases", "pendingExpiredLeases"] {
        if key == "pendingExpiredLeases" && version < 4 && state.get(key).is_none() {
            continue;
        }
        if !state[key].as_array().is_some_and(Vec::is_empty) {
            return Err("Manager state needs draining or reconciliation".into());
        }
    }
    for (domain, key, first) in [
        ("thread", "threadLeaseFenceHighWater", 3),
        ("resource", "resourceFenceHighWater", 2),
    ] {
        if version < first && state.get(key).is_none() {
            continue;
        }
        for (name, token) in state[key].as_object().ok_or("invalid high water map")? {
            if name.is_empty() || (name.contains('\0') && name != "\0fence-floor") {
                return Err("invalid fence name".into());
            }
            let name = if name == "\0fence-floor" { "" } else { name };
            db.execute(
                "INSERT INTO fence_high_water VALUES(?1,?2,?3)",
                params![domain, name, number(token)?],
            )?;
        }
    }
    Ok(())
}

fn import_file(
    db: &Connection,
    root: &Path,
    dir: &Path,
    path: &Path,
    hash: &mut Sha256,
    memory_hash: &mut Sha256,
    history_hash: &mut Sha256,
) -> Result<()> {
    let input = open_input(&root.join(path))?;
    let mut content = Sha256::new();
    let thread = path
        .parent()
        .and_then(Path::file_name)
        .and_then(|s| s.to_str())
        .unwrap_or("");
    if path.starts_with("attachments") || path.starts_with("artifacts") {
        blobs::load(db, input, dir, path, &mut content)?;
    } else if path.starts_with("history-references") {
        history::load(db, input, path, &mut content, history_hash)?;
    } else if path.starts_with("memory") {
        memory::load(db, input, path, &mut content, memory_hash)?;
    } else if path.starts_with("domains") || path.components().count() == 5 {
        archives::load(db, input, dir, path, &mut content)?;
    } else {
        match path.file_name().and_then(|s| s.to_str()) {
            Some("manager-state.json") => {
                retired_fences(db, document(input, 16 * MIB, &mut content)?)?
            }
            Some("thread.json") => {
                let record = document(input, 64 * MIB, &mut content)?;
                if field(&record, "id")? != thread {
                    return Err("wrong legacy thread".into());
                }
                // Precedence is decided by the inventory, not a fresh stat. A
                // transient metadata file must never suppress the sole record.
                if !db
                    .prepare_cached("SELECT 1 FROM hybrid_threads WHERE thread=?1")?
                    .exists([thread])?
                {
                    metadata(db, thread, record)?;
                }
            }
            Some("metadata.jsonl") => hybrid::load(db, thread, input, &mut content)?,
            Some("live-items.json") => {
                checkpoint(db, thread, document(input, 32 * MIB, &mut content)?)?
            }
            Some("session.json") => {
                let session = document(input, 64 * MIB, &mut content)?;
                if field(&session, "threadId")? != thread
                    || session["closed"] != true
                    || !session["startedAt"].is_string()
                    || !session["updatedAt"].is_string()
                {
                    return Err("invalid or active session".into());
                }
                // toSessionSnapshot writes a closed, empty session on branch creation.
                if session["turnId"] == "" && session.get("historyRefId").is_some() {
                    if session["items"].as_array().is_none_or(|a| !a.is_empty())
                        || session["events"].as_array().is_none_or(|a| !a.is_empty())
                        || db
                            .prepare_cached("SELECT 1 FROM turns WHERE thread=?1")?
                            .exists([thread])?
                    {
                        return Err("ambiguous initial history session".into());
                    }
                } else if !db
                    .prepare_cached("SELECT 1 FROM turns WHERE thread=?1 AND id=?2")?
                    .exists(params![thread, field(&session, "turnId")?])?
                {
                    return Err("orphan session".into());
                }
                blobs::reference(db, thread, &session)?;
                for item in session["items"].as_array().ok_or("invalid session items")? {
                    validate_item(item, thread)?;
                }
                for event in session["events"]
                    .as_array()
                    .ok_or("invalid session events")?
                {
                    validate_event(event, thread)?;
                }
                db.execute(
                    "INSERT INTO sessions VALUES(?1,?2)",
                    params![thread, session.to_string()],
                )?;
            }
            Some("messages.jsonl.generation") => {
                let mut generation = String::new();
                input.take(37).read_to_string(&mut generation)?;
                if generation.len() != 36
                    || !generation.bytes().enumerate().all(|(i, b)| {
                        if matches!(i, 8 | 13 | 18 | 23) {
                            b == b'-'
                        } else {
                            b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
                        }
                    })
                {
                    return Err("invalid history generation".into());
                }
                content.update(generation.as_bytes());
                db.execute(
                    "INSERT INTO history_versions VALUES(?1,?2)",
                    params![thread, generation],
                )?;
            }
            Some("messages.jsonl") => {
                let mut insert=db.prepare_cached("INSERT INTO items VALUES(?1,?2,?3,?4,?5)
                ON CONFLICT(thread,id) DO UPDATE SET body=excluded.body WHERE items.turn=excluded.turn
                AND json_extract(items.body,'$.kind')=json_extract(excluded.body,'$.kind')
                AND json_extract(items.body,'$.role')=json_extract(excluded.body,'$.role')")?;
                lines(input, 16 * MIB, &mut content, |pos, item| {
                    validate_item(&item, thread)?;
                    blobs::reference(db, thread, &item)?;
                    if insert.execute(params![
                        thread,
                        field(&item, "id")?,
                        field(&item, "turnId")?,
                        pos,
                        item.to_string()
                    ])? != 1
                    {
                        return Err("duplicate item changed turns".into());
                    }
                    Ok(())
                })?;
            }
            Some("events.cursor") => {
                let mut high = None;
                lines(input, 32, &mut content, |_, v| {
                    let seq = number(&v)?;
                    if high.is_some_and(|last| seq < last) {
                        return Err("regressing cursor".into());
                    }
                    high = Some(seq);
                    Ok(())
                })?;
                db.execute(
                    "INSERT INTO event_cursors VALUES(?1,?2)",
                    params![thread, high.ok_or("empty cursor")?],
                )?;
            }
            Some("events.jsonl") => {
                let mut last = -1;
                let mut insert = db.prepare_cached("INSERT INTO events VALUES(?1,?2,?3,?4)")?;
                lines(input, 4 * MIB, &mut content, |_, event| {
                    blobs::reference(db, thread, &event)?;
                    let seq = validate_event(&event, thread)?;
                    let kind = field(&event, "kind")?;
                    if seq <= last {
                        return Err("invalid event or non-increasing sequence".into());
                    }
                    insert.execute(params![thread, seq, kind, event.to_string()])?;
                    last = seq;
                    Ok(())
                })?;
            }
            _ => return Err("unsupported input".into()),
        }
    }
    record(hash, path, content)
}

/// Creates a private, new staging directory. Interruption leaves only a partial
/// database. Retry into a different fresh directory; never overwrite a candidate.
pub fn rehearse(source: &Path, destination: &Path) -> Result<Report> {
    run(source, destination, |_| Ok(()))
}

// Private boundary hooks for deterministic interruption tests. No environment
// variable or CLI flag can inject failures into a regular rehearsal.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Stage {
    Preflight,
    Created,
    Importing,
    Imported,
    Verifying,
    Prepared,
    Linked,
    Published,
}

fn run(
    source: &Path,
    destination: &Path,
    mut boundary: impl FnMut(Stage) -> Result<()>,
) -> Result<Report> {
    if !source.symlink_metadata()?.is_dir() {
        return Err("source is not a directory".into());
    }
    let root = source.canonicalize()?;
    let parent = destination
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
        .canonicalize()?;
    if parent.starts_with(&root) {
        return Err("staging inside the source is forbidden".into());
    }
    let dir = parent.join(
        destination
            .file_name()
            .ok_or("missing staging directory name")?,
    );
    let files = manifest(&root)?;
    crate::capacity::preflight(&root, &parent, &files)?;
    boundary(Stage::Preflight)?;
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&dir)?;
    // Reserve the directory before any database or payload exists. Even an
    // empty marker means recovery, never a legacy profile. This is a staging
    // identity, not an activation signal or an authority switch.
    let mut marker = private_file(&dir.join(MARKER))?;
    files::sync(&dir)?;
    files::sync(&parent)?;
    boundary(Stage::Created)?;
    let owner = private_file(&dir.join("writer.lock"))?;
    owner.try_lock()?;
    let partial = dir.join("import.partial");
    private_file(&partial)?;
    let mut db = open_file(&partial, true)?;
    let mode: String = db.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?;
    if mode != "wal" {
        return Err("WAL unavailable".into());
    }
    let tx = db.transaction()?;
    tx.execute_batch(SQL)?;
    tx.pragma_update(None, "application_id", APPLICATION_ID)?;
    tx.pragma_update(None, "user_version", 1)?;
    tx.execute(
        "INSERT INTO schema_migrations VALUES(1,?1)",
        [digest(SQL.as_bytes())],
    )?;
    let id: String = tx.query_row("SELECT lower(hex(randomblob(16)))", [], |r| r.get(0))?;
    tx.execute(
        "INSERT INTO store_identity VALUES(1,?1,'importing','','','',?2)",
        params![id, identity::lock_id(&owner)?],
    )?;
    tx.commit()?;
    marker.write_all(id.as_bytes())?;
    marker.sync_all()?;
    drop(marker);
    boundary(Stage::Importing)?;
    let mut hash = Sha256::new();
    let mut memory_hash = Sha256::new();
    let mut history_hash = Sha256::new();
    // These transactions never become visible before verification. Group
    // small metadata files to avoid one full disk flush per thread.
    for chunk in files.chunks(128) {
        let tx = db.transaction()?;
        for path in chunk {
            import_file(
                &tx,
                &root,
                &dir,
                path,
                &mut hash,
                &mut memory_hash,
                &mut history_hash,
            )
            .map_err(|e| format!("import {:?}: {e}", path.file_name()))?;
        }
        tx.commit()?;
    }
    db.execute(
        "UPDATE store_identity SET memory_digest=?1, history_digest=?2",
        [
            format!("{:x}", memory_hash.finalize()),
            format!("{:x}", history_hash.finalize()),
        ],
    )?;
    boundary(Stage::Imported)?;
    let source_digest = format!("{:x}", hash.finalize());
    hybrid::restore_prompts(&db)?;
    crate::live::recover(&mut db)?;
    boundary(Stage::Verifying)?;
    let (memory, history) = verify(&db, &dir)?;
    let count = |sql: &str| db.query_row(sql, [], |r| r.get(0));
    let report = Report {
        id,
        threads: count("SELECT count(*) FROM threads")?,
        turns: count("SELECT count(*) FROM turns")?,
        items: count("SELECT count(*) FROM items")?,
        events: count("SELECT count(*) FROM events")?,
        live: count("SELECT count(*) FROM live_checkpoints")?,
        blobs: count("SELECT count(*) FROM blobs")?,
        blob_references: count("SELECT count(*) FROM blob_references")?,
        snapshots: count("SELECT count(*) FROM snapshots")?,
        domains: count("SELECT count(*) FROM domain_copies")?,
        source_digest,
        history,
        memory,
    };
    db.execute(
        "UPDATE store_identity SET phase='verified',source_digest=?1",
        [&report.source_digest],
    )?;
    let checkpoint: (i64, i64, i64) = db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?))
    })?;
    if checkpoint != (0, 0, 0) {
        return Err("checkpoint incomplete".into());
    }
    db.close().map_err(|(_, e)| e)?;
    // Atomic, non-replacing publication inside a new directory. This is NOT
    // publication to a live profile or a change of storage authority.
    let sealed = files::checksum(&partial)?;
    boundary(Stage::Prepared)?;
    validate_source(&root, &dir, &report.source_digest)?;
    if private_entry(&dir.join(MARKER))?.len() != 32
        || fs::read(dir.join(MARKER))? != report.id.as_bytes()
    {
        return Err("candidate marker changed".into());
    }
    identity::check_lock(&dir, &owner)?;
    identity::sidecars(&partial, false)?;
    identity::sidecars(&dir.join("core.sqlite3"), false)?;
    if files::checksum(&partial)? != sealed {
        return Err("staging database changed after verification".into());
    }
    fs::hard_link(&partial, dir.join("core.sqlite3"))?;
    files::sync(&dir)?;
    boundary(Stage::Linked)?;
    fs::remove_file(partial)?;
    files::sync(&dir)?;
    boundary(Stage::Published)?;
    Ok(report)
}

pub(crate) fn verify(db: &Connection, dir: &Path) -> Result<(MemoryReport, HistoryReport)> {
    integrity(db)?;
    // Match the single durable admission proof, not just the number of
    // public user messages. A live-only item is never proof of admission.
    let mut queued = db.prepare("SELECT thread,body FROM turns WHERE status='queued'")?;
    let mut rows = queued.query([])?;
    while let Some(row) = rows.next()? {
        let turn: Value = serde_json::from_str(row.get_ref(1)?.as_str()?)?;
        crate::transaction::queued_user(db, row.get_ref(0)?.as_str()?, &turn)?;
    }
    blobs::verify(db, dir)?;
    archives::verify(db, dir)?;
    Ok((memory::verify(db, dir)?, history::verify(db)?))
}

pub(crate) fn validate_usage(event: &Value) -> Result<()> {
    fn counters(usage: &Value) -> Result<()> {
        for name in ["promptTokens", "completionTokens", "totalTokens", "turns"] {
            number(&usage[name])?;
        }
        if !usage
            .get("cacheHitRate")
            .is_some_and(|v| v.is_null() || v.as_f64().is_some_and(|n| (0.0..=1.0).contains(&n)))
        {
            return Err("invalid usage cache rate".into());
        }
        Ok(())
    }
    counters(&event["usage"])?;
    if let Some(cp) = event.get("usageCheckpoint") {
        field(cp, "id")?;
        match field(cp, "mode")? {
            "increment" => (),
            "response-snapshot" | "session-cumulative" => counters(&cp["counters"])?,
            _ => return Err("unknown usage checkpoint mode".into()),
        }
    }
    Ok(())
}
