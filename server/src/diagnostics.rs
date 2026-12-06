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
    let time = now();
    let report = db.query_row(
        "SELECT c.id,c.created,c.expires,c.status,c.result,c.receipt_received_at,c.diagnostic_checks,d.id,
                CASE WHEN d.primary_device_id IS NULL THEN COALESCE(d.main_profile_name,d.name) ELSE d.name END,c.hold_for
         FROM commands c
         -- A request waiting for one profile belongs to that profile; one for \"active\" to the main installation.
         JOIN devices d ON d.id=CASE WHEN c.status='held' AND c.hold_for<>'active' THEN c.hold_for ELSE c.device_id END
         WHERE (d.id=?1 OR d.primary_device_id=?1) AND d.revoked=0 AND c.kind='diagnostics' AND c.created>=?2
           AND (?3 IS NULL OR d.id=?3)
         ORDER BY c.created DESC,c.rowid DESC LIMIT 1",
        params![id, time - 86400, scope.device],
        |row| {
            let expires: i64 = row.get(2)?;
            let status: String = row.get(3)?;
            let expired = expires <= time && ["pending", "delivered", "held"].contains(&status.as_str());
            let checks = row.get::<_, Option<String>>(6)?
                .and_then(|value| serde_json::from_str::<Value>(&value).ok());
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "created": row.get::<_, i64>(1)?,
                "expires": expires,
                "status": if expired { "expired" } else { &status },
                "result": row.get::<_, Option<String>>(4)?,
                "received_at": row.get::<_, Option<i64>>(5)?,
                "device_id": row.get::<_, String>(7)?,
                "profile_name": row.get::<_, String>(8)?,
                "hold_for": row.get::<_, Option<String>>(9)?,
                "checks": checks,
            }))
        },
    ).optional()?;
    // Server checks describe the installation as it is now, not when the report was made.
    let installation = scope
        .device
        .clone()
        .or_else(|| {
            report
                .as_ref()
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
        "device_id": installation,
        "server_checks": checks,
    })))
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
}
