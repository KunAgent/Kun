//! Match file-session-live-items.ts: offsets are JS UTF-16 code units, not
//! bytes. Only a still-live checkpoint can consume deltas. A terminal canonical
//! record wins over a stale overlay at import time.
use crate::{import::field, Result, MIB};
use rusqlite::{params, Connection};
use serde_json::Value;

fn merge(text: &mut Vec<u16>, fragment: &str, offset: Option<u64>) -> Result<()> {
    if fragment.is_empty() {
        return Ok(());
    }
    let fragment: Vec<u16> = fragment.encode_utf16().collect();
    if let Some(pos) = offset.filter(|&i| i < text.len() as u64) {
        let suffix = &text[pos as usize..];
        let overlap = suffix.len().min(fragment.len());
        if suffix[..overlap] == fragment[..overlap] {
            text.extend_from_slice(&fragment[overlap..]);
        }
    } else if fragment.starts_with(text)
        && text.len() >= 4
        && String::from_utf16(text)?
            .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
            .encode_utf16()
            .count()
            >= 4
    {
        *text = fragment;
    } else {
        text.extend(fragment);
    }
    if text.len() > 16 * MIB {
        return Err("recovered item too large".into());
    }
    Ok(())
}

pub(crate) fn recover(db: &mut Connection) -> Result<()> {
    let tx = db.transaction()?;
    // Materialize only one checkpoint and one delta at a time. Never mutate
    // a table while stepping a cursor over that same table.
    let mut after = 0i64;
    loop {
        use rusqlite::OptionalExtension;
        let next=tx.prepare_cached("SELECT rowid,thread,id,represented_seq,body FROM live_checkpoints WHERE rowid>?1 ORDER BY rowid LIMIT 1")?
            .query_row([after], |r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,i64>(3)?,r.get::<_,String>(4)?))).optional()?;
        let Some((rowid, thread, id, seq, body)) = next else {
            break;
        };
        after = rowid;
        let mut item: Value = serde_json::from_str(&body)?;
        if !matches!(
            item["kind"].as_str(),
            Some("assistant_text" | "assistant_reasoning")
        ) {
            continue;
        }
        let mut text: Vec<u16> = item["text"]
            .as_str()
            .ok_or("invalid checkpoint text")?
            .encode_utf16()
            .collect();
        let mut last = seq;
        let mut deltas = tx.prepare_cached(
            "SELECT seq,body FROM events WHERE thread=?1 AND seq>?2
            AND kind IN ('assistant_text_delta','assistant_reasoning_delta')
            AND json_extract(body,'$.item.id')=?3 ORDER BY seq",
        )?;
        let mut rows = deltas.query(params![thread, seq, id])?;
        while let Some(row) = rows.next()? {
            let event: Value = serde_json::from_str(row.get_ref(1)?.as_str()?)?;
            let delta = &event["item"];
            if item["turnId"] != delta["turnId"] || item["kind"] != delta["kind"] {
                return Err("delta changed item identity".into());
            }
            merge(
                &mut text,
                delta["text"].as_str().ok_or("invalid delta text")?,
                event["deltaOffset"].as_u64(),
            )?;
            if matches!(field(&item, "status")?, "pending" | "running") {
                item["status"] = delta["status"].clone();
            }
            if !delta["finishedAt"].is_null() {
                item["finishedAt"] = delta["finishedAt"].clone();
            }
            last = row.get(0)?;
        }
        if last > seq {
            item["text"] = Value::String(String::from_utf16(&text)?);
            let body = serde_json::to_string(&item)?;
            if body.len() > 16 * MIB {
                return Err("recovered item exceeds byte limit".into());
            }
            tx.execute(
                "UPDATE live_checkpoints SET body=?2,represented_seq=?3 WHERE rowid=?1",
                params![rowid, body, last],
            )?;
        }
    }
    tx.commit()?;
    Ok(())
}
