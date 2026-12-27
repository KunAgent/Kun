use kun_manager_storage::{rehearse, Candidate, Flavor, Result, Writer};
use rusqlite::Connection;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};
use tempfile::tempdir;

fn hash(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}
fn descriptor(provider: &str) -> Value {
    let sum = hash("fixed-prefix");
    let prefix = if provider == "codex" {
        String::new()
    } else {
        format!(r#""provider":"{provider}","#)
    };
    let identity = format!(
        r#"{{{prefix}"sessionId":"s","cutoff":"c","files":[{{"sessionId":"s","byteLength":12,"sha256":"{sum}"}}]}}"#
    );
    json!({"provider":provider,"parserVersion":1,"id":format!("history_{}",&hash(&identity)[..32]),
        "sessionId":"s","title":"historical","workspace":"/offline","createdAt":"then","cutoffTurnId":"c",
        "files":[{"path":"/not-present/source.jsonl","sessionId":"s","recordCount":1,"byteLength":12,"sha256":sum}]})
}
fn write(path: &Path, v: &Value) -> Result<()> {
    fs::write(path, v.to_string())?;
    Ok(())
}
fn fixture(root: &Path, issue: &str) -> Result<()> {
    let folder = root.join("history-references");
    fs::create_dir_all(folder.join("requests"))?;
    let thread = root.join("threads/t");
    fs::create_dir_all(&thread)?;
    let mut first = descriptor("claude-code");
    let second = descriptor("codex");
    let id = first["id"].clone();
    let mut meta = json!({"id":"t","title":"t","mode":"agent","status":"idle","turns":[],"workspace":"/offline",
        "model":"m","createdAt":"then","updatedAt":"then","historyRefId":id});
    let mut session = json!({"threadId":"t","turnId":"","startedAt":"then","updatedAt":"then","closed":true,
        "historyRefId":id,"workspace":"/offline","items":[],"events":[]});
    let mut request = json!({"threadId":"t","referenceId":id,"requestHash":hash("create"),"completed":true,
        "request":{"workspace":"/offline","model":"m","mode":"agent"}});
    let key = |doc: &Value| folder.join(format!("{}.json", hash(doc["id"].as_str().unwrap())));
    match issue {
        "cutoff" => first["cutoffTurnId"] = json!("other"),
        "fingerprint" => first["files"][0]["byteLength"] = json!(1),
        "provider" => first["provider"] = json!("codex"),
        "leaked-body" => first["messages"] = json!(["unexpected"]),
        "ambiguous-reservation" => write(
            &folder.join(format!("requests/{}.json", hash("other"))),
            &request,
        )?,
        "cross-request" => request["referenceId"] = second["id"].clone(),
        "cross-session" => session["historyRefId"] = second["id"].clone(),
        "cross-thread" => meta["historyRefId"] = second["id"].clone(),
        "missing-thread" => request["threadId"] = json!("other"),
        "deleted" => {
            request["deleted"] = json!(true);
            request.as_object_mut().unwrap().remove("request");
        }
        "unlinked" => {
            meta.as_object_mut().unwrap().remove("historyRefId");
        }
        "empty-session-items" => session["items"] = json!([{}]),
        "cross-message" => {
            meta["turns"] = json!([{"id":"one","threadId":"t","createdAt":"then","status":"completed","prompt":"x"}]);
            session["turnId"] = json!("one");
            write(
                &thread.join("messages.jsonl"),
                &json!({"threadId":"t","turnId":"one","id":"u","kind":"user_message",
                "role":"user","status":"completed","text":"x","createdAt":"then","historyRefId":second["id"]}),
            )?;
        }
        "missing" | "wrong-name" | "" => (),
        _ => unreachable!(),
    }
    if issue == "wrong-name" {
        write(&folder.join(format!("{}.json", hash("other"))), &first)?;
    } else if issue != "missing" {
        write(&key(&first), &first)?;
    }
    write(&key(&second), &second)?;
    write(
        &folder.join(format!("requests/{}.json", hash("key"))),
        &request,
    )?;
    write(&thread.join("thread.json"), &meta)?;
    write(&thread.join("session.json"), &session)
}

#[test]
fn rejects_cross_branch_or_ambiguous_source_before_publication() -> Result<()> {
    for issue in [
        "missing",
        "wrong-name",
        "cutoff",
        "fingerprint",
        "provider",
        "leaked-body",
        "ambiguous-reservation",
        "cross-request",
        "cross-session",
        "cross-thread",
        "cross-message",
        "missing-thread",
        "deleted",
        "unlinked",
        "empty-session-items",
    ] {
        let tmp = tempdir()?;
        let src = tmp.path().join("export");
        fixture(&src, issue)?;
        let stage = tmp.path().join("candidate");
        assert!(rehearse(&src, &stage).is_err(), "accepted {issue}");
        assert!(!stage.join("core.sqlite3").exists());
    }
    Ok(())
}

#[test]
fn closed_initial_session_round_trips_but_branch_cannot_execute() -> Result<()> {
    let tmp = tempdir()?;
    let src = tmp.path().join("export");
    fixture(&src, "")?;
    let stage = tmp.path().join("candidate");
    let r = rehearse(&src, &stage)?;
    assert_eq!(
        (
            r.history.branches,
            r.history.references,
            r.history.completed
        ),
        (1, 2, 1)
    );
    let db = Candidate::open(&stage, &r.id)?;
    db.verify()?;
    let session = db.session("t")?.unwrap();
    assert_eq!(session["turnId"], "");
    assert_eq!(session["historyRefId"], descriptor("claude-code")["id"]);
    let writer = Writer::open(&stage, &r.id)?;
    let worker = writer.register_runtime(Flavor::Production, "worker")?;
    assert!(writer.acquire_thread("t", &worker).is_err());
    writer.close()
}

#[test]
fn offline_audit_rechecks_reservations_and_session_binding_after_reopen() -> Result<()> {
    for sql in ["DELETE FROM history_documents WHERE reserved_thread='t'",
        "UPDATE history_documents SET body=json_set(body,'$.title','changed') WHERE reference_id IS NOT NULL",
        "UPDATE sessions SET body=json_set(body,'$.historyRefId','wrong')"] {
        let tmp=tempdir()?;
        let src=tmp.path().join("export");
        fixture(&src,"")?;
        let stage=tmp.path().join("candidate");
        let r=rehearse(&src,&stage)?;
        let db=Connection::open(stage.join("core.sqlite3"))?;
        assert!(db.execute(sql,[])?>0);
        drop(db);
        assert!(Candidate::open(&stage,&r.id)?.verify().is_err(),"missed {sql}");
    }
    Ok(())
}
