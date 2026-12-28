//! Closed, synthetic inputs only. Refuse a partial erase even if both the JSON
//! and the SQLite file are individually valid.
use kun_manager_storage::{rehearse, Candidate, Result};
use rusqlite::Connection;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};
use tempfile::tempdir;

const AT: &str = "2025-01-02T03:04:05.000Z";
fn hash(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}
fn memory(id: &str) -> Value {
    json!({"id":id,"content":"synthetic","scope":"user","updatedAt":AT,"createdAt":AT})
}
fn write(path: &Path, doc: &Value) -> Result<()> {
    fs::write(path, doc.to_string())?;
    Ok(())
}
fn erased_fixture(src: &Path, issue: &str) -> Result<()> {
    let root = src.join("memory");
    let ops = root.join("lifecycle/erasure-operations");
    fs::create_dir_all(src.join("threads"))?;
    fs::create_dir_all(&ops)?;
    let op = format!("erase_{}", hash(r#"["a",1]"#));
    let mut receipt = json!({"version":1,"memoryId":"a","operationId":op,"expectedRevision":1,
        "visibility":{"id":"a","scope":"user"},"affectedIds":["a","b"],"preparedAt":AT});
    let barrier = |id: &str| {
        json!({"memoryId":id,"scopeHash":hash("scope"),"at":AT,
        "operationId":op,"erased":true,"contentHashes":[hash("test")],"sourceHashes":[]})
    };
    let mut ledger = json!({"version":1,"barriers":[barrier("a"),barrier("b")]});
    let mut file = hash(&op);
    let mut retained = memory("A_retained"); // sorts before the ledger
    match issue {
        "partial" => receipt["affectedIds"] = json!(["a"]),
        "duplicate" => receipt["affectedIds"] = json!(["a", "b", "a"]),
        "wrong-target" => receipt["visibility"]["id"] = json!("b"),
        "wrong-revision" => receipt["expectedRevision"] = json!(2),
        "wrong-file" => file = hash("other"),
        "bad-hash" => ledger["barriers"][0]["scopeHash"] = json!("invalid"),
        "wrong-op" => ledger["barriers"][1]["operationId"] = json!("other"),
        "ambiguous" => ledger["barriers"][1] = barrier("a"),
        "body-in-receipt" => receipt["content"] = json!("must not be stored"),
        "still-present" => {
            let mut removed = memory("b");
            removed["deletedAt"] = json!(AT);
            write(&root.join("b.json"), &removed)?;
        }
        "derived" => retained["supersedes"] = json!("b"),
        "misnamed" => retained["id"] = json!("a"),
        "deleted-without-barrier" => retained["deletedAt"] = json!(AT),
        "missing-receipt" | "prepared-only" | "" => (),
        _ => unreachable!(),
    }
    if issue != "missing-receipt" {
        write(&ops.join(format!("{file}.json")), &receipt)?;
    }
    if issue != "prepared-only" {
        write(&root.join("lifecycle/barriers.json"), &ledger)?;
    }
    write(&root.join("A_retained.json"), &retained)
}

#[test]
fn incomplete_or_misbound_erasure_never_publishes() -> Result<()> {
    for issue in [
        "missing-receipt",
        "prepared-only",
        "partial",
        "duplicate",
        "wrong-op",
        "ambiguous",
        "wrong-target",
        "wrong-file",
        "bad-hash",
        "body-in-receipt",
        "misnamed",
        "still-present",
        "derived",
        "deleted-without-barrier",
        "wrong-revision",
    ] {
        let tmp = tempdir()?;
        let src = tmp.path().join("source");
        erased_fixture(&src, issue)?;
        let stage = tmp.path().join("stage");
        assert!(rehearse(&src, &stage).is_err(), "accepted {issue}");
        assert!(!stage.join("core.sqlite3").exists());
    }
    Ok(())
}

#[test]
fn memory_audit_detects_loss_of_the_entire_ledger_or_changed_record() -> Result<()> {
    for sql in ["DELETE FROM memory_documents WHERE path LIKE 'lifecycle/%'",
        "UPDATE memory_documents SET body=json_set(body,'$.content','changed') WHERE path='A_retained.json'"] {
        let tmp = tempdir()?;
        let src = tmp.path().join("source");
        erased_fixture(&src,"")?;
        let stage = tmp.path().join("stage");
        let report = rehearse(&src,&stage)?;
        assert_eq!((report.memory.records,report.memory.erased,report.memory.receipts),(1,2,1));
        Candidate::open(&stage,&report.id)?.verify()?;
        let db = Connection::open(stage.join("core.sqlite3"))?;
        db.execute_batch(sql)?;
        drop(db);
        let err = Candidate::open(&stage,&report.id)?.verify().unwrap_err();
        assert!(err.to_string().contains("inventory changed"),"{err}");
    }
    Ok(())
}

#[test]
fn memory_index_cannot_restore_a_forgotten_or_stale_record() -> Result<()> {
    for (sql, expected) in [
        (
            "INSERT INTO memory_fts VALUES('b','obsolete')",
            "stale memory search entry",
        ),
        (
            "INSERT INTO memory_records VALUES('b','{}','active','x')",
            "missing canonical record",
        ),
        (
            "INSERT INTO memory_records VALUES('A_retained','{}','active','x')",
            "differs from canonical",
        ),
    ] {
        let tmp = tempdir()?;
        let src = tmp.path().join("source");
        erased_fixture(&src, "")?;
        fs::create_dir(src.join("domains"))?;
        let path = src.join("domains/memory-index.sqlite");
        let index = Connection::open(&path)?;
        index.execute_batch("CREATE TABLE memory_index_meta(key TEXT, value TEXT);
            INSERT INTO memory_index_meta VALUES('schema_version','2');
            CREATE TABLE memory_records(id TEXT PRIMARY KEY,record_json TEXT,lifecycle TEXT,search_tokens TEXT);
            CREATE TABLE memory_sources(memory_id TEXT);
            CREATE TABLE memory_reconciliation(key TEXT);
            CREATE VIRTUAL TABLE memory_fts USING fts5(memory_id UNINDEXED,search_tokens);")?;
        index.execute_batch(sql)?;
        drop(index);
        let bytes = fs::read(&path)?;
        let stage = tmp.path().join("stage");
        let failure = rehearse(&src, &stage).unwrap_err();
        assert!(failure.to_string().contains(expected), "{failure}");
        assert!(!stage.join("core.sqlite3").exists());
        assert_eq!(fs::read(path)?, bytes);
    }
    Ok(())
}
