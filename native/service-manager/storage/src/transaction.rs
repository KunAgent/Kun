//! Business transactions for the offline candidate. All calls run inside a
//! writer savepoint; no callbacks or external side effects are allowed here.
use crate::{
    digest,
    import::{field, validate_item},
    Receipt, Result, MAX_SAFE, MIB,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Serialize, Deserialize)]
pub enum Mutation {
    Enqueue {
        turn: Value,
        item: Value,
    },
    Resume {
        revision: i64,
    },
    Promote {
        turn: String,
        revision: i64,
    },
    Checkpoint {
        item: Value,
    },
    Usage {
        event: Value,
    },
    /// Only a fresh (not replayed) committed start permits dispatch, and only
    /// after all runtime permission and ownership checks have passed.
    BeginOperation {
        identity: Value,
    },
    CompleteOperation {
        identity: Value,
        result: Value,
    },
    UnknownOperation {
        identity: Value,
        reason: String,
    },
    Finish {
        turn: String,
        status: String,
        item: Option<Value>,
    },
}

impl Mutation {
    pub(crate) fn urgent(&self) -> bool {
        matches!(
            self,
            Self::Finish { .. }
                | Self::Resume { .. }
                | Self::CompleteOperation { .. }
                | Self::UnknownOperation { .. }
        )
    }
}

fn timestamp(db: &Connection) -> Result<String> {
    Ok(
        db.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')", [], |r| {
            r.get(0)
        })?,
    )
}

fn load_json(db: &Connection, sql: &str, args: impl rusqlite::Params) -> Result<Option<Value>> {
    let record: Option<String> = db
        .prepare_cached(sql)?
        .query_row(args, |r| r.get(0))
        .optional()?;
    Ok(record.map(|s| serde_json::from_str(&s)).transpose()?)
}

fn active(db: &Connection, thread: &str) -> Result<Option<Value>> {
    load_json(
        db,
        "SELECT body FROM turns WHERE thread=?1 AND status='running'",
        [thread],
    )
}

fn latest(db: &Connection, thread: &str) -> Result<Option<Value>> {
    load_json(db,"SELECT body FROM turns WHERE thread=?1 AND status!='queued' AND
        (json_type(body,'$.startedAt')='text' OR coalesce(json_extract(body,'$.terminalCode'),'')
        NOT IN ('queue_cancelled','queue_admission_failed','write_context_stale')) ORDER BY ordinal DESC LIMIT 1", [thread])
}

fn blocked(db: &Connection, thread: &str, meta: &Value) -> Result<bool> {
    if meta.get("queueControl").is_some() {
        return Ok(true);
    }
    let Some(last) = latest(db, thread)? else {
        return Ok(false);
    };
    if meta["queueResumeSourceTurnId"] == last["id"] {
        return Ok(false);
    }
    Ok(recoverable_stop(&last))
}

fn recoverable_stop(last: &Value) -> bool {
    last["status"] == "aborted"
        || (last["status"] == "failed"
            && matches!(
                last["terminalCode"].as_str(),
                Some("orphaned_after_restart" | "owner_lease_expired")
            ))
}

fn persist(db: &Connection, thread: &str, mut meta: Value, now: &str) -> Result<i64> {
    let queued = db
        .prepare_cached("SELECT 1 FROM turns WHERE thread=?1 AND status='queued' LIMIT 1")?
        .exists([thread])?;
    let busy = active(db, thread)?.is_some() || (queued && !blocked(db, thread, &meta)?);
    meta["status"] = json!(if busy { "running" } else { "idle" });
    meta["updatedAt"] = json!(now);
    let revision = meta["revision"].as_i64().unwrap_or(0) + 1;
    if revision > MAX_SAFE {
        return Err("revision exhausted".into());
    }
    meta["revision"] = json!(revision);
    let activity = meta
        .get("activityAt")
        .and_then(Value::as_str)
        .unwrap_or(now);
    let body = serde_json::to_string(&meta)?;
    if body.len() > 64 * MIB {
        return Err("metadata budget exceeded".into());
    }
    if db.execute(
        "UPDATE threads SET metadata=?2, revision=?3, activity=?4 WHERE id=?1 AND revision=?5",
        params![thread, body, revision, activity, revision - 1],
    )? != 1
    {
        return Err("thread revision conflict".into());
    }
    Ok(revision)
}

fn metadata(db: &Connection, thread: &str) -> Result<Value> {
    load_json(db, "SELECT metadata FROM threads WHERE id=?1", [thread])?
        .ok_or_else(|| "thread absent".into())
}

fn append(db: &Connection, thread: &str, mut event: Value, now: &str) -> Result<i64> {
    let seq = crate::reader::highest_seq(db, thread)?
        .checked_add(1)
        .ok_or("sequence overflow")?;
    if seq > MAX_SAFE {
        return Err("event sequence exhausted".into());
    }
    crate::import::blobs::reference(db, thread, &event)?;
    let kind = field(&event, "kind")?.to_owned();
    event["seq"] = json!(seq);
    event["timestamp"] = json!(now);
    event["threadId"] = json!(thread);
    let body = serde_json::to_string(&event)?;
    if body.len() > 4 * MIB {
        return Err("event too large".into());
    }
    db.prepare_cached("INSERT INTO events VALUES(?1,?2,?3,?4)")?
        .execute(params![thread, seq, kind, body])?;
    Ok(seq)
}

fn save_item(
    db: &Connection,
    thread: &str,
    turn: &str,
    item: &Value,
    live_seq: Option<i64>,
) -> Result<()> {
    validate_item(item, thread)?;
    crate::import::blobs::reference(db, thread, item)?;
    if item["turnId"] != turn {
        return Err("item belongs to a different turn".into());
    }
    let id = field(item, "id")?;
    let body = serde_json::to_string(item)?;
    if body.len() > 16 * MIB {
        return Err("item too large".into());
    }
    // A stream may update itself, never an admitted user item, another turn or
    // a terminal message. Updating a stream preserves its original ordinal.
    let n=db.execute("INSERT INTO items SELECT ?1,?2,?3,coalesce(max(ordinal)+1,0),?4 FROM items WHERE thread=?1
        ON CONFLICT(thread,id) DO UPDATE SET body=excluded.body WHERE items.turn=excluded.turn
        AND json_extract(items.body,'$.kind')=json_extract(excluded.body,'$.kind')
        AND json_extract(items.body,'$.role')='assistant' AND json_extract(items.body,'$.status')='running'",
        params![thread,id,turn,body])?;
    if n != 1 {
        return Err("invalid item replacement".into());
    }
    if let Some(seq) = live_seq {
        db.execute("INSERT INTO live_checkpoints VALUES(?1,?2,?3,?4) ON CONFLICT(thread,id) DO UPDATE SET represented_seq=excluded.represented_seq,body=excluded.body",params![thread,id,seq,body])?;
    } else {
        db.execute(
            "DELETE FROM live_checkpoints WHERE thread=?1 AND id=?2",
            params![thread, id],
        )?;
    }
    Ok(())
}

fn enqueue(
    db: &Connection,
    thread: &str,
    request: &str,
    mut turn: Value,
    item: Value,
    now: &str,
    meta: &mut Value,
) -> Result<()> {
    let id = field(&turn, "id")?.to_owned();
    if request.trim() != request
        || request.chars().count() > 256
        || turn["threadId"] != thread
        || turn["status"] != "queued"
        || turn["clientRequestId"] != request
        || !turn["prompt"].is_string()
        || !turn["createdAt"].is_string()
        || turn.get("admissionPending").is_some()
        || turn.get("startedAt").is_some()
        || turn.get("finishedAt").is_some()
        || turn
            .get("items")
            .is_some_and(|v| !v.as_array().is_some_and(Vec::is_empty))
        || crate::import::blobs::attachments(&turn)? != crate::import::blobs::attachments(&item)?
        || item["kind"] != "user_message"
        || item["role"] != "user"
        || item["status"] != "completed"
        || item["text"] != turn["prompt"]
    {
        return Err("invalid admission".into());
    }
    validate_queue(&turn)?;
    crate::import::blobs::reference(db, thread, &turn)?;
    let queued: i64 = db.query_row(
        "SELECT count(*) FROM turns WHERE thread=?1 AND status='queued'",
        [thread],
        |r| r.get(0),
    )?;
    if queued >= 50 {
        return Err("queued turn limit reached".into());
    }
    // Match TS two-phase admission, but record and consume the marker in
    // the same savepoint as the user body. Never take a marker from input.
    if turn.get("queueResumeSourceTurnId").is_some() {
        return Err("untrusted resume marker".into());
    }
    if queued == 0 {
        if let Some(last) = latest(db, thread)?.filter(recoverable_stop) {
            turn["queueResumeSourceTurnId"] = last["id"].clone();
            meta.as_object_mut()
                .ok_or("invalid metadata")?
                .remove("queueControl");
            meta["queueResumeSourceTurnId"] = last["id"].clone();
        }
    }
    turn["admissionCompletedAt"] = json!(now);
    db.execute("INSERT INTO turns SELECT ?1,?2,coalesce(max(ordinal)+1,0),'queued',?3 FROM turns WHERE thread=?1",
        params![thread,id,turn.to_string()])?;
    save_item(db, thread, &id, &item, None)
}

/// Scheduled, graph and document turns require guards outside this rehearsal.
pub(crate) fn validate_queue(turn: &Value) -> Result<()> {
    if [
        "scheduledFor",
        "scheduleMissedAt",
        "writeContext",
        "designDocumentTarget",
        "historyRefId",
        "paperContext",
    ]
    .iter()
    .any(|k| turn.get(k).is_some())
        || turn.get("orchestration").is_some_and(|o| o != "direct")
    {
        return Err("queued turn requires external policy checks".into());
    }
    Ok(())
}

pub(crate) fn queued_user(db: &Connection, thread: &str, candidate: &Value) -> Result<Value> {
    let mut stmt = db.prepare_cached(
        "SELECT i.body, l.id FROM items i
         LEFT JOIN live_checkpoints l ON l.thread=i.thread AND l.id=i.id
         WHERE i.thread=?1 AND i.turn=?2 LIMIT 2",
    )?;
    let mut rows = stmt.query(params![thread, field(candidate, "id")?])?;
    let row = rows.next()?.ok_or("missing queued input")?;
    if row.get_ref(1)? != rusqlite::types::ValueRef::Null {
        return Err("live-only queued input".into());
    }
    let user: Value = serde_json::from_str(row.get_ref(0)?.as_str()?)?;
    if rows.next()?.is_some() || user["kind"] != "user_message" {
        return Err("ambiguous queued input".into());
    }
    if user["text"] != candidate["prompt"]
        || user["role"] != "user"
        || user["status"] != "completed"
        || crate::import::blobs::attachments(&user)?
            != crate::import::blobs::attachments(candidate)?
    {
        return Err("inconsistent queued input".into());
    }
    Ok(user)
}

fn promote(db: &Connection, thread: &str, turn: &str, meta: &Value, now: &str) -> Result<()> {
    if blocked(db, thread, meta)?
        || active(db, thread)?.is_some()
        || meta["remoteRewind"]["phase"] == "pending"
    {
        return Err("promotion blocked".into());
    }
    let mut candidate = load_json(
        db,
        "SELECT body FROM turns WHERE thread=?1 AND status='queued' ORDER BY ordinal LIMIT 1",
        [thread],
    )?
    .ok_or("no queued turn")?;
    if candidate["id"] != turn {
        return Err("not queue head".into());
    }
    validate_queue(&candidate)?;
    let user = queued_user(db, thread, &candidate)?;
    candidate["startedAt"] = json!(now);
    candidate["status"] = json!("running");
    db.execute(
        "UPDATE turns SET status='running',body=?3 WHERE thread=?1 AND id=?2",
        params![thread, turn, candidate.to_string()],
    )?;
    append(
        db,
        thread,
        json!({"kind":"turn_started","turnId":turn,"status":"running"}),
        now,
    )?;
    append(
        db,
        thread,
        json!({"kind":"item_created","turnId":turn,"itemId":user["id"],"item":user,"turnStartedAt":now}),
        now,
    )?;
    Ok(())
}

fn finish(
    db: &Connection,
    thread: &str,
    mut turn: Value,
    meta: &mut Value,
    status: &str,
    now: &str,
    recovery: bool,
) -> Result<()> {
    let id = field(&turn, "id")?.to_owned();
    if !matches!(status, "aborted" | "failed" | "completed") {
        return Err("not terminal".into());
    }
    crate::operations::finish(db, thread, &id, status, now)?;
    if recovery {
        turn["terminalCode"] = json!("owner_lease_expired");
    }
    if status == "aborted" || (recovery && meta["queueControl"]["reason"] != "user_stop") {
        meta["queueControl"] = json!({"reason":if recovery {"restart_recovery"}else{"user_stop"},"sourceTurnId":id,"pausedAt":now});
    }
    turn["status"] = json!(status);
    turn["finishedAt"] = json!(now);
    // Retain the latest durable live body on failure, cancellation and expiry.
    db.execute("UPDATE items SET body=json_set((SELECT l.body FROM live_checkpoints l WHERE l.thread=items.thread AND l.id=items.id),'$.status',?3,'$.finishedAt',?4)
        WHERE thread=?1 AND turn=?2 AND id IN (SELECT id FROM live_checkpoints WHERE thread=?1)",params![thread,id,status,now])?;
    db.execute("DELETE FROM live_checkpoints WHERE thread=?1 AND id IN (SELECT id FROM items WHERE thread=?1 AND turn=?2)",params![thread,id])?;
    db.execute(
        "UPDATE turns SET status=?3,body=?4 WHERE thread=?1 AND id=?2",
        params![thread, id, status, turn.to_string()],
    )?;
    append(
        db,
        thread,
        json!({"kind":format!("turn_{status}"),"turnId":id,"status":status}),
        now,
    )?;
    meta["activityAt"] = json!(now);
    Ok(())
}

pub(crate) fn release(db: &Connection, thread: &str, recovery: bool) -> Result<()> {
    if let Some(running) = active(db, thread)? {
        if !recovery {
            return Err("cannot release a running turn".into());
        }
        let mut meta = metadata(db, thread)?;
        let now = timestamp(db)?;
        finish(db, thread, running, &mut meta, "failed", &now, true)?;
        persist(db, thread, meta, &now)?;
    }
    Ok(())
}

pub(crate) fn apply(db: &Connection, thread: &str, request: &str, bytes: &[u8]) -> Result<Receipt> {
    let fingerprint = digest(bytes);
    let prior: Option<(String, i64)> = db
        .prepare_cached(
            "SELECT digest,result FROM mutation_receipts WHERE thread=?1 AND request=?2",
        )?
        .query_row(params![thread, request], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    if let Some((original, value)) = prior {
        if original != fingerprint {
            return Err("request id reused with different payload".into());
        }
        return Ok(Receipt {
            value,
            replayed: true,
        });
    }
    let mutation: Mutation = serde_json::from_slice(bytes)?;
    let now = timestamp(db)?;
    let mut meta = metadata(db, thread)?;
    // The offline mutation API does not own the external history adapter.
    if meta.get("historyRefId").is_some() {
        return Err("history branch is read-only in rehearsal".into());
    }
    use crate::operations::{write, Change};
    let value = match mutation {
        Mutation::BeginOperation { identity } => write(db, thread, &identity, Change::Start, &now)?,
        Mutation::CompleteOperation { identity, result } => {
            write(db, thread, &identity, Change::Complete(&result), &now)?
        }
        Mutation::UnknownOperation { identity, reason } => {
            write(db, thread, &identity, Change::Unknown(&reason), &now)?
        }
        Mutation::Enqueue { turn, item } => {
            enqueue(db, thread, request, turn, item, &now, &mut meta)?;
            if meta["activityAt"]
                .as_str()
                .is_none_or(|old| old < now.as_str())
            {
                meta["activityAt"] = json!(now);
            }
            persist(db, thread, meta, &now)?
        }
        Mutation::Resume { revision } => {
            if meta["revision"].as_i64().unwrap_or(0) != revision {
                return Err("revision conflict".into());
            }
            let source = meta["queueControl"]
                .get("sourceTurnId")
                .cloned()
                .or(latest(db, thread)?.map(|t| t["id"].clone()))
                .ok_or("nothing to resume")?;
            meta.as_object_mut()
                .ok_or("invalid metadata")?
                .remove("queueControl");
            meta["queueResumeSourceTurnId"] = source;
            persist(db, thread, meta, &now)?
        }
        Mutation::Promote { turn, revision } => {
            if meta["revision"].as_i64().unwrap_or(0) != revision {
                return Err("revision conflict".into());
            }
            promote(db, thread, &turn, &meta, &now)?;
            meta["activityAt"] = json!(now);
            persist(db, thread, meta, &now)?
        }
        Mutation::Checkpoint { item } => {
            let running = active(db, thread)?.ok_or("no active turn")?;
            let id = field(&running, "id")?;
            if item["status"] != "running"
                || item["role"] != "assistant"
                || !matches!(
                    item["kind"].as_str(),
                    Some("assistant_text" | "assistant_reasoning")
                )
            {
                return Err("invalid checkpoint".into());
            }
            let seq = append(
                db,
                thread,
                json!({"kind":"item_updated","turnId":id,"itemId":item["id"],"item":item}),
                &now,
            )?;
            save_item(db, thread, id, &item, Some(seq))?;
            seq
        }
        Mutation::Usage { event } => {
            let running = active(db, thread)?.ok_or("no active turn")?;
            if event["threadId"] != thread
                || event["turnId"] != running["id"]
                || event["kind"] != "usage"
            {
                return Err("invalid usage scope".into());
            }
            crate::import::validate_usage(&event)?;
            append(db, thread, event, &now)?
        }
        Mutation::Finish { turn, status, item } => {
            let running = active(db, thread)?.ok_or("no active turn")?;
            if running["id"] != turn {
                return Err("wrong running turn".into());
            }
            if let Some(item) = item {
                if item["status"] != status || item["role"] != "assistant" {
                    return Err("invalid terminal item".into());
                }
                save_item(db, thread, &turn, &item, None)?;
                append(
                    db,
                    thread,
                    json!({"kind":"item_completed","turnId":turn,"itemId":item["id"],"item":item}),
                    &now,
                )?;
            }
            finish(db, thread, running, &mut meta, &status, &now, false)?;
            persist(db, thread, meta, &now)?
        }
    };
    db.prepare_cached("INSERT INTO mutation_receipts VALUES(?1,?2,?3,?4)")?
        .execute(params![thread, request, fingerprint, value])?;
    Ok(Receipt {
        value,
        replayed: false,
    })
}
