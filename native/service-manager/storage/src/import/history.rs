//! Preserve only descriptors and branch reservations. Paths in descriptors are
//! opaque: the external sessions are not ours to read, copy, or repair.
use super::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

const ROOT: &str = "history-references";
const LIMIT: usize = 8 * MIB;

#[derive(Debug, Default, Serialize)]
pub struct HistoryReport {
    pub references: usize,
    pub completed: usize,
    pub pending: usize,
    pub deleted: usize,
    pub branches: i64,
}

fn hex(s: &str, len: usize) -> bool {
    s.len() == len
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn reference_id(id: &str) -> bool {
    id.strip_prefix("history_").is_some_and(|s| hex(s, 32))
}
fn key(name: &str) -> Result<&str> {
    name.strip_suffix(".json")
        .filter(|v| hex(v, 64))
        .ok_or_else(|| "invalid history file name".into())
}
pub(super) fn list(root: &Path, paths: &mut Vec<PathBuf>) -> Result<()> {
    let mut names = Vec::new();
    for name in entries(&root.join(ROOT))? {
        if name == "requests" {
            for child in entries(&root.join(ROOT).join("requests"))? {
                key(&child)?;
                names.push(format!("requests/{child}"));
            }
        } else {
            key(&name)?;
            names.push(name);
        }
    }
    names.sort();
    paths.extend(names.into_iter().map(|name| Path::new(ROOT).join(name)));
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Descriptor {
    id: String,
    provider: String,
    session_id: String,
    #[serde(rename = "title")]
    _title: String,
    #[serde(rename = "workspace")]
    _workspace: String,
    #[serde(rename = "createdAt")]
    _created_at: String,
    cutoff_turn_id: String,
    parser_version: i32,
    #[serde(default)]
    files: Vec<SourceFile>,
    #[serde(default, rename = "warnings")]
    _warnings: Vec<String>,
    source: Option<Source>,
    source_workspace: Option<String>,
    records: Option<Vec<Pointer>>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SourceFile {
    path: String,
    session_id: String,
    byte_length: u64,
    record_count: u64,
    sha256: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Source {
    kind: String,
    path: String,
    session_id: String,
}

// codex-history.ts uses insertion order. OpenCode instead sorts keys recursively
// (opencode-source.ts). No identity includes a mutable path or UI title.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsonlIdentity<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    provider: Option<&'a str>,
    session_id: &'a str,
    cutoff: &'a str,
    files: Vec<Prefix<'a>>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Prefix<'a> {
    session_id: &'a str,
    byte_length: u64,
    sha256: &'a str,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Pointer {
    id: String,
    kind: String,
    message_id: String,
    sha256: String,
}

impl Descriptor {
    fn validate(&self, name: &str) -> Result<()> {
        if !reference_id(&self.id)
            || digest(self.id.as_bytes()) != key(name)?
            || self.session_id.is_empty()
            || self.cutoff_turn_id.is_empty()
        {
            return Err("misnamed history descriptor".into());
        }
        let bytes = match (self.provider.as_str(), self.parser_version) {
            ("codex" | "claude-code", 1) => {
                if !(1..=16).contains(&self.files.len())
                    || self.source.is_some()
                    || self.records.is_some()
                    || self.source_workspace.is_some()
                {
                    return Err("invalid JSONL descriptor".into());
                }
                let mut files = Vec::new();
                for f in &self.files {
                    if f.path.is_empty()
                        || f.session_id.is_empty()
                        || !hex(&f.sha256, 64)
                        || f.byte_length > MAX_SAFE as u64
                        || f.record_count > MAX_SAFE as u64
                    {
                        return Err("invalid history prefix".into());
                    }
                    files.push(Prefix {
                        session_id: &f.session_id,
                        byte_length: f.byte_length,
                        sha256: &f.sha256,
                    });
                }
                serde_json::to_vec(&JsonlIdentity {
                    provider: (self.provider != "codex").then_some(&self.provider),
                    session_id: &self.session_id,
                    cutoff: &self.cutoff_turn_id,
                    files,
                })?
            }
            ("opencode", 2) => self.opencode_identity()?,
            _ => return Err("unsupported history provider or parser".into()),
        };
        if self.id[8..] != digest(&bytes)[..32] {
            return Err("history reference identity changed".into());
        }
        Ok(())
    }
    fn opencode_identity(&self) -> Result<Vec<u8>> {
        let source = self.source.as_ref().ok_or("missing OpenCode source")?;
        let records = self.records.as_ref().ok_or("missing OpenCode manifest")?;
        let workspace = self
            .source_workspace
            .as_ref()
            .ok_or("missing OpenCode workspace")?;
        let valid = |s: &str| {
            (1..=256).contains(&s.len())
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        };
        if !self.files.is_empty()
            || !matches!(source.kind.as_str(), "sqlite" | "legacy" | "export")
            || source.path.is_empty()
            || !valid(&source.session_id)
            || self.session_id != source.session_id
            || !(1..=10000).contains(&records.len())
        {
            return Err("invalid OpenCode source".into());
        }
        let mut ids = BTreeSet::new();
        for p in records {
            if !valid(&p.id)
                || !valid(&p.message_id)
                || !hex(&p.sha256, 64)
                || !matches!(p.kind.as_str(), "message" | "part")
                || (p.kind == "message" && p.id != p.message_id)
                || !ids.insert((p.kind.as_str(), p.id.as_str()))
            {
                return Err("invalid OpenCode record identity".into());
            }
        }
        if records
            .iter()
            .any(|p| !ids.contains(&("message", p.message_id.as_str())))
        {
            return Err("orphan OpenCode pointer".into());
        }
        Ok(serde_json::to_vec(&serde_json::json!({
            "cutoff":self.cutoff_turn_id,"kind":source.kind,"provider":self.provider,
            "records":records,"sessionId":self.session_id,"sourceWorkspace":workspace
        }))?)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reservation {
    request_hash: String,
    thread_id: String,
    reference_id: String,
    request: Option<Value>,
    #[serde(default)]
    completed: bool,
    #[serde(default)]
    deleted: bool,
}
impl Reservation {
    fn check(&self, db: &Connection, report: &mut HistoryReport) -> Result<()> {
        if !files::safe_name(&self.thread_id)
            || !reference_id(&self.reference_id)
            || !hex(&self.request_hash, 64)
        {
            return Err("invalid history reservation".into());
        }
        let linked: Option<(Option<String>, String)> = db
            .prepare_cached(
                "SELECT json_extract(metadata,'$.historyRefId'),json_extract(metadata,'$.status')
                 FROM threads WHERE id=?1",
            )?
            .query_row([&self.thread_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        if self.deleted {
            if !self.completed
                || self.request.is_some()
                || linked.is_some_and(|(_, status)| status != "deleted")
            {
                return Err("inconsistent history tombstone".into());
            }
            // The original reference can legitimately have been garbage-collected.
            report.deleted += 1;
        } else {
            let request = self
                .request
                .as_ref()
                .ok_or("missing history branch request")?;
            field(request, "workspace")?;
            field(request, "model")?;
            if !matches!(field(request, "mode")?, "agent" | "plan")
                || !db
                    .prepare_cached("SELECT 1 FROM history_documents WHERE reference_id=?1")?
                    .exists([&self.reference_id])?
                || (self.completed && linked.is_none())
                || linked.is_some_and(|(id, status)| {
                    id.as_ref() != Some(&self.reference_id) || status == "deleted"
                })
            {
                return Err("unresolved history reservation".into());
            }
            if self.completed {
                report.completed += 1;
            } else {
                report.pending += 1;
            }
        }
        Ok(())
    }
}

pub(super) fn load(
    db: &Connection,
    input: fs::File,
    path: &Path,
    hash: &mut Sha256,
    inventory: &mut Sha256,
) -> Result<()> {
    let name = path
        .strip_prefix(ROOT)?
        .to_str()
        .ok_or("invalid history name")?
        .replace(std::path::MAIN_SEPARATOR, "/");
    let mut text = String::new();
    input.take(LIMIT as u64 + 1).read_to_string(&mut text)?;
    if text.len() > LIMIT {
        return Err("oversized history descriptor".into());
    }
    let (reference, thread) = if name.starts_with("requests/") {
        let request: Reservation =
            serde_json::from_str(&text).map_err(|_| "invalid history reservation")?;
        (None, Some(request.thread_id))
    } else {
        let desc: Descriptor =
            serde_json::from_str(&text).map_err(|_| "invalid history descriptor")?;
        desc.validate(&name)?;
        (Some(desc.id), None)
    };
    hash.update(text.as_bytes());
    record(inventory, Path::new(&name), hash.clone())?;
    db.prepare_cached(
        "INSERT INTO history_documents(path,reference_id,reserved_thread,body) VALUES(?1,?2,?3,?4)",
    )?
    .execute(params![name, reference, thread, text])?;
    Ok(())
}

pub(super) fn binding(db: &Connection, thread: &str, id: &str) -> Result<()> {
    if !reference_id(id)
        || !db
            .prepare_cached(
                "SELECT 1 FROM threads t JOIN history_documents h
             ON h.reference_id=json_extract(t.metadata,'$.historyRefId')
             WHERE t.id=?1 AND h.reference_id=?2",
            )?
            .exists(params![thread, id])?
    {
        return Err("missing or mismatched branch reference".into());
    }
    Ok(())
}

pub(super) fn verify(db: &Connection) -> Result<HistoryReport> {
    let mut report = HistoryReport::default();
    let mut hash = Sha256::new();
    let mut stmt = db.prepare(
        "SELECT path,reference_id,reserved_thread,body FROM history_documents ORDER BY path",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name = row.get_ref(0)?.as_str()?;
        let text = row.get_ref(3)?.as_str()?;
        if text.len() > LIMIT {
            return Err("oversized history record".into());
        }
        let mut content = Sha256::new();
        content.update(text.as_bytes());
        record(&mut hash, Path::new(name), content)?;
        if let Some(file) = name.strip_prefix("requests/") {
            key(file)?;
            let request: Reservation =
                serde_json::from_str(text).map_err(|_| "invalid history reservation")?;
            if request.thread_id != row.get_ref(2)?.as_str()? {
                return Err("changed reservation owner".into());
            }
            request.check(db, &mut report)?;
        } else {
            let desc: Descriptor =
                serde_json::from_str(text).map_err(|_| "invalid history descriptor")?;
            desc.validate(name)?;
            if desc.id != row.get_ref(1)?.as_str()? {
                return Err("changed history descriptor".into());
            }
            report.references += 1;
        }
    }
    let expected: String = db.query_row(
        "SELECT history_digest FROM store_identity WHERE singleton=1",
        [],
        |r| r.get(0),
    )?;
    if expected != format!("{:x}", hash.finalize()) {
        return Err("history inventory changed".into());
    }
    // Sessions are a second, independent recovery path. A conflicting binding
    // must stop recovery even when both referenced descriptors exist.
    if db
        .prepare(
            "SELECT 1 FROM sessions s JOIN threads t ON t.id=s.thread
         WHERE json_type(s.body,'$.historyRefId') IS NOT NULL AND
           (json_type(s.body,'$.historyRefId') != 'text' OR
            json_extract(s.body,'$.historyRefId') IS NOT json_extract(t.metadata,'$.historyRefId'))
         LIMIT 1",
        )?
        .exists([])?
    {
        return Err("conflicting history session binding".into());
    }
    let mut branches = db.prepare(
        "SELECT id,json_extract(metadata,'$.historyRefId') FROM threads
         WHERE json_type(metadata,'$.historyRefId') IS NOT NULL",
    )?;
    let mut rows = branches.query([])?;
    while let Some(row) = rows.next()? {
        binding(db, row.get_ref(0)?.as_str()?, row.get_ref(1)?.as_str()?)?;
        report.branches += 1;
    }
    Ok(report)
}
