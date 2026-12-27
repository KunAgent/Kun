//! Memory files are canonical, the FTS database is not. Preserve exact bytes
//! in the offline store (including revision history). Never expose this archive
//! as a retrieval API that could bypass access control or forgetting.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

const LEDGER: &str = "lifecycle/barriers.json";
const RECEIPTS: &str = "lifecycle/erasure-operations";
const RELATIONS: &str = "relations/suggestions.json";
const LIMIT: usize = 16 * MIB;

#[derive(Debug, Default, serde::Serialize)]
pub struct MemoryReport {
    pub documents: usize,
    pub records: usize,
    pub barriers: usize,
    pub erased: usize,
    pub receipts: usize,
    pub relations: usize,
    pub digest: String,
}

fn valid_id(id: &str) -> bool {
    files::safe_name(id) && id.as_bytes()[0].is_ascii_alphabetic()
}
fn hex(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn kind(name: &str) -> Result<Kind<'_>> {
    match name {
        LEDGER => Ok(Kind::Ledger),
        RELATIONS => Ok(Kind::Relations),
        _ => {
            let stem = name
                .strip_suffix(".json")
                .ok_or("unknown memory document")?;
            if valid_id(stem) {
                return Ok(Kind::Record(stem));
            }
            if let Some((RECEIPTS, hash)) = stem.rsplit_once('/') {
                if hex(hash) {
                    return Ok(Kind::Receipt(hash));
                }
            }
            Err("unsupported memory path".into())
        }
    }
}
enum Kind<'a> {
    Ledger,
    Relations,
    Receipt(&'a str),
    Record(&'a str),
}

pub(super) fn list(root: &Path, paths: &mut Vec<PathBuf>) -> Result<()> {
    let base = Path::new("memory");
    let mut names = vec![];
    for name in entries(&root.join(base))? {
        match name.as_str() {
            "relations" | "lifecycle" => {
                for child in entries(&root.join(base).join(&name))? {
                    let sub = format!("{name}/{child}");
                    if sub == RECEIPTS {
                        for file in entries(&root.join(base).join(RECEIPTS))? {
                            names.push(format!("{RECEIPTS}/{file}"));
                        }
                    } else {
                        names.push(sub);
                    }
                }
            }
            _ => names.push(name),
        }
    }
    // Stable on Windows as well as Unix. A literal backslash is never legal.
    names.sort();
    for name in names {
        kind(&name)?;
        paths.push(base.join(name));
    }
    Ok(())
}

pub(super) fn load(
    db: &Connection,
    input: fs::File,
    path: &Path,
    hash: &mut Sha256,
    inventory: &mut Sha256,
) -> Result<()> {
    let name = path
        .strip_prefix("memory")?
        .to_str()
        .ok_or("invalid memory name")?
        .replace(std::path::MAIN_SEPARATOR, "/");
    kind(&name)?;
    let mut text = String::new();
    input.take(LIMIT as u64 + 1).read_to_string(&mut text)?;
    if text.len() > LIMIT {
        return Err("memory document exceeds import budget".into());
    }
    hash.update(text.as_bytes());
    record(inventory, Path::new(&name), hash.clone())?;
    db.prepare_cached("INSERT INTO memory_documents(path,body) VALUES(?1,?2)")?
        .execute(params![name, text])?;
    Ok(())
}

fn array<'a>(value: &'a Value, key: &str) -> Result<&'a [Value]> {
    value[key]
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| "missing memory list".into())
}
fn only(v: &Value, keys: &[&str]) -> Result<()> {
    if !v
        .as_object()
        .is_some_and(|m| m.keys().all(|k| keys.contains(&k.as_str())))
    {
        return Err("unknown memory lifecycle field".into());
    }
    Ok(())
}
fn scope(v: &Value) -> bool {
    matches!(v["scope"].as_str(), Some("user" | "project" | "workspace"))
}
fn versioned(v: &Value) -> Result<()> {
    if v["version"] != 1 {
        return Err("unsupported memory ledger version".into());
    }
    Ok(())
}

// An erasure is complete iff the barriers and durable receipt describe the
// exact same set. A prepared receipt alone is not proof that deletion finished.
#[derive(Default)]
struct Lifecycle {
    // Look up a tombstone in one step per record, not a scan over all erasures.
    forgotten: BTreeMap<String, bool>,
    pending: BTreeMap<String, BTreeSet<String>>,
}
impl Lifecycle {
    fn ledger(&mut self, v: &Value) -> Result<()> {
        versioned(v)?;
        only(v, &["version", "barriers"])?;
        for entry in array(v, "barriers")? {
            only(
                entry,
                &[
                    "memoryId",
                    "scopeHash",
                    "contentHashes",
                    "operationId",
                    "conversationScopeHash",
                    "sourceHashes",
                    "at",
                    "erased",
                ],
            )?;
            let id = field(entry, "memoryId")?;
            let content = array(entry, "contentHashes")?;
            let sources = array(entry, "sourceHashes")?;
            field(entry, "at")?;
            let erased = entry["erased"].as_bool().ok_or("invalid erasure flag")?;
            if !valid_id(id)
                || self.forgotten.insert(id.to_owned(), erased).is_some()
                || !hex(field(entry, "scopeHash")?)
                || entry
                    .get("conversationScopeHash")
                    .is_some_and(|h| !h.as_str().is_some_and(hex))
                || content.is_empty()
                || content
                    .iter()
                    .chain(sources)
                    .any(|h| !h.as_str().is_some_and(hex))
            {
                return Err("invalid or duplicate forgetting barrier".into());
            }
            match erased {
                true => {
                    let op = field(entry, "operationId")?;
                    self.pending
                        .entry(op.to_owned())
                        .or_default()
                        .insert(id.to_owned());
                }
                false if entry.get("operationId").is_none() => (),
                _ => return Err("ambiguous memory barrier".into()),
            }
        }
        Ok(())
    }
    fn receipt(&mut self, name: &str, v: &Value) -> Result<()> {
        versioned(v)?;
        only(
            v,
            &[
                "version",
                "memoryId",
                "operationId",
                "expectedRevision",
                "visibility",
                "affectedIds",
                "preparedAt",
            ],
        )?;
        let op = field(v, "operationId")?;
        let id = field(v, "memoryId")?;
        let visibility = &v["visibility"];
        only(
            visibility,
            &[
                "id",
                "scope",
                "workspace",
                "project",
                "projectIdentity",
                "agentContext",
            ],
        )?;
        for key in ["workspace", "project", "projectIdentity"] {
            if visibility.get(key).is_some_and(|s| !s.is_string()) {
                return Err("invalid receipt scope".into());
            }
        }
        if let Some(agent) = visibility.get("agentContext") {
            only(
                agent,
                &[
                    "schemaVersion",
                    "agentId",
                    "sourceConversationId",
                    "sourceRootRequestId",
                    "sourceHandoffId",
                    "sourceTaskId",
                    "codeProject",
                    "shared",
                    "sharedConversationIds",
                    "sharedProjectRoots",
                    "locked",
                    "originFingerprint",
                    "lastOperationId",
                ],
            )?;
            field(agent, "agentId")?;
            field(agent, "sourceConversationId")?;
            if agent["schemaVersion"] != 1 {
                return Err("invalid receipt visibility".into());
            }
        }
        let mut affected = BTreeSet::new();
        for member in array(v, "affectedIds")? {
            let key = member.as_str().ok_or("invalid affected id")?;
            if !valid_id(key) || !affected.insert(key.to_owned()) {
                return Err("ambiguous affected ids".into());
            }
        }
        field(v, "preparedAt")?;
        let revision = number(&v["expectedRevision"])?;
        // memoryErasureOperationId hashes the *pair*, not just the target.
        // Agent operations can use their own IDs. The generated namespace is
        // self-describing and must never silently bind to another revision.
        if let Some(sum) = op.strip_prefix("erase_").filter(|s| hex(s)) {
            if sum != digest(&serde_json::to_vec(&(id, revision))?) {
                return Err("memory erasure target or revision mismatch".into());
            }
        }
        if revision == 0
            || op.encode_utf16().count() > 256
            || digest(op.as_bytes()) != name
            || !scope(visibility)
            || field(visibility, "id")? != id
            || !affected.contains(id)
            || self.pending.remove(op).as_ref() != Some(&affected)
        {
            return Err("misbound memory erasure receipt".into());
        }
        Ok(())
    }
}

fn check_record(id: &str, v: &Value, lifecycle: &Lifecycle) -> Result<()> {
    if field(v, "id")? != id
        || !scope(v)
        || v.get("schemaVersion").is_some_and(|version| *version != 2)
        || v.get("revision")
            .is_some_and(|r| number(r).unwrap_or(0) == 0)
        || v.get("history")
            .is_some_and(|h| !h.as_array().is_some_and(|a| a.len() <= 20))
    {
        return Err("invalid or misbound canonical memory".into());
    }
    for k in ["content", "createdAt", "updatedAt"] {
        field(v, k)?;
    }
    let deleted = v.get("deletedAt").is_some();
    if deleted {
        field(v, "deletedAt")?;
    }
    if lifecycle.forgotten.get(id).copied() != deleted.then_some(false) {
        return Err("incomplete memory deletion or missing forgetting barrier".into());
    }
    if !deleted {
        let mut parents = vec![];
        if v.get("supersedes").is_some() {
            parents.push(field(v, "supersedes")?);
        }
        if let Some(consolidation) = v.get("consolidation") {
            for parent in array(consolidation, "sourceMemoryIds")? {
                parents.push(parent.as_str().ok_or("invalid memory source")?);
            }
        }
        if parents.iter().any(|p| lifecycle.forgotten.contains_key(*p)) {
            return Err("derived memory needs forgetting reconciliation".into());
        }
    }
    Ok(())
}

fn check_relations(db: &Connection, v: &Value, lifecycle: &Lifecycle) -> Result<usize> {
    versioned(v)?;
    only(v, &["version", "suggestions"])?;
    let list = array(v, "suggestions")?;
    if list.len() > 2000 {
        return Err("oversized memory relation ledger".into());
    }
    let mut ids = BTreeSet::new();
    let mut lookup = db.prepare_cached("SELECT 1 FROM memory_documents WHERE path=?1")?;
    for item in list {
        let p = &item["proposal"];
        let mut binding = vec![];
        for end in ["source", "target"] {
            let b = &p[end];
            let id = field(b, "id")?;
            if !valid_id(id)
                || lifecycle.forgotten.contains_key(id)
                || !lookup.exists([format!("{id}.json")])?
                || number(&b["revision"])? == 0
                || !hex(field(b, "fingerprint")?)
            {
                return Err("unresolved memory relation".into());
            }
            binding.extend([&b["id"], &b["revision"], &b["fingerprint"]]);
        }
        let key = field(item, "id")?;
        if key != format!("relation_{}", digest(&serde_json::to_vec(&binding)?))
            || !ids.insert(key)
            || item["generator"] != "model-relations-v1"
            || !matches!(field(item, "status")?, "pending" | "accepted" | "rejected")
            || !matches!(field(p, "kind")?, "confirms" | "contradicts" | "extends")
        {
            return Err("invalid memory relation identity".into());
        }
    }
    Ok(list.len())
}

fn parse(text: &str) -> Result<Value> {
    if text.len() > LIMIT {
        return Err("oversized memory document".into());
    }
    serde_json::from_str(text).map_err(|_| "invalid memory JSON".into())
}

pub(super) fn verify(db: &Connection, dir: &Path) -> Result<MemoryReport> {
    let mut lifecycle = Lifecycle::default();
    // Do not rely on filename order: records can sort before the ledger.
    if let Some(text) = db
        .query_row(
            "SELECT body FROM memory_documents WHERE path=?1",
            [LEDGER],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        lifecycle.ledger(&parse(&text)?)?;
    }
    let mut result = MemoryReport::default();
    let mut hash = Sha256::new();
    let mut stmt = db.prepare("SELECT path,body FROM memory_documents ORDER BY path")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name = row.get_ref(0)?.as_str()?;
        let text = row.get_ref(1)?.as_str()?;
        let mut content = Sha256::new();
        content.update(text.as_bytes());
        record(&mut hash, Path::new(name), content)?;
        result.documents += 1;
        match kind(name)? {
            Kind::Record(id) => {
                check_record(id, &parse(text)?, &lifecycle)?;
                result.records += 1;
            }
            Kind::Ledger => (),
            Kind::Receipt(sum) => {
                lifecycle.receipt(sum, &parse(text)?)?;
                result.receipts += 1;
            }
            Kind::Relations => result.relations = check_relations(db, &parse(text)?, &lifecycle)?,
        }
    }
    if !lifecycle.pending.is_empty() {
        return Err("unreconciled memory erasure".into());
    }
    result.barriers = lifecycle.forgotten.len();
    result.erased = lifecycle
        .forgotten
        .values()
        .filter(|&&erased| erased)
        .count();
    result.digest = format!("{:x}", hash.finalize());
    let expected: String = db.query_row(
        "SELECT memory_digest FROM store_identity WHERE singleton=1",
        [],
        |r| r.get(0),
    )?;
    if expected != result.digest {
        return Err("canonical memory inventory changed".into());
    }
    if db
        .prepare("SELECT 1 FROM domain_copies WHERE name='memory-index.sqlite'")?
        .exists([])?
    {
        check_index(db, dir)?;
    }
    Ok(result)
}

// The index may be sparse. It must never introduce bodies or search hits that
// are no longer backed by canonical records. Inspect only the isolated copy.
fn check_index(db: &Connection, dir: &Path) -> Result<()> {
    let index = archives::open_sealed(dir, "memory-index.sqlite")?;
    if index.prepare("SELECT 1 FROM memory_fts f LEFT JOIN memory_records r ON r.id=f.memory_id
        WHERE r.id IS NULL OR r.lifecycle!='active' OR f.search_tokens IS NOT r.search_tokens LIMIT 1")?.exists([])? {
        return Err("stale memory search entry".into());
    }
    let mut lookup = db.prepare("SELECT body FROM memory_documents WHERE path=?1")?;
    let mut stmt = index.prepare("SELECT id,record_json,lifecycle FROM memory_records")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let id = row.get_ref(0)?.as_str()?;
        if !valid_id(id) {
            return Err("invalid indexed memory id".into());
        }
        let body: String = lookup
            .query_row([format!("{id}.json")], |r| r.get(0))
            .optional()?
            .ok_or("indexed memory missing canonical record")?;
        let doc = parse(&body)?;
        let state = if doc.get("deletedAt").is_some() {
            "deleted"
        } else if doc.get("disabledAt").is_some() {
            "disabled"
        } else if doc.get("supersededAt").is_some() {
            "superseded"
        } else {
            "active"
        };
        if row.get_ref(2)?.as_str()? != state || parse(row.get_ref(1)?.as_str()?)? != doc {
            return Err("memory index differs from canonical record".into());
        }
    }
    Ok(())
}
