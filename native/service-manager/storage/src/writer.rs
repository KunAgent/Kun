//! One owner, one SQLite connection, and a bounded inbox. Only the owner thread
//! executes writes. Dropping a ticket does not cancel an accepted transaction.
use super::{identity::Ownership, transaction, Mutation, Result, MAX_SAFE, MIB};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::{
    path::Path,
    sync::Arc,
    thread,
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::{mpsc, oneshot, OwnedSemaphorePermit, Semaphore};

mod host;
pub use host::PowerPhase;
mod reservation;
mod runtime;
use reservation::{Operation, Reservation};
pub use runtime::{Flavor, Runtime};

const QUEUE_SIZE: usize = 512;
const QUEUE_BYTES: usize = 32 * MIB;
const BATCH: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Domain {
    Thread,
    Resource,
}
impl Domain {
    fn name(self) -> &'static str {
        match self {
            Self::Thread => "thread",
            Self::Resource => "resource",
        }
    }
    fn ttl(self) -> i64 {
        match self {
            Self::Thread => 30_000,
            Self::Resource => 10_000,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Fence {
    domain: Domain,
    name: String,
    owner: String,
    token: i64,
    store: String,
}

impl Fence {
    pub fn token(&self) -> i64 {
        self.token
    }
}

#[derive(Debug)]
pub struct Receipt {
    pub value: i64,
    pub replayed: bool,
}
impl Receipt {
    fn new(value: i64) -> Self {
        Self {
            value,
            replayed: false,
        }
    }
}

enum Action {
    Grant(Option<(Flavor, i64)>),
    Renew,
    Release,
    Reconcile,
    Reserve(Operation, String),
    Write {
        request: String,
        bytes: Vec<u8>,
        urgent: bool,
    },
}

pub struct Ticket(oneshot::Receiver<Result<Receipt>>);
impl Ticket {
    /// Blocking adapters only. Async callers use resolve(). A closed channel
    /// means outcome unknown: query the durable receipt, never assume failure.
    pub fn wait(self) -> Result<Receipt> {
        self.0
            .blocking_recv()
            .map_err(|_| "writer stopped: verify outcome")?
    }
    pub async fn resolve(self) -> Result<Receipt> {
        self.0.await.map_err(|_| "writer stopped: verify outcome")?
    }
}

enum Command {
    Lease(Fence, Action),
    Runtime(runtime::Control),
    Sample,
    Power(host::Report),
}

struct Job {
    command: Command,
    reply: oneshot::Sender<Result<Receipt>>,
    _budget: OwnedSemaphorePermit,
}

pub struct Writer {
    store: String,
    sender: mpsc::Sender<Job>,
    budget: Arc<Semaphore>,
    worker: thread::JoinHandle<Result<()>>,
}

fn key(s: &str) -> Result<()> {
    if s.trim().is_empty() || s.contains('\0') || s.len() > 1024 {
        return Err("invalid identifier".into());
    }
    Ok(())
}

impl Writer {
    pub fn open(dir: &Path, store: &str) -> Result<Self> {
        let (owner, db) = Ownership::open(dir, store)?;
        let (sender, receiver) = mpsc::channel(QUEUE_SIZE);
        let worker = thread::Builder::new()
            .name("kun-sqlite-writer".into())
            .spawn(move || run(db, receiver, &owner))?;
        Ok(Self {
            store: store.into(),
            sender,
            budget: Arc::new(Semaphore::new(QUEUE_BYTES)),
            worker,
        })
    }

    pub fn close(self) -> Result<()> {
        drop(self.sender);
        self.worker
            .join()
            .map_err(|_| "SQLite writer thread failed")?
    }

    fn submit(&self, fence: &Fence, action: Action) -> Result<Ticket> {
        if self.store != fence.store {
            return Err("wrong store".into());
        }
        key(&fence.owner)?;
        key(&fence.name)?;
        let mut size = fence.name.len() + fence.owner.len() + 256;
        match &action {
            Action::Write { bytes, request, .. } => size += bytes.len() + request.len(),
            Action::Reserve(_, id) => size += id.len(),
            _ => (),
        }
        self.enqueue(Command::Lease(fence.clone(), action), size)
    }

    fn enqueue(&self, command: Command, size: usize) -> Result<Ticket> {
        let slot = self
            .sender
            .try_reserve()
            .map_err(|_| "writer unavailable or full")?;
        let permit = Arc::clone(&self.budget)
            .try_acquire_many_owned(size.try_into()?)
            .map_err(|_| "writer byte budget exceeded")?;
        let (reply, rx) = oneshot::channel();
        slot.send(Job {
            command,
            reply,
            _budget: permit,
        });
        Ok(Ticket(rx))
    }

    fn grant(
        &self,
        name: &str,
        owner: &str,
        binding: Option<(Flavor, i64)>,
    ) -> Result<(Fence, Ticket)> {
        let fence = Fence {
            domain: if binding.is_some() {
                Domain::Thread
            } else {
                Domain::Resource
            },
            name: name.into(),
            owner: owner.into(),
            token: 0,
            store: self.store.clone(),
        };
        let ticket = self.submit(&fence, Action::Grant(binding))?;
        Ok((fence, ticket))
    }
    fn thread_grant(&self, name: &str, slot: &Runtime) -> Result<(Fence, Ticket)> {
        if slot.store != self.store {
            return Err("foreign runtime".into());
        }
        self.grant(name, &slot.instance, Some((slot.flavor, slot.generation)))
    }
    pub fn acquire_thread(&self, name: &str, slot: &Runtime) -> Result<Fence> {
        let (mut fence, ticket) = self.thread_grant(name, slot)?;
        fence.token = ticket.wait()?.value;
        Ok(fence)
    }
    pub async fn acquire_thread_async(&self, name: &str, slot: &Runtime) -> Result<Fence> {
        let (mut fence, ticket) = self.thread_grant(name, slot)?;
        fence.token = ticket.resolve().await?.value;
        Ok(fence)
    }
    pub fn acquire_resource(&self, name: &str, owner: &str) -> Result<Fence> {
        let (mut fence, ticket) = self.grant(name, owner, None)?;
        fence.token = ticket.wait()?.value;
        Ok(fence)
    }
    pub fn renew(&self, fence: &Fence) -> Result<Ticket> {
        self.submit(fence, Action::Renew)
    }
    pub fn release(&self, fence: &Fence) -> Result<Ticket> {
        self.submit(fence, Action::Release)
    }
    /// Explicit recovery only. An expired lease is never silently taken over.
    pub fn reconcile(&self, domain: Domain, name: &str, owner: &str, token: i64) -> Result<Ticket> {
        self.submit(
            &Fence {
                domain,
                name: name.into(),
                owner: owner.into(),
                token,
                store: self.store.clone(),
            },
            Action::Reconcile,
        )
    }
    pub fn apply(&self, fence: &Fence, request: &str, mutation: &Mutation) -> Result<Ticket> {
        key(request)?;
        if fence.domain != Domain::Thread {
            return Err("thread fence required".into());
        }
        let bytes = serde_json::to_vec(mutation)?;
        if bytes.len() > 20 * MIB {
            return Err("mutation too large".into());
        }
        self.submit(
            fence,
            Action::Write {
                request: request.into(),
                bytes,
                urgent: mutation.urgent(),
            },
        )
    }
}

fn run(mut db: Connection, mut receiver: mpsc::Receiver<Job>, owner: &Ownership) -> Result<()> {
    let mut jobs = Vec::with_capacity(BATCH);
    while receiver.blocking_recv_many(&mut jobs, BATCH) > 0 {
        // Prioritize entire lanes, not individual requests: a renew must not
        // overtake an earlier release for the same lease. Never defer a lane
        // into the next batch (bounded starvation even under constant load).
        // A runtime change can fence *every* thread of that flavor. Do not
        // move an earlier write past it or a later write ahead of it.
        for lanes in jobs.split_mut(|j| !matches!(j.command, Command::Lease(..))) {
            let urgent: std::collections::HashSet<_> = lanes
                .iter()
                .filter_map(|j| match &j.command {
                    Command::Lease(_, Action::Write { urgent: false, .. })
                    | Command::Runtime(_)
                    | Command::Power(_)
                    | Command::Sample => None,
                    Command::Lease(fence, _) => Some(fence.name.clone()),
                })
                .collect();
            lanes.sort_by_key(
                |j| matches!(&j.command, Command::Lease(f, _) if !urgent.contains(&f.name)),
            );
        }
        owner.check()?;
        let receipts = commit(&mut db, &jobs, || owner.check())?;
        for (job, receipt) in jobs.drain(..).zip(receipts) {
            let _ = job.reply.send(receipt);
        }
    }
    db.close().map_err(|(_, err)| err)?;
    Ok(())
}

fn commit(
    db: &mut Connection,
    jobs: &[Job],
    before_commit: impl FnOnce() -> Result<()>,
) -> Result<Vec<Result<Receipt>>> {
    let mut tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut receipts = Vec::with_capacity(jobs.len());
    let initial = host::Clock::load(&tx)?;
    let mut clock = initial.clone();
    for job in jobs {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)?
            .as_millis()
            .try_into()?;
        if clock.backwards(now) {
            receipts.push(Err("host clock moved backwards".into()));
            continue;
        }
        if let Command::Power(report) = &job.command {
            receipts.push(Ok(clock.report(&tx, now, report)?));
            continue;
        }
        let time = clock.before(&tx, now, matches!(job.command, Command::Sample))?;
        let mut sp = tx.savepoint()?;
        let result = match &job.command {
            Command::Power(_) => unreachable!(),
            Command::Sample => Ok(Receipt::new(time.ms)),
            Command::Runtime(control) => control.execute(&sp, time),
            Command::Lease(fence, action) => execute(&sp, fence, action, time),
        };
        if let Err(error) = &result {
            // SQLite can roll back the *outer* transaction on IOERR/FULL. Never
            // acknowledge any sibling unless the outer commit really succeeds.
            if let Some(sql) = error.downcast_ref::<rusqlite::Error>() {
                if sql.sqlite_error_code() != Some(rusqlite::ErrorCode::ConstraintViolation) {
                    return Err(format!("storage failure: {sql}").into());
                }
            }
            sp.rollback()?;
        }
        sp.commit()?;
        receipts.push(result);
    }
    if clock != initial {
        clock.save(&tx)?;
    }
    before_commit()?;
    tx.commit()?;
    Ok(receipts)
}

fn execute(db: &Connection, f: &Fence, action: &Action, time: host::Time) -> Result<Receipt> {
    let now = time.ms;
    let domain = f.domain.name();
    let expires = now + f.domain.ttl();
    if let Action::Grant(binding) = action {
        let (flavor, generation) = match (f.domain, binding) {
            (Domain::Thread, Some((flavor, generation)))
                if runtime::live(db, flavor.name(), &f.owner, *generation, time)? =>
            {
                (Some(flavor.name()), Some(*generation))
            }
            (Domain::Resource, None) => (None, None),
            _ => return Err("missing or expired runtime registration".into()),
        };
        // External history is archived for recovery, not served by this writer.
        // Fail before allocating a fence, not after the caller thinks it owns a turn.
        if f.domain == Domain::Thread
            && !db
                .prepare_cached(
                    "SELECT 1 FROM threads WHERE id=?1
                     AND json_extract(metadata,'$.status') IN ('idle','running')
                     AND json_type(metadata,'$.historyRefId') IS NULL",
                )?
                .exists([&f.name])?
        {
            return Err("unknown, inactive or read-only thread".into());
        }
        if db
            .prepare_cached("SELECT 1 FROM leases WHERE domain=?1 AND name=?2")?
            .exists(params![domain, f.name])?
        {
            return Err("lease held or requires reconciliation".into());
        }
        let high:i64=db.query_row("SELECT coalesce(max(token),0) FROM fence_high_water WHERE domain=?1 AND name IN ('',?2)",params![domain,f.name],|r|r.get(0))?;
        if high >= MAX_SAFE {
            return Err("fence exhausted".into());
        }
        let token = high + 1;
        db.execute("INSERT INTO fence_high_water VALUES(?1,?2,?3) ON CONFLICT(domain,name) DO UPDATE SET token=excluded.token",params![domain,f.name,token])?;
        db.execute(
            "INSERT INTO leases(domain,name,owner,token,expires_ms,owner_flavor,owner_generation)
             VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![domain, f.name, f.owner, token, expires, flavor, generation],
        )?;
        return Ok(Receipt::new(token));
    }
    let identity = params![domain, f.name, f.owner, f.token];
    // A matching token in a damaged lease row alone is not ownership proof.
    let (until, reservation, binding) = db
        .prepare_cached(
            "SELECT l.expires_ms,l.commit_id,l.commit_expires_ms,l.owner_flavor,l.owner_generation FROM leases l
             JOIN fence_high_water h USING(domain,name,token)
             WHERE l.domain=?1 AND l.name=?2 AND l.owner=?3 AND l.token=?4",
        )?
        .query_row(identity, |row| {
            let binding = if f.domain == Domain::Thread {
                Some((row.get::<_,String>(3)?,row.get::<_,i64>(4)?))
            } else { None };
            Ok((row.get::<_, i64>(0)?, Reservation::read(row)?,binding))
        })
        .optional()?
        .ok_or("stale fence")?;
    if until > time.ceiling + f.domain.ttl()
        || reservation.deadline > time.ceiling + reservation::TTL_MS
    {
        return Err("clock-unsafe lease or reservation".into());
    }
    if let Action::Reserve(op, id) = action {
        return reservation.apply(db, f, *op, id, now, until);
    }
    let recovery = matches!(action, Action::Reconcile);
    let owner_live = match binding {
        Some((flavor, generation)) => runtime::live(db, &flavor, &f.owner, generation, time)?,
        None => true,
    };
    if (recovery && time.suspended) || recovery != (until <= now || !owner_live) {
        return Err("unexpected lease lifetime".into());
    }
    match action {
        Action::Grant(_) | Action::Reserve(..) => Err("unexpected lease action".into()),
        Action::Renew => {
            db.prepare_cached("UPDATE leases SET expires_ms=?3 WHERE domain=?1 AND name=?2")?
                .execute(params![domain, f.name, expires])?;
            Ok(Receipt::new(expires))
        }
        Action::Release | Action::Reconcile => {
            if reservation.deadline > now {
                return Err("resource commit still protected".into());
            }
            if f.domain == Domain::Thread {
                transaction::release(db, &f.name, recovery)?;
            }
            db.execute(
                "DELETE FROM leases WHERE domain=?1 AND name=?2 AND owner=?3 AND token=?4",
                identity,
            )?;
            Ok(Receipt::new(f.token))
        }
        Action::Write { request, bytes, .. } => transaction::apply(db, &f.name, request, bytes),
    }
}

#[cfg(test)]
mod failure_tests {
    use super::*;

    fn grant(key: String) -> Job {
        let (reply, _) = oneshot::channel();
        Job {
            command: Command::Lease(
                Fence {
                    domain: Domain::Resource,
                    owner: "test".into(),
                    name: key,
                    token: 0,
                    store: "test".into(),
                },
                Action::Grant(None),
            ),
            reply,
            _budget: Arc::new(Semaphore::new(1)).try_acquire_owned().unwrap(),
        }
    }

    #[test]
    fn full_and_outer_rollback_never_acknowledge_sibling_writes() -> Result<()> {
        for full in [true, false] {
            let tmp = tempfile::tempdir()?;
            let path = tmp.path().join("db");
            crate::private_file(&path)?;
            let mut db = crate::open_file(&path, true)?;
            db.execute_batch("PRAGMA journal_mode=WAL")?;
            db.execute_batch(crate::SQL)?;
            let ack = commit(&mut db, &[grant("previous".into())], || Ok(()))?;
            assert!(ack[0].is_ok());
            if full {
                // A real SQLITE_FULL without filling the host filesystem.
                let pages: i64 = db.query_row("PRAGMA page_count", [], |r| r.get(0))?;
                db.pragma_update(None, "max_page_count", pages)?;
            } else {
                // Private test connection only. The public opener rejects DDL drift.
                db.execute_batch("CREATE TRIGGER fail BEFORE INSERT ON leases WHEN length(NEW.name)>100 BEGIN SELECT RAISE(ROLLBACK,'injected'); END;")?;
            }
            let mut jobs = vec![grant("sibling".into())];
            for i in 1..BATCH {
                jobs.push(grant(format!("{i}-{}", "v".repeat(1000))));
            }
            let failure = commit(&mut db, &jobs, || Ok(())).unwrap_err();
            if full {
                assert!(
                    failure.to_string().contains("database or disk is full"),
                    "{failure}"
                );
            }
            drop(db);
            let db = crate::open_file(&path, false)?;
            crate::integrity(&db)?;
            for table in ["leases", "fence_high_water"] {
                let names: String = db.query_row(
                    &format!("SELECT group_concat(name) FROM {table}"),
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(names, "previous");
            }
        }
        Ok(())
    }
}
