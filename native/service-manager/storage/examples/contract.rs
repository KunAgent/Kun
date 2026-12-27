//! Only run on the synthetic export built by scripts/benchmarks/storage-contract.mjs.
use kun_manager_storage::{
    rehearse, Candidate, Flavor, Mutation, Page, PowerPhase, Result, Writer,
};
use serde_json::{json, Value};
use std::{env, fs, path::PathBuf};

fn all(fetch: impl Fn(Option<i64>) -> Result<Page>) -> Result<Vec<Value>> {
    let mut items = vec![];
    let mut after = None;
    loop {
        let page = fetch(after)?;
        items.extend(page.items);
        let Some(next) = page.next else {
            return Ok(items);
        };
        if Some(next) <= after || items.len() > 1000 {
            return Err("pagination did not advance".into());
        }
        after = Some(next);
    }
}
fn main() -> Result<()> {
    let dir = PathBuf::from(env::args_os().nth(1).ok_or("missing scratch directory")?);
    let input: Value = serde_json::from_slice(&fs::read(dir.join("input.json"))?)?;
    let stage = dir.join("stage");
    let report = rehearse(&dir.join("source"), &stage)?;
    let db = Candidate::open(&stage, &report.id)?;
    let t = "history";
    let lookup: Value = serde_json::from_slice(&fs::read(dir.join("ids.json"))?)?;
    let id = |key: &str| lookup[key].as_str().ok_or("missing fixture id");
    if db.blob_metadata(t, id("attachment")?)?.is_some() {
        return Err("unexpected blob scope".into());
    }
    let audit_snapshot = rusqlite::Connection::open_with_flags(
        stage.canonicalize()?.join("core.sqlite3"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    let snapshot: String = audit_snapshot.query_row(
        "SELECT body FROM manager_snapshot WHERE singleton=1",
        [],
        |row| row.get(0),
    )?;
    drop(audit_snapshot);
    let manager: Value = serde_json::from_str(&snapshot)?;
    let read = json!({
        "manager":manager,
        "manifest":db.snapshot_manifest("hybrid",id("snapshot")?)?,
        "artifact":db.blob_metadata("hybrid",id("artifact")?)?,
        "attachment":db.blob_metadata("hybrid",id("attachment")?)?,
        "hybrid":db.thread("hybrid")?, "hybridItems":all(|p|db.items("hybrid",p,1,8192))?,
        "highestSeq":db.highest_seq(t)?, "thread":db.thread(t)?, "turns":all(|p|db.turns(t,p,1,8192))?,
        "session":db.session(t)?, "generation":db.generation(t)?,
        "items":all(|p|db.items(t,p,2,8192))?, "events":all(|p|db.events(t,p,1,8192))?,
        "usage":all(|p|db.usage(t,p,1,8192))?,
    });
    let writer = Writer::open(&stage, &report.id)?;
    let slot = writer.register_runtime(Flavor::Production, "test")?;
    let f = writer.acquire_thread("empty", &slot)?;
    let resource = writer.acquire_resource("fixture-resource", "test")?;
    let ts = manager["hostLiveness"]["lastReportObservedAtMs"]
        .as_i64()
        .ok_or("missing power watermark")?;
    let power = |w: &Writer, src: &str, seq: i64, offset: i64| -> Result<i64> {
        Ok(
            w.report_host_power(PowerPhase::Resume, src, seq, ts + offset)?
                .wait()?
                .value,
        )
    };
    let replay = power(&writer, "desktop", 7, 1)?;
    let next = power(&writer, "notifier", 1, 2)?;
    for (i, m) in input
        .as_array()
        .ok_or("expected operations")?
        .iter()
        .enumerate()
    {
        let mutation: Mutation = serde_json::from_value(m.clone())?;
        let key = format!("request-{i}");
        let ack = writer.apply(&f, &key, &mutation)?.wait()?;
        let retry = writer.apply(&f, &key, &mutation)?.wait()?;
        if !retry.replayed || retry.value != ack.value {
            return Err("non-idempotent retry".into());
        }
    }
    writer.release(&resource)?.wait()?;
    writer.release(&f)?.wait()?;
    writer.unregister_runtime(&slot)?.wait()?;
    writer.close()?;
    drop(db);
    // Reuse the same instance and names: ownership must be tied to the new
    // incarnation, not inferred from a name recovered from disk.
    let restart = Writer::open(&stage, &report.id)?;
    let current = restart.register_runtime(Flavor::Production, "test")?;
    let new_thread = restart.acquire_thread("empty", &current)?;
    let new_resource = restart.acquire_resource("fixture-resource", "test")?;
    let mut rejected = 0;
    for old in [&f, &resource] {
        if restart.renew(old)?.wait().is_err() {
            rejected += 1;
        }
    }
    restart.renew(&new_thread)?.wait()?;
    restart.renew(&new_resource)?.wait()?;
    let manager = json!({"version":manager["version"],
      "threadTokens":[f.token(),new_thread.token()],"resourceTokens":[resource.token(),new_resource.token()],
      "staleRenewalsRejected":rejected,
      "powerReceipts":[replay,next,power(&restart,"desktop",8,3)?,power(&restart,"notifier",1,4)?,power(&restart,"notifier",2,5)?]});
    restart.release(&new_resource)?.wait()?;
    restart.release(&new_thread)?.wait()?;
    restart.unregister_runtime(&current)?.wait()?;
    restart.close()?;
    let db = Candidate::open(&stage, &report.id)?;
    db.verify()?;
    let written = json!({"thread":db.thread("empty")?,"items":all(|p|db.items("empty",p,1,8192))?,
        "events":all(|p|db.events("empty",p,1,8192))?});
    // Independent read-only audit of *this fixture's* freshly created database.
    // No raw Memory body accessor or recovery bypass in the Manager API.
    let audit = rusqlite::Connection::open_with_flags(
        // /var is itself a link on macOS. Keep NOFOLLOW for the file.
        stage.canonicalize()?.join("core.sqlite3"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    let archive = documents(&audit, "SELECT path,body FROM memory_documents LIMIT 7", 6)?;
    let history = documents(&audit, "SELECT path,body FROM history_documents LIMIT 6", 5)?;
    println!(
        "{}",
        json!({"read":read,"manager":manager,"written":written,"report":report,"archive":archive,"historyArchive":history})
    );
    Ok(())
}

fn documents(audit: &rusqlite::Connection, query: &str, expected: usize) -> Result<Value> {
    let mut archive = serde_json::Map::new();
    let mut stmt = audit.prepare(query)?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        archive.insert(row.get(0)?, Value::String(row.get(1)?));
    }
    if archive.len() != expected {
        return Err("unexpected synthetic archive size".into());
    }
    Ok(Value::Object(archive))
}
