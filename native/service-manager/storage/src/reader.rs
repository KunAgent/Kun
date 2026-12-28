//! Internal storage views, never the public (sanitized) SDK projection.
use crate::{Candidate, Page, Result, MIB};
use rusqlite::{params, OptionalExtension};
use serde_json::Value;

pub(crate) fn highest_seq(db: &rusqlite::Connection, thread: &str) -> Result<i64> {
    Ok(db
        .prepare_cached(
            "SELECT max(coalesce((SELECT max(seq) FROM events WHERE thread=?1),0),
        coalesce((SELECT seq FROM event_cursors WHERE thread=?1),0))",
        )?
        .query_row([thread], |r| r.get(0))?)
}

impl Candidate {
    /// Internal compatibility records. The caller supplies the thread scope;
    /// never resolve a blob from an untrusted id or a path in metadata alone.
    pub fn blob_metadata(&self, thread: &str, id: &str) -> Result<Option<Value>> {
        let body: Option<String> = self
            .0
            .query_row(
                "SELECT metadata FROM blobs JOIN blob_references USING(id)
            WHERE thread=?1 AND id=?2",
                params![thread, id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(body) = body else { return Ok(None) };
        let mut value: Value = serde_json::from_str(&body)?;
        if id.starts_with("att_") {
            // Match FileAttachmentStore.publicMetadata. Keep internal lease
            // state in SQLite for recovery, not in the compatibility view.
            let meta = value.as_object_mut().ok_or("invalid attachment metadata")?;
            meta.remove("leaseManaged");
            meta.remove("pendingLeases");
        }
        Ok(Some(value))
    }
    pub fn snapshot_manifest(&self, thread: &str, id: &str) -> Result<Option<Value>> {
        let doc: Option<String> = self
            .0
            .query_row(
                "SELECT manifest FROM snapshots WHERE thread=?1 AND id=?2",
                params![thread, id],
                |r| r.get(0),
            )
            .optional()?;
        Ok(doc.map(|text| serde_json::from_str(&text)).transpose()?)
    }
    pub fn highest_seq(&self, thread: &str) -> Result<i64> {
        highest_seq(&self.0, thread)
    }
    pub fn session(&self, thread: &str) -> Result<Option<Value>> {
        let body: Option<String> = self
            .0
            .query_row(
                "SELECT body FROM sessions WHERE thread=?1",
                [thread],
                |row| row.get(0),
            )
            .optional()?;
        Ok(body.map(|s| serde_json::from_str(&s)).transpose()?)
    }
    pub fn generation(&self, thread: &str) -> Result<Option<String>> {
        Ok(self
            .0
            .query_row(
                "SELECT generation FROM history_versions WHERE thread=?1",
                [thread],
                |row| row.get(0),
            )
            .optional()?)
    }
    pub fn items(
        &self,
        thread: &str,
        after: Option<i64>,
        limit: usize,
        bytes: usize,
    ) -> Result<Page> {
        self.page(
            "SELECT i.ordinal,coalesce(l.body,i.body) FROM items i
             LEFT JOIN live_checkpoints l ON i.thread=l.thread AND i.id=l.id
             WHERE i.thread=?1 AND i.ordinal>?2 ORDER BY i.ordinal LIMIT ?3",
            thread,
            after,
            limit,
            bytes,
        )
    }
    pub fn events(
        &self,
        thread: &str,
        after: Option<i64>,
        limit: usize,
        bytes: usize,
    ) -> Result<Page> {
        self.page(
            "SELECT seq,body FROM events WHERE thread=?1 AND seq>?2 ORDER BY seq LIMIT ?3",
            thread,
            after,
            limit,
            bytes,
        )
    }
    pub fn usage(
        &self,
        thread: &str,
        after: Option<i64>,
        limit: usize,
        bytes: usize,
    ) -> Result<Page> {
        self.page("SELECT seq,body FROM events WHERE thread=?1 AND seq>?2 AND kind='usage' ORDER BY seq LIMIT ?3",thread,after,limit,bytes)
    }
    pub fn turns(
        &self,
        thread: &str,
        after: Option<i64>,
        limit: usize,
        bytes: usize,
    ) -> Result<Page> {
        self.page("SELECT ordinal,body FROM turns WHERE thread=?1 AND ordinal>?2 ORDER BY ordinal LIMIT ?3",thread,after,limit,bytes)
    }
    pub fn thread_headers(
        &self,
        before: Option<(&str, &str)>,
        limit: usize,
        bytes: usize,
    ) -> Result<Vec<Value>> {
        if !(1..=500).contains(&limit) || !(2..=32 * MIB).contains(&bytes) {
            return Err("invalid listing budget".into());
        }
        let mut stmt=self.0.prepare_cached("SELECT metadata FROM threads WHERE (?1 IS NULL OR (activity,id)<(?1,?2)) ORDER BY activity DESC,id DESC LIMIT ?3")?;
        let mut rows = stmt.query(params![
            before.map(|v| v.0),
            before.map(|v| v.1),
            limit as i64
        ])?;
        let mut records = Vec::new();
        let mut used = 2;
        while let Some(row) = rows.next()? {
            let body = row.get_ref(0)?.as_str()?;
            used += body.len() + usize::from(!records.is_empty());
            if used > bytes {
                if records.is_empty() {
                    return Err("one header exceeds byte budget".into());
                }
                break;
            }
            let mut header: Value = serde_json::from_str(body)?;
            header
                .as_object_mut()
                .ok_or("invalid thread header")?
                .remove("turns");
            records.push(header);
        }
        Ok(records)
    }
    fn page(
        &self,
        sql: &'static str,
        thread: &str,
        after: Option<i64>,
        limit: usize,
        bytes: usize,
    ) -> Result<Page> {
        if !(1..=500).contains(&limit)
            || !(2..=32 * MIB).contains(&bytes)
            || after.is_some_and(|n| n < 0)
        {
            return Err("invalid page budget or cursor".into());
        }
        let mut stmt = self.0.prepare_cached(sql)?;
        let mut rows = stmt.query(params![thread, after.unwrap_or(-1), limit as i64 + 1])?;
        let mut items = Vec::with_capacity(limit);
        let mut last = None;
        let mut used = 2;
        while let Some(row) = rows.next()? {
            let body = row.get_ref(1)?.as_str()?;
            used += body.len() + usize::from(!items.is_empty());
            if used > bytes || items.len() == limit {
                if items.is_empty() {
                    return Err("one item exceeds page byte budget".into());
                }
                return Ok(Page { items, next: last });
            }
            items.push(serde_json::from_str(body)?);
            last = Some(row.get(0)?);
        }
        Ok(Page { items, next: None })
    }
}

/// Mirror HybridThreadDocumentRepository.readThread, not loadItems: use only
/// canonical items here; the separate session view overlays live checkpoints.
pub(crate) fn hydrate(
    db: &rusqlite::Connection,
    thread: &str,
    turns: &mut [Value],
    mut used: usize,
) -> Result<()> {
    let mut stmt =
        db.prepare_cached("SELECT body FROM items WHERE thread=?1 AND turn=?2 ORDER BY ordinal")?;
    for turn in turns {
        let mut items = Vec::new();
        let mut rows = stmt.query(params![thread, crate::import::field(turn, "id")?])?;
        while let Some(row) = rows.next()? {
            let body = row.get_ref(0)?.as_str()?;
            let value: Value = serde_json::from_str(body)?;
            if !crate::import::public_kind(crate::import::field(&value, "kind")?)? {
                continue;
            }
            used += body.len();
            if used > 64 * MIB {
                return Err("hybrid record exceeds read budget".into());
            }
            items.push(value);
        }
        turn["items"] = Value::Array(items);
    }
    Ok(())
}
