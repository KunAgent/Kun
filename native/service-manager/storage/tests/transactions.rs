use kun_manager_storage::{
    rehearse, Candidate, Domain, Fence, Flavor, Mutation, PowerPhase, Receipt, Result, Writer,
};
use serde_json::{json, Value};
use std::fs;
use tempfile::{tempdir, TempDir};

const NOW: &str = "2025-02-01T00:00:00Z";
struct Store {
    dir: TempDir,
    id: String,
}
impl Store {
    fn new(version: u8) -> Self {
        let dir = tempdir().unwrap();
        let src = dir.path().join("src");
        let mut state = json!({"version":version,"slots":[],"leases":[],"resourceLeases":[]});
        if version >= 2 {
            state["resourceFenceHighWater"] = json!({"\u{0000}fence-floor":12});
        }
        if version >= 3 {
            state["threadLeaseFenceHighWater"] = json!({"\u{0000}fence-floor":42,"b":80});
        }
        if version >= 4 {
            state["pendingExpiredLeases"] = json!([]);
        }
        if version >= 5 {
            state["hostLiveness"] = json!({"suspendedAtMs":null,"lastReconcileAtMs":100,"lastReportObservedAtMs":100,"lastReportSourceId":"desktop","lastReportPhase":"resume","sequences":{"desktop":7}});
        }
        for t in ["a", "b"] {
            let folder = src.join("threads").join(t);
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("thread.json"),json!({"id":t,"workspace":"offline","title":"示例","model":"model","mode":"agent","createdAt":NOW,"updatedAt":NOW,"status":"idle","turns":[]}).to_string()).unwrap();
        }
        fs::write(src.join("manager-state.json"), state.to_string()).unwrap();
        let id = rehearse(&src, &dir.path().join("stage")).unwrap().id;
        Self { dir, id }
    }
    fn writer(&self) -> Writer {
        Writer::open(&self.dir.path().join("stage"), &self.id).unwrap()
    }
    fn read(&self) -> Candidate {
        Candidate::open(&self.dir.path().join("stage"), &self.id).unwrap()
    }
    fn inject(&self, sql: &str) {
        let db = rusqlite::Connection::open_with_flags(
            self.dir.path().join("stage/core.sqlite3"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE,
        )
        .unwrap();
        db.execute_batch(sql).unwrap();
    }
}
fn enqueue(id: &str, user: &str) -> Mutation {
    Mutation::Enqueue {
        turn: json!({"threadId":"a","id":id,"status":"queued","clientRequestId":id,"createdAt":NOW,"prompt":id}),
        item: json!({"threadId":"a","turnId":id,"id":user,"kind":"user_message","role":"user","status":"completed","text":id,"createdAt":NOW}),
    }
}
fn promote(id: &str, revision: i64) -> Mutation {
    Mutation::Promote {
        turn: id.into(),
        revision,
    }
}
fn answer(status: &str, text: &str) -> Value {
    json!({"threadId":"a","turnId":"first","id":"out","kind":"assistant_text","role":"assistant","status":status,"text":text,"createdAt":NOW})
}
fn send(w: &Writer, f: &Fence, request: &str, m: Mutation) -> Result<Receipt> {
    w.apply(f, request, &m)?.wait()
}

#[test]
fn orphan_repair_failure_rolls_back_the_turn_checkpoint_and_fence_together() -> Result<()> {
    let s = Store::new(5);
    let w = s.writer();
    let runtime = w.register_runtime(Flavor::Development, "worker")?;
    let f = w.acquire_thread("a", &runtime)?;
    send(&w, &f, "first", enqueue("first", "u"))?;
    send(&w, &f, "run", promote("first", 1))?;
    send(
        &w,
        &f,
        "save",
        Mutation::Checkpoint {
            item: answer("running", "保留"),
        },
    )?;
    w.unregister_runtime(&runtime)?.wait()?;
    w.close()?;
    // Force the last event append to fail, after finish() has already changed
    // the turn and removed its checkpoint. No production failpoint is needed.
    s.inject("INSERT OR REPLACE INTO event_cursors VALUES('a',9007199254740991)");
    let w = s.writer();
    let error = w
        .reconcile(Domain::Thread, "a", "worker", f.token())?
        .wait()
        .unwrap_err();
    assert!(error.to_string().contains("sequence exhausted"), "{error}");
    let next = w.register_runtime(Flavor::Production, "next")?;
    assert!(w.acquire_thread("a", &next).is_err());
    w.close()?;
    {
        let db = s.read();
        assert_eq!(db.thread_owner("a")?, Some(("worker".into(), f.token())));
        assert_eq!(db.thread("a")?.unwrap()["turns"][0]["status"], "running");
        let items = db.items("a", None, 10, 4096)?.items;
        assert_eq!(items[1]["text"], "保留");
        assert_eq!(items[1]["status"], "running");
        db.verify()?;
    }
    s.inject("DELETE FROM event_cursors WHERE thread='a'");
    let w = s.writer();
    w.reconcile(Domain::Thread, "a", "worker", f.token())?
        .wait()?;
    assert!(w
        .reconcile(Domain::Thread, "a", "worker", f.token())?
        .wait()
        .is_err());
    assert!(w.acquire_thread("a", &next)?.token() > f.token());
    w.close()?;
    let db = s.read();
    assert_eq!(db.items("a", None, 10, 4096)?.items[1]["status"], "failed");
    let events = db.events("a", None, 10, 16384)?.items;
    assert_eq!(
        events.iter().filter(|e| e["kind"] == "turn_failed").count(),
        1
    );
    db.verify()
}

#[test]
fn runtime_heartbeat_loss_stops_the_old_writer_before_lease_expiry() -> Result<()> {
    let s = Store::new(5);
    let w = s.writer();
    let owner = w.register_runtime(Flavor::Production, "worker")?;
    let lost = w.acquire_thread("a", &owner)?;
    send(&w, &lost, "first", enqueue("first", "u"))?;
    send(&w, &lost, "run", promote("first", 1))?;
    w.heartbeat(&owner)?.wait()?;
    assert!(w.expire_runtime(Flavor::Production)?.wait().is_err());
    w.close()?;
    s.inject("UPDATE runtime_slots SET heartbeat_ms=1");
    let w = s.writer();
    // Lease TTL has not elapsed. No sweep has run. Even replay requires a live owner.
    assert!(w.acquire_thread("b", &owner).is_err());
    assert!(w.heartbeat(&owner)?.wait().is_err());
    assert!(w.renew(&lost)?.wait().is_err());
    assert!(send(&w, &lost, "first", enqueue("first", "u")).is_err());
    assert!(send(&w, &lost, "extra", enqueue("extra", "u2")).is_err());
    assert!(w.register_runtime(Flavor::Production, "worker").is_err());
    w.expire_runtime(Flavor::Production)?.wait()?;
    let next = w.register_runtime(Flavor::Production, "worker")?;
    assert!(next.generation() > owner.generation());
    assert!(w.heartbeat(&owner)?.wait().is_err());
    assert!(w.unregister_runtime(&owner)?.wait().is_err());
    assert!(w.acquire_thread("a", &next).is_err());
    assert!(w.renew(&lost)?.wait().is_err());
    assert_eq!(
        s.read().thread_owner("a")?,
        Some(("worker".into(), lost.token()))
    );
    w.reconcile(Domain::Thread, "a", "worker", lost.token())?
        .wait()?;
    let new = w.acquire_thread("a", &next)?;
    assert!(new.token() > lost.token());
    assert!(w.release(&lost)?.wait().is_err());
    assert!(w
        .reconcile(Domain::Thread, "a", "worker", lost.token())?
        .wait()
        .is_err());
    let db = s.read();
    assert_eq!(db.receipt("a", "extra")?, None);
    assert_eq!(
        db.thread("a")?.unwrap()["turns"][0]["terminalCode"],
        "owner_lease_expired"
    );
    w.close()?;
    db.verify()
}

#[test]
fn runtime_control_is_ordered_with_turn_writes_and_bound_to_one_store() -> Result<()> {
    let s = Store::new(5);
    let w = s.writer();
    for invalid in ["", "bad\0id", &"🚀".repeat(129)] {
        assert!(w.register_runtime(Flavor::Development, invalid).is_err());
    }
    let dev = w.register_runtime(Flavor::Development, "same")?;
    let prod = w.register_runtime(Flavor::Production, "same")?;
    assert!(w.register_runtime(Flavor::Production, "other").is_err());
    let a = w.acquire_thread("a", &prod)?;
    let b = w.acquire_thread("b", &dev)?;
    assert!(w.acquire_thread("a", &dev).is_err());
    let other = Store::new(5);
    let foreign = other.writer();
    foreign.register_runtime(Flavor::Production, "same")?;
    assert!(foreign.acquire_thread("a", &prod).is_err());
    assert!(foreign.heartbeat(&prod).is_err());
    assert!(foreign.unregister_runtime(&prod).is_err());
    foreign.close()?;
    let before = w.apply(&a, "first", &enqueue("first", "u"))?;
    let stop = w.unregister_runtime(&prod)?;
    let after = w.apply(&a, "second", &enqueue("second", "u2"))?;
    before.wait()?;
    stop.wait()?;
    assert!(after.wait().is_err());
    assert!(w.release(&a)?.wait().is_err());
    assert!(w.acquire_thread("a", &prod).is_err());
    w.heartbeat(&dev)?.wait()?;
    w.renew(&b)?.wait()?;
    assert!(w
        .reconcile(Domain::Thread, "b", "same", b.token())?
        .wait()
        .is_err());
    w.close()?;
    let w = s.writer();
    w.reconcile(Domain::Thread, "a", "same", a.token())?
        .wait()?;
    assert_eq!(s.read().thread_owner("a")?, None);
    assert_eq!(s.read().receipt("a", "first")?, Some(1));
    assert_eq!(s.read().receipt("a", "second")?, None);
    assert!(w.acquire_thread("a", &dev)?.token() > a.token());
    w.close()?;
    s.read().verify()
}

#[test]
fn clock_regression_and_exhausted_slot_generations_are_not_takeover_permissions() -> Result<()> {
    let s = Store::new(5);
    let w = s.writer();
    let slot = w.register_runtime(Flavor::Production, "owner")?;
    let a = w.acquire_thread("a", &slot)?;
    w.close()?;
    s.inject("UPDATE runtime_slots SET heartbeat_ms=9007199254740991");
    let w = s.writer();
    assert!(w.heartbeat(&slot)?.wait().is_err());
    assert!(w.expire_runtime(Flavor::Production)?.wait().is_err());
    assert!(w.renew(&a)?.wait().is_err());
    assert!(w
        .reconcile(Domain::Thread, "a", "owner", a.token())?
        .wait()
        .is_err());
    w.close()?;
    s.inject("UPDATE runtime_slots SET heartbeat_ms=1, generation=9007199254740991,active=0");
    let w = s.writer();
    assert!(w.register_runtime(Flavor::Production, "successor").is_err());
    w.close()
}

#[test]
fn manager_generations_exclusive_ownership_and_fence_retirement() -> Result<()> {
    for v in 1..=5 {
        let s = Store::new(v);
        let w = s.writer();
        assert!(Writer::open(&s.dir.path().join("stage"), &s.id).is_err());
        let runtime = w.register_runtime(Flavor::Production, "runtime")?;
        let other = w.register_runtime(Flavor::Development, "other")?;
        let a = w.acquire_thread("a", &runtime)?;
        let b = w.acquire_thread("b", &runtime)?;
        let resource = w.acquire_resource("a", "runtime")?;
        assert_eq!(a.token(), if v >= 3 { 43 } else { 1 });
        assert_eq!(b.token(), if v >= 3 { 81 } else { 1 });
        assert_eq!(resource.token(), if v >= 2 { 13 } else { 1 });
        assert!(w.acquire_thread("a", &other).is_err());
        assert!(send(&w, &resource, "first", enqueue("first", "u")).is_err());
        assert!(send(&w, &b, "first", enqueue("first", "u")).is_err());
        assert!(w
            .reconcile(Domain::Thread, "a", "runtime", a.token())?
            .wait()
            .is_err());
        w.renew(&a)?.wait()?;
        w.release(&a)?.wait()?;
        w.close()?;
        let w = s.writer();
        assert!(w.acquire_thread("b", &other).is_err());
        let current = w.acquire_thread("a", &runtime)?;
        assert_eq!(current.token(), a.token() + 1);
        assert!(w.renew(&a)?.wait().is_err());
        assert!(send(&w, &a, "first", enqueue("first", "u")).is_err());
        assert!(w.release(&a)?.wait().is_err());
        send(&w, &current, "first", enqueue("first", "u"))?;
        w.close()?;
        s.read().verify()?;
    }
    Ok(())
}

#[test]
fn fifo_atomic_admission_deduplication_and_stop_barrier() -> Result<()> {
    let s = Store::new(5);
    let w = s.writer();
    let r = w.register_runtime(Flavor::Production, "r")?;
    let f = w.acquire_thread("a", &r)?;
    let db = s.read();
    drop(w.apply(&f, "first", &enqueue("first", "u"))?); // lost reply
    let duplicate = w.apply(&f, "first", &enqueue("first", "u"))?;
    let bad = w.apply(&f, "second", &enqueue("second", "u"))?; // fails after turn insert
    let good = w.apply(&f, "third", &enqueue("third", "u3"))?;
    assert!(duplicate.wait()?.replayed);
    assert!(bad.wait().is_err());
    assert_eq!(good.wait()?.value, 2);
    assert_eq!(db.receipt("a", "first")?, Some(1));
    assert_eq!(db.receipt("a", "second")?, None);
    assert_eq!(db.items("a", None, 50, 4096)?.items.len(), 2);
    assert!(db.events("a", None, 50, 4096)?.items.is_empty());
    assert!(send(&w, &f, "first", enqueue("first", "conflict")).is_err());
    assert!(send(&w, &f, "run", promote("first", 1)).is_err());
    assert!(send(&w, &f, "run", promote("third", 2)).is_err());
    assert_eq!(send(&w, &f, "run", promote("first", 2))?.value, 3);
    assert!(w.release(&f)?.wait().is_err());
    assert!(send(
        &w,
        &f,
        "bad",
        Mutation::Checkpoint {
            item: json!({"id":"bad","role":"assistant","kind":"assistant_text","status":"running"})
        }
    )
    .is_err());
    assert_eq!(db.events("a", None, 50, 4096)?.items.len(), 2);
    let usage = json!({"threadId":"a","turnId":"first","kind":"usage","usage":{"promptTokens":3,"completionTokens":4,"totalTokens":7,"turns":1,"cacheHitRate":null},"usageCheckpoint":{"mode":"increment","id":"checkpoint"}});
    send(
        &w,
        &f,
        "usage",
        Mutation::Usage {
            event: usage.clone(),
        },
    )?;
    assert!(send(&w, &f, "usage", Mutation::Usage { event: usage })?.replayed);
    assert_eq!(db.usage("a", None, 50, 4096)?.items.len(), 1);
    send(
        &w,
        &f,
        "save",
        Mutation::Checkpoint {
            item: answer("running", "半"),
        },
    )?;
    assert_eq!(
        send(
            &w,
            &f,
            "stop",
            Mutation::Finish {
                turn: "first".into(),
                status: "aborted".into(),
                item: Some(answer("aborted", "半截"))
            }
        )?
        .value,
        4
    );
    let thread = db.thread("a")?.unwrap();
    assert_eq!(thread["status"], "idle");
    assert_eq!(thread["queueControl"]["reason"], "user_stop");
    assert_eq!(db.items("a", None, 50, 4096)?.items[2]["text"], "半截");
    send(&w, &f, "fourth", enqueue("fourth", "u4"))?;
    assert!(send(&w, &f, "next", promote("third", 5)).is_err());
    assert!(send(&w, &f, "continue", Mutation::Resume { revision: 4 }).is_err());
    send(&w, &f, "continue", Mutation::Resume { revision: 5 })?;
    send(&w, &f, "next", promote("third", 6))?;
    send(
        &w,
        &f,
        "done",
        Mutation::Finish {
            turn: "third".into(),
            status: "completed".into(),
            item: None,
        },
    )?;
    w.release(&f)?.wait()?;
    w.close()?;
    let w = s.writer();
    let other = w.register_runtime(Flavor::Development, "other")?;
    let f = w.acquire_thread("a", &other)?;
    assert!(send(&w, &f, "third", enqueue("third", "u3"))?.replayed);
    w.close()?;
    assert_eq!(db.thread("a")?.unwrap()["revision"], 8);
    db.verify()
}

#[test]
fn expired_owner_must_be_reconciled_and_cannot_resume_queue() -> Result<()> {
    let s = Store::new(3);
    let w = s.writer();
    let old = w.register_runtime(Flavor::Production, "old")?;
    let new_owner = w.register_runtime(Flavor::Development, "new")?;
    let lost = w.acquire_thread("a", &old)?;
    send(&w, &lost, "first", enqueue("first", "u"))?;
    send(&w, &lost, "run", promote("first", 1))?;
    send(
        &w,
        &lost,
        "save",
        Mutation::Checkpoint {
            item: answer("running", "恢复"),
        },
    )?;
    send(&w, &lost, "later", enqueue("later", "u2"))?;
    w.close()?;
    s.inject("UPDATE leases SET expires_ms=0");
    let w = s.writer();
    assert!(w.renew(&lost)?.wait().is_err());
    assert!(w.acquire_thread("a", &new_owner).is_err());
    assert!(w
        .reconcile(Domain::Thread, "a", "other", lost.token())?
        .wait()
        .is_err());
    w.reconcile(Domain::Thread, "a", "old", lost.token())?
        .wait()?;
    let db = s.read();
    let record = db.thread("a")?.unwrap();
    assert_eq!(record["queueControl"]["reason"], "restart_recovery");
    assert_eq!(record["turns"][0]["terminalCode"], "owner_lease_expired");
    let item = &db.items("a", None, 10, 4096)?.items[1];
    assert_eq!(item["text"], "恢复");
    assert_eq!(item["status"], "failed");
    let new = w.acquire_thread("a", &new_owner)?;
    assert!(new.token() > lost.token());
    assert!(send(&w, &new, "promote", promote("later", 4)).is_err());
    assert!(send(&w, &lost, "resume", Mutation::Resume { revision: 4 }).is_err());
    w.close()?;
    db.verify()
}

#[test]
fn resource_commit_survives_restart_and_does_not_authorize_a_successor() -> Result<()> {
    let s = Store::new(5);
    let w = s.writer();
    let resource = w.acquire_resource("a", "worker")?;
    let worker = w.register_runtime(Flavor::Production, "worker")?;
    let thread = w.acquire_thread("a", &worker)?;
    assert!(w.begin_resource_commit(&thread, "reserve").is_err());
    for invalid in ["", "  ", "bad\0id", &"a".repeat(257)] {
        assert!(w.begin_resource_commit(&resource, invalid).is_err());
    }
    let deadline = w.begin_resource_commit(&resource, "reserve")?.wait()?.value;
    assert!(deadline > 0);
    // The unrelated thread lane stays usable and cannot borrow the reservation.
    w.release(&thread)?.wait()?;
    w.close()?;
    let w = s.writer();
    assert_eq!(
        w.check_resource_commit(&resource, "reserve")?.wait()?.value,
        deadline
    );
    assert!(w.acquire_resource("a", "preferred").is_err());
    assert!(w.release(&resource)?.wait().is_err());
    assert!(w.begin_resource_commit(&resource, "other")?.wait().is_err());
    assert!(w.check_resource_commit(&resource, "other")?.wait().is_err());
    assert!(w.renew_resource_commit(&resource, "other")?.wait().is_err());
    assert!(w.end_resource_commit(&resource, "other")?.wait().is_err());
    assert!(w.renew_resource_commit(&resource, "reserve")?.wait()?.value >= deadline);
    w.end_resource_commit(&resource, "reserve")?.wait()?;
    w.release(&resource)?.wait()?;
    let next = w.acquire_resource("a", "worker")?;
    assert!(next.token() > resource.token());
    w.begin_resource_commit(&next, "reserve")?.wait()?;
    assert!(w
        .check_resource_commit(&resource, "reserve")?
        .wait()
        .is_err());
    assert!(w.end_resource_commit(&resource, "reserve")?.wait().is_err());
    assert!(w.release(&resource)?.wait().is_err());
    w.check_resource_commit(&next, "reserve")?.wait()?;
    w.close()?;
    s.read().verify()
}

#[test]
fn resource_expiry_keeps_only_the_current_commit_alive_until_its_own_deadline() -> Result<()> {
    let s = Store::new(5);
    let w = s.writer();
    let f = w.acquire_resource("res", "worker")?;
    w.begin_resource_commit(&f, "active")?.wait()?;
    w.close()?;
    s.inject("UPDATE leases SET expires_ms=0");
    let w = s.writer();
    assert!(w.renew(&f)?.wait().is_err());
    assert!(w.begin_resource_commit(&f, "new")?.wait().is_err());
    assert!(w
        .reconcile(Domain::Resource, "res", "worker", f.token())?
        .wait()
        .is_err());
    w.check_resource_commit(&f, "active")?.wait()?;
    w.renew_resource_commit(&f, "active")?.wait()?;
    w.close()?;
    // Move time forward deterministically without sleeping, including a restart.
    s.inject("UPDATE leases SET commit_expires_ms=1");
    let w = s.writer();
    assert!(w.check_resource_commit(&f, "active")?.wait().is_err());
    assert!(w.renew_resource_commit(&f, "active")?.wait().is_err());
    w.reconcile(Domain::Resource, "res", "worker", f.token())?
        .wait()?;
    let next = w.acquire_resource("res", "worker")?;
    assert!(next.token() > f.token());
    assert!(w.end_resource_commit(&f, "active")?.wait().is_err());
    w.close()?;
    s.read().verify()
}

#[test]
fn a_resource_commit_cannot_be_revived_by_expiry_or_clock_regression() -> Result<()> {
    let s = Store::new(5);
    let w = s.writer();
    let f = w.acquire_resource("res", "worker")?;
    w.begin_resource_commit(&f, "old")?.wait()?;
    w.close()?;
    s.inject("UPDATE leases SET commit_expires_ms=1");
    let w = s.writer();
    assert!(w.renew_resource_commit(&f, "old")?.wait().is_err());
    assert!(w.begin_resource_commit(&f, "old")?.wait().is_err());
    w.begin_resource_commit(&f, "new")?.wait()?;
    assert!(w.end_resource_commit(&f, "old")?.wait().is_err());
    w.close()?;
    s.inject("UPDATE leases SET commit_expires_ms=9007199254740991");
    let w = s.writer();
    assert!(w.check_resource_commit(&f, "new")?.wait().is_err());
    assert!(w.renew_resource_commit(&f, "new")?.wait().is_err());
    assert!(w.renew(&f)?.wait().is_err());
    assert!(w.release(&f)?.wait().is_err());
    w.close()?;
    Ok(())
}

#[test]
fn persistent_write_contention_stops_granting_ownership() -> Result<()> {
    let s = Store::new(5);
    let w = s.writer();
    let r = w.register_runtime(Flavor::Production, "r")?;
    let f = w.acquire_thread("a", &r)?;
    send(&w, &f, "first", enqueue("first", "u"))?;
    w.close()?;
    // Simulate a non-cooperating external SQLite connection. No mutation
    // should be acknowledged or automatically replayed once the budget expires.
    let w = s.writer();
    let blocker = rusqlite::Connection::open(s.dir.path().join("stage/core.sqlite3"))?;
    blocker.execute_batch("BEGIN IMMEDIATE")?;
    assert!(send(&w, &f, "second", enqueue("second", "u2")).is_err());
    assert!(w.acquire_thread("b", &r).is_err());
    assert!(w.close().is_err());
    blocker.execute_batch("ROLLBACK")?;
    let db = s.read();
    assert_eq!(db.receipt("a", "second")?, None);
    assert_eq!(db.receipt("a", "first")?, Some(1));
    assert_eq!(db.items("a", None, 10, 4096)?.items.len(), 1);
    db.verify()
}

#[test]
fn only_fresh_input_after_a_stop_can_resume_without_explicit_permission() -> Result<()> {
    let s = Store::new(5);
    let w = s.writer();
    let r = w.register_runtime(Flavor::Production, "r")?;
    let f = w.acquire_thread("a", &r)?;
    send(&w, &f, "first", enqueue("first", "u"))?;
    send(&w, &f, "run", promote("first", 1))?;
    send(
        &w,
        &f,
        "stop",
        Mutation::Finish {
            turn: "first".into(),
            status: "aborted".into(),
            item: None,
        },
    )?;
    assert!(send(&w, &f, "bad", enqueue("bad", "u")).is_err());
    let reader = s.read();
    assert_eq!(
        reader.thread("a")?.unwrap()["queueControl"]["reason"],
        "user_stop"
    );
    send(&w, &f, "fresh", enqueue("fresh", "u2"))?;
    let thread = reader.thread("a")?.unwrap();
    assert!(thread.get("queueControl").is_none());
    assert_eq!(thread["queueResumeSourceTurnId"], "first");
    assert_eq!(thread["turns"][1]["queueResumeSourceTurnId"], "first");
    send(&w, &f, "next", promote("fresh", 4))?;
    send(
        &w,
        &f,
        "finish",
        Mutation::Finish {
            turn: "fresh".into(),
            status: "completed".into(),
            item: None,
        },
    )?;
    w.close()
}

fn operation(call: &str) -> Value {
    json!({"threadId":"a","turnId":"first","callId":call,"toolName":"offline_fixture","argsHash":"a".repeat(64)})
}
fn begin(identity: &Value) -> Mutation {
    Mutation::BeginOperation {
        identity: identity.clone(),
    }
}
fn complete(identity: &Value, result: Value) -> Mutation {
    Mutation::CompleteOperation {
        identity: identity.clone(),
        result,
    }
}

#[test]
fn operation_receipt_is_not_a_second_execution_permit() -> Result<()> {
    let s = Store::new(5);
    let w = s.writer();
    let r = w.register_runtime(Flavor::Production, "r")?;
    let f = w.acquire_thread("a", &r)?;
    let op = operation("side-effect");
    assert!(send(&w, &f, "start", begin(&op)).is_err());
    send(&w, &f, "first", enqueue("first", "u"))?;
    send(&w, &f, "run", promote("first", 1))?;
    let mut wrong = op.clone();
    wrong["threadId"] = json!("b");
    assert!(send(&w, &f, "wrong", begin(&wrong)).is_err());
    let db = s.read();
    assert!(db.operation(&op)?.is_none());
    assert!(!send(&w, &f, "start", begin(&op))?.replayed);
    assert!(send(&w, &f, "start", begin(&op))?.replayed);
    assert!(send(&w, &f, "start-another", begin(&op)).is_err());
    wrong = op.clone();
    wrong["argsHash"] = json!("b".repeat(64));
    assert!(send(&w, &f, "wrong", begin(&wrong)).is_err());
    assert!(send(&w, &f, "wrong", complete(&wrong, json!({"output":true}))).is_err());
    assert!(db.operation(&wrong).is_err());
    assert!(send(
        &w,
        &f,
        "end",
        complete(
            &op,
            json!({"output":{"artifactId":"art_111111111111111111111111"}})
        )
    )
    .is_err());
    assert_eq!(db.operation(&op)?.unwrap()["status"], "started");
    assert!(send(
        &w,
        &f,
        "done",
        Mutation::Finish {
            turn: "first".into(),
            status: "completed".into(),
            item: None
        }
    )
    .is_err());
    let result = json!({"output":"success","isError":false,"meta":{"evidence":"一次"}});
    drop(w.apply(&f, "end", &complete(&op, result.clone()))?);
    w.close()?;
    let w = s.writer();
    assert!(send(&w, &f, "end", complete(&op, result.clone()))?.replayed);
    assert!(send(&w, &f, "second", begin(&op)).is_err());
    assert!(send(&w, &f, "change", complete(&op, json!({"output":true}))).is_err());
    send(
        &w,
        &f,
        "done",
        Mutation::Finish {
            turn: "first".into(),
            status: "completed".into(),
            item: None,
        },
    )?;
    let record = db.operation(&op)?.unwrap();
    assert_eq!(record["identity"], op);
    assert_eq!(record["result"], result);
    assert_eq!(record["status"], "completed");
    w.close()?;
    db.verify()
}

#[test]
fn expired_or_cancelled_turn_leaves_uncertain_effect_explicit() -> Result<()> {
    for outcome in ["expired", "aborted", "reported"] {
        let s = Store::new(5);
        let w = s.writer();
        let r = w.register_runtime(Flavor::Production, "r")?;
        let f = w.acquire_thread("a", &r)?;
        send(&w, &f, "first", enqueue("first", "u"))?;
        send(&w, &f, "run", promote("first", 1))?;
        let op = operation("unknown");
        drop(w.apply(&f, "start", &begin(&op))?);
        w.close()?;
        if outcome == "expired" {
            s.inject("UPDATE leases SET expires_ms=0");
        }
        let w = s.writer();
        if outcome == "expired" {
            w.reconcile(Domain::Thread, "a", "r", f.token())?.wait()?;
        } else {
            if outcome == "reported" {
                send(
                    &w,
                    &f,
                    "uncertain",
                    Mutation::UnknownOperation {
                        identity: op.clone(),
                        reason: "timeout".into(),
                    },
                )?;
                assert!(send(&w, &f, "retry", begin(&op)).is_err());
                assert!(send(&w, &f, "late", complete(&op, json!({"output":"late"}))).is_err());
            }
            send(
                &w,
                &f,
                "cancel",
                Mutation::Finish {
                    turn: "first".into(),
                    status: "aborted".into(),
                    item: None,
                },
            )?;
        }
        w.close()?;
        let db = s.read();
        let record = db.operation(&op)?.unwrap();
        assert_eq!(record["status"], "unknown");
        assert!(record["reason"].is_string());
        assert!(record.get("result").is_none());
        db.verify()?;
    }
    Ok(())
}

#[test]
fn a_replaced_ownership_file_never_creates_two_writers() -> Result<()> {
    let s = Store::new(5);
    let stage = s.dir.path().join("stage");
    let first = s.writer();
    let runtime = first.register_runtime(Flavor::Production, "first")?;
    let lease = first.acquire_thread("a", &runtime)?;
    let lock = stage.join("writer.lock");
    let detached = stage.join("detached.lock");
    match fs::rename(&lock, &detached) {
        Ok(()) => {
            fs::write(&lock, b"")?;
            assert!(
                Writer::open(&stage, &s.id).is_err(),
                "two owners for one database"
            );
            assert!(send(&first, &lease, "first", enqueue("first", "u")).is_err());
            assert!(first.close().is_err());
            assert_eq!(s.read().receipt("a", "first")?, None);
        }
        Err(_) if cfg!(windows) => {
            assert!(Writer::open(&stage, &s.id).is_err());
            first.close()?;
        }
        Err(e) => return Err(e.into()),
    }
    Ok(())
}

#[test]
fn a_lost_marker_stops_the_active_writer_without_dropping_prior_receipts() -> Result<()> {
    let s = Store::new(5);
    let first = s.writer();
    let runtime = first.register_runtime(Flavor::Production, "first")?;
    let lease = first.acquire_thread("a", &runtime)?;
    send(&first, &lease, "first", enqueue("first", "u"))?;
    let marker = s.dir.path().join("stage/.kun-native-store");
    fs::write(&marker, b"00000000000000000000000000000000")?;
    assert!(send(&first, &lease, "second", enqueue("second", "u2")).is_err());
    assert!(first.close().is_err());
    fs::write(marker, &s.id)?;
    let db = s.read();
    assert_eq!(db.receipt("a", "first")?, Some(1));
    assert_eq!(db.receipt("a", "second")?, None);
    db.verify()
}

// Simulate a one-hour sleep by aging *only* the durable timestamps while the
// writer is closed. No real sleeps or clock overrides in the service.
fn age_lifetimes(s: &Store) {
    s.inject("UPDATE runtime_slots SET heartbeat_ms=heartbeat_ms-3600000;
        UPDATE leases SET expires_ms=expires_ms-3600000,commit_expires_ms=commit_expires_ms-3600000");
}

#[test]
fn first_operation_after_timer_gap_must_not_expire_the_owner() -> Result<()> {
    let s = Store::new(5);
    let w = s.writer();
    let slot = w.register_runtime(Flavor::Production, "worker")?;
    let f = w.acquire_thread("a", &slot)?;
    let resource = w.acquire_resource("critical", "worker")?;
    w.begin_resource_commit(&resource, "pending")?.wait()?;
    w.sample_host()?.wait()?;
    w.close()?;
    age_lifetimes(&s);
    s.inject("UPDATE host_clock SET checked_ms=checked_ms-3600000");
    let w = s.writer();
    assert!(
        w.expire_runtime(Flavor::Production)?.wait().is_err(),
        "lost live slot across sleep"
    );
    assert!(w
        .reconcile(Domain::Thread, "a", "worker", f.token())?
        .wait()
        .is_err());
    assert!(w
        .reconcile(Domain::Resource, "critical", "worker", resource.token())?
        .wait()
        .is_err());
    w.check_resource_commit(&resource, "pending")?.wait()?;
    w.heartbeat(&slot)?.wait()?;
    w.renew(&f)?.wait()?;
    w.close()
}

fn wall_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

#[test]
fn explicit_sleep_preserves_only_live_deadlines_across_restart() -> Result<()> {
    use PowerPhase::*;
    for lost_resume in [true, false] {
        let s = Store::new(5);
        let w = s.writer();
        let owner = w.register_runtime(Flavor::Production, "owner")?;
        let stale = w.register_runtime(Flavor::Development, "stale")?;
        let f = w.acquire_thread("a", &owner)?;
        let expired = w.acquire_thread("b", &stale)?;
        let protected = w.acquire_resource("protected", "owner")?;
        let lease = w.acquire_resource("lease", "owner")?;
        let before = w.begin_resource_commit(&protected, "live")?.wait()?.value;
        w.begin_resource_commit(&lease, "dead")?.wait()?;
        let suspend = wall_ms();
        assert_eq!(
            w.report_host_power(Suspend, "desktop", 8, suspend)?
                .wait()?
                .value,
            1
        );
        w.close()?;
        age_lifetimes(&s);
        s.inject("UPDATE host_clock SET checked_ms=checked_ms-3600000, suspended_ms=suspended_ms-3600000, report_ms=report_ms-3600000;
            UPDATE leases SET expires_ms=0 WHERE name='protected';
            UPDATE leases SET commit_expires_ms=1 WHERE name='lease';
            UPDATE runtime_slots SET heartbeat_ms=1 WHERE instance='stale'");
        let w = s.writer();
        let resumed = wall_ms();
        if !lost_resume {
            assert_eq!(
                w.report_host_power(Resume, "desktop", 9, resumed)?
                    .wait()?
                    .value,
                1
            );
        }
        let after = w.check_resource_commit(&protected, "live")?.wait()?.value;
        assert!(after >= before + 20_000);
        if !lost_resume {
            assert_eq!(after, before + 20_000 + resumed - suspend);
        }
        assert!(w.renew(&protected)?.wait().is_err());
        assert!(w
            .begin_resource_commit(&protected, "different")?
            .wait()
            .is_err());
        assert!(w
            .reconcile(Domain::Resource, "protected", "owner", protected.token())?
            .wait()
            .is_err());
        assert!(w.check_resource_commit(&lease, "dead")?.wait().is_err());
        w.renew(&lease)?.wait()?;
        w.renew(&f)?.wait()?;
        assert!(w.renew(&expired)?.wait().is_err());
        assert!(w.heartbeat(&stale)?.wait().is_err());
        w.expire_runtime(Flavor::Development)?.wait()?;
        w.close()?;
        let w = s.writer();
        assert_eq!(
            w.report_host_power(Suspend, "desktop", 11, suspend - 3600000)?
                .wait()?
                .value,
            0
        );
        w.report_host_power(Resume, "desktop", 10, wall_ms())?
            .wait()?;
        assert_eq!(
            w.check_resource_commit(&protected, "live")?.wait()?.value,
            after
        );
        w.end_resource_commit(&protected, "live")?.wait()?;
        w.reconcile(Domain::Resource, "protected", "owner", protected.token())?
            .wait()?;
        assert!(w.acquire_resource("protected", "next")?.token() > protected.token());
        w.close()?;
        s.read().verify()?;
    }
    Ok(())
}

#[test]
fn imported_and_retired_host_sources_cannot_replay_suspend() -> Result<()> {
    use PowerPhase::*;
    let s = Store::new(5);
    let w = s.writer();
    for (source, seq) in [
        ("", 1),
        ("foo\0bar", 2),
        ("source", 0),
        ("source", 9_007_199_254_740_992),
    ] {
        assert!(w
            .report_host_power(Suspend, source, seq, wall_ms())
            .is_err());
    }
    let at = wall_ms();
    assert_eq!(
        w.report_host_power(Suspend, "desktop", 7, at)?
            .wait()?
            .value,
        0
    );
    assert_eq!(
        w.report_host_power(Suspend, "older", 25, 100)?
            .wait()?
            .value,
        0
    );
    assert_eq!(
        w.report_host_power(Suspend, "future", 1, at + 3_600_000)?
            .wait()?
            .value,
        0
    );
    assert_eq!(w.report_host_power(Resume, "next", 1, at)?.wait()?.value, 1);
    assert_eq!(
        w.report_host_power(Suspend, "other", 1, at)?.wait()?.value,
        0
    );
    w.close()?;
    let w = s.writer();
    assert_eq!(
        w.report_host_power(Suspend, "desktop", 8, wall_ms())?
            .wait()?
            .value,
        0
    );
    assert_eq!(
        w.report_host_power(Suspend, "next", 1, wall_ms())?
            .wait()?
            .value,
        0
    );
    assert_eq!(
        w.report_host_power(Suspend, "next", 2, wall_ms())?
            .wait()?
            .value,
        1
    );
    assert_eq!(
        w.report_host_power(Resume, "next", 3, wall_ms())?
            .wait()?
            .value,
        1
    );
    w.close()
}

#[test]
fn reported_resume_after_automatic_recovery_does_not_double_grace() -> Result<()> {
    let s = Store::new(5);
    let w = s.writer();
    let f = w.acquire_resource("file", "owner")?;
    w.begin_resource_commit(&f, "save")?.wait()?;
    w.sample_host()?.wait()?;
    w.close()?;
    age_lifetimes(&s);
    s.inject("UPDATE host_clock SET checked_ms=checked_ms-3600000");
    let w = s.writer();
    w.sample_host()?.wait()?;
    let after = w.check_resource_commit(&f, "save")?.wait()?.value;
    w.close()?;
    let w = s.writer();
    // A second notifier legitimately takes over after wake, not a new sleep.
    w.report_host_power(PowerPhase::Resume, "fresh", 1, wall_ms())?
        .wait()?;
    assert_eq!(w.check_resource_commit(&f, "save")?.wait()?.value, after);
    w.close()
}

#[test]
fn unobserved_gap_and_a_future_host_clock_are_not_proof_of_sleep() -> Result<()> {
    let s = Store::new(5);
    let w = s.writer();
    let f = w.acquire_resource("file", "owner")?;
    w.begin_resource_commit(&f, "save")?.wait()?;
    w.close()?;
    age_lifetimes(&s);
    s.inject("UPDATE host_clock SET checked_ms=checked_ms-3600000");
    let w = s.writer();
    assert!(w.check_resource_commit(&f, "save")?.wait().is_err());
    assert!(w.renew(&f)?.wait().is_err());
    w.close()?;
    s.inject("UPDATE host_clock SET checked_ms=9007199254740991");
    let w = s.writer();
    assert!(w
        .reconcile(Domain::Resource, "file", "owner", f.token())?
        .wait()
        .is_err());
    assert!(w.acquire_resource("other", "other").is_err());
    assert!(w.register_runtime(Flavor::Production, "other").is_err());
    w.close()
}
