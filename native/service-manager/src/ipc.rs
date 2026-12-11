use crate::backend::BackendManager;
use crate::json::{self, AppOwnerFields};
use crate::sys;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Write};
use std::os::unix::io::RawFd;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const OWNER_LOSS_EXIT_DEADLINE: Duration = Duration::from_secs(45);

#[derive(Clone)]
pub struct ParentIpcWriter {
    file: Arc<Mutex<File>>,
}

impl ParentIpcWriter {
    pub fn send_line(&self, line: &str) -> io::Result<()> {
        let mut guard = self.file.lock().unwrap();
        guard.write_all(line.as_bytes())?;
        if !line.ends_with('\n') {
            guard.write_all(b"\n")?;
        }
        guard.flush()
    }
}

pub struct ParentIpcChannel {
    reader: BufReader<File>,
    pub writer: ParentIpcWriter,
    owner: AppOwnerFields,
}

impl ParentIpcChannel {
    /// Connects to Node's POSIX IPC socket (`NODE_CHANNEL_FD`) and blocks until the
    /// parent grants startup after recording the gateway PID in its reservation.
    pub fn connect_and_wait_for_start(
        fd: RawFd,
        owner: AppOwnerFields,
        owner_raw: &str,
    ) -> io::Result<Option<Self>> {
        sys::set_cloexec(fd, true)?;
        let (reader_file, writer_file) = sys::split_fd_reader_writer(fd)?;
        let writer = ParentIpcWriter { file: Arc::new(Mutex::new(writer_file)) };
        writer.send_line(&format!(r#"{{"type":"kun-manager-owner-ready","owner":{owner_raw}}}"#))?;

        let mut reader = BufReader::new(reader_file);
        let mut line = String::new();
        loop {
            line.clear();
            let n = reader.read_line(&mut line)?;
            if n == 0 || sys::termination_signaled() {
                return Ok(None);
            }
            let trimmed = line.trim_end_matches(['\r', '\n']);
            if trimmed.is_empty() {
                continue;
            }
            let bytes = trimmed.as_bytes();
            if !json::message_matches_owner(bytes, &owner) {
                continue;
            }
            match json::extract_string(bytes, "type").as_deref() {
                Some("kun-manager-start") => {
                    return Ok(Some(Self { reader, writer, owner }));
                }
                Some("kun-manager-stop") => {
                    return Ok(None);
                }
                _ => {}
            }
        }
    }

    pub fn spawn_reader(mut self, manager: Arc<BackendManager>, owner_lost: Arc<AtomicBool>) {
        let _ = thread::Builder::new()
            .name("kun-parent-ipc".into())
            .stack_size(512 * 1024)
            .spawn(move || {
                let mut line = String::new();
                loop {
                    line.clear();
                    match self.reader.read_line(&mut line) {
                        Ok(0) | Err(_) => {
                            owner_lost.store(true, Ordering::SeqCst);
                            arm_owner_loss_deadline();
                            manager.request_shutdown_flag();
                            break;
                        }
                        Ok(_) => {
                            let trimmed = line.trim_end_matches(['\r', '\n']);
                            if trimmed.is_empty() {
                                continue;
                            }
                            let bytes = trimmed.as_bytes();
                            match json::extract_string(bytes, "type").as_deref() {
                                Some("kun-manager-stop") if json::message_matches_owner(bytes, &self.owner) => {
                                    manager.request_shutdown_flag();
                                    break;
                                }
                                Some("kun-hosted-runtime-start") => {
                                    let req_id = json::extract_u64(bytes, "requestId");
                                    let owned_line = trimmed.to_string();
                                    let mgr = Arc::clone(&manager);
                                    let writer = self.writer.clone();
                                    let _ = thread::Builder::new()
                                        .name("kun-hosted-start".into())
                                        .stack_size(512 * 1024)
                                        .spawn(move || {
                                            if let Err(err) = mgr.send_hosted_runtime_start(req_id, &owned_line) {
                                                let id_field = req_id
                                                    .map(|id| format!(r#","requestId":{id}"#))
                                                    .unwrap_or_default();
                                                let _ = writer.send_line(&format!(
                                                    r#"{{"type":"kun-hosted-runtime-error"{id_field},"message":{}}}"#,
                                                    json::escape_string(&err)
                                                ));
                                            }
                                        });
                                }
                                Some("kun-hosted-runtime-stop") => {
                                    let req_id = json::extract_u64(bytes, "requestId");
                                    match manager.forward_hosted_runtime_stop(trimmed) {
                                        Ok(true) => {}
                                        Ok(false) => {
                                            let id_field = req_id
                                                .map(|id| format!(r#","requestId":{id}"#))
                                                .unwrap_or_default();
                                            let _ = self.writer.send_line(&format!(
                                                r#"{{"type":"kun-hosted-runtime-stopped"{id_field}}}"#
                                            ));
                                        }
                                        Err(err) => {
                                            let id_field = req_id
                                                .map(|id| format!(r#","requestId":{id}"#))
                                                .unwrap_or_default();
                                            let _ = self.writer.send_line(&format!(
                                                r#"{{"type":"kun-hosted-runtime-error"{id_field},"message":{}}}"#,
                                                json::escape_string(&err)
                                            ));
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                }
            });
    }
}

fn arm_owner_loss_deadline() {
    let _ = thread::Builder::new()
        .name("kun-owner-deadline".into())
        .stack_size(256 * 1024)
        .spawn(|| {
            thread::sleep(OWNER_LOSS_EXIT_DEADLINE);
            let _ = io::stderr().write_all(
                b"kun native Manager owner-loss cleanup did not finish within 45000ms; exiting\n",
            );
            std::process::exit(75);
        });
}
