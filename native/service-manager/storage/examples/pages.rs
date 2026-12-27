//! One isolated, read-only HTTP/UDS connection for the synthetic page benchmark.
//! Not a discovery endpoint, profile opener, or substitute for Manager auth.
#[cfg(unix)]
fn main() -> kun_manager_storage::Result<()> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(unix::run())
}

#[cfg(not(unix))]
fn main() -> kun_manager_storage::Result<()> {
    Err("the page fixture requires Unix domain sockets".into())
}

#[cfg(unix)]
mod unix {
    use http_body_util::{BodyExt, Full, Limited};
    use hyper::{
        body::{Bytes, Incoming},
        header::AUTHORIZATION,
        server::conn::http1,
        service::service_fn,
        Method, Request, Response, StatusCode,
    };
    use hyper_util::rt::TokioIo;
    use kun_manager_storage::{rehearse, Candidate, Result, Window};
    use serde::Deserialize;
    use std::{
        convert::Infallible,
        io::{self, Read, Write},
        os::unix::fs::PermissionsExt,
        path::Path,
        time::Duration,
    };
    use tokio::{net::UnixListener, time::timeout};

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Query {
        before: Option<String>,
        turn_id: Option<String>,
        call_id: Option<String>,
        max_items: usize,
    }

    async fn page(db: &Candidate, req: Request<Incoming>) -> Result<Vec<u8>> {
        let body = Limited::new(req.into_body(), 4096)
            .collect()
            .await?
            .to_bytes();
        let q: Query = serde_json::from_slice(&body)?;
        let records = db.window(
            "history",
            Window {
                before: q.before.as_deref(),
                turn: q.turn_id.as_deref(),
                call: q.call_id.as_deref(),
                limit: q.max_items,
            },
        )?;
        Ok(serde_json::to_vec(&records)?)
    }
    async fn handle(
        db: &Candidate,
        auth: &str,
        req: Request<Incoming>,
    ) -> std::result::Result<Response<Full<Bytes>>, Infallible> {
        let (code, body) = if req.method() != Method::POST
            || req.uri() != "/window"
            || req
                .headers()
                .get(AUTHORIZATION)
                .is_none_or(|v| v.as_bytes() != auth.as_bytes())
        {
            (StatusCode::FORBIDDEN, vec![])
        } else {
            match page(db, req).await {
                Ok(body) => (StatusCode::OK, body),
                Err(_) => (StatusCode::BAD_REQUEST, vec![]),
            }
        };
        let mut response = Response::new(Full::new(Bytes::from(body)));
        *response.status_mut() = code;
        Ok(response)
    }
    pub(super) async fn run() -> Result<()> {
        if std::fs::metadata(".")?.permissions().mode() & 0o077 != 0 {
            return Err("private working directory required".into());
        }
        let mut nonce = String::new();
        io::stdin().take(65).read_to_string(&mut nonce)?;
        if nonce.len() != 64 || !nonce.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("expected benchmark nonce on stdin".into());
        }
        let auth = format!("Bearer {nonce}");
        let stage = Path::new("candidate");
        let report = rehearse(Path::new("source"), stage)?;
        let db = Candidate::open(stage, &report.id)?;
        db.verify()?;
        if report.threads != 1 || report.live != 0 {
            return Err("expected a single quiescent history".into());
        }
        let listener = UnixListener::bind("./page.sock")?;
        std::fs::set_permissions("./page.sock", std::fs::Permissions::from_mode(0o600))?;
        println!("{}", report.items);
        io::stdout().flush()?;
        let (io, _) = timeout(Duration::from_secs(15), listener.accept()).await??;
        drop(listener);
        std::fs::remove_file("./page.sock")?;
        let conn = http1::Builder::new()
            .max_buf_size(8192)
            .serve_connection(TokioIo::new(io), service_fn(|req| handle(&db, &auth, req)));
        timeout(Duration::from_secs(420), conn).await??;
        Ok(())
    }
}
