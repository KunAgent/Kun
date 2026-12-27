//! Durable counterpart to ToolOperationJournal for isolated rehearsals. The
//! argument digest is supplied by the trusted runtime after policy checks.
//! The database never executes tools or persists raw arguments or grants.
use crate::{
    import::{blobs, field},
    Candidate, Result, MIB,
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

struct Identity<'a> {
    thread: &'a str,
    turn: &'a str,
    call: &'a str,
    tool: &'a str,
    hash: &'a str,
}
impl<'a> Identity<'a> {
    fn parse(identity: &'a Value) -> Result<Self> {
        let key = |name: &str| -> Result<&'a str> {
            let s = field(identity, name)?;
            if s.trim().is_empty() || s.len() > 1024 {
                return Err("invalid operation key".into());
            }
            Ok(s)
        };
        let hash = key("argsHash")?;
        if hash.len() != 64
            || !hash
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            || identity.as_object().is_none_or(|v| v.len() != 5)
        {
            return Err("invalid operation identity".into());
        }
        Ok(Self {
            thread: key("threadId")?,
            turn: key("turnId")?,
            call: key("callId")?,
            tool: key("toolName")?,
            hash,
        })
    }
}

impl Candidate {
    /// This is a read, never an instruction to invoke a tool. Missing, in-flight,
    /// uncertain, completed and identity conflicts must stay distinguishable.
    pub fn operation(&self, identity: &Value) -> Result<Option<Value>> {
        let i = Identity::parse(identity)?;
        let mut stmt = self.0.prepare_cached(
            "SELECT tool,args_hash,status,started_at,resolved_at,result,reason
            FROM operation_journal WHERE thread=?1 AND turn=?2 AND call=?3",
        )?;
        let mut rows = stmt.query(params![i.thread, i.turn, i.call])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        if row.get_ref(0)?.as_str()? != i.tool || row.get_ref(1)?.as_str()? != i.hash {
            return Err("operation identity conflict".into());
        }
        let state = row.get_ref(2)?.as_str()?;
        let mut record =
            json!({"identity":identity,"status":state,"startedAt":row.get_ref(3)?.as_str()?});
        match state {
            "started" => (),
            "completed" => {
                record["completedAt"] = json!(row.get_ref(4)?.as_str()?);
                record["result"] = serde_json::from_str(row.get_ref(5)?.as_str()?)?;
            }
            "unknown" => {
                record["updatedAt"] = json!(row.get_ref(4)?.as_str()?);
                record["reason"] = json!(row.get_ref(6)?.as_str()?);
            }
            _ => return Err("invalid operation status".into()),
        }
        Ok(Some(record))
    }
}

pub(crate) enum Change<'a> {
    Start,
    Complete(&'a Value),
    Unknown(&'a str),
}

pub(crate) fn write(
    db: &Connection,
    thread: &str,
    identity: &Value,
    change: Change<'_>,
    now: &str,
) -> Result<i64> {
    let i = Identity::parse(identity)?;
    if i.thread != thread
        || !db
            .prepare_cached("SELECT 1 FROM turns WHERE thread=?1 AND id=?2 AND status='running'")?
            .exists(params![thread, i.turn])?
    {
        return Err("operation requires the active turn".into());
    }
    let (status, result, reason) = match change {
        Change::Start => {
            db.execute(
                "INSERT INTO operation_journal(thread,turn,call,tool,args_hash,status,started_at)
                VALUES(?1,?2,?3,?4,?5,'started',?6)",
                params![thread, i.turn, i.call, i.tool, i.hash, now],
            )?;
            return Ok(1);
        }
        Change::Complete(v) => {
            if v.get("output").is_none()
                || v.get("isError").is_some_and(|e| !e.is_boolean())
                || v.get("meta").is_some_and(|m| !m.is_object())
                || v.as_object().is_none_or(|m| {
                    m.keys()
                        .any(|k| !matches!(k.as_str(), "output" | "meta" | "isError"))
                })
            {
                return Err("invalid operation result".into());
            }
            let body = serde_json::to_string(v)?;
            if body.len() > 4 * MIB {
                return Err("use a verified artifact for a large tool result".into());
            }
            blobs::reference(db, thread, v)?;
            ("completed", Some(body), None)
        }
        Change::Unknown(reason) => {
            if reason.trim().is_empty()
                || reason.len() > 512
                || reason.chars().any(char::is_control)
            {
                return Err("invalid operation reason".into());
            }
            ("unknown", None, Some(reason))
        }
    };
    if db.execute(
        "UPDATE operation_journal SET status=?6,resolved_at=?7,result=?8,reason=?9
      WHERE thread=?1 AND turn=?2 AND call=?3 AND tool=?4 AND args_hash=?5 AND status='started'",
        params![thread, i.turn, i.call, i.tool, i.hash, status, now, result, reason],
    )? != 1
    {
        return Err("operation absent, changed or already resolved".into());
    }
    Ok(1)
}

pub(crate) fn finish(
    db: &Connection,
    thread: &str,
    turn: &str,
    status: &str,
    now: &str,
) -> Result<()> {
    if status == "completed" {
        if db
            .prepare_cached(
                "SELECT 1 FROM operation_journal WHERE thread=?1 AND turn=?2 AND status='started'",
            )?
            .exists(params![thread, turn])?
        {
            return Err("tool operation still running".into());
        }
    } else {
        db.execute("UPDATE operation_journal SET status='unknown',resolved_at=?3,reason='turn_ended_before_confirmation'
            WHERE thread=?1 AND turn=?2 AND status='started'",params![thread,turn,now])?;
    }
    Ok(())
}
