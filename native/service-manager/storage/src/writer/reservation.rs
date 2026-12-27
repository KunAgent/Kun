//! A resource commit has its own lifetime. An expired resource may finish an
//! existing commit, but it may not start another one or revive its lease.
use super::{key, Action, Domain, Fence, Receipt, Result, Ticket, Writer};
use rusqlite::{params, Connection, Row};

pub(super) const TTL_MS: i64 = 10_000;

#[derive(Clone, Copy)]
pub(super) enum Operation {
    Begin,
    Check,
    Renew,
    End,
}

impl Writer {
    fn reservation(&self, fence: &Fence, op: Operation, id: &str) -> Result<Ticket> {
        key(id)?;
        if fence.domain != Domain::Resource || id.encode_utf16().count() > 256 {
            return Err("invalid resource fence or commit ID".into());
        }
        self.submit(fence, Action::Reserve(op, id.into()))
    }

    /// Callers allocate a unique ID per attempt. Begin, check and renew return
    /// a Unix millisecond deadline. End returns the released fence's token.
    pub fn begin_resource_commit(&self, fence: &Fence, id: &str) -> Result<Ticket> {
        self.reservation(fence, Operation::Begin, id)
    }
    /// A check is an observation at the writer, not a transferable write permit.
    pub fn check_resource_commit(&self, fence: &Fence, id: &str) -> Result<Ticket> {
        self.reservation(fence, Operation::Check, id)
    }
    pub fn renew_resource_commit(&self, fence: &Fence, id: &str) -> Result<Ticket> {
        self.reservation(fence, Operation::Renew, id)
    }
    pub fn end_resource_commit(&self, fence: &Fence, id: &str) -> Result<Ticket> {
        self.reservation(fence, Operation::End, id)
    }
}

pub(super) struct Reservation {
    id: Option<String>,
    pub(super) deadline: i64,
}
impl Reservation {
    pub(super) fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        let id = row.get::<_, Option<String>>(1)?;
        let deadline = row.get::<_, Option<i64>>(2)?;
        match (&id, deadline) {
            (None, None) => Ok(Self { id, deadline: 0 }),
            (Some(_), Some(deadline)) if deadline > 0 => Ok(Self { id, deadline }),
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    }

    // The caller checked the full fence under BEGIN IMMEDIATE. The same
    // savepoint also covers the deadline check and the conditional write.
    pub(super) fn apply(
        self,
        db: &Connection,
        f: &Fence,
        op: Operation,
        id: &str,
        now: i64,
        lease_deadline: i64,
    ) -> Result<Receipt> {
        let same = self.id.as_deref() == Some(id);
        let active = self.deadline > now;
        let next = now + TTL_MS;
        match op {
            Operation::Begin if lease_deadline <= now => return Err("lease expired".into()),
            Operation::Begin if same && active => return Ok(Receipt::new(self.deadline)),
            Operation::Begin if same || active => return Err("expired or busy reservation".into()),
            Operation::Begin => (),
            _ if !same || !active => return Err("stale commit".into()),
            Operation::Check => return Ok(Receipt::new(self.deadline)),
            Operation::Renew | Operation::End => (),
        }
        let end = matches!(op, Operation::End);
        let changed = db
            .prepare_cached(
                "UPDATE leases SET commit_id=?4, commit_expires_ms=?5
             WHERE domain='resource' AND name=?1 AND owner=?2 AND token=?3",
            )?
            .execute(params![
                f.name,
                f.owner,
                f.token,
                (!end).then_some(id),
                (!end).then_some(next)
            ])?;
        if changed != 1 {
            return Err("resource fence lost".into());
        }
        Ok(Receipt::new(if end { f.token } else { next }))
    }
}
