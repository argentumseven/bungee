mod activity;
mod api;
mod app_updates;
mod connection;
mod credentials;
mod diagnostics;
mod enrollment;
mod export;
mod geography;
mod history;
mod history_import;
mod management;
mod maps;
mod photos;
mod profiles;
mod recurrence;
mod release;
mod runtime;
mod security;
mod sharing;
mod store;
mod tls;

use axum::{
    Router, middleware,
    routing::{delete, get, post},
};
use std::{
    env, fs,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tower_http::services::{ServeDir, ServeFile};

#[derive(Clone)]
pub struct App {
    db: Arc<Mutex<rusqlite::Connection>>,
    origin: String,
    additional_origins: Vec<String>,
    secure_cookie: bool,
    admin_networks: Vec<ipnet::IpNet>,
    limiter: Arc<Mutex<security::RateLimits>>,
    state_dir: PathBuf,
    wg_endpoint: Option<String>,
    geography: Arc<geography::Geography>,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() == Some("--check-geodata") {
        println!("{}", geography::Geography::load()?.status);
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    // SAFETY: PR_SET_DUMPABLE takes a scalar flag and no pointers.
    if unsafe { libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    if std::env::args().nth(1).as_deref() == Some("--hash-admin-password") {
        let password = credentials::read_password()?;
        println!(
            "{}",
            security::password_hash(&password).map_err(|_| "Password hashing failed")?
        );
        return Ok(());
    }
    tracing_subscriber::fmt()
        .with_env_filter("bungee_server=info")
        .init();
    let dir = PathBuf::from(env::var("BUNGEE_STATE_DIR").unwrap_or(".state".into()));
    fs::create_dir_all(&dir)?;
    security::private_dir(&dir)?;
    let origin = env::var("BUNGEE_PUBLIC_ORIGIN").unwrap_or("http://127.0.0.1:8080".into());
    let secure_cookie = origin.starts_with("https://");
    let additional_origins = security::parse_additional_origins(
        &origin,
        &env::var("BUNGEE_ADDITIONAL_ORIGINS").unwrap_or_default(),
    )?;
    let device_bind =
        security::device_bind(&env::var("BUNGEE_DEVICE_BIND").unwrap_or("127.0.0.1:8081".into()))?;
    let admin_bind =
        security::admin_bind(&env::var("BUNGEE_ADMIN_BIND").unwrap_or("127.0.0.1:8080".into()))?;
    let admin_networks = security::admin_networks(secure_cookie)?;
    if !secure_cookie && !admin_bind.ip().is_loopback() {
        return Err("Plain HTTP is limited to loopback development".into());
    }
    if env::var("BUNGEE_TRUST_LOOPBACK_PROXY").as_deref() == Ok("true") {
        return Err("Proxy trust is no longer supported; connect directly to Rust HTTPS".into());
    }
    if !secure_cookie && !origin.starts_with("http://127.0.0.1:") {
        return Err("Use an HTTPS BUNGEE_PUBLIC_ORIGIN for direct Rust TLS".into());
    }
    if env::var_os("BUNGEE_ADMIN_PASSWORD_FILE").is_some() {
        return Err("BUNGEE_ADMIN_PASSWORD_FILE is retired; set the administrator password with the host password command".into());
    }
    let db_path = dir.join("bungee.sqlite3");
    let db = store::open(&db_path)?;
    security::private_file(&db_path)?;
    if std::env::args().nth(1).as_deref() == Some("--set-admin-password") {
        let password = credentials::read_password()?;
        let hash = security::password_hash(&password).map_err(|_| "Password hashing failed")?;
        credentials::replace(&db, &hash)?;
        credentials::initialize(&db, &dir)?;
        println!("Administrator password changed. All sessions signed out.");
        return Ok(());
    }
    credentials::initialize(&db, &dir)?;
    let wg_endpoint = env::var("BUNGEE_WG_ENDPOINT").ok();
    if let Some(endpoint) = &wg_endpoint {
        let address: SocketAddr = endpoint.parse().map_err(|_| "BUNGEE_WG_ENDPOINT must be a literal IP:port (IPv6 uses [IP]:port); no provider DNS lookup")?;
        if address.port() == 0
            || address.port() == 51820
            || address.ip().is_unspecified()
            || address.ip().is_multicast()
        {
            return Err(
                "Choose a reachable IP and a nonzero custom WireGuard port other than 51820".into(),
            );
        }
    }
    let app = App {
        db: Arc::new(Mutex::new(db)),
        origin,
        additional_origins,
        secure_cookie,
        admin_networks,
        limiter: Arc::new(Mutex::new(security::RateLimits::default())),
        state_dir: dir,
        wg_endpoint,
        geography: Arc::new(geography::Geography::load()?),
    };
    // Detect sustained descriptor exhaustion before requests and TLS reloads fail.
    // The deployment uses Docker's restart policy for last-resort recovery.
    #[cfg(target_os = "linux")]
    tokio::spawn(monitor_file_descriptors());
    // Expire sessions across restarts, including snapshots of the development machine.
    app.db.lock().unwrap().execute("DELETE FROM sessions", [])?;
    let housekeeping = app.clone();
    tokio::spawn(async move {
        let mut timer = tokio::time::interval(std::time::Duration::from_secs(60));
        let mut pass = 0u64;
        loop {
            timer.tick().await;
            if let Err(e) = activity::maintain(&housekeeping, pass) {
                tracing::error!(error=%e.1, "Automatic log cleanup failed");
            }
            pass = pass.wrapping_add(1);
            if let Err(e) = geography::collect(&housekeeping) {
                tracing::error!(error=%e.1, "Network observation failed");
            }
            if let Err(e) = enrollment::housekeeping(&housekeeping) {
                tracing::error!(error=%e.1, "Retention or peer synchronization failed");
            }
        }
    });
    let dist = env::var("BUNGEE_WEB_DIR").unwrap_or("web/dist".into());
    let admin = Router::new()
        .route("/healthz", get(api::health))
        .route("/api/password", post(api::change_password))
        .route(
            "/api/session",
            get(api::session).post(api::login).delete(api::logout),
        )
        .route("/api/app-updates", get(app_updates::status))
        .route("/api/app-updates/bungee.apk", get(app_updates::download))
        .route("/api/geography", get(geography::status))
        .route("/api/maps/archive.pmtiles", get(geography::vector_archive))
        .route("/api/maps/regions/{id}/archive.pmtiles", get(maps::archive))
        .route("/api/maps/manage", get(maps::status))
        .route("/api/maps/jobs", post(maps::queue))
        .route("/api/maps/jobs/{id}", delete(maps::cancel))
        .route("/api/maps/{z}/{x}/{y}", get(geography::tile))
        .route("/api/devices", get(api::devices))
        .route("/api/enrollments", post(enrollment::create_enrollment))
        .route("/api/devices/{id}/profiles/setup", post(profiles::setup))
        .route("/api/devices/{id}", delete(api::revoke))
        .route("/api/devices/{id}/disconnect", post(enrollment::disconnect))
        .route("/api/devices/{id}/reconnect", post(enrollment::reconnect))
        .route(
            "/api/devices/{id}/archive",
            delete(enrollment::delete_archive),
        )
        .route(
            "/api/devices/{id}/binding",
            delete(enrollment::purge_binding),
        )
        .route("/api/devices/{id}/location", delete(activity::purge_gps))
        .route("/api/locations", delete(activity::purge_all_gps))
        .route(
            "/api/devices/{id}/history",
            get(history::history).delete(api::clear_history),
        )
        .route("/api/devices/{id}/commands", post(api::command))
        .route("/api/devices/{id}/diagnostics", get(diagnostics::latest))
        .route(
            "/api/devices/{id}/connection",
            get(connection::get).post(connection::save),
        )
        .route("/api/devices/{id}/sharing-history", get(sharing::history))
        .route(
            "/api/devices/{id}/commands/{command}",
            delete(api::cancel_command),
        )
        .route(
            "/api/devices/{id}/photos",
            get(photos::list).delete(photos::erase),
        )
        .route(
            "/api/devices/{id}/photos/{photo}",
            get(photos::image).delete(photos::erase_one),
        )
        .route(
            "/api/photos",
            get(photos::list_all).delete(photos::erase_all),
        )
        .route(
            "/api/devices/{id}/history/import",
            post(history_import::import),
        )
        .route("/api/devices/{id}/history.csv", get(export::history_csv))
        .route(
            "/api/devices/{id}/policy",
            get(management::get_policy).post(management::save_policy),
        )
        .route("/api/audit", get(api::audit))
        .route("/api/activity", get(activity::list).delete(activity::purge))
        .route(
            "/api/retention",
            get(activity::retention).put(activity::set_retention),
        )
        .fallback_service(
            ServeDir::new(&dist).not_found_service(ServeFile::new(format!("{dist}/index.html"))),
        )
        .layer(middleware::from_fn_with_state(
            app.clone(),
            security::browser_guard,
        ))
        .layer(axum::extract::DefaultBodyLimit::max(32 * 1024))
        .with_state(app.clone());
    let device = Router::new()
        .route("/healthz", get(api::health))
        .route("/v1/enroll", post(api::enroll))
        .route("/v1/runtime", post(runtime::acquire))
        .route("/v1/telemetry", post(api::telemetry))
        .route(
            "/v1/photos",
            post(photos::upload)
                .layer(axum::extract::DefaultBodyLimit::max(
                    security::PHOTO_BODY_LIMIT,
                ))
                .layer(middleware::from_fn(photos::admission)),
        )
        .route("/v1/commands", post(api::poll))
        .route("/v1/command-check", post(api::check_command))
        .route("/v1/ack", post(api::ack))
        .route("/v1/app-update", post(app_updates::check))
        .route("/v1/app-update/chunk", post(app_updates::chunk))
        .route("/v1/sync", post(management::sync))
        .layer(middleware::from_fn_with_state(
            app.clone(),
            security::device_source_guard,
        ))
        .layer(axum::extract::DefaultBodyLimit::max(security::BODY_LIMIT))
        .layer(middleware::from_fn(security::declared_size))
        .with_state(app.clone());

    let device_listener = tokio::net::TcpListener::bind(device_bind).await?;
    tracing::info!(%admin_bind, %device_bind, "Bungee listening; admin and device APIs are separate");
    let admin_server = async {
        if secure_cookie {
            let config = tls::load().await?;
            let handle = axum_server::Handle::new();
            let shutdown_handle = handle.clone();
            tokio::spawn(async move {
                shutdown().await;
                shutdown_handle.graceful_shutdown(Some(std::time::Duration::from_secs(10)));
            });
            axum_server::from_tcp_rustls(tls::listener(admin_bind)?, config)
                .handle(handle)
                .serve(admin.into_make_service_with_connect_info::<SocketAddr>())
                .await?;
        } else {
            let listener = tokio::net::TcpListener::bind(admin_bind).await?;
            axum::serve(
                listener,
                admin.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(shutdown())
            .await?;
        }
        Ok::<(), Box<dyn std::error::Error>>(())
    };
    let device_server = async {
        axum::serve(
            device_listener,
            device.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(shutdown())
        .await?;
        Ok::<(), Box<dyn std::error::Error>>(())
    };
    tokio::try_join!(admin_server, device_server)?;
    Ok(())
}

#[cfg(target_os = "linux")]
async fn monitor_file_descriptors() {
    let mut timer = tokio::time::interval(std::time::Duration::from_secs(15));
    let mut critical_checks = 0u8;
    let mut warned = false;
    loop {
        timer.tick().await;
        let mut limit = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        // SAFETY: limit is a valid writable rlimit for the current process.
        if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
            tracing::warn!("Unable to read the process file descriptor limit");
            continue;
        }
        let Ok(directory) = fs::read_dir("/proc/self/fd") else {
            tracing::warn!("Unable to read process file descriptor usage");
            continue;
        };
        let used = directory.filter_map(Result::ok).count() as u64;
        let soft = limit.rlim_cur;
        if soft == 0 || soft == u64::MAX {
            continue;
        }
        let percent = used.saturating_mul(100) / soft;
        if percent >= 75 {
            if !warned {
                tracing::warn!(
                    used,
                    soft_limit = soft,
                    percent,
                    "File descriptor usage is high"
                );
                warned = true;
            }
        } else {
            warned = false;
        }
        if percent >= 90 {
            critical_checks = critical_checks.saturating_add(1);
            if critical_checks >= 3 {
                tracing::error!(
                    used,
                    soft_limit = soft,
                    percent,
                    "File descriptor exhaustion imminent after repeated checks; exiting for supervised restart"
                );
                std::process::exit(75);
            }
        } else {
            critical_checks = 0;
        }
    }
}

async fn shutdown() {
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                .expect("SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {},
            _ = terminate.recv() => {},
        }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}
