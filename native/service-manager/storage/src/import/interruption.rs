use super::*;
use tempfile::tempdir;

fn fixture(root: &Path) -> Result<PathBuf> {
    let path = root.join("threads/t");
    fs::create_dir_all(&path)?;
    let file = path.join("thread.json");
    fs::write(&file,serde_json::json!({"id":"t","title":"test","mode":"agent","workspace":"offline","model":"test","createdAt":"now","updatedAt":"now","status":"idle","turns":[]}).to_string())?;
    Ok(file)
}

#[test]
fn cancellation_only_exposes_fully_published_candidates() -> Result<()> {
    use Stage::*;
    for point in [
        Preflight, Created, Importing, Imported, Verifying, Prepared, Linked, Published,
    ] {
        let temp = tempdir()?;
        let source = temp.path().join("source");
        let path = fixture(&source)?;
        let original = fs::read(&path)?;
        let dir = temp.path().join("interrupted");
        let error = run(&source, &dir, |p| {
            if p == point {
                Err("cancel".into())
            } else {
                Ok(())
            }
        })
        .unwrap_err();
        assert_eq!(error.to_string(), "cancel");
        assert_eq!(original, fs::read(&path)?);
        let core = dir.join("core.sqlite3");
        assert_eq!(core.exists(), matches!(point, Linked | Published));
        if point == Preflight {
            assert!(!dir.exists());
        } else {
            assert!(dir.join(".kun-native-store").is_file());
            assert!(rehearse(&source, &dir).is_err());
        }
        if core.exists() {
            let id = fs::read_to_string(dir.join(MARKER))?;
            if point == Published {
                Candidate::open(&dir, &id)?.verify()?;
            } else {
                assert!(Candidate::open(&dir, &id).is_err());
                assert!(Writer::open(&dir, &id).is_err());
            }
        }
        let retry = temp.path().join("retry");
        let report = rehearse(&source, &retry)?;
        let db = Candidate::open(&retry, &report.id)?;
        db.verify()?;
        assert_eq!(db.thread("t")?, Some(serde_json::from_slice(&original)?));
    }
    Ok(())
}

#[test]
fn last_check_detects_changed_source_and_refuses_to_clobber_target() -> Result<()> {
    for race in ["modify", "remove", "add", "marker", "competing target"] {
        let temp = tempdir()?;
        let source = temp.path().join("source");
        let file = fixture(&source)?;
        let stage = temp.path().join("candidate");
        let dest = stage.join("core.sqlite3");
        let result = run(&source, &stage, |point| {
            if point == Stage::Prepared {
                match race {
                    "modify" => fs::write(&file, b"{}")?,
                    "remove" => fs::remove_file(&file)?,
                    "add" => fs::write(file.with_file_name("messages.jsonl"), b"")?,
                    "marker" => fs::write(stage.join(MARKER), b"other")?,
                    _ => fs::write(&dest, b"untouched")?,
                }
            }
            Ok(())
        });
        assert!(result.is_err(), "accepted {race}");
        if race == "competing target" {
            assert_eq!(fs::read(&dest)?, b"untouched");
        } else {
            assert!(!dest.exists());
        }
    }
    Ok(())
}

#[test]
fn final_publication_never_accepts_unexpected_staging_contents() -> Result<()> {
    for name in [
        "import.partial",
        "core.sqlite3-wal",
        "core.sqlite3-shm",
        "core.sqlite3-journal",
        "writer.lock",
    ] {
        let temp = tempdir()?;
        let source = temp.path().join("source");
        fixture(&source)?;
        let stage = temp.path().join("candidate");
        let result = run(&source, &stage, |point| {
            if point == Stage::Prepared {
                let path = stage.join(name);
                if name == "writer.lock" {
                    fs::rename(&path, stage.join("old.lock"))?;
                }
                fs::write(path, b"unrelated")?;
            }
            Ok(())
        });
        assert!(result.is_err(), "published after {name} changed");
        assert!(!stage.join("core.sqlite3").exists());
    }
    Ok(())
}

#[test]
fn transient_metadata_log_cannot_hide_a_legacy_thread() -> Result<()> {
    let tmp = tempdir()?;
    let source = tmp.path().join("source");
    let path = fixture(&source)?;
    let log = path.with_file_name("metadata.jsonl");
    let dst = tmp.path().join("stage");
    let result = run(&source, &dst, |point| {
        match point {
            Stage::Importing => fs::write(&log, b"transient")?,
            Stage::Imported => fs::remove_file(&log)?,
            _ => (),
        }
        Ok(())
    });
    match result {
        Err(_) => assert!(!dst.join("core.sqlite3").exists()),
        Ok(report) => {
            let db = Candidate::open(&dst, &report.id)?;
            assert_eq!(
                db.thread("t")?,
                Some(serde_json::from_slice(&fs::read(path)?)?)
            );
        }
    }
    Ok(())
}

#[test]
fn publication_rechecks_payloads_outside_sqlite() -> Result<()> {
    for attack in ["rewrite", "remove", "link"] {
        let tmp = tempdir()?;
        let source = tmp.path().join("source");
        fixture(&source)?;
        let dir = source.join("artifacts");
        fs::create_dir(&dir)?;
        let bytes = b"payload\n";
        let id = format!("art_{}", &digest(bytes)[..24]);
        let doc =
            serde_json::json!({"id":id, "byteSize":bytes.len(), "lineCount":1,"createdAt":"now"});
        fs::write(dir.join(format!("{id}.json")), doc.to_string())?;
        let file = PathBuf::from("artifacts").join(format!("{id}.bin"));
        fs::write(source.join(&file), bytes)?;
        let dst = tmp.path().join("stage");
        let mut reached = false;
        let result = run(&source, &dst, |point| {
            if point == Stage::Prepared {
                reached = true;
                let path = dst.join(&file);
                match attack {
                    "rewrite" => fs::write(path, b"changed\n")?,
                    "remove" => fs::remove_file(path)?,
                    _ => fs::hard_link(path, tmp.path().join("alias"))?,
                }
            }
            Ok(())
        });
        assert!(reached);
        assert!(result.is_err(), "published stale payload after {attack}");
        assert!(!dst.join("core.sqlite3").exists());
        assert_eq!(fs::read(source.join(file))?, bytes);
    }
    Ok(())
}
