//! Explicit offline import only. No default path and no production activation.
use kun_manager_storage::{rehearse, Candidate, Result};
use std::{env, path::PathBuf};

fn main() -> Result<()> {
    let mut args = env::args_os().skip(1);
    let (Some(source), Some(dest), None) = (args.next(), args.next(), args.next()) else {
        return Err("usage: rehearse <offline-thread-export> <new-private-directory>".into());
    };
    let dest = PathBuf::from(dest);
    let report = rehearse(&PathBuf::from(source), &dest)?;
    Candidate::open(&dest, &report.id)?.verify()?;
    println!("{}", serde_json::to_string(&report)?);
    Ok(())
}
