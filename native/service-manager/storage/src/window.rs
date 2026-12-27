//! Bounded input for the TS timeline projection. This is not an SDK endpoint:
//! TurnItem parsing, preview/truncation and UI-specific pinning belong to TS.
use crate::{
    import::{field, public_kind},
    Candidate, Result, MIB,
};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

#[derive(Clone, Copy)]
pub struct Window<'a> {
    pub before: Option<&'a str>,
    pub turn: Option<&'a str>,
    pub call: Option<&'a str>,
    pub limit: usize,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Records {
    pub items: Vec<Value>,
    pub has_older: bool,
}

impl Candidate {
    /// Read a continuous newest-first window (returned in chronological order).
    /// Resolve the cursor inside its scope and in the same snapshot as the rows.
    /// Unknown, filtered or private IDs act as an absent cursor, just as in the
    /// FileSessionStore index. Oversized records fail, never silently disappear.
    pub fn window(&self, thread: &str, w: Window<'_>) -> Result<Records> {
        if !(1..=500).contains(&w.limit)
            || w.call.is_some() && w.turn.is_none()
            || [Some(thread), w.before, w.turn, w.call]
                .into_iter()
                .flatten()
                .any(|s| s.is_empty() || s.len() > 1024 || s.contains('\0'))
        {
            return Err("invalid window scope or budget".into());
        }
        let tx = self.0.unchecked_transaction()?;
        // The SDK only overlays live items on the newest page and also
        // returns a replay watermark. Do not serve partial semantics.
        if tx
            .prepare_cached("SELECT 1 FROM live_checkpoints WHERE thread=?1 LIMIT 1")?
            .exists([thread])?
        {
            return Err("window requires a quiescent history".into());
        }
        let cursor = if let Some(before) = w.before {
            tx.prepare_cached(
                "SELECT ordinal FROM items WHERE thread=?1 AND id=?2 AND visible
                AND (?3 IS NULL OR turn=?3) AND (?4 IS NULL OR tool_call_id=?4)",
            )?
            .query_row(params![thread, before, w.turn, w.call], |r| {
                r.get::<_, i64>(0)
            })
            .optional()?
        } else {
            None
        };
        // Separate query plans keep the hot cases keyset-seekable. Only static
        // clauses are used here. Every request value is bound as a parameter.
        let scope = match (w.turn, w.call) {
            (_, Some(_)) => " AND i.turn=?4 AND i.tool_call_id=?5",
            (Some(_), _) => " AND i.turn=?4",
            _ => "",
        };
        let sql = format!(
            "SELECT i.body FROM items i
            WHERE i.thread=?1 AND i.ordinal<?2 AND i.visible{scope}
            ORDER BY i.ordinal DESC LIMIT ?3"
        );
        let mut stmt = tx.prepare_cached(&sql)?;
        let n = stmt.parameter_count();
        let cursor = cursor.unwrap_or(i64::MAX);
        let count = w.limit as i64 + 1;
        let values = params![thread, cursor, count, w.turn, w.call];
        let mut rows = stmt.query(&values[..n])?;
        let mut items = Vec::with_capacity(w.limit);
        let mut left = 2 * MIB;
        let mut has_older = false;
        while let Some(row) = rows.next()? {
            let body = row.get_ref(0)?.as_str()?;
            if items.len() == w.limit || body.len() + 1 > left {
                if items.is_empty() {
                    return Err("record exceeds window budget".into());
                }
                has_older = true;
                break;
            }
            left -= body.len() + 1;
            let item: Value = serde_json::from_str(body)?;
            if !public_kind(field(&item, "kind")?)?
                || item["threadId"] != thread
                || w.turn.is_some_and(|t| item["turnId"] != t)
                || w.call.is_some_and(|c| item["callId"] != c)
            {
                return Err("window record out of scope".into());
            }
            items.push(item);
        }
        items.reverse();
        Ok(Records { items, has_older })
    }
}
