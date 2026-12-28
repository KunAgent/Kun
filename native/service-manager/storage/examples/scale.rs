//! Reproducible, synthetic, end-to-end storage benchmark. Does not run a Manager,
//! simulate client-facing projections, or open the user's data directory.
use kun_manager_storage::{rehearse, Candidate, Flavor, Result, Writer};
use serde_json::json;
use std::{
    env, fs,
    io::{BufWriter, Write},
    path::Path,
    time::Instant,
};
use tempfile::tempdir;

const PAGE: usize = 50;
const NOW: &str = "2025-01-02T03:04:05.000Z";
const BYTES: usize = 1024 * 1024;
fn thread_id(i: usize) -> String {
    format!("profile-{i:05}")
}
fn fixture(root: &Path, threads: usize, items: usize) -> Result<()> {
    fs::create_dir_all(root.join("threads"))?;
    for i in 0..threads {
        let id = thread_id(i);
        let dir = root.join("threads").join(&id);
        fs::create_dir(&dir)?;
        let mut record = json!({"id":id,"title":"离线演练","workspace":"offline","mode":"agent","model":"test","createdAt":NOW,"updatedAt":NOW,"status":"idle","turns":[]});
        if i == 0 {
            record["turns"] = json!([{"id":"one","threadId":id,"status":"completed","prompt":"test","createdAt":NOW}]);
            let mut file = BufWriter::new(fs::File::create_new(dir.join("messages.jsonl"))?);
            let text = "x".repeat(512);
            for n in 0..items {
                writeln!(
                    file,
                    r#"{{"id":"msg-{n}","threadId":"{id}","turnId":"one","role":"assistant","kind":"assistant_text","status":"completed","createdAt":"{NOW}","text":"{text}"}}"#
                )?;
            }
            file.flush()?;
        }
        fs::write(dir.join("thread.json"), record.to_string())?;
    }
    Ok(())
}
fn ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}
fn percentile(samples: &mut [f64], percent: usize) -> f64 {
    samples.sort_by(f64::total_cmp);
    samples[(samples.len() * percent).div_ceil(100) - 1]
}
fn main() -> Result<()> {
    let stress = env::args().nth(1).as_deref() == Some("--stress");
    let (threads, items, rounds) = if stress {
        (20_000usize, 500_000usize, 100)
    } else {
        (256, 10_000, 10)
    };
    let scratch = tempdir()?;
    #[cfg(unix)]
    {
        let fs = rustix::fs::statvfs(scratch.path())?;
        if fs.f_bavail.saturating_mul(fs.f_frsize)
            < if stress { 4_u64 << 30 } else { 512_u64 << 20 }
        {
            return Err("insufficient scratch space".into());
        }
    }
    let source = scratch.path().join("source");
    let stage = scratch.path().join("stage");
    fixture(&source, threads, items)?;
    let start = Instant::now();
    let report = rehearse(&source, &stage)?;
    let import_ms = ms(start);
    assert_eq!(report.items, items as i64);
    assert_eq!(report.threads, threads as i64);
    let db = Candidate::open(&stage, &report.id)?;
    let mut reads = vec![];
    let id = thread_id(0);
    let mut cursor = None;
    let mut read = 0;
    loop {
        let start = Instant::now();
        let page = db.items(&id, cursor, PAGE, BYTES)?;
        reads.push(ms(start));
        assert_eq!(page.items.len(), PAGE);
        for message in page.items {
            assert_eq!(message["id"], format!("msg-{read}"));
            assert_eq!(message["text"].as_str().map(str::len), Some(512));
            read += 1;
        }
        cursor = page.next;
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(read, items);
    let mut first = vec![];
    for _ in 0..100 {
        let start = Instant::now();
        let headers = db.thread_headers(None, PAGE, BYTES)?;
        first.push(ms(start));
        assert_eq!(headers.len(), PAGE);
        for (i, t) in headers.iter().enumerate() {
            assert_eq!(t["id"], thread_id(threads - 1 - i));
        }
    }
    let w = Writer::open(&stage, &report.id)?;
    let slot = w.register_runtime(Flavor::Production, "test")?;
    let fences = (0..256)
        .map(|i| w.acquire_thread(&thread_id(i), &slot))
        .collect::<Result<Vec<_>>>()?;
    let mut latencies = vec![];
    let mut sweeps = vec![];
    for _ in 0..rounds {
        let begin = Instant::now();
        let mut tickets = Vec::with_capacity(fences.len());
        for f in &fences {
            tickets.push((Instant::now(), w.renew(f)?));
        }
        for (start, ticket) in tickets {
            ticket.wait()?;
            latencies.push(ms(start));
        }
        sweeps.push(ms(begin));
    }
    w.close()?;
    db.verify()?;
    let pages = reads.len();
    let p95 = percentile(&mut reads, 95);
    let first95 = percentile(&mut first, 95);
    let renew99 = percentile(&mut latencies, 99);
    let batch99 = percentile(&mut sweeps, 99);
    println!(
        "{}",
        json!({"stress":stress,"threads":threads,"items":items,"pageSize":PAGE,"pages":pages,
        "importMs":import_ms,"historyP95Ms":p95,"firstPageP95Ms":first95,"activeLeases":256,
        "renewals":latencies.len(),"renewalAckP99Ms":renew99,"sweepP99Ms":batch99,
        "dbBytes":fs::metadata(stage.join("core.sqlite3"))?.len()})
    );
    if stress && (p95 > 5. || first95 > 50. || batch99 > 20. || renew99 > 20.) {
        return Err("performance budget exceeded".into());
    }
    Ok(())
}
