use super::*;
use std::collections::BTreeSet;

fn kind(id: &str) -> Result<&'static str> {
    if id.len() != 28
        || !id.as_bytes()[4..]
            .iter()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c))
    {
        return Err("invalid blob id".into());
    }
    if id.starts_with("att_") {
        Ok("attachments")
    } else if id.starts_with("art_") {
        Ok("artifacts")
    } else {
        Err("unknown blob type".into())
    }
}

pub(super) fn list(root: &Path, name: &str, paths: &mut Vec<PathBuf>) -> Result<()> {
    let names = entries(&root.join(name))?;
    for file in &names {
        let (id, ext) = file.rsplit_once('.').ok_or("invalid blob file")?;
        if kind(id)? != name || !matches!(ext, "json" | "bin") {
            return Err("unexpected blob file".into());
        }
        let other = if ext == "json" { "bin" } else { "json" };
        if names.binary_search(&format!("{id}.{other}")).is_err() {
            return Err("missing blob file or metadata".into());
        }
        paths.push(PathBuf::from(name).join(file));
    }
    Ok(())
}

fn strings<'a>(meta: &'a Value, key: &str) -> Result<&'a [Value]> {
    let Some(values) = meta.get(key) else {
        return Ok(&[]);
    };
    let list = values.as_array().ok_or("expected an array")?;
    if !list
        .iter()
        .all(|s| s.as_str().is_some_and(|s| !s.trim().is_empty()))
    {
        return Err("invalid scope or owner".into());
    }
    Ok(list)
}

fn check(meta: &Value, id: &str, bytes: i64, sum: &str) -> Result<()> {
    let folder = kind(id)?;
    if field(meta, "id")? != id || number(&meta["byteSize"])? != bytes || !sum.starts_with(&id[4..])
    {
        return Err("incorrect blob hash, size or identifier".into());
    }
    field(meta, "createdAt")?;
    if folder == "attachments" {
        for key in ["name", "mimeType", "updatedAt"] {
            field(meta, key)?;
        }
        strings(meta, "threadIds")?;
        strings(meta, "workspaces")?;
        if meta["hash"] != sum
            || meta.get("sourceSha256").is_some_and(|v| v != sum)
            || meta
                .get("pendingLeases")
                .is_some_and(|v| !v.as_array().is_some_and(Vec::is_empty))
            || meta
                .get("kind")
                .is_some_and(|v| v != "document" && v != "image")
        {
            return Err("attachment damaged or leases not drained".into());
        }
    } else {
        number(&meta["lineCount"])?;
        let owners = strings(meta, "linkedOwners")?;
        if meta.get("retention").is_some_and(|v| v != "linked")
            || (meta["retention"] == "linked") == owners.is_empty()
        {
            return Err("ambiguous artifact retention".into());
        }
    }
    Ok(())
}

pub(super) fn load(
    db: &Connection,
    input: fs::File,
    dir: &Path,
    path: &Path,
    hash: &mut Sha256,
) -> Result<()> {
    let id = path
        .file_stem()
        .and_then(|n| n.to_str())
        .ok_or("missing blob id")?;
    let folder = kind(id)?;
    if path.extension().is_some_and(|v| v == "bin") {
        let (bytes, sum) = files::copy(input, dir, path, hash)?;
        db.execute(
            "INSERT INTO blobs VALUES(?1,?2,?3,?4,'{}')",
            params![id, folder, sum, bytes],
        )?;
    } else {
        // Sorted .bin/.json pairs: do not retain every metadata document in memory.
        let doc = document(input, 32 * MIB, hash)?;
        let (bytes, sum): (i64, String) =
            db.query_row("SELECT bytes,digest FROM blobs WHERE id=?1", [id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?;
        check(&doc, id, bytes, &sum)?;
        db.execute(
            "UPDATE blobs SET metadata=?2 WHERE id=?1",
            params![id, doc.to_string()],
        )?;
    }
    Ok(())
}

pub(super) fn verify(db: &Connection, dir: &Path) -> Result<()> {
    let mut stmt = db.prepare("SELECT id,kind,digest,bytes,metadata FROM blobs")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let id = r.get_ref(0)?.as_str()?;
        let folder = kind(id)?;
        if r.get_ref(1)?.as_str()? != folder {
            return Err("blob domain mismatch".into());
        }
        let digest = r.get_ref(2)?.as_str()?;
        let bytes = r.get(3)?;
        check(
            &serde_json::from_str(r.get_ref(4)?.as_str()?)?,
            id,
            bytes,
            digest,
        )?;
        files::verify(
            dir,
            &Path::new(folder).join(format!("{id}.bin")),
            bytes,
            digest,
        )?;
    }
    Ok(())
}

pub(crate) fn attachments(v: &Value) -> Result<Vec<&str>> {
    let mut ids = Vec::new();
    for id in strings(v, "attachmentIds")? {
        let id = id.as_str().ok_or("invalid attachment")?;
        if kind(id)? != "attachments" || ids.contains(&id) || ids.len() >= 8 {
            return Err("invalid attachment list".into());
        }
        ids.push(id);
    }
    if let Some(aliases) = v.get("attachmentAliases") {
        let mut seen = BTreeSet::new();
        for alias in aliases.as_array().ok_or("invalid aliases")? {
            let name = field(alias, "displayName")?;
            if name.contains(['/', '\\'])
                || name.chars().any(char::is_control)
                || !seen.insert(field(alias, "attachmentId")?)
            {
                return Err("unsafe attachment alias".into());
            }
        }
        if ids.len() != seen.len() || ids.iter().any(|id| !seen.contains(id)) {
            return Err("inconsistent aliases".into());
        }
    }
    Ok(ids)
}

fn collect<'a>(
    v: &'a Value,
    refs: &mut BTreeSet<&'a str>,
    history: &mut Option<&'a str>,
) -> Result<()> {
    match v {
        Value::Array(values) => {
            for v in values {
                collect(v, refs, history)?;
            }
        }
        Value::Object(values) => {
            if v.get("attachmentIds").is_some() || v.get("attachmentAliases").is_some() {
                refs.extend(attachments(v)?);
            }
            for (k, nested) in values {
                // Session, user-message, checkpoint, event and snapshot records may
                // all carry the host binding. Validate during the existing traversal.
                if k == "historyRefId" {
                    let id = field(v, k)?;
                    if history.replace(id).is_some_and(|other| other != id) {
                        return Err("ambiguous history reference".into());
                    }
                } else if k == "attachmentId" || k == "artifactId" || k.ends_with("ArtifactId") {
                    let id = field(v, k)?;
                    if (kind(id)? == "attachments") != (k == "attachmentId") {
                        return Err("wrong blob reference kind".into());
                    }
                    refs.insert(id);
                } else if nested.is_object() || nested.is_array() {
                    collect(nested, refs, history)?;
                }
                if refs.len() > 4096 {
                    return Err("too many blob references in a record".into());
                }
            }
        }
        _ => (),
    }
    Ok(())
}

pub(crate) fn reference(db: &Connection, thread: &str, record: &Value) -> Result<()> {
    let mut ids = BTreeSet::new();
    let mut history = None;
    collect(record, &mut ids, &mut history)?;
    if let Some(id) = history {
        super::history::binding(db, thread, id)?;
    }
    for id in ids {
        let allowed=db.prepare_cached("SELECT 1 FROM blobs b JOIN threads t ON t.id=?1 WHERE b.id=?2 AND
            (b.kind='artifacts' OR (coalesce(json_array_length(b.metadata,'$.threadIds'),0)=0 AND coalesce(json_array_length(b.metadata,'$.workspaces'),0)=0)
            OR EXISTS(SELECT 1 FROM json_each(b.metadata,'$.threadIds') WHERE value=t.id)
            OR EXISTS(SELECT 1 FROM json_each(b.metadata,'$.workspaces') WHERE value=json_extract(t.metadata,'$.workspace')))")?.exists(params![thread,id])?;
        if !allowed {
            return Err("missing or out-of-scope blob".into());
        }
        db.prepare_cached("INSERT OR IGNORE INTO blob_references VALUES(?1,?2)")?
            .execute(params![thread, id])?;
    }
    Ok(())
}
