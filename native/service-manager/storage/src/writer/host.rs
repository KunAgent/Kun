//! Clock evidence belongs to the same transaction as the leases it protects.
//! Only a sample from the reconciliation loop or a suspend report arms gap
//! detection. An idle inbox (or an old, drained import) is not proof of sleep.
use super::{
    key, reservation, runtime, Command, Domain, Receipt, Result, Ticket, Writer, MAX_SAFE,
};
use rusqlite::{params, Connection, OptionalExtension};

const GAP: i64 = 5_000;
const GRACE: i64 = 20_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PowerPhase {
    Suspend,
    Resume,
}

pub(super) struct Report {
    source: String,
    sequence: i64,
    observed: i64,
    phase: PowerPhase,
}

impl Writer {
    /// Called by the owner's periodic reconciliation loop. One missing tick
    /// window buys at most one automatic recovery until sampling resumes.
    pub fn sample_host(&self) -> Result<Ticket> {
        self.enqueue(Command::Sample, 256)
    }

    /// Only for the trusted host. `value` is 1 for an accepted notification,
    /// 0 for a stale/repeated one. Time of receipt is sampled by the writer.
    pub fn report_host_power(
        &self,
        phase: PowerPhase,
        source: &str,
        sequence: i64,
        observed_ms: i64,
    ) -> Result<Ticket> {
        key(source)?;
        if source.encode_utf16().count() > 256
            || !(1..=MAX_SAFE).contains(&sequence)
            || !(0..=MAX_SAFE).contains(&observed_ms)
        {
            return Err("invalid host report".into());
        }
        self.enqueue(
            Command::Power(Report {
                phase,
                source: source.to_owned(),
                sequence,
                observed: observed_ms,
            }),
            256 + source.len(),
        )
    }
}

#[derive(Clone, Copy)]
pub(super) struct Time {
    pub ms: i64,
    // Only a committed wake can authorize a heartbeat beyond wall time.
    pub ceiling: i64,
    pub suspended: bool,
}

#[derive(Clone, PartialEq)]
pub(super) struct Clock {
    checked: i64,
    armed: bool,
    suspended: Option<i64>,
    reported: Option<i64>,
    source: Option<String>,
    grace_until: i64,
}

impl Clock {
    pub(super) fn load(db: &Connection) -> Result<Self> {
        Ok(db.prepare_cached("SELECT checked_ms,armed,suspended_ms,report_ms,source,grace_until_ms FROM host_clock WHERE singleton=1")?
            .query_row([], |r| Ok(Self { checked: r.get(0)?, armed: r.get(1)?, suspended: r.get(2)?, reported: r.get(3)?, source: r.get(4)?, grace_until: r.get(5)? }))?)
    }

    pub(super) fn save(&self, db: &Connection) -> Result<()> {
        if db.prepare_cached("UPDATE host_clock SET checked_ms=?1,armed=?2,suspended_ms=?3,report_ms=?4,source=?5,grace_until_ms=?6 WHERE singleton=1")?
            .execute(params![self.checked,self.armed,self.suspended,self.reported,self.source,self.grace_until])? != 1 {
            return Err("missing host clock".into());
        }
        Ok(())
    }

    pub(super) fn backwards(&self, now: i64) -> bool {
        now < self.checked
    }

    /// Run outside the request savepoint. The first request after a gap may
    /// quite correctly be a *rejected* takeover. Do not roll back the wake.
    pub(super) fn before(&mut self, db: &Connection, now: i64, sample: bool) -> Result<Time> {
        let start = self.suspended.or(self.armed.then_some(self.checked));
        if let Some(at) = start.filter(|t| now - t > GAP) {
            self.wake(db, at, now)?;
            self.reported = Some(now);
        }
        if sample {
            self.armed = true;
        }
        self.checked = now;
        let ms = self.suspended.unwrap_or(now);
        Ok(Time {
            ms,
            ceiling: ms.max(self.grace_until),
            suspended: self.suspended.is_some(),
        })
    }

    pub(super) fn report(&mut self, db: &Connection, now: i64, event: &Report) -> Result<Receipt> {
        let previous: i64 = db
            .prepare_cached("SELECT sequence FROM host_sources WHERE source=?1")?
            .query_row([&event.source], |r| r.get(0))
            .optional()?
            .unwrap_or(0);
        let same = self.source.as_ref() == Some(&event.source);
        if event.sequence <= previous
            || (previous != 0 && self.source.is_some() && !same)
            || event.observed > now
            || self
                .reported
                .is_some_and(|t| event.observed < t || (event.observed == t && !same))
        {
            return Ok(Receipt::new(0));
        }
        match event.phase {
            PowerPhase::Suspend => {
                // A delayed report may not move the expiration reference back
                // before a decision already made by this writer.
                self.suspended
                    .get_or_insert(event.observed.max(self.checked));
            }
            PowerPhase::Resume => {
                // Sampling may have recovered the gap before a restarted
                // notifier sends its first resume. Changing the source during
                // that grace window is not evidence of another sleep. A real
                // suspend or another gap still takes precedence.
                let duplicate = event.observed - self.checked <= GAP
                    && ((same && event.sequence == previous + 1)
                        || (!same && event.observed <= self.grace_until));
                let start = self
                    .suspended
                    .or((self.armed && !duplicate).then_some(self.checked));
                if let Some(at) = start {
                    self.wake(db, at, event.observed.max(at))?;
                }
            }
        }
        db.execute("INSERT INTO host_sources VALUES(?1,?2) ON CONFLICT(source) DO UPDATE SET sequence=excluded.sequence",
            params![event.source,event.sequence])?;
        self.source = Some(event.source.clone());
        self.reported = Some(event.observed);
        self.checked = now;
        Ok(Receipt::new(1))
    }

    fn wake(&mut self, db: &Connection, start: i64, end: i64) -> Result<()> {
        let delta = end - start + GRACE;
        let limit = start.max(self.grace_until);
        let ceiling = limit + delta;
        // Never turn a future/corrupt timestamp into a valid owner by moving
        // the clock forward. The three TTLs have distinct boundary semantics.
        if ceiling > MAX_SAFE - Domain::Thread.ttl()
            || db
                .prepare(
                    "SELECT 1 FROM runtime_slots WHERE heartbeat_ms>?1 UNION ALL
             SELECT 1 FROM leases WHERE expires_ms>?1+CASE domain WHEN 'thread' THEN ?2 ELSE ?3 END
               OR commit_expires_ms>?1+?4 LIMIT 1",
                )?
                .exists(params![
                    limit,
                    Domain::Thread.ttl(),
                    Domain::Resource.ttl(),
                    reservation::TTL_MS
                ])?
        {
            return Err("unsafe host clock transition".into());
        }
        db.execute("UPDATE runtime_slots SET heartbeat_ms=heartbeat_ms+?1 WHERE active=1 AND heartbeat_ms>=?2",
            params![delta,start-runtime::HEARTBEAT_TTL_MS])?;
        db.execute("UPDATE leases SET
            expires_ms=CASE WHEN expires_ms>?1 THEN expires_ms+?2 ELSE expires_ms END,
            commit_expires_ms=CASE WHEN commit_expires_ms>?1 THEN commit_expires_ms+?2 ELSE commit_expires_ms END
            WHERE expires_ms>?1 OR commit_expires_ms>?1", params![start,delta])?;
        self.grace_until = ceiling;
        self.suspended = None;
        self.armed = false;
        Ok(())
    }
}
