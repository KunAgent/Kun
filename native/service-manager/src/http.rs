use crate::backend::{BackendManager, GatewayConfig};
use crate::json;
use crate::sys;
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::Arc;
use std::time::Duration;

const PROTOCOL_VERSION: u32 = 7;
const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_CONTROL_BODY_BYTES: usize = 64 * 1024;
const MAX_PROXY_BODY_BYTES: u64 = 80 * 1024 * 1024;
const MAX_REWRITE_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const STREAM_BUF_SIZE: usize = 16 * 1024;

struct ParsedRequest {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
    body_prefix: Vec<u8>,
}

enum BodyKind {
    None,
    ContentLength(u64),
    Chunked,
}

pub fn handle_connection(mut client: TcpStream, manager: Arc<BackendManager>) {
    let _ = client.set_nodelay(true);
    let _ = client.set_read_timeout(Some(Duration::from_secs(30)));
    let request = match read_request_head(&mut client) {
        Ok(Some(req)) => req,
        Ok(None) => return,
        Err((status, code, msg)) => {
            let _ = write_json_error(&mut client, status, code, msg);
            return;
        }
    };
    let _ = client.set_read_timeout(None);

    let path = request.target.split('?').next().unwrap_or(&request.target);
    let body_kind = match classify_body(&request.headers) {
        Ok(kind) => kind,
        Err((status, code, msg)) => {
            let _ = write_json_error(&mut client, status, code, msg);
            return;
        }
    };

    if has_expect_continue(&request.headers) {
        let _ = client.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
        let _ = client.flush();
    }

    if request.method == "GET" && path == "/health" {
        handle_health(&mut client, &manager);
        return;
    }

    if !is_authorized(&request.headers, &manager.config.manager_token) {
        let _ = write_json_error(&mut client, 401, "unauthorized", "manager authorization required");
        return;
    }

    if request.method == "GET" && path == "/v1/manager/status" {
        handle_status(&mut client, &manager);
        return;
    }

    if request.method == "POST" && (path == "/v1/manager/shutdown" || path == "/v1/manager/retire-idle") {
        let is_retire_idle = path == "/v1/manager/retire-idle";
        handle_shutdown_or_retire(&mut client, &manager, request, body_kind, is_retire_idle);
        return;
    }

    let guard = match manager.acquire_running() {
        Ok(guard) => guard,
        Err(msg) => {
            let _ = write_json_error(&mut client, 503, "manager_unavailable", &msg);
            return;
        }
    };
    let _ = proxy_streaming(&mut client, guard.port, &request, body_kind);
}

fn handle_health(client: &mut TcpStream, manager: &Arc<BackendManager>) {
    if let Some(guard) = manager.try_acquire_if_running() {
        if let Ok((status, body)) = backend_request_buffered(
            guard.port,
            "GET",
            "/health",
            None,
            &[],
            Duration::from_secs(3),
        ) {
            let patched = json::rewrite_top_level_u64(&body, "pid", std::process::id() as u64)
                .unwrap_or(body);
            let _ = write_json_bytes(client, status, &patched);
            return;
        }
    }
    let body = build_sleeping_health_json(&manager.config);
    let _ = write_json_bytes(client, 200, body.as_bytes());
}

fn handle_status(client: &mut TcpStream, manager: &Arc<BackendManager>) {
    let rss = sys::current_rss_bytes();
    if let Some(guard) = manager.try_acquire_if_running() {
        if let Ok((status, body)) = backend_request_buffered(
            guard.port,
            "GET",
            "/v1/manager/status",
            Some(&manager.config.manager_token),
            &[],
            Duration::from_secs(5),
        ) {
            let gateway_raw = format!(
                r#"{{"mode":"native","backendState":"awake","backendPid":{},"idleTimeoutMs":{},"gatewayRssBytes":{rss}}}"#,
                guard.pid,
                manager.config.idle_timeout.as_millis() as u64
            );
            let with_pid = json::rewrite_top_level_u64(&body, "pid", std::process::id() as u64)
                .unwrap_or(body);
            let patched = json::insert_top_level_raw_field(&with_pid, "gateway", &gateway_raw)
                .unwrap_or(with_pid);
            let _ = write_json_bytes(client, status, &patched);
            return;
        }
    }
    let snap = manager.snapshot();
    let mut body = String::with_capacity(512);
    body.push('{');
    append_identity_fields(&mut body, &manager.config, false);
    body.push_str(&format!(
        r#","slots":[],"activeThreadLeases":0,"idleEligible":{},"memory":{{"rssBytes":{rss},"heapUsedBytes":0,"heapTotalBytes":0,"externalBytes":0,"arrayBuffersBytes":0}},"gateway":{{"mode":"native","backendState":"{}","backendPid":{},"idleTimeoutMs":{},"gatewayRssBytes":{rss}}}}}"#,
        snap.verified_clean_state,
        snap.backend_state,
        snap.backend_pid.map_or_else(|| "null".to_string(), |p| p.to_string()),
        snap.idle_timeout_ms,
    ));
    let _ = write_json_bytes(client, 200, body.as_bytes());
}

fn handle_shutdown_or_retire(
    client: &mut TcpStream,
    manager: &Arc<BackendManager>,
    request: ParsedRequest,
    body_kind: BodyKind,
    is_retire_idle: bool,
) {
    if manager.config.app_owner.is_some() {
        let _ = write_json_bytes(client, 403, br#"{"code":"manager_owner_control_required"}"#);
        return;
    }
    let body = match read_buffered_body(client, request.body_prefix, body_kind, MAX_CONTROL_BODY_BYTES) {
        Ok(bytes) => bytes,
        Err((status, code, msg)) => {
            let _ = write_json_error(client, status, code, msg);
            return;
        }
    };
    match json::is_exact_instance_id_object(&body, &manager.config.instance_id) {
        Err(()) => {
            let _ = write_json_error(client, 400, "invalid_json", "invalid JSON request body");
            return;
        }
        Ok(false) => {
            let _ = write_json_bytes(client, 409, br#"{"code":"manager_instance_changed"}"#);
            return;
        }
        Ok(true) => {}
    }

    let snap = manager.snapshot();
    if snap.backend_state == "sleeping" && (!is_retire_idle || snap.verified_clean_state) {
        let ok_body = format!(
            r#"{{"accepted":true,"instanceId":{}}}"#,
            json::escape_string(&manager.config.instance_id)
        );
        let _ = write_json_bytes(client, 200, ok_body.as_bytes());
        manager.request_shutdown_flag();
        return;
    }

    let guard = match manager.acquire_running() {
        Ok(guard) => guard,
        Err(msg) => {
            let _ = write_json_error(client, 503, "manager_unavailable", &msg);
            return;
        }
    };
    let route = if is_retire_idle {
        "/v1/manager/retire-idle"
    } else {
        "/v1/manager/shutdown"
    };
    match backend_request_buffered(
        guard.port,
        "POST",
        route,
        Some(&manager.config.manager_token),
        &body,
        Duration::from_secs(10),
    ) {
        Ok((status, resp_body)) => {
            let accepted = status == 200 && json::extract_bool(&resp_body, "accepted") == Some(true);
            let _ = write_json_bytes(client, status, &resp_body);
            if accepted {
                manager.request_shutdown_flag();
            }
        }
        Err(err) => {
            let _ = write_json_error(client, 502, "manager_backend_error", &err.to_string());
        }
    }
}

fn build_sleeping_health_json(config: &GatewayConfig) -> String {
    let mut out = String::with_capacity(512);
    out.push_str(r#"{"status":"ok","service":"kun-service-manager","#);
    append_identity_fields(&mut out, config, false);
    out.push_str(r#","persistence":{"state":"healthy","durableLag":0}}"#);
    out
}

pub fn append_identity_fields(out: &mut String, config: &GatewayConfig, include_version_fields: bool) {
    if include_version_fields {
        out.push_str(r#""version":1,"#);
    }
    out.push_str(&format!(
        r#""protocolVersion":{PROTOCOL_VERSION},"instanceId":{},"pid":{},"startedAt":{},"serviceVersion":{},"capabilities":{}"#,
        json::escape_string(&config.instance_id),
        std::process::id(),
        json::escape_string(&config.started_at),
        json::escape_string(&config.service_version),
        config.capabilities_raw,
    ));
    if let Some(build_id) = &config.build_id {
        out.push_str(r#","buildId":"#);
        out.push_str(&json::escape_string(build_id));
    }
    if let Some(owner_raw) = &config.app_owner_raw {
        out.push_str(r#","appOwner":"#);
        out.push_str(owner_raw);
    }
}

pub fn probe_backend_idle_eligible(port: u16, token: &str) -> bool {
    let Ok((status, body)) = backend_request_buffered(
        port,
        "GET",
        "/v1/manager/status",
        Some(token),
        &[],
        Duration::from_secs(2),
    ) else {
        return false;
    };
    status == 200 && json::extract_bool(&body, "idleEligible") == Some(true)
}

fn connect_backend(port: u16, timeout: Duration) -> io::Result<TcpStream> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let stream = TcpStream::connect_timeout(&addr, timeout)?;
    let _ = stream.set_nodelay(true);
    Ok(stream)
}

fn backend_request_buffered(
    port: u16,
    method: &str,
    target: &str,
    token: Option<&str>,
    body: &[u8],
    timeout: Duration,
) -> io::Result<(u16, Vec<u8>)> {
    let mut upstream = connect_backend(port, timeout)?;
    upstream.set_read_timeout(Some(timeout))?;
    upstream.set_write_timeout(Some(timeout))?;
    let mut head = format!("{method} {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n");
    if let Some(tok) = token {
        head.push_str("Authorization: Bearer ");
        head.push_str(tok);
        head.push_str("\r\n");
    }
    if !body.is_empty() || method == "POST" {
        head.push_str("Content-Type: application/json\r\n");
        head.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    head.push_str("\r\n");
    upstream.write_all(head.as_bytes())?;
    if !body.is_empty() {
        upstream.write_all(body)?;
    }
    upstream.flush()?;

    let (status, headers, prefix) = read_response_head(&mut upstream)?;
    let resp_body = match classify_response_body(&headers) {
        ResponseBodyKind::Chunked => read_chunked_into_vec(&mut upstream, prefix, MAX_REWRITE_RESPONSE_BYTES)?,
        ResponseBodyKind::ContentLength(len) => {
            if len as usize > MAX_REWRITE_RESPONSE_BYTES {
                return Err(io::Error::new(io::ErrorKind::InvalidData, "backend response too large"));
            }
            read_exact_with_prefix(&mut upstream, prefix, len as usize)?
        }
        ResponseBodyKind::UntilEof => {
            let mut out = prefix;
            let mut limited = upstream.take((MAX_REWRITE_RESPONSE_BYTES.saturating_sub(out.len()) + 1) as u64);
            limited.read_to_end(&mut out)?;
            if out.len() > MAX_REWRITE_RESPONSE_BYTES {
                return Err(io::Error::new(io::ErrorKind::InvalidData, "backend response too large"));
            }
            out
        }
    };
    Ok((status, resp_body))
}

fn proxy_streaming(
    client: &mut TcpStream,
    port: u16,
    request: &ParsedRequest,
    body_kind: BodyKind,
) -> io::Result<()> {
    let mut upstream = match connect_backend(port, Duration::from_secs(5)) {
        Ok(stream) => stream,
        Err(err) => {
            let _ = write_json_error(client, 502, "manager_backend_error", &err.to_string());
            return Err(err);
        }
    };
    let mut head = format!(
        "{} {} HTTP/1.1\r\n",
        request.method, request.target
    );
    let mut has_host = false;
    for (name, value) in &request.headers {
        let lower = name.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "connection" | "keep-alive" | "proxy-connection" | "upgrade" | "expect"
        ) {
            continue;
        }
        if lower == "host" {
            has_host = true;
        }
        head.push_str(name);
        head.push_str(": ");
        head.push_str(value);
        head.push_str("\r\n");
    }
    if !has_host {
        head.push_str(&format!("Host: 127.0.0.1:{port}\r\n"));
    }
    head.push_str("Connection: close\r\n\r\n");
    upstream.write_all(head.as_bytes())?;

    match body_kind {
        BodyKind::None => {}
        BodyKind::ContentLength(total) => {
            let mut remaining = total;
            let from_prefix = (request.body_prefix.len() as u64).min(remaining) as usize;
            if from_prefix > 0 {
                upstream.write_all(&request.body_prefix[..from_prefix])?;
                remaining -= from_prefix as u64;
            }
            let mut buf = [0u8; STREAM_BUF_SIZE];
            while remaining > 0 {
                let to_read = (buf.len() as u64).min(remaining) as usize;
                let n = read_retry(client, &mut buf[..to_read])?;
                if n == 0 {
                    return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "truncated request body"));
                }
                upstream.write_all(&buf[..n])?;
                remaining -= n as u64;
            }
        }
        BodyKind::Chunked => {
            forward_chunked_body(client, &request.body_prefix, &mut upstream, MAX_PROXY_BODY_BYTES)?;
        }
    }
    upstream.flush()?;

    let mut raw_head = Vec::with_capacity(512);
    let mut tmp = [0u8; 4096];
    let header_end = loop {
        if let Some(pos) = find_header_end(&raw_head) {
            break pos;
        }
        if raw_head.len() >= MAX_HEADER_BYTES {
            let _ = write_json_error(client, 502, "manager_backend_error", "upstream header too large");
            return Err(io::Error::new(io::ErrorKind::InvalidData, "upstream header too large"));
        }
        let n = read_retry(&mut upstream, &mut tmp)?;
        if n == 0 {
            let _ = write_json_error(client, 502, "manager_backend_error", "empty upstream response");
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "empty upstream response"));
        }
        raw_head.extend_from_slice(&tmp[..n]);
    };
    let head_str = std::str::from_utf8(&raw_head[..header_end])
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid upstream header encoding"))?;
    let mut lines = head_str.split("\r\n");
    let status_line = lines
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "missing upstream status line"))?;
    let mut out_head = String::with_capacity(header_end + 32);
    out_head.push_str(status_line);
    out_head.push_str("\r\n");
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            let lower = name.trim().to_ascii_lowercase();
            if matches!(lower.as_str(), "connection" | "keep-alive" | "proxy-connection" | "upgrade") {
                continue;
            }
            out_head.push_str(name.trim());
            out_head.push_str(": ");
            out_head.push_str(value.trim());
            out_head.push_str("\r\n");
        }
    }
    out_head.push_str("Connection: close\r\n\r\n");
    client.write_all(out_head.as_bytes())?;
    let body_prefix = &raw_head[header_end + 4..];
    if !body_prefix.is_empty() {
        client.write_all(body_prefix)?;
    }
    let mut buf = [0u8; STREAM_BUF_SIZE];
    loop {
        let n = read_retry(&mut upstream, &mut buf)?;
        if n == 0 {
            break;
        }
        client.write_all(&buf[..n])?;
    }
    client.flush()
}

struct PrefixReader<'a> {
    prefix: &'a [u8],
    pos: usize,
    stream: &'a mut TcpStream,
}

impl PrefixReader<'_> {
    fn read_line_crlf(&mut self, max_len: usize) -> io::Result<Vec<u8>> {
        let mut line = Vec::new();
        let mut byte = [0u8; 1];
        loop {
            if line.len() > max_len {
                return Err(io::Error::new(io::ErrorKind::InvalidData, "chunk line too long"));
            }
            let n = self.read_bytes(&mut byte)?;
            if n == 0 {
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "unexpected EOF in chunked body"));
            }
            line.push(byte[0]);
            if line.ends_with(b"\r\n") {
                return Ok(line);
            }
        }
    }

    fn read_bytes(&mut self, dst: &mut [u8]) -> io::Result<usize> {
        if self.pos < self.prefix.len() {
            let avail = (self.prefix.len() - self.pos).min(dst.len());
            dst[..avail].copy_from_slice(&self.prefix[self.pos..self.pos + avail]);
            self.pos += avail;
            return Ok(avail);
        }
        read_retry(self.stream, dst)
    }

    fn read_exact_bytes(&mut self, mut dst: &mut [u8]) -> io::Result<()> {
        while !dst.is_empty() {
            let n = self.read_bytes(dst)?;
            if n == 0 {
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "truncated chunked body"));
            }
            dst = &mut dst[n..];
        }
        Ok(())
    }
}

fn parse_chunk_size(line: &[u8]) -> io::Result<u64> {
    let trimmed = std::str::from_utf8(line)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid chunk header"))?
        .trim_end_matches("\r\n");
    let size_hex = trimmed.split(';').next().unwrap_or("").trim();
    u64::from_str_radix(size_hex, 16)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid chunk size"))
}

fn forward_chunked_body(
    client: &mut TcpStream,
    prefix: &[u8],
    upstream: &mut TcpStream,
    max_bytes: u64,
) -> io::Result<()> {
    let mut reader = PrefixReader { prefix, pos: 0, stream: client };
    let mut total = 0u64;
    let mut buf = [0u8; STREAM_BUF_SIZE];
    loop {
        let size_line = reader.read_line_crlf(1024)?;
        let size = parse_chunk_size(&size_line)?;
        total = total.saturating_add(size);
        if total > max_bytes {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "request body too large"));
        }
        upstream.write_all(&size_line)?;
        if size == 0 {
            loop {
                let trailer = reader.read_line_crlf(8 * 1024)?;
                upstream.write_all(&trailer)?;
                if trailer == b"\r\n" {
                    return Ok(());
                }
            }
        }
        let mut remaining = size;
        while remaining > 0 {
            let step = (buf.len() as u64).min(remaining) as usize;
            reader.read_exact_bytes(&mut buf[..step])?;
            upstream.write_all(&buf[..step])?;
            remaining -= step as u64;
        }
        let mut crlf = [0u8; 2];
        reader.read_exact_bytes(&mut crlf)?;
        if &crlf != b"\r\n" {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "missing chunk CRLF"));
        }
        upstream.write_all(&crlf)?;
    }
}

fn read_chunked_into_vec(stream: &mut TcpStream, prefix: Vec<u8>, max_bytes: usize) -> io::Result<Vec<u8>> {
    let mut reader = PrefixReader { prefix: &prefix, pos: 0, stream };
    let mut out = Vec::new();
    loop {
        let size_line = reader.read_line_crlf(1024)?;
        let size = parse_chunk_size(&size_line)? as usize;
        if out.len().saturating_add(size) > max_bytes {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "chunked body too large"));
        }
        if size == 0 {
            loop {
                let trailer = reader.read_line_crlf(8 * 1024)?;
                if trailer == b"\r\n" {
                    return Ok(out);
                }
            }
        }
        let start = out.len();
        out.resize(start + size, 0);
        reader.read_exact_bytes(&mut out[start..])?;
        let mut crlf = [0u8; 2];
        reader.read_exact_bytes(&mut crlf)?;
        if &crlf != b"\r\n" {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "missing chunk CRLF"));
        }
    }
}

fn read_exact_with_prefix(stream: &mut TcpStream, mut prefix: Vec<u8>, len: usize) -> io::Result<Vec<u8>> {
    if prefix.len() >= len {
        prefix.truncate(len);
        return Ok(prefix);
    }
    let start = prefix.len();
    prefix.resize(len, 0);
    let mut dst = &mut prefix[start..];
    while !dst.is_empty() {
        let n = read_retry(stream, dst)?;
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "truncated body"));
        }
        dst = &mut dst[n..];
    }
    Ok(prefix)
}

fn read_buffered_body(
    client: &mut TcpStream,
    prefix: Vec<u8>,
    kind: BodyKind,
    max_bytes: usize,
) -> Result<Vec<u8>, (u16, &'static str, &'static str)> {
    match kind {
        BodyKind::None => Ok(Vec::new()),
        BodyKind::ContentLength(len) => {
            if len as usize > max_bytes {
                return Err((413, "payload_too_large", "request body too large"));
            }
            read_exact_with_prefix(client, prefix, len as usize)
                .map_err(|_| (400, "invalid_body", "failed reading request body"))
        }
        BodyKind::Chunked => read_chunked_into_vec(client, prefix, max_bytes)
            .map_err(|_| (400, "invalid_body", "failed reading chunked request body")),
    }
}

fn read_request_head(client: &mut TcpStream) -> Result<Option<ParsedRequest>, (u16, &'static str, &'static str)> {
    let mut buf = Vec::with_capacity(512);
    let mut chunk = [0u8; 2048];
    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() >= MAX_HEADER_BYTES {
            return Err((431, "headers_too_large", "request headers too large"));
        }
        let n = read_retry(client, &mut chunk)
            .map_err(|_| (400, "bad_request", "failed reading request headers"))?;
        if n == 0 {
            return if buf.is_empty() {
                Ok(None)
            } else {
                Err((400, "bad_request", "incomplete HTTP request"))
            };
        }
        buf.extend_from_slice(&chunk[..n]);
    };
    let head = std::str::from_utf8(&buf[..header_end])
        .map_err(|_| (400, "bad_request", "invalid UTF-8 in HTTP headers"))?;
    let mut lines = head.split("\r\n");
    let request_line = lines.next().ok_or((400, "bad_request", "missing request line"))?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().ok_or((400, "bad_request", "missing method"))?.to_string();
    let target = parts.next().ok_or((400, "bad_request", "missing request target"))?.to_string();
    let version = parts.next().ok_or((400, "bad_request", "missing HTTP version"))?;
    if !version.starts_with("HTTP/1.") || parts.next().is_some() || !target.starts_with('/') {
        return Err((400, "bad_request", "unsupported HTTP request line"));
    }
    let mut headers = Vec::new();
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            return Err((400, "bad_request", "malformed HTTP header"));
        };
        let trimmed_name = name.trim();
        if trimmed_name.is_empty() || trimmed_name.bytes().any(|b| b <= 0x20 || b >= 0x7f) {
            return Err((400, "bad_request", "invalid HTTP header name"));
        }
        headers.push((trimmed_name.to_string(), value.trim().to_string()));
    }
    let body_prefix = buf[header_end + 4..].to_vec();
    Ok(Some(ParsedRequest { method, target, headers, body_prefix }))
}

fn read_response_head(stream: &mut TcpStream) -> io::Result<(u16, Vec<(String, String)>, Vec<u8>)> {
    let mut buf = Vec::with_capacity(512);
    let mut chunk = [0u8; 2048];
    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() >= MAX_HEADER_BYTES {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "response headers too large"));
        }
        let n = read_retry(stream, &mut chunk)?;
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "incomplete response headers"));
        }
        buf.extend_from_slice(&chunk[..n]);
    };
    let head = std::str::from_utf8(&buf[..header_end])
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid response header encoding"))?;
    let mut lines = head.split("\r\n");
    let status_line = lines
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "missing status line"))?;
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "invalid HTTP status code"))?;
    let mut headers = Vec::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.push((name.trim().to_string(), value.trim().to_string()));
        }
    }
    Ok((status, headers, buf[header_end + 4..].to_vec()))
}

enum ResponseBodyKind {
    ContentLength(u64),
    Chunked,
    UntilEof,
}

fn classify_response_body(headers: &[(String, String)]) -> ResponseBodyKind {
    for (name, value) in headers {
        if name.eq_ignore_ascii_case("transfer-encoding")
            && value.to_ascii_lowercase().contains("chunked")
        {
            return ResponseBodyKind::Chunked;
        }
    }
    for (name, value) in headers {
        if name.eq_ignore_ascii_case("content-length") {
            if let Ok(len) = value.parse::<u64>() {
                return ResponseBodyKind::ContentLength(len);
            }
        }
    }
    ResponseBodyKind::UntilEof
}

fn classify_body(headers: &[(String, String)]) -> Result<BodyKind, (u16, &'static str, &'static str)> {
    let mut content_length: Option<u64> = None;
    let mut chunked = false;
    for (name, value) in headers {
        if name.eq_ignore_ascii_case("transfer-encoding") {
            if value.eq_ignore_ascii_case("chunked") {
                chunked = true;
            } else {
                return Err((501, "unsupported_transfer_encoding", "unsupported transfer encoding"));
            }
        } else if name.eq_ignore_ascii_case("content-length") {
            let parsed = value
                .parse::<u64>()
                .map_err(|_| (400, "invalid_content_length", "invalid content-length"))?;
            if let Some(prev) = content_length {
                if prev != parsed {
                    return Err((400, "invalid_content_length", "conflicting content-length"));
                }
            }
            content_length = Some(parsed);
        }
    }
    if chunked && content_length.is_some() {
        return Err((400, "bad_request", "conflicting transfer-encoding and content-length"));
    }
    if chunked {
        return Ok(BodyKind::Chunked);
    }
    if let Some(len) = content_length {
        if len > MAX_PROXY_BODY_BYTES {
            return Err((413, "payload_too_large", "request body too large"));
        }
        return Ok(if len == 0 { BodyKind::None } else { BodyKind::ContentLength(len) });
    }
    Ok(BodyKind::None)
}

fn has_expect_continue(headers: &[(String, String)]) -> bool {
    headers
        .iter()
        .any(|(n, v)| n.eq_ignore_ascii_case("expect") && v.eq_ignore_ascii_case("100-continue"))
}

fn is_authorized(headers: &[(String, String)], expected: &str) -> bool {
    let Some((_, value)) = headers.iter().find(|(n, _)| n.eq_ignore_ascii_case("authorization")) else {
        return false;
    };
    let bytes = value.as_bytes();
    let actual = if bytes.len() > 6
        && bytes[..6].eq_ignore_ascii_case(b"bearer")
        && bytes[6].is_ascii_whitespace()
    {
        let mut idx = 6;
        while idx < bytes.len() && bytes[idx].is_ascii_whitespace() {
            idx += 1;
        }
        &bytes[idx..]
    } else {
        bytes
    };
    sys::constant_time_eq(actual, expected.as_bytes())
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn read_retry(stream: &mut TcpStream, buf: &mut [u8]) -> io::Result<usize> {
    loop {
        match stream.read(buf) {
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            other => return other,
        }
    }
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        413 => "Payload Too Large",
        431 => "Request Header Fields Too Large",
        501 => "Not Implemented",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        _ => "OK",
    }
}

fn write_json_error(stream: &mut TcpStream, status: u16, code: &str, message: &str) -> io::Result<()> {
    let body = format!(
        r#"{{"code":{},"message":{}}}"#,
        json::escape_string(code),
        json::escape_string(message),
    );
    write_json_bytes(stream, status, body.as_bytes())
}

fn write_json_bytes(stream: &mut TcpStream, status: u16, body: &[u8]) -> io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        reason_phrase(status),
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()
}
