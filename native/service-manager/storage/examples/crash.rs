//! SIGKILL / TerminateProcess only on the child created by this isolated fixture.
//! The parent observes receipts *before* the kill, never reconstructs ACKs from SQLite.
use kun_manager_storage::{rehearse, Candidate, Flavor, Mutation, Result, Writer};
use serde_json::json;
use std::{
    env, fs,
    io::{self, BufRead, Write},
    path::Path,
    process::{Command, Stdio},
    thread,
    time::Duration,
};
use tempfile::tempdir;
const NOW: &str = "2025-01-01T00:00:00Z";
const LIMIT: usize = 36;
fn child(dir: &Path, id: &str, barrier: usize) -> Result<()> {
    let writer = Writer::open(dir, id)?;
    let slot = writer.register_runtime(Flavor::Production, "fixture")?;
    let fence = writer.acquire_thread("one", &slot)?;
    let resource = writer.acquire_resource("desktop-host", "fixture")?;
    let deadline = writer
        .begin_resource_commit(&resource, "held")?
        .wait()?
        .value;
    // No further work before the parent has had a chance to observe a commit.
    for i in 1..=LIMIT {
        let key = format!("test-{i}");
        let ack=writer.apply(&fence,&key,&Mutation::Enqueue{
            turn:json!({"threadId":"one","id":key,"createdAt":NOW,"clientRequestId":key,"status":"queued","prompt":key}),
            item:json!({"threadId":"one","turnId":key,"id":key,"createdAt":NOW,"status":"completed","kind":"user_message","role":"user","text":key})
        })?.wait()?;
        if ack.value != i as i64 || ack.replayed {
            return Err("wrong receipt".into());
        }
        if i == barrier {
            println!("committed {i} {deadline}");
            io::stdout().flush()?;
        }
    }
    // Parent normally kills the worker while it is still writing. Limit orphan lifetime.
    thread::sleep(Duration::from_secs(3));
    writer.close()
}
fn main() -> Result<()> {
    let args: Vec<_> = env::args().collect();
    if args.get(1).is_some_and(|s| s == "--child") {
        let root = env::current_dir()?;
        if !root.join(".crash-fixture").is_file() {
            return Err("not a fixture".into());
        }
        return child(&root.join("stage"), &args[2], args[3].parse()?);
    }
    let rounds = args.get(1).map_or(Ok(10), |s| s.parse::<usize>())?;
    if !(1..=10000).contains(&rounds) {
        return Err("expected 1..10000 rounds".into());
    }
    let mut confirmed = 0;
    let mut reservation_checks = 0;
    let mut additional = 0;
    let mut interrupted = 0;
    let mut seed: u64 = 0x5a11_ab1e;
    let exe = env::current_exe()?;
    for _ in 0..rounds {
        let scratch = tempdir()?;
        let src = scratch.path().join("source");
        let stage = scratch.path().join("stage");
        fs::create_dir_all(src.join("threads/one"))?;
        fs::write(scratch.path().join(".crash-fixture"), b"")?;
        fs::write(src.join("threads/one/thread.json"),json!({"id":"one","workspace":"offline","title":"test","mode":"agent","model":"test","createdAt":NOW,"updatedAt":NOW,"status":"idle","turns":[]}).to_string())?;
        let id = rehearse(&src, &stage)?.id;
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        let barrier = (seed >> 32) as usize % 7 + 1;
        let mut proc = Command::new(&exe)
            .arg("--child")
            .arg(&id)
            .arg(barrier.to_string())
            .current_dir(scratch.path())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()?;
        let mut line = String::new();
        let stdout = proc.stdout.take().ok_or("missing child stdout")?;
        let (tx, rx) = std::sync::mpsc::channel();
        let reader = thread::spawn(move || {
            let read = io::BufReader::new(stdout).read_line(&mut line);
            let _ = tx.send(read.map(|_| line));
        });
        let msg = rx.recv_timeout(Duration::from_secs(10));
        thread::sleep(Duration::from_micros((seed >> 12) % 1500));
        let kill = proc.kill();
        let status = proc.wait()?;
        reader.join().map_err(|_| "reader stopped")?;
        kill?;
        #[cfg(unix)]
        {
            use std::os::unix::process::ExitStatusExt;
            if status.signal() != Some(9) {
                return Err("worker was not killed".into());
            }
        }
        let message = msg??;
        let deadline = message
            .trim()
            .strip_prefix(&format!("committed {barrier} "))
            .ok_or("missing observed commit")?
            .parse::<i64>()?;
        if status.success() || deadline <= 0 {
            return Err("missing observed commit".into());
        }
        let writer = Writer::open(&stage, &id)?;
        let db = Candidate::open(&stage, &id)?;
        db.verify()?;
        if writer
            .register_runtime(Flavor::Production, "replacement")
            .is_ok()
        {
            return Err("runtime registration lost during crash".into());
        }
        let second = writer.register_runtime(Flavor::Development, "second")?;
        if db.thread_owner("one")? != Some(("fixture".into(), 1))
            || writer.acquire_thread("one", &second).is_ok()
        {
            return Err("lease lost during crash".into());
        }
        if writer.acquire_resource("desktop-host", "second").is_ok() {
            return Err("resource lost during crash".into());
        }
        // A held lease by itself also blocks acquisition. Check the exact
        // acknowledged deadline, ID, and generation on this synthetic database.
        {
            let audit = rusqlite::Connection::open_with_flags(
                stage.canonicalize()?.join("core.sqlite3"),
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
                    | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
            )?;
            let recorded: i64 = audit.query_row(
                "SELECT commit_expires_ms FROM leases WHERE domain='resource' AND name='desktop-host'
                  AND owner='fixture' AND token=1 AND commit_id='held' AND EXISTS(
                    SELECT 1 FROM runtime_slots WHERE flavor='production' AND active=1
                      AND instance='fixture' AND generation=1)",[], |r|r.get(0))?;
            if recorded != deadline {
                return Err("resource reservation lost during crash".into());
            }
            reservation_checks += 1;
        }
        let record = db.thread("one")?.ok_or("thread lost")?;
        let items = db.items("one", None, LIMIT, 65536)?.items;
        let turns = record["turns"].as_array().ok_or("turns lost")?;
        let n = items.len();
        if n < barrier || turns.len() != n || record["revision"] != n {
            return Err("missing ACK or torn write".into());
        }
        for i in 1..=LIMIT {
            let key = format!("test-{i}");
            if db.receipt("one", &key)? != (i <= n).then_some(i as i64)
                || (i <= n
                    && (items[i - 1]["text"] != key || turns[i - 1]["clientRequestId"] != key))
            {
                return Err("receipt or content mismatch".into());
            }
        }
        confirmed += barrier;
        additional += n - barrier;
        interrupted += usize::from(n < LIMIT);
        drop(db);
        writer.close()?;
    }
    println!(
        "{}",
        json!({"rounds":rounds,"reservationChecks":reservation_checks,"interruptedBeforeLastWrite":interrupted,"confirmed":confirmed,"additionalCommits":additional,"lost":0,"integrityFailures":0})
    );
    Ok(())
}
