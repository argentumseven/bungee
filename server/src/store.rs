use rusqlite::{Connection, params};
use std::path::Path;

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open(path)?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")?;
    initialize(&db)?;
    Ok(db)
}

fn initialize(db: &Connection) -> rusqlite::Result<()> {
    let tx = db.unchecked_transaction()?;
    tx.execute_batch("
      CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS admin_credential(id INTEGER PRIMARY KEY CHECK(id=1), hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS devices(
        id TEXT PRIMARY KEY, name TEXT NOT NULL, public_key TEXT, wg_key TEXT UNIQUE NOT NULL,
        address TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, last_seen INTEGER,
        revoked INTEGER NOT NULL DEFAULT 0, telemetry TEXT, capabilities TEXT NOT NULL DEFAULT '[]',
        last_location TEXT, location_floor INTEGER NOT NULL DEFAULT 0, wg_psk TEXT);
      CREATE TABLE IF NOT EXISTS enrollments(
        hash TEXT PRIMARY KEY, device_id TEXT REFERENCES devices(id), expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS nonces(
        device_id TEXT NOT NULL, nonce TEXT NOT NULL, created INTEGER NOT NULL,
        PRIMARY KEY(device_id,nonce));
      CREATE TABLE IF NOT EXISTS commands(
        id TEXT PRIMARY KEY, device_id TEXT REFERENCES devices(id), kind TEXT NOT NULL,
        payload TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending', result TEXT);
      CREATE TABLE IF NOT EXISTS audit(
        id INTEGER PRIMARY KEY, at INTEGER NOT NULL, action TEXT NOT NULL, device_id TEXT, detail TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS location_history(
        device_id TEXT NOT NULL REFERENCES devices(id), observed_at INTEGER NOT NULL,
        received_at INTEGER NOT NULL, latitude REAL NOT NULL, longitude REAL NOT NULL,
        accuracy REAL NOT NULL, PRIMARY KEY(device_id,observed_at));
      CREATE TABLE IF NOT EXISTS state_history(
        id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL REFERENCES devices(id),
        received_at INTEGER NOT NULL, battery INTEGER NOT NULL, charging INTEGER NOT NULL,
        device_owner INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS state_history_device_time ON state_history(device_id,received_at,id);")?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS device_policies(
        device_id TEXT PRIMARY KEY REFERENCES devices(id), revision INTEGER NOT NULL, policy TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS connection_profiles(
        device_id TEXT PRIMARY KEY REFERENCES devices(id), revision INTEGER NOT NULL, settings TEXT NOT NULL);")?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS network_history(
        device_id TEXT NOT NULL REFERENCES devices(id), observed_at INTEGER NOT NULL,
        received_at INTEGER NOT NULL, ip TEXT NOT NULL, geoip TEXT,
        PRIMARY KEY(device_id,observed_at));",
    )?;
    // Retire only the removed feature's tables and queued diagnostics on upgrade.
    tx.execute_batch(
        "DROP TABLE IF EXISTS dns_summary; DROP TABLE IF EXISTS dns_profiles;
        DELETE FROM commands WHERE kind='dns_check';",
    )?;
    let command_columns = tx
        .prepare("PRAGMA table_info(commands)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    if !command_columns.iter().any(|c| c == "receipt_received_at") {
        tx.execute(
            "ALTER TABLE commands ADD COLUMN receipt_received_at INTEGER",
            [],
        )?;
    }
    for (name, definition) in [
        ("execution_started_at", "INTEGER"),
        ("canceled_at", "INTEGER"),
        ("diagnostic_checks", "TEXT"),
        ("canceled_after_offer", "INTEGER NOT NULL DEFAULT 0"),
        // A held command waits for "active" (whichever profile is in front) or one profile's id.
        ("hold_for", "TEXT"),
    ] {
        if !command_columns.iter().any(|c| c == name) {
            tx.execute(
                &format!("ALTER TABLE commands ADD COLUMN {name} {definition}"),
                [],
            )?;
        }
    }
    // Each installation's last diagnostics report outlives the request that asked for it, which is
    // deleted after a day. Requests are copied only when the table is new: a restart must not bring
    // back an erased report. CASCADE keeps an older server able to delete a phone after a rollback.
    let reports_exist: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='diagnostic_reports')",
        [],
        |r| r.get(0),
    )?;
    if !reports_exist {
        tx.execute_batch("CREATE TABLE diagnostic_reports(
            device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE, command_id TEXT NOT NULL,
            ran_at INTEGER NOT NULL, received_at INTEGER NOT NULL, app_version_code INTEGER,
            android_version TEXT, checks TEXT NOT NULL);
          INSERT OR REPLACE INTO diagnostic_reports(device_id,command_id,ran_at,received_at,checks)
            SELECT device_id,id,receipt_received_at,receipt_received_at,diagnostic_checks FROM commands
            WHERE kind='diagnostics' AND diagnostic_checks IS NOT NULL AND receipt_received_at IS NOT NULL
            ORDER BY receipt_received_at,rowid;")?;
    }
    let location_columns = tx
        .prepare("PRAGMA table_info(location_history)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    for (name, definition) in [
        ("source", "TEXT NOT NULL DEFAULT 'passive'"),
        ("samples", "INTEGER NOT NULL DEFAULT 1"),
        ("system_vpn", "INTEGER"),
        ("imported_at", "INTEGER"),
    ] {
        if !location_columns.iter().any(|c| c == name) {
            tx.execute(
                &format!("ALTER TABLE location_history ADD COLUMN {name} {definition}"),
                [],
            )?;
        }
    }
    // Upgrade the initial schema without losing an offline phone's existing fix.
    let columns = tx
        .prepare("PRAGMA table_info(devices)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    for (name, definition) in [
        ("profiles_enabled", "INTEGER NOT NULL DEFAULT 0"),
        ("main_profile_name", "TEXT"),
        ("profile_fingerprint", "TEXT"),
        ("runtime_required", "INTEGER NOT NULL DEFAULT 0"),
        ("management_report_at", "INTEGER"),
        // When this installation last reported that its Android profile was in front.
        ("foreground_seen_at", "INTEGER"),
        // Why the newest report from this installation was refused, so the dashboard can say so.
        ("report_error", "TEXT"),
        ("report_error_at", "INTEGER"),
    ] {
        if !columns.iter().any(|c| c == name) {
            tx.execute(
                &format!("ALTER TABLE devices ADD COLUMN {name} {definition}"),
                [],
            )?;
        }
    }
    tx.execute_batch("CREATE TABLE IF NOT EXISTS device_runtimes(
        device_id TEXT PRIMARY KEY REFERENCES devices(id), instance TEXT NOT NULL,
        secret_hash TEXT NOT NULL, generation INTEGER NOT NULL, expires INTEGER NOT NULL,
        report_sequence INTEGER NOT NULL DEFAULT 0, conflict_at INTEGER, conflicts INTEGER NOT NULL DEFAULT 0);")?;
    if !columns.iter().any(|c| c == "primary_device_id") {
        tx.execute(
            "ALTER TABLE devices ADD COLUMN primary_device_id TEXT REFERENCES devices(id)",
            [],
        )?;
    }
    tx.execute(
        "CREATE INDEX IF NOT EXISTS devices_primary ON devices(primary_device_id)",
        [],
    )?;
    tx.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS devices_profile_identity ON devices(COALESCE(primary_device_id,id),profile_fingerprint) WHERE revoked=0 AND public_key IS NOT NULL AND profile_fingerprint IS NOT NULL;")?;
    if !columns.iter().any(|c| c == "binding_released") {
        tx.execute(
            "ALTER TABLE devices ADD COLUMN binding_released INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if !columns.iter().any(|c| c == "last_poll") {
        tx.execute("ALTER TABLE devices ADD COLUMN last_poll INTEGER", [])?;
    }
    if !columns.iter().any(|c| c == "last_contact") {
        tx.execute("ALTER TABLE devices ADD COLUMN last_contact INTEGER", [])?;
        tx.execute("UPDATE devices SET last_contact=last_seen", [])?;
    }
    if !columns.iter().any(|c| c == "gps_epoch") {
        tx.execute(
            "ALTER TABLE devices ADD COLUMN gps_epoch TEXT NOT NULL DEFAULT ''",
            [],
        )?;
    }
    if !columns.iter().any(|c| c == "photo_epoch") {
        tx.execute(
            "ALTER TABLE devices ADD COLUMN photo_epoch TEXT NOT NULL DEFAULT ''",
            [],
        )?;
    }
    tx.execute(
        "UPDATE devices SET photo_epoch=lower(hex(randomblob(32))) WHERE photo_epoch=''",
        [],
    )?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS recovery_photos(
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL REFERENCES devices(id),
        photo_id TEXT NOT NULL, captured_at INTEGER NOT NULL, received_at INTEGER NOT NULL,
        failed_attempts INTEGER NOT NULL, reason TEXT NOT NULL, jpeg BLOB NOT NULL,
        UNIQUE(device_id,photo_id));
        CREATE INDEX IF NOT EXISTS recovery_photos_device_sequence ON recovery_photos(device_id,sequence);
        CREATE INDEX IF NOT EXISTS recovery_photos_device_received ON recovery_photos(device_id,received_at);")?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS erased_photos(device_id TEXT NOT NULL REFERENCES devices(id),photo_id TEXT NOT NULL,PRIMARY KEY(device_id,photo_id));")?;
    if !columns.iter().any(|c| c == "sharing_epoch") {
        tx.execute(
            "ALTER TABLE devices ADD COLUMN sharing_epoch TEXT NOT NULL DEFAULT ''",
            [],
        )?;
    }
    tx.execute(
        "UPDATE devices SET sharing_epoch=lower(hex(randomblob(32))) WHERE sharing_epoch=''",
        [],
    )?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS sharing_events(
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL REFERENCES devices(id),
        event_id TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER, recorded_at INTEGER NOT NULL, received_at INTEGER NOT NULL,
        UNIQUE(device_id,event_id));
        CREATE INDEX IF NOT EXISTS sharing_events_device_sequence ON sharing_events(device_id,sequence);")?;
    let event_columns = tx
        .prepare("PRAGMA table_info(sharing_events)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    if !event_columns.iter().any(|c| c == "detail") {
        tx.execute("ALTER TABLE sharing_events ADD COLUMN detail TEXT", [])?;
    }
    if !columns.iter().any(|c| c == "activity_floor") {
        tx.execute(
            "ALTER TABLE devices ADD COLUMN activity_floor INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    // Chronological activity browsing and bounded self-trimming. Phone events sort by when
    // they happened (or were detected), not when a reconnecting phone delivered them.
    tx.execute_batch(
        "CREATE INDEX IF NOT EXISTS audit_time ON audit(at,id);
        CREATE INDEX IF NOT EXISTS sharing_events_time ON sharing_events(COALESCE(at,recorded_at),sequence);
        CREATE TABLE IF NOT EXISTS retention_settings(
          id INTEGER PRIMARY KEY CHECK(id=1), gps_days INTEGER NOT NULL DEFAULT 0, activity_days INTEGER NOT NULL DEFAULT 0);
        INSERT OR IGNORE INTO retention_settings(id,gps_days,activity_days) VALUES(1,0,0);",
    )?;
    // Opaque generations never depend on handset clocks. Preserve them across restarts.
    tx.execute(
        "UPDATE devices SET gps_epoch=lower(hex(randomblob(32))) WHERE gps_epoch=''",
        [],
    )?;
    if !columns.iter().any(|c| c == "history_revision") {
        tx.execute(
            "ALTER TABLE devices ADD COLUMN history_revision INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if !columns.iter().any(|c| c == "last_location") {
        tx.execute("ALTER TABLE devices ADD COLUMN last_location TEXT", [])?;
        tx.execute("UPDATE devices SET last_location=json_extract(telemetry,'$.location')
            WHERE revoked=0 AND json_valid(telemetry) AND json_type(telemetry,'$.location')='object'", [])?;
        tx.execute(
            "UPDATE devices SET telemetry=json_set(telemetry,'$.location',NULL)
            WHERE json_valid(telemetry)",
            [],
        )?;
    }
    if !columns.iter().any(|c| c == "location_floor") {
        tx.execute(
            "ALTER TABLE devices ADD COLUMN location_floor INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if !columns.iter().any(|c| c == "wg_psk") {
        tx.execute("ALTER TABLE devices ADD COLUMN wg_psk TEXT", [])?;
    }
    if !columns.iter().any(|c| c == "network_floor") {
        tx.execute(
            "ALTER TABLE devices ADD COLUMN network_floor INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if !columns.iter().any(|c| c == "management_report") {
        tx.execute("ALTER TABLE devices ADD COLUMN management_report TEXT", [])?;
    }
    // Run exactly once: restarting after erasure must never resurrect an old point.
    let history_migrated: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_user_version WHERE user_version>=2)",
        [],
        |r| r.get(0),
    )?;
    if !history_migrated {
        tx.execute(
            "INSERT OR IGNORE INTO location_history(device_id,observed_at,received_at,latitude,longitude,accuracy)
            SELECT id,json_extract(last_location,'$.observed_at'),COALESCE(last_seen,created),
              json_extract(last_location,'$.latitude'),json_extract(last_location,'$.longitude'),
              json_extract(last_location,'$.accuracy') FROM devices
            WHERE revoked=0 AND json_valid(last_location) AND json_type(last_location)='object'",
            [],
        )?;
        tx.execute_batch("PRAGMA user_version=2;")?;
    }
    // Repair only a missing cache from retained history. Explicit GPS erasure
    // deletes those rows, so this cannot resurrect an erased fix.
    tx.execute("UPDATE devices SET last_location=(SELECT json_object('latitude',latitude,'longitude',longitude,'accuracy',accuracy,'observed_at',observed_at,'source',source,'samples',samples,'system_vpn',json(CASE WHEN system_vpn IS NULL THEN 'null' WHEN system_vpn=1 THEN 'true' ELSE 'false' END),'imported_at',imported_at) FROM location_history WHERE device_id=devices.id ORDER BY observed_at DESC LIMIT 1) WHERE last_location IS NULL",[])?;
    tx.execute_batch("UPDATE devices SET management_report=json_remove(management_report,'$.system_dns','$.dns_active')
        WHERE json_valid(management_report);")?;
    tx.commit()
}

pub fn audit(
    db: &Connection,
    action: &str,
    device: Option<&str>,
    detail: &str,
) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO audit(at,action,device_id,detail) VALUES(?,?,?,?)",
        params![crate::security::now(), action, device, detail],
    )?;
    // Retain a bounded audit trail; never include coordinates or credentials in the audit.
    db.execute(
        "DELETE FROM audit WHERE id < (SELECT COALESCE(MAX(id),0)-? FROM audit)",
        [crate::activity::AUDIT_MAX_ROWS],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initial_schema_upgrade_preserves_offline_location_and_does_not_restore_erased_data() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE devices(
            id TEXT PRIMARY KEY, name TEXT NOT NULL, public_key TEXT, wg_key TEXT UNIQUE NOT NULL,
            address TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, last_seen INTEGER,
            revoked INTEGER NOT NULL DEFAULT 0, telemetry TEXT, capabilities TEXT NOT NULL DEFAULT '[]');").unwrap();
        let old = serde_json::json!({"battery":21,"charging":false,"device_owner":false,"capabilities":[],
            "location":{"latitude":37.78,"longitude":-122.42,"accuracy":12,"observed_at":1000}});
        db.execute("INSERT INTO devices(id,name,wg_key,address,created,last_seen,telemetry) VALUES('test','Test phone','public-test-key','10.77.0.2',1,1000,?)", [old.to_string()]).unwrap();
        initialize(&db).unwrap();
        let epoch: String = db
            .query_row("SELECT gps_epoch FROM devices WHERE id='test'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(epoch.len(), 64);
        initialize(&db).unwrap();
        assert_eq!(
            db.query_row("SELECT gps_epoch FROM devices WHERE id='test'", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
            epoch
        );
        let (state, location, floor): (String, String, i64) = db
            .query_row(
                "SELECT telemetry,last_location,location_floor FROM devices WHERE id='test'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&location).unwrap(),
            old["location"]
        );
        assert!(serde_json::from_str::<serde_json::Value>(&state).unwrap()["location"].is_null());
        assert_eq!(floor, 0);
        assert_eq!(
            db.query_row(
                "SELECT observed_at FROM location_history WHERE device_id='test'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1000
        );
        db.execute("DELETE FROM location_history WHERE device_id='test'", [])
            .unwrap();
        db.execute(
            "UPDATE devices SET last_location=NULL,location_floor=2000 WHERE id='test'",
            [],
        )
        .unwrap();
        initialize(&db).unwrap();
        let (location, floor): (Option<String>, i64) = db
            .query_row(
                "SELECT last_location,location_floor FROM devices WHERE id='test'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert!(location.is_none());
        assert_eq!(floor, 2000);
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM location_history", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
}
