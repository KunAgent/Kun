use kun_manager_storage::{rehearse, Candidate};
use serde_json::{json, Value};
use std::{fs, path::Path};
use tempfile::tempdir;

fn fixture(root: &Path) {
    let dir = root.join("threads/t");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("thread.json"), json!({
        "id":"t", "revision":7, "title":"中文", "workspace":"/offline", "model":"demo",
        "mode":"agent", "status":"idle", "createdAt":"2025-01-01T00:00:00Z", "updatedAt":"2025-01-02T00:00:00Z",
        "queueControl":{"reason":"user_stop", "sourceTurnId":"one", "pausedAt":"2025-01-02T00:00:00Z"},
        "turns":[{"id":"one", "threadId":"t", "status":"completed", "prompt":"first", "createdAt":"2025-01-01T00:00:00Z"},
                 {"id":"two", "threadId":"t", "status":"queued", "prompt":"next", "createdAt":"2025-01-02T00:00:00Z"}],
        "future":{"untouched":true}
    }).to_string()).unwrap();
    let a = item("a", "running", "old");
    let b = item("b", "running", "stream");
    let updated = item("a", "completed", "final");
    let queued = json!({"threadId":"t","turnId":"two","id":"user","role":"user","kind":"user_message","status":"completed","text":"next","createdAt":"2025-01-02T00:00:00Z"});
    fs::write(
        dir.join("messages.jsonl"),
        format!("{a}\r\n{b}\n{updated}\n{queued}\n"),
    )
    .unwrap();
    fs::write(
        dir.join("live-items.json"),
        json!({"version":1,"entries":[
            {"item":a,"representedSeq":10},
            {"item":item("b","running","stream+"),"representedSeq":11},
            {"item":item("c","running","tail"),"representedSeq":12}
        ]})
        .to_string(),
    )
    .unwrap();
    fs::write(
        dir.join("events.jsonl"),
        json!({"seq":12,"threadId":"t","kind":"heartbeat","timestamp":"2025-01-02T00:00:00Z"})
            .to_string(),
    )
    .unwrap();
}

fn item(id: &str, status: &str, text: &str) -> Value {
    json!({"threadId":"t","turnId":"one","id":id,"status":status,"text":text,"kind":"assistant_text","role":"assistant","createdAt":"2025-01-02T00:00:00Z","unknown":42})
}

#[test]
fn retains_order_pause_fields_and_live_overlay() {
    let tmp = tempdir().unwrap();
    let src = tmp.path().join("source");
    let dst = tmp.path().join("stage");
    fixture(&src);
    let report = rehearse(&src, &dst).unwrap();
    assert_eq!(
        (report.threads, report.turns, report.items, report.events),
        (1, 2, 4, 1)
    );
    let db = Candidate::open(&dst, &report.id).unwrap();
    let saved: Value =
        serde_json::from_slice(&fs::read(src.join("threads/t/thread.json")).unwrap()).unwrap();
    assert_eq!(db.thread("t").unwrap().unwrap(), saved);
    assert_eq!(db.thread("unknown").unwrap(), None);
    let page = db.items("t", None, 2, 1024).unwrap();
    assert_eq!(
        page.items,
        vec![
            item("a", "completed", "final"),
            item("b", "running", "stream+")
        ]
    );
    let next = db.items("t", page.next, 2, 1024).unwrap();
    assert_eq!(next.items[0]["text"], "next");
    assert_eq!(next.items[1], item("c", "running", "tail"));
    assert!(next.next.is_none());
    assert!(db.items("t", None, 1, 5).is_err());
    assert!(db.items("t", None, 0, 1024).is_err());
    assert!(Candidate::open(&dst, "wrong-identity").is_err());
    assert!(rehearse(&src, &dst).is_err());
    assert!(rehearse(&src, &src.join("stage")).is_err());
    assert!(!src.join("stage").exists());
    db.verify().unwrap();
}

#[test]
fn malformed_or_incomplete_source_never_becomes_readable() {
    for (name, bytes) in [
        ("messages.jsonl", "{\"torn\":\n"),
        ("messages.jsonl", "{}\n"),
        ("messages.jsonl", "{\"id\":\"x\",\"threadId\":\"other\",\"turnId\":\"one\"}"),
        ("events.jsonl", "{\"threadId\":\"t\",\"kind\":\"heartbeat\",\"timestamp\":\"now\",\"seq\":1}\n{\"threadId\":\"t\",\"kind\":\"heartbeat\",\"timestamp\":\"now\",\"seq\":1}"),
        ("live-items.json", "{\"version\":2,\"entries\":[]}"),
        ("unmigrated.json", "{}"),
    ] {
        let tmp = tempdir().unwrap();
        let src = tmp.path().join("source");
        fixture(&src);
        let path = src.join("threads/t").join(name);
        fs::write(&path, bytes).unwrap();
        let dst = tmp.path().join("stage");
        assert!(rehearse(&src, &dst).is_err(), "unexpected success: {name}");
        assert_eq!(fs::read_to_string(path).unwrap(), bytes);
        assert!(!dst.join("core.sqlite3").exists());
    }
}

#[test]
fn refuses_symlinks_and_does_not_recreate_a_lost_store() {
    let tmp = tempdir().unwrap();
    let src = tmp.path().join("source");
    let dst = tmp.path().join("stage");
    fixture(&src);
    let report = rehearse(&src, &dst).unwrap();
    fs::rename(dst.join("core.sqlite3"), dst.join("moved")).unwrap();
    assert!(Candidate::open(&dst, &report.id).is_err());
    assert!(!dst.join("core.sqlite3").exists());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(dst.join("moved"), dst.join("core.sqlite3")).unwrap();
        assert!(Candidate::open(&dst, &report.id).is_err());
        std::os::unix::fs::symlink(src.join("threads/t"), src.join("threads/alias")).unwrap();
        assert!(rehearse(&src, &tmp.path().join("other")).is_err());
    }
}

#[test]
fn candidate_identity_survives_database_loss_and_rejects_a_swapped_marker() {
    use kun_manager_storage::Writer;
    let tmp = tempdir().unwrap();
    let src = tmp.path().join("source");
    let dst = tmp.path().join("candidate");
    let other = tmp.path().join("other");
    fixture(&src);
    let report = rehearse(&src, &dst).unwrap();
    let marker = dst.join(".kun-native-store");
    let saved = fs::read(&marker).unwrap();
    assert_eq!(saved, report.id.as_bytes());
    rehearse(&src, &other).unwrap();
    fs::copy(other.join(".kun-native-store"), &marker).unwrap();
    assert!(Candidate::open(&dst, &report.id).is_err());
    assert!(Writer::open(&dst, &report.id).is_err());
    fs::remove_file(&marker).unwrap();
    assert!(Writer::open(&dst, &report.id).is_err());
    fs::write(&marker, &saved).unwrap();
    Candidate::open(&dst, &report.id).unwrap().verify().unwrap();
    fs::rename(dst.join("core.sqlite3"), dst.join("moved")).unwrap();
    assert!(Writer::open(&dst, &report.id).is_err());
    assert_eq!(fs::read(&marker).unwrap(), saved);
    assert!(!dst.join("core.sqlite3").exists());
}

#[cfg(unix)]
#[test]
fn refuses_aliased_database_or_ownership_file() {
    use kun_manager_storage::Writer;
    let tmp = tempdir().unwrap();
    let src = tmp.path().join("source");
    let dst = tmp.path().join("candidate");
    fixture(&src);
    let report = rehearse(&src, &dst).unwrap();
    for name in ["core.sqlite3", "writer.lock", ".kun-native-store"] {
        let alias = tmp.path().join("alias");
        fs::hard_link(dst.join(name), &alias).unwrap();
        assert!(Writer::open(&dst, &report.id).is_err(), "accepted {name}");
        fs::remove_file(alias).unwrap();
    }
    Writer::open(&dst, &report.id).unwrap().close().unwrap();
}

#[test]
fn refuses_unexpected_schema_and_aliased_sidecars_before_open() -> kun_manager_storage::Result<()> {
    use kun_manager_storage::Writer;
    for name in ["index", "trigger", "-wal", "-shm", "-journal"] {
        let tmp = tempdir()?;
        let src = tmp.path().join("source");
        let dst = tmp.path().join("candidate");
        fixture(&src);
        let id = rehearse(&src, &dst)?.id;
        let original = tmp.path().join("other");
        fs::write(&original, b"do not touch")?;
        match name {
            "index" | "trigger" => {
                let db = rusqlite::Connection::open(dst.join("core.sqlite3"))?;
                db.execute_batch(if name == "index" {
                    "DROP INDEX one_active_turn"
                } else {
                    "CREATE TRIGGER stale BEFORE DELETE ON leases BEGIN SELECT RAISE(IGNORE); END;"
                })?;
            }
            _ => fs::hard_link(&original, dst.join(format!("core.sqlite3{name}")))?,
        }
        assert!(Candidate::open(&dst, &id).is_err(), "read accepted {name}");
        assert!(Writer::open(&dst, &id).is_err(), "write accepted {name}");
        assert_eq!(fs::read(&original)?, b"do not touch");
    }
    Ok(())
}
