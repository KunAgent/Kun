use kun_manager_storage::{rehearse, Candidate, Result};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{fs, path::Path};
use tempfile::tempdir;

const NOW: &str = "2025-01-02T03:04:05.000Z";
fn source(src: &Path) -> Result<()> {
    let dir = src.join("threads/t");
    fs::create_dir_all(&dir)?;
    fs::write(dir.join("thread.json"),json!({"id":"t","model":"test","workspace":"elsewhere","mode":"plan","title":"t","status":"idle","createdAt":NOW,"updatedAt":NOW,
      "turns":[{"id":"one","threadId":"t","prompt":"input","status":"completed","createdAt":NOW}]}).to_string())?;
    fs::write(dir.join("messages.jsonl"),json!({"id":"u","threadId":"t","turnId":"one","kind":"user_message","role":"user","text":"input","status":"completed","createdAt":NOW}).to_string())?;
    Ok(())
}

#[test]
fn incomplete_or_misbound_data_is_not_a_verified_candidate() -> Result<()> {
    for bad in [
        "invalid_generation",
        "missing_payload",
        "missing_queued_user",
        "ambiguous_id",
        "unrecognized_visibility",
        "dangling_artifact",
        "foreign_session",
    ] {
        let tmp = tempdir()?;
        let src = tmp.path().join("source");
        source(&src)?;
        let dir = src.join("threads/t");
        let messages = dir.join("messages.jsonl");
        let item = fs::read_to_string(&messages)?;
        match bad {
            "invalid_generation"=>fs::write(dir.join("messages.jsonl.generation"),"-".repeat(36))?,
            "missing_payload"=>fs::write(&messages,item.replace("\"text\":", "\"attachmentIds\":[\"att_111111111111111111111111\"],\"text\":"))?,
            "missing_queued_user"=>{
                let p=dir.join("thread.json");
                fs::write(&p,fs::read_to_string(&p)?.replace("completed","queued"))?;
                fs::write(&messages,"")?;
            },
            "ambiguous_id"=>fs::write(&messages,format!("{item}\n{}",item.replace("user_message","assistant_text").replace("\"user\"","\"assistant\"")))?,
            "unrecognized_visibility"=>fs::write(&messages,item.replace("user_message","new_private_record"))?,
            "dangling_artifact"=>fs::write(&messages,item.replace("\"text\":", "\"output\":{\"artifactId\":\"art_111111111111111111111111\"},\"text\":"))?,
            _=>fs::write(dir.join("session.json"),json!({"threadId":"t","turnId":"orphan","closed":true,"startedAt":NOW,"updatedAt":NOW,"items":[],"events":[]}).to_string())?,
        }
        let dst = tmp.path().join("stage");
        assert!(rehearse(&src, &dst).is_err(), "accepted {bad}");
        assert!(!dst.join("core.sqlite3").exists());
    }
    Ok(())
}

#[test]
fn copies_verified_payloads_without_hardlinking_and_detects_corruption() -> Result<()> {
    let tmp = tempdir()?;
    let src = tmp.path().join("source");
    source(&src)?;
    let content = "测试内容\n";
    let sum = format!("{:x}", Sha256::digest(content.as_bytes()));
    let id = format!("att_{}", &sum[..24]);
    let bin = format!("attachments/{id}.bin");
    let meta = src.join(format!("attachments/{id}.json"));
    fs::create_dir(src.join("attachments"))?;
    fs::write(src.join(&bin), content)?;
    let path = src.join("threads/t/messages.jsonl");
    let mut item: serde_json::Value = serde_json::from_slice(&fs::read(&path)?)?;
    item["attachmentIds"] = json!([id]);
    fs::write(path, item.to_string())?;
    let doc = json!({"id":id,"hash":sum,"name":"文档","mimeType":"text/plain","kind":"document","byteSize":content.len(),"threadIds":["other"],"workspaces":[],"createdAt":NOW,"updatedAt":NOW});
    fs::write(&meta, doc.to_string())?;
    assert!(rehearse(&src, &tmp.path().join("out-of-scope")).is_err());
    fs::write(&meta, doc.to_string().replace("\"other\"", "\"t\""))?;
    let dst = tmp.path().join("stage");
    let report = rehearse(&src, &dst)?;
    let db = Candidate::open(&dst, &report.id)?;
    db.verify()?;
    fs::write(dst.join(&bin), "corrupt")?;
    assert!(db.verify().is_err());
    assert_eq!(fs::read_to_string(src.join(&bin))?, content);
    fs::write(src.join(&bin), "damaged")?;
    assert!(rehearse(&src, &tmp.path().join("damaged")).is_err());
    Ok(())
}

#[test]
fn queued_input_requires_exact_durable_proof() -> Result<()> {
    for mode in ["extra_private", "only_live", "extra_live", "valid"] {
        let temp = tempdir()?;
        let src = temp.path().join("legacy");
        source(&src)?;
        let dir = src.join("threads/t");
        let thread = dir.join("thread.json");
        fs::write(
            &thread,
            fs::read_to_string(&thread)?.replace("completed", "queued"),
        )?;
        let messages = dir.join("messages.jsonl");
        let user = fs::read_to_string(&messages)?;
        let extra = json!({"threadId":"t","turnId":"one","id":"second","kind":"goal_context","role":"system","status":"completed","createdAt":NOW,"text":"private"});
        match mode {
            "extra_private" => fs::write(&messages, format!("{user}\n{extra}"))?,
            "only_live" | "extra_live" => {
                let item = if mode == "only_live" {
                    fs::write(&messages, "")?;
                    serde_json::from_str(&user)?
                } else {
                    extra
                };
                fs::write(
                    dir.join("live-items.json"),
                    json!({"version":1,"entries":[{"representedSeq":0,"item":item}]}).to_string(),
                )?;
            }
            _ => (),
        }
        let dst = temp.path().join("stage");
        let result = rehearse(&src, &dst);
        assert_eq!(result.is_ok(), mode == "valid", "{mode}: {result:?}");
        assert_eq!(dst.join("core.sqlite3").exists(), mode == "valid");
    }
    Ok(())
}

#[test]
fn decision_history_is_preserved_without_accepting_impossible_states() -> Result<()> {
    for (kind, statuses) in [
        ("approval", ["allowed", "denied", "expired"]),
        ("user_input", ["submitted", "cancelled", "timeout"]),
    ] {
        for status in statuses.into_iter().chain(["completed", "running"]) {
            let temp = tempdir()?;
            let src = temp.path().join("legacy");
            source(&src)?;
            let mut row = json!({"threadId":"t","turnId":"one","id":"decision","kind":kind,"role":"tool","status":status,"createdAt":NOW});
            if kind == "approval" {
                row["approvalId"] = json!("request");
                row["toolName"] = json!("offline");
                row["summary"] = json!("history");
            } else {
                row["inputId"] = json!("request");
                row["prompt"] = json!("question");
                row["questions"] = json!([]);
            }
            fs::write(src.join("threads/t/messages.jsonl"), row.to_string())?;
            let dst = temp.path().join("candidate");
            let result = rehearse(&src, &dst);
            if statuses.contains(&status) {
                let db = Candidate::open(&dst, &result?.id)?;
                assert_eq!(db.items("t", None, 2, 4096)?.items, vec![row]);
            } else {
                assert!(result.is_err(), "{kind}: {status}");
            }
        }
    }
    Ok(())
}

#[test]
fn scoped_windows_do_not_include_private_history_or_advance_on_unknown_cursors() -> Result<()> {
    use kun_manager_storage::Window;
    let tmp = tempdir()?;
    let src = tmp.path().join("legacy");
    source(&src)?;
    let dir = src.join("threads/t");
    let p = dir.join("messages.jsonl");
    let first = fs::read_to_string(&p)?;
    let mut log = format!("{first}\n");
    for (id, call) in [("a", "c1"), ("b", "c2"), ("c", "c1")] {
        let v = json!({"id":id,"threadId":"t","turnId":"one","kind":"tool_result","role":"tool","status":"completed","callId":call,"toolName":"example","toolKind":"tool_call","output":{"text":"示例"},"createdAt":NOW});
        log += &format!("{v}\n");
    }
    let hidden = json!({"threadId":"t","turnId":"one","id":"private","kind":"goal_context","role":"system","status":"completed","text":"secret","createdAt":NOW});
    fs::write(&p, format!("{log}{hidden}\n"))?;
    let stage = tmp.path().join("candidate");
    let id = rehearse(&src, &stage)?.id;
    let db = Candidate::open(&stage, &id)?;
    let window = |before: Option<&str>,
                  turn: Option<&str>,
                  call: Option<&str>,
                  limit: usize|
     -> Result<(Vec<String>, bool)> {
        let result = db.window(
            "t",
            Window {
                before,
                turn,
                call,
                limit,
            },
        )?;
        let ids = result
            .items
            .iter()
            .map(|v| v["id"].as_str().unwrap().to_owned())
            .collect();
        Ok((ids, result.has_older))
    };
    for cursor in [None, Some("private"), Some("unknown")] {
        assert_eq!(
            window(cursor, None, None, 2)?,
            (vec!["b".into(), "c".into()], true)
        );
    }
    assert_eq!(
        window(Some("b"), None, None, 2)?,
        (vec!["u".into(), "a".into()], false)
    );
    assert_eq!(window(Some("u"), None, None, 2)?, (vec![], false));
    assert_eq!(window(None, Some("other"), None, 2)?, (vec![], false));
    assert_eq!(
        window(Some("b"), Some("one"), Some("c1"), 2)?,
        (vec!["a".into(), "c".into()], false)
    );
    assert_eq!(
        window(Some("c"), Some("one"), Some("c1"), 1)?,
        (vec!["a".into()], false)
    );
    assert!(window(None, None, Some("c1"), 2).is_err());
    assert!(window(None, None, None, 0).is_err());
    assert!(window(None, None, None, 501).is_err());
    Ok(())
}

#[test]
fn sealed_domains_never_read_or_create_wal_sidecars() -> Result<()> {
    let tmp = tempdir()?;
    let src = tmp.path().join("export");
    source(&src)?;
    fs::create_dir(src.join("domains"))?;
    let name = "domains/rooms.sqlite";
    let source_db = src.join(name);
    let rooms = rusqlite::Connection::open(&source_db)?;
    rooms.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA user_version=5;
        CREATE TABLE room_documents(data TEXT); CREATE TABLE room_events(seq INTEGER);
        CREATE TABLE room_requests(id TEXT); CREATE TABLE room_metadata(key TEXT);
        INSERT INTO room_documents VALUES('stable');",
    )?;
    drop(rooms);
    let original = fs::read(&source_db)?;
    #[cfg(unix)]
    let stage = tmp.path().join("演练%3F ?#");
    #[cfg(not(unix))]
    let stage = tmp.path().join("演练%3F #");
    let report = rehearse(&src, &stage)?;
    let db = Candidate::open(&stage, &report.id)?;
    db.verify()?;
    let copies = stage.join("domains");
    assert_eq!(copies.read_dir()?.count(), 1, "read created files");
    // The inventory count and the main database bytes both stay the same
    // across this uncheckpointed update. Consulting the WAL is not allowed.
    let editor = rusqlite::Connection::open(stage.join(name))?;
    editor.execute_batch("UPDATE room_documents SET data='not sealed'")?;
    assert_eq!(fs::read(stage.join(name))?, original);
    assert!(
        db.verify().is_err(),
        "verified bytes and SQLite view differ"
    );
    drop(editor);
    assert!(db.verify().is_err());
    assert_eq!(fs::read(source_db)?, original);
    Ok(())
}
