//! Fold HybridThreadDocumentRepository's canonical metadata log. Never trust
//! index.sqlite3. Unresolvable references and ambiguous duplicates block import.
use super::*;
use std::collections::{HashMap, HashSet};

const RECOVERY_FIELDS: [&str; 7] = [
    "model",
    "mode",
    "guiPlan",
    "actingModelRoute",
    "approvalPolicy",
    "sandboxMode",
    "approvalReviewer",
];

pub(super) fn load(db: &Connection, id: &str, input: fs::File, hash: &mut Sha256) -> Result<()> {
    let mut recovery: HashMap<String, Value> = HashMap::new();
    let mut last = None;
    let mut budget = 0usize;
    lines(input, 64 * MIB, hash, |_, mut line| {
        if line["kind"] != "thread_metadata"
            || line["version"] != 1
            || !line["timestamp"].is_string()
            || line["thread"]["id"] != id
        {
            return Err("invalid metadata envelope".into());
        }
        let mut record = line["thread"].take();
        let mut seen = HashSet::new();
        for turn in record["turns"]
            .as_array_mut()
            .ok_or("missing metadata turns")?
        {
            let key = field(turn, "id")?.to_owned();
            if turn["threadId"] != id || !seen.insert(key.clone()) {
                return Err("ambiguous turn in metadata".into());
            }
            // Hybrid compaction can strip a turn's attachments. Fold in encounter
            // order; a non-empty current list wins over the recovered union.
            let ids = blobs::attachments(turn)?;
            if !ids.is_empty() {
                if !recovery.contains_key(&key) {
                    budget += key.len() + 128;
                }
                let saved = recovery
                    .entry(key.clone())
                    .or_insert_with(|| serde_json::json!({}));
                let list = saved
                    .as_object_mut()
                    .ok_or("invalid recovery state")?
                    .entry("attachmentIds")
                    .or_insert_with(|| Value::Array(vec![]))
                    .as_array_mut()
                    .ok_or("invalid recovered attachments")?;
                for id in ids {
                    if list.iter().all(|v| v != id) {
                        list.push(Value::from(id));
                        budget += id.len() + 32;
                    }
                }
                if budget > 16 * MIB {
                    return Err("metadata recovery budget exceeded".into());
                }
            } else if let Some(value) = recovery.get(&key).and_then(|v| v.get("attachmentIds")) {
                turn["attachmentIds"] = value.clone();
            }
            // Preserve the last non-empty admission settings for each turn.
            // The current snapshot alone may have shed security policy fields.
            for name in RECOVERY_FIELDS {
                if let Some(value) = turn.get(name).filter(|v| !v.is_null() && *v != "") {
                    if !recovery.contains_key(&key) {
                        budget += key.len() + 128;
                    }
                    let saved = recovery
                        .entry(key.clone())
                        .or_insert_with(|| serde_json::json!({}));
                    if let Some(old) = saved.get(name) {
                        budget -= old.to_string().len();
                    }
                    budget += value.to_string().len();
                    if budget > 16 * MIB {
                        return Err("metadata recovery budget exceeded".into());
                    }
                    saved[name] = value.clone();
                } else if let Some(value) = recovery.get(&key).and_then(|m| m.get(name)) {
                    turn[name] = value.clone();
                }
            }
        }
        last = Some(record);
        Ok(())
    })?;
    let record = last.ok_or("empty metadata file")?;
    metadata(db, id, record)?;
    db.execute("INSERT INTO hybrid_threads VALUES(?1)", [id])?;
    Ok(())
}

pub(super) fn restore_prompts(db: &Connection) -> Result<()> {
    // The hybrid writer deliberately strips prompts. Recover them from the
    // first public user item, never from model-only context or the live tail.
    db.execute_batch(
        "UPDATE turns AS t SET body=json_set(body,'$.prompt',coalesce((
      SELECT nullif(json_extract(i.body,'$.text'),'') FROM items i
      WHERE i.thread=t.thread AND i.turn=t.id AND json_extract(i.body,'$.kind')='user_message'
      ORDER BY i.ordinal LIMIT 1),json_extract(t.body,'$.prompt')))
      WHERE t.thread IN (SELECT thread FROM hybrid_threads)",
    )?;
    // The user-message stream is the last fallback, after metadata recovery.
    db.execute_batch(
        "UPDATE turns AS t SET body=json_set(body,'$.attachmentIds',(
        SELECT json_group_array(DISTINCT a.value)
        FROM items i JOIN json_each(i.body,'$.attachmentIds') a
        WHERE i.thread=t.thread AND i.turn=t.id AND json_extract(i.body,'$.kind')='user_message'))
        WHERE t.thread IN (SELECT thread FROM hybrid_threads)
        AND coalesce(json_array_length(t.body,'$.attachmentIds'),0)=0",
    )?;
    Ok(())
}
