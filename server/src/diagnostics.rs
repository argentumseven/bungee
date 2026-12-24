use crate::{App, security::*};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Check {
    label: String,
    status: String,
    detail: String,
}

pub fn validate(kind: &str, status: &str, checks: Option<&[Check]>) -> ApiResult<Option<String>> {
    match (kind, status, checks) {
        ("diagnostics", "executed", Some(checks))
            // Phones send at most 16 so that 1.1.26 servers accept them; leave room for later checks.
            if (1..=24).contains(&checks.len())
                && checks.iter().all(|check| {
                    (1..=48).contains(&check.label.len())
                        && (1..=240).contains(&check.detail.len())
                        && !check.label.chars().any(char::is_control)
                        && !check.detail.chars().any(char::is_control)
                        && ["ok", "attention", "info"].contains(&check.status.as_str())
                }) =>
        {
            Ok(Some(
                serde_json::to_string(checks).map_err(|_| bad("Invalid diagnostics report"))?,
            ))
        }
        ("diagnostics", "executed", _) | (_, _, Some(_)) => Err(bad("Invalid diagnostics report")),
        _ => Ok(None),
    }
}

/// Checks the server makes itself, from what the installation last reported. They cover facts an
/// older app cannot check, such as whether that app is behind the server's own release.
pub fn server_checks(app_version_code: Option<i64>, app_signer: Option<&str>) -> Vec<Value> {
    let version = crate::release::version();
    let code = crate::release::android_code() as i64;
    let mut checks = vec![match app_version_code {
        None => json!({"label":"App version","status":"attention",
            "detail":format!("This installation has not reported its app version, so it predates the version check. Install Bungee {version} from App updates in Bungee on the phone.")}),
        Some(installed) if installed < code => json!({"label":"App version","status":"attention",
            "detail":format!("Out of date. The phone runs version code {installed}; this server offers Bungee {version} (version code {code}). Open App updates in Bungee on the phone to install it.")}),
        Some(installed) if installed > code => json!({"label":"App version","status":"attention",
            "detail":format!("The phone app (version code {installed}) is newer than this server's Bungee {version} (version code {code}). Update the server.")}),
        Some(_) => json!({"label":"App version","status":"ok",
            "detail":format!("Bungee {version} matches this server's release.")}),
    }];
    if let (Some(signer), Some(release)) = (app_signer, crate::app_updates::for_signer(app_signer))
        && release["signer_sha256"].as_str() != Some(signer)
    {
        checks.push(json!({"label":"App signing","status":"attention",
            "detail":"The installed app's signing certificate differs from the server's APK, so Android cannot install server updates over it. See Update recovery under App updates in Bungee on the phone."}));
    }
    checks
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scope {
    /// One installation of the phone: its main installation or a linked profile.
    device: Option<String>,
}

pub async fn latest(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(scope): Query<Scope>,
) -> ApiResult<Json<Value>> {
    require_admin(&app, &headers)?;
    let db = app.db.lock().unwrap();
    let exists: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM devices WHERE id=? AND revoked=0)",
        [&id],
        |row| row.get(0),
    )?;
    if !exists {
        return Err(Error(StatusCode::NOT_FOUND, "Phone not found"));
    }
    if let Some(member) = scope.device.as_deref() {
        let paired: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM devices WHERE id=?1 AND (id=?2 OR primary_device_id=?2) AND revoked=0)",
            params![member, id],
            |row| row.get(0),
        )?;
        if !paired {
            return Err(Error(
                StatusCode::NOT_FOUND,
                "Profile is not paired to this phone",
            ));
        }
    }
    // The newest request and the last completed report are separate answers: asking again, or asking
    // without success, must not hide the results the phone last sent.
    let request = newest_request(&db, &id, scope.device.as_deref())?;
    let report = match (&scope.device, &request) {
        (Some(member), _) => saved_report(&db, &id, Some(member))?,
        (None, Some(r)) => match saved_report(&db, &id, r["device_id"].as_str())? {
            Some(report) => Some(report),
            None => saved_report(&db, &id, None)?,
        },
        (None, None) => saved_report(&db, &id, None)?,
    };
    // A request that finished is described by its report.
    let request = request.filter(|r| {
        r["status"] != "executed" && report.as_ref().is_none_or(|p| p["id"] != r["id"])
    });
    // Server checks describe the installation as it is now, not when the report was made.
    let installation = scope
        .device
        .clone()
        .or_else(|| {
            report
                .as_ref()
                .or(request.as_ref())
                .and_then(|r| r["device_id"].as_str().map(str::to_owned))
        })
        .unwrap_or_else(|| id.clone());
    let (code, signer): (Option<i64>, Option<String>) = db.query_row(
        "SELECT json_extract(management_report,'$.app_version_code'),json_extract(management_report,'$.app_signer_sha256') FROM devices WHERE id=?",
        [&installation],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let mut checks = server_checks(code, signer.as_deref());
    if let Some(check) = focus_check(&db, &id, &installation)? {
        checks.push(check);
    }
    Ok(Json(json!({
        "report": report,
        "request": request,
        "device_id": installation,
        "server_checks": checks,
    })))
}

const PROFILE_NAME: &str = "CASE WHEN d.primary_device_id IS NULL THEN COALESCE(d.main_profile_name,d.name) ELSE d.name END";

/// The newest diagnostics request of the last day for this phone, or for one installation of it.
fn newest_request(
    db: &rusqlite::Connection,
    phone: &str,
    member: Option<&str>,
) -> ApiResult<Option<Value>> {
    let time = now();
    Ok(db.query_row(
        &format!("SELECT c.id,c.created,c.expires,c.status,c.result,d.id,{PROFILE_NAME},c.hold_for
         FROM commands c
         -- A request waiting for one profile belongs to that profile; one for \"active\" to the main installation.
         JOIN devices d ON d.id=CASE WHEN c.status='held' AND c.hold_for<>'active' THEN c.hold_for ELSE c.device_id END
         WHERE (d.id=?1 OR d.primary_device_id=?1) AND d.revoked=0 AND c.kind='diagnostics' AND c.created>=?2
           AND (?3 IS NULL OR d.id=?3)
         ORDER BY c.created DESC,c.rowid DESC LIMIT 1"),
        params![phone, time - 86400, member],
        |row| {
            let expires: i64 = row.get(2)?;
            let status: String = row.get(3)?;
            let expired = expires <= time && ["pending", "delivered", "held"].contains(&status.as_str());
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "created": row.get::<_, i64>(1)?,
                "expires": expires,
                "status": if expired { "expired" } else { &status },
                "result": row.get::<_, Option<String>>(4)?,
                "device_id": row.get::<_, String>(5)?,
                "profile_name": row.get::<_, String>(6)?,
                "hold_for": row.get::<_, Option<String>>(7)?,
            }))
        },
    ).optional()?)
}

/// Keeps an installation's newest report. Receipts can arrive late and out of order, so an older
/// run never replaces a newer one. The versions let a later reader tell whether they changed.
pub fn save(
    db: &rusqlite::Connection,
    device: &str,
    command: &str,
    ran_at: i64,
    received_at: i64,
    checks: &str,
) -> rusqlite::Result<()> {
    db.execute(
        &format!(
            "INSERT INTO diagnostic_reports(device_id,command_id,ran_at,received_at,checks,app_version_code,android_version)
             SELECT id,?2,?3,?4,?5,json_extract(management_report,'$.app_version_code'),{ANDROID} FROM devices WHERE id=?1
             ON CONFLICT(device_id) DO UPDATE SET command_id=excluded.command_id,ran_at=excluded.ran_at,
               received_at=excluded.received_at,checks=excluded.checks,
               app_version_code=excluded.app_version_code,android_version=excluded.android_version
             WHERE excluded.ran_at>=ran_at AND excluded.command_id<>command_id"
        ),
        params![device, command, ran_at, received_at, checks],
    )?;
    Ok(())
}

/// Android's version and security patch as last reported, or NULL when the phone sent neither.
const ANDROID: &str = "NULLIF(TRIM(COALESCE(json_extract(management_report,'$.android_version'),'')||' '||COALESCE(json_extract(management_report,'$.security_patch'),'')),'')";

/// Erases the saved reports of a phone and its linked profiles.
pub fn erase(db: &rusqlite::Connection, phone: &str) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM diagnostic_reports WHERE device_id IN (SELECT id FROM devices WHERE id=?1 OR primary_device_id=?1)",
        [phone],
    )?;
    Ok(())
}

/// The last report the phone completed, however old, for one installation or the phone's newest.
fn saved_report(
    db: &rusqlite::Connection,
    phone: &str,
    member: Option<&str>,
) -> ApiResult<Option<Value>> {
    struct Saved {
        id: String,
        ran_at: i64,
        received_at: i64,
        checks: Value,
        device: String,
        name: String,
        app_changed: bool,
        android_changed: bool,
    }
    let saved = db
        .query_row(
            &format!(
                "SELECT r.command_id,r.ran_at,r.received_at,r.checks,d.id,{PROFILE_NAME},
                   COALESCE(r.app_version_code<>json_extract(d.management_report,'$.app_version_code'),0),
                   COALESCE(r.android_version<>{ANDROID},0)
                 FROM diagnostic_reports r JOIN devices d ON d.id=r.device_id
                 WHERE (d.id=?1 OR d.primary_device_id=?1) AND d.revoked=0 AND (?2 IS NULL OR d.id=?2)
                 ORDER BY r.ran_at DESC LIMIT 1"
            ),
            params![phone, member],
            |row| {
                Ok(Saved {
                    id: row.get(0)?,
                    ran_at: row.get(1)?,
                    received_at: row.get(2)?,
                    checks: serde_json::from_str(&row.get::<_, String>(3)?).unwrap_or(json!([])),
                    device: row.get(4)?,
                    name: row.get(5)?,
                    app_changed: row.get(6)?,
                    android_changed: row.get(7)?,
                })
            },
        )
        .optional()?;
    let Some(saved) = saved else {
        return Ok(None);
    };
    let mut out_of_date = Vec::new();
    if now() - saved.ran_at >= FRESH_SECONDS {
        out_of_date.push(json!({"reason":"age"}));
    }
    if saved.app_changed {
        out_of_date.push(json!({"reason":"app_version"}));
    }
    if saved.android_changed {
        out_of_date.push(json!({"reason":"android_version"}));
    }
    let events = db
        .prepare(
            "SELECT reason,COALESCE(at,recorded_at) FROM sharing_events
             WHERE device_id=?1 AND COALESCE(at,recorded_at)>?2 AND reason IN (SELECT value FROM json_each(?3))
             ORDER BY 2,sequence",
        )?
        .query_map(
            params![
                saved.device,
                saved.ran_at,
                json!(SETTINGS.concat()).to_string()
            ],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?
        .collect::<Result<Vec<(String, i64)>, _>>()?;
    out_of_date.extend(
        changed_settings(&events)
            .into_iter()
            .map(|(reason, at)| json!({"reason":reason,"at":at})),
    );
    Ok(Some(json!({
        "id": saved.id,
        "ran_at": saved.ran_at,
        "received_at": saved.received_at,
        "device_id": saved.device,
        "profile_name": saved.name,
        "checks": saved.checks,
        "out_of_date": out_of_date,
    })))
}

/// Battery, network and storage readings do not describe a phone for longer than a day.
const FRESH_SECONDS: i64 = 86400;

/// Settings the report covers and the phone also reports when they change. Network switches are
/// left out: they are too frequent to say anything about the rest of a report.
const SETTINGS: &[[&str; 2]] = &[
    ["location_services_on", "location_services_off"],
    ["gps_provider_on", "gps_provider_off"],
    ["location_permission_restored", "location_permission_lost"],
    ["background_location_restored", "background_location_lost"],
    ["gps_on", "gps_off"],
    ["power_save_on", "power_save_off"],
];

/// Settings whose value now differs from when the report ran, from the changes since, oldest first.
/// The first change shows what the setting was before it, so one switched off and back on is unchanged.
fn changed_settings(events: &[(String, i64)]) -> Vec<(&str, i64)> {
    SETTINGS
        .iter()
        .filter_map(|pair| {
            let mut changes = events.iter().filter(|(r, _)| pair.contains(&r.as_str()));
            let first = changes.next()?;
            let last = changes.next_back().unwrap_or(first);
            (first.0 == last.0).then_some((last.0.as_str(), last.1))
        })
        .collect()
}

/// Which profile is in front now. A report's own "Android profile" line describes the moment it
/// ran, so on a phone with profiles the server says what is true now beside it.
fn focus_check(
    db: &rusqlite::Connection,
    phone: &str,
    installation: &str,
) -> ApiResult<Option<Value>> {
    let multi: bool = db.query_row(
        "SELECT profiles_enabled FROM devices WHERE id=?",
        [phone],
        |row| row.get(0),
    )?;
    if !multi {
        return Ok(None);
    }
    let name = |id: &str| -> rusqlite::Result<String> {
        db.query_row(
            "SELECT CASE WHEN primary_device_id IS NULL THEN COALESCE(main_profile_name,name) ELSE name END FROM devices WHERE id=?",
            [id],
            |row| row.get(0),
        )
    };
    let this = name(installation)?;
    let detail = match crate::profiles::focus(db, phone, now())? {
        crate::profiles::Focus::Active { id, .. } if id == installation => {
            format!("{this} is the active profile.")
        }
        crate::profiles::Focus::Active { id, .. } => format!(
            "{} is the active profile; {this} is in the background. The phone's checks describe {this} when they ran.",
            name(&id)?
        ),
        crate::profiles::Focus::Switching => {
            "Android is switching profiles; no profile is confirmed in front yet.".to_owned()
        }
        crate::profiles::Focus::Unknown => match crate::profiles::last_active(db, phone)? {
            Some((id, at)) => format!(
                "No profile is confirmed in front. {} was last active {} ago. The phone's checks describe {this} when they ran.",
                name(&id)?,
                ago(now() - at)
            ),
            None => "No profile is confirmed in front.".to_owned(),
        },
    };
    Ok(Some(
        json!({"label":"Active profile now","status":"info","detail":detail}),
    ))
}

fn ago(seconds: i64) -> String {
    match seconds.max(0) {
        s if s < 90 => "less than a minute".to_owned(),
        s if s < 5400 => format!("{} min", s / 60),
        s if s < 172_800 => format!("{} h", s / 3600),
        s => format!("{} days", s / 86400),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn out_of_date_and_unreported_apps_need_attention() {
        let code = crate::release::android_code() as i64;
        for installed in [None, Some(code - 1), Some(code + 1)] {
            assert_eq!(server_checks(installed, None)[0]["status"], "attention");
        }
        let current = server_checks(Some(code), None);
        assert_eq!(current.len(), 1);
        assert_eq!(current[0]["status"], "ok");
    }

    #[test]
    fn a_setting_switched_back_to_what_the_report_saw_is_unchanged() {
        let changed = |events: &[(&str, i64)]| {
            let events: Vec<_> = events.iter().map(|(r, at)| (r.to_string(), *at)).collect();
            changed_settings(&events)
                .into_iter()
                .map(|(r, at)| (r.to_owned(), at))
                .collect::<Vec<_>>()
        };
        assert_eq!(changed(&[]), []);
        assert_eq!(
            changed(&[("location_services_off", 5)]),
            [("location_services_off".to_owned(), 5)]
        );
        assert_eq!(
            changed(&[("location_services_off", 5), ("location_services_on", 6)]),
            []
        );
        assert_eq!(
            changed(&[
                ("location_services_off", 5),
                ("power_save_on", 6),
                ("location_services_on", 7),
                ("network_changed", 8),
                ("location_services_off", 9),
            ]),
            [
                ("location_services_off".to_owned(), 9),
                ("power_save_on".to_owned(), 6)
            ]
        );
    }
}
