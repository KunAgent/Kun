use crate::http::probe_backend_idle_eligible;
use crate::ipc::ParentIpcWriter;
use crate::json::{self, AppOwnerFields};
use crate::sys;
use std::collections::HashSet;
use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const READY_PREFIX: &str = "KUN_MANAGER_READY ";
const BACKEND_START_TIMEOUT: Duration = Duration::from_secs(30);
const NORMAL_STOP_GRACE: Duration = Duration::from_secs(15);
const OWNER_LOSS_STOP_GRACE: Duration = Duration::from_secs(25);

#[derive(Clone)]
pub struct GatewayConfig {
    pub control_dir: PathBuf,
    pub data_dir: PathBuf,
    pub settings_path: PathBuf,
    pub log_path: Option<PathBuf>,
    pub manager_token: String,
    pub instance_id: String,
    pub started_at: String,
    pub service_version: String,
    pub build_id: Option<String>,
    pub capabilities_raw: String,
    pub app_owner_raw: Option<String>,
    pub app_owner: Option<AppOwnerFields>,
    pub reservation_path: Option<String>,
    pub backend_command: String,
    pub backend_args: Vec<String>,
    pub backend_run_as_node: bool,
    pub idle_timeout: Duration,
}

#[derive(Clone)]
struct ActiveBackend {
    generation: u64,
    pid: u32,
    port: u16,
    child: Arc<Mutex<Child>>,
    stdout_closed: Arc<AtomicBool>,
    ipc_tx: Option<Arc<Mutex<File>>>,
}

enum Phase {
    Sleeping,
    Starting,
    Running(ActiveBackend),
    Stopping,
    Shutdown,
}

struct State {
    phase: Phase,
    next_generation: u64,
    in_flight: usize,
    activity_gen: u64,
    last_activity: Instant,
    hosted_runtime_started: bool,
    pending_hosted_starts: HashSet<u64>,
    hosted_runtime_active: bool,
    verified_clean_state: bool,
}

pub struct BackendManager {
    pub config: GatewayConfig,
    inner: Mutex<State>,
    changed: Condvar,
    shutdown_flag: AtomicBool,
    parent_ipc: Option<ParentIpcWriter>,
}

pub struct RunningBackendGuard<'a> {
    manager: &'a BackendManager,
    pub pid: u32,
    pub port: u16,
    record_activity: bool,
}

impl Drop for RunningBackendGuard<'_> {
    fn drop(&mut self) {
        let mut state = self.manager.inner.lock().unwrap();
        state.in_flight = state.in_flight.saturating_sub(1);
        if self.record_activity {
            state.last_activity = Instant::now();
            state.activity_gen = state.activity_gen.wrapping_add(1);
        }
        self.manager.changed.notify_all();
    }
}

pub struct GatewaySnapshot {
    pub backend_state: &'static str,
    pub backend_pid: Option<u32>,
    pub verified_clean_state: bool,
    pub idle_timeout_ms: u64,
}

impl BackendManager {
    pub fn new(config: GatewayConfig, parent_ipc: Option<ParentIpcWriter>, start_clean: bool) -> Arc<Self> {
        Arc::new(Self {
            config,
            inner: Mutex::new(State {
                phase: Phase::Sleeping,
                next_generation: 1,
                in_flight: 0,
                activity_gen: 0,
                last_activity: Instant::now(),
                hosted_runtime_started: false,
                pending_hosted_starts: HashSet::new(),
                hosted_runtime_active: false,
                verified_clean_state: start_clean,
            }),
            changed: Condvar::new(),
            shutdown_flag: AtomicBool::new(false),
            parent_ipc,
        })
    }

    pub fn is_shutting_down(&self) -> bool {
        self.shutdown_flag.load(Ordering::SeqCst)
    }

    pub fn request_shutdown_flag(&self) {
        self.shutdown_flag.store(true, Ordering::SeqCst);
        self.changed.notify_all();
    }

    pub fn snapshot(&self) -> GatewaySnapshot {
        let state = self.inner.lock().unwrap();
        let (backend_state, backend_pid) = match &state.phase {
            Phase::Sleeping => ("sleeping", None),
            Phase::Starting => ("starting", None),
            Phase::Running(active) => ("awake", Some(active.pid)),
            Phase::Stopping => ("stopping", None),
            Phase::Shutdown => ("shutdown", None),
        };
        GatewaySnapshot {
            backend_state,
            backend_pid,
            verified_clean_state: state.verified_clean_state,
            idle_timeout_ms: self.config.idle_timeout.as_millis() as u64,
        }
    }

    /// Acquires an in-flight guard only when the backend is already awake (never wakes Node).
    pub fn try_acquire_if_running(&self) -> Option<RunningBackendGuard<'_>> {
        let mut state = self.inner.lock().unwrap();
        if let Phase::Running(active) = &state.phase {
            let (pid, port) = (active.pid, active.port);
            state.in_flight += 1;
            return Some(RunningBackendGuard { manager: self, pid, port, record_activity: false });
        }
        None
    }

    /// Ensures the Node backend child is running and holds an RAII in-flight guard so
    /// idle retirement waits until the request completes.
    pub fn acquire_running(self: &Arc<Self>) -> Result<RunningBackendGuard<'_>, String> {
        let mut state = self.inner.lock().unwrap();
        loop {
            if self.shutdown_flag.load(Ordering::SeqCst) {
                return Err("Service Manager is shutting down".to_string());
            }
            match &state.phase {
                Phase::Running(active) => {
                    let (pid, port) = (active.pid, active.port);
                    state.in_flight += 1;
                    state.last_activity = Instant::now();
                    state.activity_gen = state.activity_gen.wrapping_add(1);
                    state.verified_clean_state = false;
                    return Ok(RunningBackendGuard { manager: self, pid, port, record_activity: true });
                }
                Phase::Starting | Phase::Stopping => {
                    state.activity_gen = state.activity_gen.wrapping_add(1);
                    state = self.changed.wait(state).unwrap();
                }
                Phase::Shutdown => {
                    return Err("Service Manager is shutting down".to_string());
                }
                Phase::Sleeping => {
                    let generation = state.next_generation;
                    state.next_generation = state.next_generation.wrapping_add(1);
                    state.phase = Phase::Starting;
                    state.activity_gen = state.activity_gen.wrapping_add(1);
                    state.verified_clean_state = false;
                    drop(state);

                    let launched = self.spawn_backend(generation);
                    state = self.inner.lock().unwrap();
                    match launched {
                        Ok(active) => {
                            if self.shutdown_flag.load(Ordering::SeqCst) || matches!(state.phase, Phase::Shutdown) {
                                state.phase = Phase::Stopping;
                                drop(state);
                                stop_active_backend(&active, self.config.app_owner_raw.as_deref(), NORMAL_STOP_GRACE);
                                let mut s = self.inner.lock().unwrap();
                                s.phase = Phase::Shutdown;
                                self.changed.notify_all();
                                return Err("Service Manager is shutting down".to_string());
                            }
                            // EOF can arrive before Running is installed. The reader sets
                            // this flag before taking the same state lock in its exit handler.
                            if active.stdout_closed.load(Ordering::Acquire) {
                                state.phase = Phase::Stopping;
                                drop(state);
                                stop_active_backend(&active, self.config.app_owner_raw.as_deref(), NORMAL_STOP_GRACE);
                                let mut state = self.inner.lock().unwrap();
                                state.phase = Phase::Sleeping;
                                self.changed.notify_all();
                                return Err("Backend exited while becoming ready".to_string());
                            }
                            let (pid, port) = (active.pid, active.port);
                            state.phase = Phase::Running(active);
                            state.in_flight += 1;
                            state.last_activity = Instant::now();
                            state.activity_gen = state.activity_gen.wrapping_add(1);
                            self.changed.notify_all();
                            return Ok(RunningBackendGuard { manager: self, pid, port, record_activity: true });
                        }
                        Err(err) => {
                            if matches!(state.phase, Phase::Starting) {
                                state.phase = Phase::Sleeping;
                            }
                            self.changed.notify_all();
                            return Err(err);
                        }
                    }
                }
            }
        }
    }

    pub fn send_hosted_runtime_start(self: &Arc<Self>, request_id: Option<u64>, raw_line: &str) -> Result<(), String> {
        {
            let mut state = self.inner.lock().unwrap();
            if self.shutdown_flag.load(Ordering::SeqCst) || matches!(state.phase, Phase::Shutdown) {
                return Err("Service Manager is shutting down".to_string());
            }
            if let Some(id) = request_id {
                state.pending_hosted_starts.insert(id);
            }
            state.hosted_runtime_active = true;
            state.last_activity = Instant::now();
            state.activity_gen = state.activity_gen.wrapping_add(1);
        }
        let result = (|| -> Result<(), String> {
            let _guard = self.acquire_running()?;
            let ipc_tx = {
                let state = self.inner.lock().unwrap();
                match &state.phase {
                    Phase::Running(active) => active.ipc_tx.clone(),
                    _ => None,
                }
            }
            .ok_or_else(|| "Backend IPC channel is unavailable".to_string())?;
            write_ipc_line(&ipc_tx, raw_line).map_err(|e| format!("Failed writing to backend IPC: {e}"))
        })();
        if result.is_err() {
            let mut state = self.inner.lock().unwrap();
            if let Some(id) = request_id {
                state.pending_hosted_starts.remove(&id);
            }
            state.hosted_runtime_active = state.hosted_runtime_started || !state.pending_hosted_starts.is_empty();
            state.last_activity = Instant::now();
            state.activity_gen = state.activity_gen.wrapping_add(1);
            self.changed.notify_all();
        }
        result
    }

    /// Returns `Ok(true)` if forwarded to an awake backend, `Ok(false)` if already sleeping.
    pub fn forward_hosted_runtime_stop(&self, raw_line: &str) -> Result<bool, String> {
        let Some(_guard) = self.try_acquire_if_running() else {
            let mut state = self.inner.lock().unwrap();
            state.hosted_runtime_started = false;
            state.pending_hosted_starts.clear();
            state.hosted_runtime_active = false;
            return Ok(false);
        };
        let ipc_tx = {
            let state = self.inner.lock().unwrap();
            match &state.phase {
                Phase::Running(active) => active.ipc_tx.clone(),
                _ => None,
            }
        };
        let Some(ipc_tx) = ipc_tx else {
            return Ok(false);
        };
        write_ipc_line(&ipc_tx, raw_line).map_err(|e| format!("Failed writing stop to backend IPC: {e}"))?;
        Ok(true)
    }

    pub fn maybe_retire_idle(&self) {
        if self.config.idle_timeout.is_zero() || self.shutdown_flag.load(Ordering::SeqCst) {
            return;
        }
        let (generation, activity_gen, port) = {
            let state = self.inner.lock().unwrap();
            let Phase::Running(active) = &state.phase else {
                return;
            };
            if state.in_flight > 0
                || state.hosted_runtime_active
                || state.last_activity.elapsed() < self.config.idle_timeout
            {
                return;
            }
            (active.generation, state.activity_gen, active.port)
        };

        if !probe_backend_idle_eligible(port, &self.config.manager_token) {
            let mut state = self.inner.lock().unwrap();
            if state.activity_gen == activity_gen {
                state.last_activity = Instant::now();
            }
            return;
        }

        let active = {
            let mut state = self.inner.lock().unwrap();
            let matches_current = matches!(&state.phase, Phase::Running(a) if a.generation == generation);
            if !matches_current
                || state.activity_gen != activity_gen
                || state.in_flight > 0
                || state.hosted_runtime_active
                || state.last_activity.elapsed() < self.config.idle_timeout
                || self.shutdown_flag.load(Ordering::SeqCst)
            {
                return;
            }
            let prev = std::mem::replace(&mut state.phase, Phase::Stopping);
            state.verified_clean_state = true;
            match prev {
                Phase::Running(active) => active,
                other => {
                    state.phase = other;
                    return;
                }
            }
        };

        stop_active_backend(&active, self.config.app_owner_raw.as_deref(), NORMAL_STOP_GRACE);
        {
            let mut state = self.inner.lock().unwrap();
            if matches!(state.phase, Phase::Stopping) {
                state.phase = if self.shutdown_flag.load(Ordering::SeqCst) {
                    Phase::Shutdown
                } else {
                    Phase::Sleeping
                };
            }
            self.changed.notify_all();
        }
        sys::release_unused_memory();
    }

    pub fn shutdown(&self, owner_lost: bool) {
        self.shutdown_flag.store(true, Ordering::SeqCst);
        let active = {
            let mut state = self.inner.lock().unwrap();
            loop {
                match std::mem::replace(&mut state.phase, Phase::Shutdown) {
                    Phase::Sleeping | Phase::Shutdown => {
                        self.changed.notify_all();
                        return;
                    }
                    Phase::Running(active) => {
                        state.phase = Phase::Stopping;
                        break active;
                    }
                    Phase::Starting => {
                        state.phase = Phase::Starting;
                        state = self.changed.wait(state).unwrap();
                    }
                    Phase::Stopping => {
                        state.phase = Phase::Stopping;
                        state = self.changed.wait(state).unwrap();
                    }
                }
            }
        };
        let grace = if owner_lost { OWNER_LOSS_STOP_GRACE } else { NORMAL_STOP_GRACE };
        stop_active_backend(&active, self.config.app_owner_raw.as_deref(), grace);
        let mut state = self.inner.lock().unwrap();
        state.phase = Phase::Shutdown;
        state.hosted_runtime_started = false;
        state.pending_hosted_starts.clear();
        state.hosted_runtime_active = false;
        self.changed.notify_all();
    }

    pub fn run_idle_loop(self: Arc<Self>) {
        let tick = self
            .config
            .idle_timeout
            .checked_div(4)
            .unwrap_or(Duration::from_secs(1))
            .clamp(Duration::from_millis(25), Duration::from_secs(5));
        while !self.shutdown_flag.load(Ordering::SeqCst) {
            let state = self.inner.lock().unwrap();
            if self.shutdown_flag.load(Ordering::SeqCst) {
                break;
            }
            drop(self.changed.wait_timeout(state, tick).unwrap());
            self.maybe_retire_idle();
        }
    }

    fn on_backend_exited(&self, generation: u64) {
        let (child, emit_hosted_exit) = {
            let mut state = self.inner.lock().unwrap();
            let matches_current = matches!(&state.phase, Phase::Running(a) if a.generation == generation);
            if !matches_current {
                return;
            }
            let prev = std::mem::replace(
                &mut state.phase,
                if self.shutdown_flag.load(Ordering::SeqCst) {
                    Phase::Shutdown
                } else {
                    Phase::Sleeping
                },
            );
            let was_hosted = state.hosted_runtime_active;
            state.hosted_runtime_started = false;
            state.pending_hosted_starts.clear();
            state.hosted_runtime_active = false;
            state.verified_clean_state = false;
            self.changed.notify_all();
            match prev {
                Phase::Running(active) => (active.child, was_hosted),
                _ => return,
            }
        };
        let code = child
            .lock()
            .unwrap()
            .wait()
            .ok()
            .and_then(|status| status.code())
            .unwrap_or(1);
        if emit_hosted_exit {
            if let Some(writer) = &self.parent_ipc {
                let _ = writer.send_line(&format!(r#"{{"type":"kun-hosted-runtime-exit","code":{code}}}"#));
            }
        }
        sys::release_unused_memory();
    }

    fn handle_backend_ipc_line(&self, line: &str) {
        let bytes = line.as_bytes();
        let kind = json::extract_string(bytes, "type");
        if kind.as_deref() == Some("kun-manager-owner-ready") {
            return;
        }
        {
            let mut state = self.inner.lock().unwrap();
            match kind.as_deref() {
                Some("kun-hosted-runtime-started") => {
                    if let Some(id) = json::extract_u64(bytes, "requestId") {
                        state.pending_hosted_starts.remove(&id);
                    }
                    state.hosted_runtime_started = true;
                    state.hosted_runtime_active = true;
                    state.last_activity = Instant::now();
                    state.activity_gen = state.activity_gen.wrapping_add(1);
                }
                Some("kun-hosted-runtime-stopped" | "kun-hosted-runtime-exit") => {
                    state.hosted_runtime_started = false;
                    state.hosted_runtime_active = !state.pending_hosted_starts.is_empty();
                    state.last_activity = Instant::now();
                    state.activity_gen = state.activity_gen.wrapping_add(1);
                }
                Some("kun-hosted-runtime-error") => {
                    if let Some(id) = json::extract_u64(bytes, "requestId") {
                        if state.pending_hosted_starts.remove(&id) {
                            state.hosted_runtime_active =
                                state.hosted_runtime_started || !state.pending_hosted_starts.is_empty();
                            state.last_activity = Instant::now();
                            state.activity_gen = state.activity_gen.wrapping_add(1);
                        }
                    }
                }
                _ => {}
            }
        }
        if let Some(writer) = &self.parent_ipc {
            let _ = writer.send_line(line);
        }
    }

    fn spawn_backend(self: &Arc<Self>, generation: u64) -> Result<ActiveBackend, String> {
        let mut cmd = Command::new(&self.config.backend_command);
        cmd.args(&self.config.backend_args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .env_remove("KUN_NATIVE_SERVICE_MANAGER")
            .env_remove("KUN_NATIVE_SERVICE_MANAGER_BIN")
            .env_remove("NODE_CHANNEL_FD")
            .env_remove("NODE_CHANNEL_SERIALIZATION_MODE")
            .env("KUN_MANAGER_BASE_URL", "")
            .env("KUN_MANAGER_SKIP_DISCOVERY", "1")
            .env("KUN_MANAGER_STARTED_AT", &self.config.started_at)
            .env("KUN_MANAGER_CONTROL_DIR", &self.config.control_dir)
            .env("KUN_MANAGER_DATA_DIR", &self.config.data_dir)
            .env("KUN_MANAGER_SETTINGS_PATH", &self.config.settings_path)
            .env("KUN_MANAGER_TOKEN", &self.config.manager_token)
            .env("KUN_MANAGER_INSTANCE_ID", &self.config.instance_id);
        if let Some(build_id) = &self.config.build_id {
            cmd.env("KUN_RUNTIME_BUILD_ID", build_id);
        }
        if let Some(log_path) = &self.config.log_path {
            cmd.env("KUN_MANAGER_LOG_PATH", log_path);
        }
        if self.config.backend_run_as_node {
            cmd.env("ELECTRON_RUN_AS_NODE", "1");
        } else {
            cmd.env_remove("ELECTRON_RUN_AS_NODE");
        }

        let ipc_pair = if let Some(owner_raw) = &self.config.app_owner_raw {
            let (parent_fd, child_fd) = sys::socketpair_unix()
                .map_err(|e| format!("Failed to create backend IPC socketpair: {e}"))?;
            cmd.env("KUN_APP_SESSION_OWNER", owner_raw);
            if let Some(res_path) = &self.config.reservation_path {
                cmd.env("KUN_APP_SESSION_RESERVATION", res_path);
            }
            cmd.env("NODE_CHANNEL_FD", "3");
            cmd.env("NODE_CHANNEL_SERIALIZATION_MODE", "json");
            unsafe {
                cmd.pre_exec(move || sys::bind_child_ipc_fd(child_fd, 3));
            }
            Some((parent_fd, child_fd))
        } else {
            None
        };

        let spawn_result = cmd.spawn();
        if let Some((_, child_fd)) = ipc_pair {
            sys::close_fd(child_fd);
        }
        let mut child = match spawn_result {
            Ok(child) => child,
            Err(err) => {
                if let Some((parent_fd, _)) = ipc_pair {
                    sys::close_fd(parent_fd);
                }
                return Err(format!("Failed to spawn Node Service Manager backend: {err}"));
            }
        };
        let pid = child.id();
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Backend stdout pipe missing".to_string())?;

        let ipc_tx = if let (Some((parent_fd, _)), Some(owner), Some(owner_raw)) = (
            ipc_pair,
            self.config.app_owner.clone(),
            self.config.app_owner_raw.clone(),
        ) {
            let (reader_file, writer_file) = match sys::split_fd_reader_writer(parent_fd) {
                Ok(pair) => pair,
                Err(err) => {
                    sys::close_fd(parent_fd);
                    sys::send_sigkill(pid);
                    let _ = child.wait();
                    return Err(format!("Failed duplicating backend IPC descriptor: {err}"));
                }
            };
            let writer_arc = Arc::new(Mutex::new(writer_file));
            let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
            let writer_for_handshake = Arc::clone(&writer_arc);
            let manager_weak = Arc::downgrade(self);
            let _ = thread::Builder::new()
                .name("kun-backend-ipc".into())
                .stack_size(512 * 1024)
                .spawn(move || {
                    let mut reader = BufReader::new(reader_file);
                    let mut granted = false;
                    let mut line = String::new();
                    loop {
                        line.clear();
                        match reader.read_line(&mut line) {
                            Ok(0) => {
                                if !granted {
                                    let _ = ready_tx.send(Err("Backend closed IPC before owner-ready".into()));
                                }
                                break;
                            }
                            Ok(_) => {
                                let trimmed = line.trim_end_matches(['\r', '\n']);
                                if trimmed.is_empty() {
                                    continue;
                                }
                                if !granted {
                                    let bytes = trimmed.as_bytes();
                                    if json::extract_string(bytes, "type").as_deref()
                                        == Some("kun-manager-owner-ready")
                                        && json::message_matches_owner(bytes, &owner)
                                    {
                                        let grant = format!(r#"{{"type":"kun-manager-start","owner":{owner_raw}}}"#);
                                        if let Err(err) = write_ipc_line(&writer_for_handshake, &grant) {
                                            let _ = ready_tx.send(Err(format!("Failed granting backend start: {err}")));
                                            break;
                                        }
                                        granted = true;
                                        let _ = ready_tx.send(Ok(()));
                                    }
                                    continue;
                                }
                                if let Some(mgr) = manager_weak.upgrade() {
                                    mgr.handle_backend_ipc_line(trimmed);
                                } else {
                                    break;
                                }
                            }
                            Err(err) => {
                                if !granted {
                                    let _ = ready_tx.send(Err(format!("Backend IPC read error: {err}")));
                                }
                                break;
                            }
                        }
                    }
                });
            match ready_rx.recv_timeout(BACKEND_START_TIMEOUT) {
                Ok(Ok(())) => Some(writer_arc),
                Ok(Err(err)) => {
                    sys::send_sigkill(pid);
                    let _ = child.wait();
                    return Err(err);
                }
                Err(_) => {
                    sys::send_sigkill(pid);
                    let _ = child.wait();
                    return Err("Timed out waiting for backend owner IPC handshake".into());
                }
            }
        } else {
            None
        };

        let (port_tx, port_rx) = mpsc::channel::<Result<u16, String>>();
        let stdout_closed = Arc::new(AtomicBool::new(false));
        let reader_closed = Arc::clone(&stdout_closed);
        let manager_weak = Arc::downgrade(self);
        let _ = thread::Builder::new()
            .name("kun-backend-stdout".into())
            .stack_size(512 * 1024)
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut ready_sent = false;
                let mut line = String::new();
                loop {
                    line.clear();
                    match reader.read_line(&mut line) {
                        Ok(0) => break,
                        Ok(_) => {
                            let trimmed = line.trim_end_matches(['\r', '\n']);
                            if !ready_sent {
                                if let Some(payload) = trimmed.strip_prefix(READY_PREFIX) {
                                    ready_sent = true;
                                    let parsed = parse_ready_port(payload.as_bytes());
                                    let _ = port_tx.send(parsed);
                                    continue;
                                }
                            }
                            let _ = std::io::stderr().write_all(line.as_bytes());
                        }
                        Err(_) => break,
                    }
                }
                reader_closed.store(true, Ordering::Release);
                if !ready_sent {
                    let _ = port_tx.send(Err("Backend exited before emitting KUN_MANAGER_READY".into()));
                }
                if let Some(mgr) = manager_weak.upgrade() {
                    mgr.on_backend_exited(generation);
                }
            });

        let port = match port_rx.recv_timeout(BACKEND_START_TIMEOUT) {
            Ok(Ok(port)) => port,
            Ok(Err(err)) => {
                sys::send_sigkill(pid);
                let _ = child.wait();
                return Err(err);
            }
            Err(_) => {
                sys::send_sigkill(pid);
                let _ = child.wait();
                return Err("Timed out waiting for backend KUN_MANAGER_READY".into());
            }
        };

        Ok(ActiveBackend {
            generation,
            pid,
            port,
            child: Arc::new(Mutex::new(child)),
            stdout_closed,
            ipc_tx,
        })
    }
}

fn parse_ready_port(payload: &[u8]) -> Result<u16, String> {
    let base_url = json::extract_string(payload, "baseUrl")
        .ok_or_else(|| "KUN_MANAGER_READY missing baseUrl".to_string())?;
    let host_port = base_url
        .strip_prefix("http://")
        .ok_or_else(|| "KUN_MANAGER_READY baseUrl is not http".to_string())?;
    let port_str = host_port
        .rsplit_once(':')
        .map(|(_, p)| p.trim_end_matches('/'))
        .ok_or_else(|| "KUN_MANAGER_READY baseUrl missing port".to_string())?;
    port_str
        .parse::<u16>()
        .map_err(|_| "KUN_MANAGER_READY invalid port".to_string())
}

fn write_ipc_line(writer: &Arc<Mutex<File>>, line: &str) -> std::io::Result<()> {
    let mut guard = writer.lock().unwrap();
    guard.write_all(line.as_bytes())?;
    if !line.ends_with('\n') {
        guard.write_all(b"\n")?;
    }
    guard.flush()
}

fn stop_active_backend(active: &ActiveBackend, owner_raw: Option<&str>, grace: Duration) {
    if let (Some(ipc_tx), Some(owner)) = (&active.ipc_tx, owner_raw) {
        let stop_msg = format!(r#"{{"type":"kun-manager-stop","owner":{owner}}}"#);
        let _ = write_ipc_line(ipc_tx, &stop_msg);
    } else {
        // Keep the child unreaped between the check and the signal so its pid
        // cannot be reused by an unrelated process.
        let mut child = active.child.lock().unwrap();
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => sys::send_sigterm(active.pid),
            Err(_) => return,
        }
    }
    let deadline = Instant::now() + grace;
    loop {
        let status = active.child.lock().unwrap().try_wait();
        match status {
            Ok(Some(_)) => return,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                let mut child = active.child.lock().unwrap();
                let _ = child.kill();
                let _ = child.wait();
                return;
            }
            Err(_) => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_reaps_backend_after_grace_expires() {
        let child = Command::new("/bin/sleep").arg("60").spawn().unwrap();
        let pid = child.id();
        let active = ActiveBackend {
            generation: 1,
            pid,
            port: 0,
            child: Arc::new(Mutex::new(child)),
            stdout_closed: Arc::new(AtomicBool::new(false)),
            // Discard the IPC stop message to exercise the hard-stop path.
            ipc_tx: Some(Arc::new(Mutex::new(File::options().write(true).open("/dev/null").unwrap()))),
        };
        stop_active_backend(&active, Some("{}"), Duration::ZERO);
        assert!(active.child.lock().unwrap().try_wait().unwrap().is_some());
    }
}
