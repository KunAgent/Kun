//! Slot ownership for the offline candidate, not a discovery or authentication
//! protocol. Store only the identity needed for fencing, never a runtime token.
use super::{host::Time, key, Command, Receipt, Result, Ticket, Writer, MAX_SAFE};
use crate::Candidate;
use rusqlite::{params, Connection, OptionalExtension};

pub(super) const HEARTBEAT_TTL_MS: i64 = 20_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Flavor {
    Production,
    Development,
}
impl Flavor {
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Production => "production",
            Self::Development => "development",
        }
    }
}

/// Process incarnation, not just an instance name. Handles stay valid across
/// writer restarts, but not after explicit retirement and re-registration.
#[derive(Clone, Debug)]
pub struct Runtime {
    pub(super) flavor: Flavor,
    pub(super) instance: String,
    pub(super) generation: i64,
    pub(super) store: String,
}
impl Runtime {
    pub fn generation(&self) -> i64 {
        self.generation
    }
}

pub(super) enum Control {
    Register(Flavor, String),
    Heartbeat(Runtime),
    Unregister(Runtime),
    Expire(Flavor),
}

impl Writer {
    fn control(&self, op: Control) -> Result<Ticket> {
        let size = match &op {
            Control::Register(_, instance) => instance.len(),
            Control::Heartbeat(slot) | Control::Unregister(slot) => {
                if slot.store != self.store {
                    return Err("foreign runtime".into());
                }
                slot.instance.len()
            }
            Control::Expire(_) => 0,
        };
        self.enqueue(Command::Runtime(op), 256 + size)
    }

    fn registration(&self, flavor: Flavor, instance: &str) -> Result<Ticket> {
        key(instance)?;
        if instance.encode_utf16().count() > 256 {
            return Err("runtime ID too long".into());
        }
        self.control(Control::Register(flavor, instance.into()))
    }

    fn runtime(&self, flavor: Flavor, instance: &str, receipt: Receipt) -> Runtime {
        Runtime {
            flavor,
            instance: instance.into(),
            generation: receipt.value,
            store: self.store.clone(),
        }
    }

    pub fn register_runtime(&self, flavor: Flavor, instance: &str) -> Result<Runtime> {
        let receipt = self.registration(flavor, instance)?.wait()?;
        Ok(self.runtime(flavor, instance, receipt))
    }
    pub async fn register_runtime_async(&self, flavor: Flavor, instance: &str) -> Result<Runtime> {
        let receipt = self.registration(flavor, instance)?.resolve().await?;
        Ok(self.runtime(flavor, instance, receipt))
    }
    pub fn heartbeat(&self, slot: &Runtime) -> Result<Ticket> {
        self.control(Control::Heartbeat(slot.clone()))
    }
    pub fn unregister_runtime(&self, slot: &Runtime) -> Result<Ticket> {
        self.control(Control::Unregister(slot.clone()))
    }
    /// Recheck the deadline in the writer transaction, not at enqueue time.
    pub fn expire_runtime(&self, flavor: Flavor) -> Result<Ticket> {
        self.control(Control::Expire(flavor))
    }
}

impl Candidate {
    /// Evidence for recovery. Not a write handle. Reconcile checks the exact
    /// owner, fence and expiry under the writer lock before making any change.
    pub fn thread_owner(&self, thread: &str) -> Result<Option<(String, i64)>> {
        Ok(self
            .0
            .prepare_cached("SELECT owner,token FROM leases WHERE domain='thread' AND name=?1")?
            .query_row([thread], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?)
    }
}

struct Slot {
    generation: i64,
    instance: String,
    heartbeat: i64,
    active: bool,
}
impl Slot {
    fn load(db: &Connection, flavor: &str, ceiling: i64) -> Result<Option<Self>> {
        let slot = db
            .prepare_cached(
                "SELECT generation,instance,heartbeat_ms,active FROM runtime_slots WHERE flavor=?1",
            )?
            .query_row([flavor], |r| {
                Ok(Self {
                    generation: r.get(0)?,
                    instance: r.get(1)?,
                    heartbeat: r.get(2)?,
                    active: r.get(3)?,
                })
            })
            .optional()?;
        if slot.as_ref().is_some_and(|s| s.heartbeat > ceiling) {
            return Err("runtime clock moved backwards".into());
        }
        Ok(slot)
    }
    fn live(&self, now: i64) -> bool {
        self.active && now - self.heartbeat <= HEARTBEAT_TTL_MS
    }
}

/// Missing rows or an impossible generation mean damaged state, not expiry.
pub(super) fn live(
    db: &Connection,
    flavor: &str,
    instance: &str,
    generation: i64,
    time: Time,
) -> Result<bool> {
    let slot = Slot::load(db, flavor, time.ceiling)?.ok_or("missing runtime slot")?;
    if generation > slot.generation || (generation == slot.generation && instance != slot.instance)
    {
        return Err("invalid lease owner binding".into());
    }
    Ok(generation == slot.generation && slot.live(time.ms))
}

impl Control {
    pub(super) fn execute(&self, db: &Connection, time: Time) -> Result<Receipt> {
        let now = time.ms;
        let flavor = match self {
            Self::Register(flavor, _) | Self::Expire(flavor) => *flavor,
            Self::Heartbeat(r) | Self::Unregister(r) => r.flavor,
        }
        .name();
        let current = Slot::load(db, flavor, time.ceiling)?;
        if let Self::Register(_, instance) = self {
            if current.as_ref().is_some_and(|s| s.active) {
                return Err("runtime busy or awaiting expiry".into());
            }
            let generation = current.map_or(1, |s| s.generation + 1);
            if generation > MAX_SAFE {
                return Err("runtime generation exhausted".into());
            }
            db.execute("INSERT INTO runtime_slots(flavor,instance,generation,heartbeat_ms,active) VALUES(?1,?2,?3,?4,1)
                ON CONFLICT(flavor) DO UPDATE SET instance=excluded.instance,generation=excluded.generation,
                heartbeat_ms=excluded.heartbeat_ms,active=1",params![flavor,instance,generation,now])?;
            return Ok(Receipt::new(generation));
        }
        let slot = current.filter(|s| s.active).ok_or("no active runtime")?;
        let keep = match self {
            Self::Expire(_) if !time.suspended && !slot.live(now) => false,
            Self::Heartbeat(r) | Self::Unregister(r)
                if r.generation == slot.generation
                    && r.instance == slot.instance
                    && slot.live(now) =>
            {
                matches!(self, Self::Heartbeat(_))
            }
            _ => return Err("runtime lifetime or generation mismatch".into()),
        };
        // Never delete a slot or its leases on loss. A future incarnation has
        // a strictly larger generation; each orphan stays fenced until its
        // turn repair and lease deletion commit atomically.
        db.execute(
            "UPDATE runtime_slots SET active=?2,heartbeat_ms=?3 WHERE flavor=?1",
            params![flavor, keep, now],
        )?;
        Ok(Receipt::new(slot.generation))
    }
}
