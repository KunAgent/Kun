mod backend;
mod http;
mod ipc;
mod json;
mod sys;

use backend::{BackendManager, GatewayConfig};
use ipc::ParentIpcChannel;
use std::env;
use std::fs;
use std::io::{self, Write};
use std::net::{IpAddr, SocketAddr, TcpListener};
use std::os::unix::io::AsRawFd;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

const DEFAULT_IDLE_TIMEOUT_MS: u64 = 60_000;
const DISCOVERY_FILENAME: &str = "manager.json";
const FORCED_RECOVERY_FILENAME: &str = "forced-runtime-recovery.json";
const MAX_DISCOVERY_BYTES: u64 = 64 * 1024;

fn required_env(key: &str) -> Result<String, String> {
    let val = env::var(key).map_err(|_| format!("missing required env {key}"))?;
    let trimmed = val.trim().to_string();
    if trimmed.is_empty() {
        return Err(format!("empty required env {key}"));
    }
    Ok(trimmed)
}

fn optional_env(key: &str) -> Option<String> {
    env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn parse_idle_timeout() -> Duration {
    match optional_env("KUN_MANAGER_BACKEND_IDLE_MS").and_then(|v| v.parse::<u64>().ok()) {
        Some(0) => Duration::ZERO,
        Some(ms) => Duration::from_millis(ms.max(50)),
        None => Duration::from_millis(DEFAULT_IDLE_TIMEOUT_MS),
    }
}

fn is_valid_build_id(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn load_config() -> Result<GatewayConfig, String> {
    let control_dir = PathBuf::from(required_env("KUN_MANAGER_CONTROL_DIR")?);
    let data_dir = PathBuf::from(required_env("KUN_MANAGER_DATA_DIR")?);
    let settings_path = PathBuf::from(required_env("KUN_MANAGER_SETTINGS_PATH")?);
    let log_path = optional_env("KUN_MANAGER_LOG_PATH").map(PathBuf::from);
    let manager_token = required_env("KUN_MANAGER_TOKEN")?;
    let instance_id = required_env("KUN_MANAGER_INSTANCE_ID")?;
    let service_version = required_env("KUN_MANAGER_SERVICE_VERSION")?;
    let capabilities_raw = required_env("KUN_MANAGER_CAPABILITIES_JSON")?;
    if json::parse_string_array(&capabilities_raw).is_none() {
        return Err("invalid KUN_MANAGER_CAPABILITIES_JSON".into());
    }
    let build_id = optional_env("KUN_RUNTIME_BUILD_ID").filter(|v| is_valid_build_id(v));
    let app_owner_raw = optional_env("KUN_APP_SESSION_OWNER");
    let app_owner = match &app_owner_raw {
        Some(raw) => Some(
            json::parse_app_owner(raw.as_bytes())
                .ok_or_else(|| "invalid KUN_APP_SESSION_OWNER".to_string())?,
        ),
        None => None,
    };
    let reservation_path = optional_env("KUN_APP_SESSION_RESERVATION");
    if app_owner.is_some() && reservation_path.is_none() {
        return Err("Owned Manager requires KUN_APP_SESSION_RESERVATION".into());
    }
    let backend_command = required_env("KUN_MANAGER_BACKEND_COMMAND")?;
    let backend_args_raw = required_env("KUN_MANAGER_BACKEND_ARGS_JSON")?;
    let backend_args = json::parse_string_array(&backend_args_raw)
        .ok_or_else(|| "invalid KUN_MANAGER_BACKEND_ARGS_JSON".to_string())?;
    let backend_run_as_node = optional_env("KUN_MANAGER_BACKEND_RUN_AS_NODE").as_deref() == Some("1");
    Ok(GatewayConfig {
        control_dir,
        data_dir,
        settings_path,
        log_path,
        manager_token,
        instance_id,
        started_at: sys::format_utc_iso_now(),
        service_version,
        build_id,
        capabilities_raw,
        app_owner_raw,
        app_owner,
        reservation_path,
        backend_command,
        backend_args,
        backend_run_as_node,
        idle_timeout: parse_idle_timeout(),
    })
}

fn assert_no_app_session_reservation(config: &GatewayConfig) -> Result<(), String> {
    let data = sys::canonical_or_abs_path(&config.data_dir)
        .map_err(|e| format!("failed resolving dataDir: {e}"))?;
    let control = sys::canonical_or_abs_path(&config.control_dir)
        .map_err(|e| format!("failed resolving controlDir: {e}"))?;
    let settings = sys::canonical_or_abs_path(&config.settings_path)
        .map_err(|e| format!("failed resolving settingsPath: {e}"))?;
    for claim in [
        data.join(".app-session"),
        control.join(".app-session"),
        sys::path_with_suffix(&settings, ".kun-app-session"),
    ] {
        match fs::metadata(&claim) {
            Ok(_) => {
                return Err(format!(
                    "Kun profile is already owned: {}; this profile requires application-owned Manager startup",
                    claim.display()
                ));
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
            Err(err) => return Err(format!("failed checking {}: {err}", claim.display())),
        }
    }
    Ok(())
}

fn format_host_port(ip: IpAddr, port: u16) -> (String, String) {
    match ip {
        IpAddr::V4(v4) => {
            let host = v4.to_string();
            let base = format!("http://{host}:{port}");
            (host, base)
        }
        IpAddr::V6(v6) => {
            let host = v6.to_string();
            let base = format!("http://[{host}]:{port}");
            (host, base)
        }
    }
}

fn publish_discovery(config: &GatewayConfig, ip: IpAddr, port: u16) -> io::Result<PathBuf> {
    sys::make_private_dir(&config.control_dir)?;
    let path = config.control_dir.join(DISCOVERY_FILENAME);
    let (host, base_url) = format_host_port(ip, port);
    let mut out = String::with_capacity(768);
    out.push('{');
    http::append_identity_fields(&mut out, config, true);
    out.push_str(&format!(
        r#","host":{},"port":{port},"baseUrl":{},"managerToken":{},"dataDir":{},"settingsPath":{}"#,
        json::escape_string(&host),
        json::escape_string(&base_url),
        json::escape_string(&config.manager_token),
        json::escape_string(&config.data_dir.to_string_lossy()),
        json::escape_string(&config.settings_path.to_string_lossy()),
    ));
    if let Some(log_path) = &config.log_path {
        out.push_str(r#","logPath":"#);
        out.push_str(&json::escape_string(&log_path.to_string_lossy()));
    }
    out.push_str("}\n");
    sys::atomic_write_private_file(&path, out.as_bytes())?;
    Ok(path)
}

fn remove_matching_discovery(path: &Path, config: &GatewayConfig) {
    let Ok(meta) = fs::metadata(path) else {
        return;
    };
    if !meta.is_file() || meta.len() > MAX_DISCOVERY_BYTES {
        return;
    }
    let Ok(raw) = fs::read(path) else {
        return;
    };
    let matches = json::extract_string(&raw, "instanceId").as_deref() == Some(&config.instance_id)
        && json::extract_u64(&raw, "pid") == Some(std::process::id() as u64)
        && json::extract_string(&raw, "startedAt").as_deref() == Some(&config.started_at);
    if matches {
        let _ = fs::remove_file(path);
    }
}

fn bind_loopback() -> io::Result<(TcpListener, IpAddr, u16)> {
    let host_str = optional_env("KUN_MANAGER_HOST").unwrap_or_else(|| "127.0.0.1".to_string());
    let ip: IpAddr = host_str
        .parse()
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid KUN_MANAGER_HOST"))?;
    if !ip.is_loopback() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "KUN_MANAGER_HOST must be loopback",
        ));
    }
    let port = optional_env("KUN_MANAGER_PORT")
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(0);
    let listener = TcpListener::bind(SocketAddr::new(ip, port))?;
    let local = listener.local_addr()?;
    listener.set_nonblocking(true)?;
    Ok((listener, local.ip(), local.port()))
}

fn run() -> Result<i32, String> {
    sys::install_signal_handlers();
    let config = load_config()?;

    let parent_channel = if let (Some(owner), Some(owner_raw)) = (&config.app_owner, &config.app_owner_raw) {
        let fd = required_env("NODE_CHANNEL_FD")
            .and_then(|v| v.parse::<i32>().map_err(|_| "invalid NODE_CHANNEL_FD".into()))?;
        match ParentIpcChannel::connect_and_wait_for_start(fd, owner.clone(), owner_raw)
            .map_err(|e| format!("Owned Manager parent IPC handshake failed: {e}"))?
        {
            Some(channel) => Some(channel),
            None => return Ok(0),
        }
    } else {
        assert_no_app_session_reservation(&config)?;
        None
    };

    let (listener, ip, port) = bind_loopback().map_err(|e| format!("failed binding loopback port: {e}"))?;
    let has_forced_recovery = config.control_dir.join(FORCED_RECOVERY_FILENAME).exists();
    let has_existing_state = config.control_dir.join("manager-state.json").exists();
    let start_clean = !has_forced_recovery && !has_existing_state;
    let discovery_path =
        publish_discovery(&config, ip, port).map_err(|e| format!("failed publishing discovery: {e}"))?;

    let parent_writer = parent_channel.as_ref().map(|c| c.writer.clone());
    let manager = BackendManager::new(config.clone(), parent_writer, start_clean);
    let owner_lost = Arc::new(AtomicBool::new(false));
    if let Some(channel) = parent_channel {
        channel.spawn_reader(Arc::clone(&manager), Arc::clone(&owner_lost));
    }

    // Reconcile any persisted forced-runtime recovery marker promptly rather than staying dormant.
    if has_forced_recovery {
        let mgr = Arc::clone(&manager);
        let _ = thread::Builder::new()
            .name("kun-recovery-wake".into())
            .stack_size(512 * 1024)
            .spawn(move || {
                let _ = mgr.acquire_running();
            });
    }

    let idle_mgr = Arc::clone(&manager);
    let _ = thread::Builder::new()
        .name("kun-idle-reaper".into())
        .stack_size(256 * 1024)
        .spawn(move || idle_mgr.run_idle_loop());

    let (_, base_url) = format_host_port(ip, port);
    let ready_line = format!(
        "KUN_MANAGER_READY {{\"pid\":{},\"instanceId\":{},\"baseUrl\":{},\"protocolVersion\":7}}\n",
        std::process::id(),
        json::escape_string(&config.instance_id),
        json::escape_string(&base_url),
    );
    let _ = io::stdout().write_all(ready_line.as_bytes());
    let _ = io::stdout().flush();

    // Release initialization scratch buffers before settling into idle sleep.
    sys::release_unused_memory();

    let listen_fd = listener.as_raw_fd();
    while !sys::termination_signaled() && !manager.is_shutting_down() {
        if !sys::wait_fd_readable(listen_fd, 150) {
            continue;
        }
        loop {
            match listener.accept() {
                Ok((stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let mgr = Arc::clone(&manager);
                    let _ = thread::Builder::new()
                        .name("kun-http".into())
                        .stack_size(512 * 1024)
                        .spawn(move || http::handle_connection(stream, mgr));
                }
                Err(err) if err.kind() == io::ErrorKind::WouldBlock => break,
                Err(_) => {
                    thread::sleep(Duration::from_millis(25));
                    break;
                }
            }
        }
    }

    drop(listener);
    manager.shutdown(owner_lost.load(Ordering::SeqCst));
    remove_matching_discovery(&discovery_path, &config);
    Ok(0)
}

fn main() {
    match run() {
        Ok(code) => std::process::exit(code),
        Err(err) => {
            let _ = writeln!(io::stderr(), "kun native service manager: {err}");
            std::process::exit(70);
        }
    }
}
