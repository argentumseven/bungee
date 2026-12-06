use crate::security::*;
use axum::http::StatusCode;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

pub const COMMANDS: &[&str] = &[
    "message",
    "clear_message",
    "stop_all",
    "take_picture",
    "diagnostics",
    "locate",
    "best_guess",
];
const LOCATION_ACTIONS: &[&str] = &["locate", "best_guess"];
const PROFILE_ACTIONS: &[&str] = &["message", "clear_message", "take_picture", "diagnostics"];

#[derive(serde::Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Focus {
    Active { id: String, since_ms: Option<i64> },
    Switching,
    Unknown,
}

/// Lost mode never checks in less often than this.
const LOST_CHECK_S: i64 = 15;
/// A held request waits at most this long for its profile.
pub const HOLD_S: i64 = 86400;
/// Results the phone sends when Android switched profiles before a command ran.
pub const PROFILE_SWITCHED: &[&str] = &[
    "Android switched profiles before this command ran. Check the active profile and retry.",
    "Android switched profiles before the checks finished. Check the active profile and retry.",
    "This Android profile is inactive. Request a picture in the active profile after enabling theft photos there.",
];

/// A report stays current for two check-ins, and never less than 90 seconds.
pub fn contact_window(check_s: i64) -> i64 {
    (2 * check_s).max(90)
}
/// A command waits two check-ins plus a minute, and never less than five minutes.
pub fn command_ttl(check_s: i64) -> i64 {
    (2 * check_s + 60).max(300)
}

/// How often this installation connects: what it last reported, otherwise the household setting.
pub fn check_interval(db: &Connection, id: &str) -> ApiResult<i64> {
    let reported: Option<i64> = db
        .query_row(
            "SELECT json_extract(management_report,'$.connection_policy.effective.command_check_s') FROM devices WHERE id=?",
            [id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    if let Some(seconds) = reported.filter(|s| *s > 0) {
        return Ok(seconds);
    }
    let household = crate::connection::payload(db, id)?;
    let base = household["intervals"]["command_check_s"]
        .as_i64()
        .unwrap_or(LOST_CHECK_S);
    Ok(if household["lost_mode"].as_bool() == Some(true) {
        base.min(LOST_CHECK_S)
    } else {
        base
    })
}

pub fn focus(db: &Connection, phone: &str, time: i64) -> ApiResult<Focus> {
    let mut query = db.prepare(
        "SELECT id,json_extract(management_report,'$.foreground_since_ms'),
                COALESCE(json_extract(management_report,'$.foreground_user')=1,0),
                COALESCE(last_contact,0),COALESCE(management_report_at,0)
         FROM devices WHERE (id=?1 OR primary_device_id=?1) AND revoked=0 AND public_key IS NOT NULL
         ORDER BY 2 DESC",
    )?;
    let rows = query
        .query_map(params![phone], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, bool>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    // Each installation is judged by its own check-in interval: a battery-saving phone that
    // checks in every five minutes is not "unconfirmed" between check-ins.
    let mut reports = Vec::with_capacity(rows.len());
    for (id, since, foreground, contact, reported) in rows {
        let cutoff = time - contact_window(check_interval(db, &id)?);
        reports.push((
            id,
            since,
            foreground && contact > cutoff && reported > cutoff,
        ));
    }
    let mut legacy = reports
        .iter()
        .filter(|(_, since, active)| since.is_none() && *active);
    if let Some((id, Some(since), active)) = reports.first() {
        // Keep the newest transition even after its owner goes to the background.
        // An older positive report must never become current again by default.
        if !active {
            return Ok(Focus::Unknown);
        }
        if reports
            .get(1)
            .is_some_and(|(_, other, _)| *other == Some(*since))
            || legacy.next().is_some()
        {
            return Ok(Focus::Switching);
        }
        return Ok(Focus::Active {
            id: id.clone(),
            since_ms: Some(*since),
        });
    }
    match (legacy.next(), legacy.next()) {
        (Some((id, _, _)), None) => Ok(Focus::Active {
            id: id.clone(),
            since_ms: None,
        }),
        (Some(_), Some(_)) => Ok(Focus::Switching),
        _ => Ok(Focus::Unknown),
    }
}

/// The installation that most recently reported its Android profile in front, and when. While
/// the phone is quiet this is the best guess of what is on screen.
/// Records which profile is confirmed in front, so the dashboard can name it once the phone goes
/// quiet. A positive report that focus overrules, such as a delayed older claim, is not recorded.
pub fn observe_focus(db: &Connection, member: &str) -> ApiResult<()> {
    let Some(phone) = gps_owner(db, member)? else {
        return Ok(());
    };
    if let Focus::Active { id, .. } = focus(db, &phone, now())? {
        db.execute(
            "UPDATE devices SET foreground_seen_at=? WHERE id=?",
            params![now(), id],
        )?;
    }
    Ok(())
}

pub fn last_active(db: &Connection, phone: &str) -> rusqlite::Result<Option<(String, i64)>> {
    db.query_row(
        "SELECT id,foreground_seen_at FROM devices WHERE (id=?1 OR primary_device_id=?1) AND revoked=0
         AND public_key IS NOT NULL AND foreground_seen_at IS NOT NULL
         -- Within one second, the newer Android foreground transition was in front last.
         ORDER BY foreground_seen_at DESC,json_extract(management_report,'$.foreground_since_ms') DESC LIMIT 1",
        [phone],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
}

pub enum Target {
    /// Deliver to this installation now. `foreground`: it must still be in front when it runs.
    /// `wanted`: the profile choice, kept so a request that misses its profile can wait again.
    Now {
        id: String,
        foreground: bool,
        wanted: Option<String>,
    },
    /// Wait for "active" (whichever profile is in front next) or one profile's id.
    Hold(String),
}

fn multi_profile(db: &Connection, phone: &str) -> ApiResult<bool> {
    db.query_row(
        "SELECT profiles_enabled FROM devices WHERE id=? AND primary_device_id IS NULL AND revoked=0 AND public_key IS NOT NULL",
        [phone],
        |row| row.get::<_, bool>(0),
    )
    .optional()?
    .ok_or(Error(StatusCode::NOT_FOUND, "Paired phone not found"))
}

pub fn has_capability(db: &Connection, id: &str, kind: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM devices WHERE id=?1 AND revoked=0 AND public_key IS NOT NULL
         AND EXISTS(SELECT 1 FROM json_each(capabilities) WHERE value=?2))",
        params![id, kind],
        |row| row.get(0),
    )
}

pub fn command_target(
    db: &Connection,
    phone: String,
    selection: Option<&str>,
    kind: &str,
) -> ApiResult<Target> {
    let now_for = |id: String, foreground: bool, wanted: Option<&str>| Target::Now {
        id,
        foreground,
        wanted: wanted.map(str::to_owned),
    };
    let Some(selection) = selection else {
        if LOCATION_ACTIONS.contains(&kind) {
            return location_target(db, phone, kind);
        }
        return Ok(now_for(phone, false, None));
    };
    if !PROFILE_ACTIONS.contains(&kind) {
        return Err(bad("This command uses the main installation"));
    }
    let multi = multi_profile(db, &phone)?;
    if selection == "active" {
        if !multi {
            return Ok(now_for(phone, false, None));
        }
        return match focus(db, &phone, now())? {
            Focus::Active {
                id,
                since_ms: Some(_),
            } => Ok(now_for(id, true, Some("active"))),
            // The existing camera command independently verifies foreground on the phone.
            Focus::Active { id, since_ms: None } if kind == "take_picture" => {
                Ok(now_for(id, false, Some("active")))
            }
            Focus::Active { .. } => Err(Error(
                StatusCode::CONFLICT,
                "Choose a profile manually until the active installation reports foreground support",
            )),
            // Nothing is confirmed in front: wait, then run in whichever profile is in front.
            Focus::Switching | Focus::Unknown => Ok(Target::Hold("active".into())),
        };
    }
    let member: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM devices WHERE id=?1 AND (id=?2 OR primary_device_id=?2)
         AND revoked=0 AND public_key IS NOT NULL)",
        params![selection, phone],
        |row| row.get(0),
    )?;
    if !member {
        return Err(Error(
            StatusCode::NOT_FOUND,
            "Profile is not paired to this phone",
        ));
    }
    if !multi {
        return Ok(now_for(selection.to_owned(), false, None));
    }
    // Android gives a profile's GPS, camera and notifications only while it is in front,
    // so a request for another profile waits until that profile is active.
    match focus(db, &phone, now())? {
        Focus::Active {
            id,
            since_ms: Some(_),
        } if id == selection => Ok(now_for(id, true, Some(selection))),
        // An installation without foreground reports keeps its earlier behaviour.
        Focus::Active { id, since_ms: None } if id == selection => {
            Ok(now_for(id, false, Some(selection)))
        }
        _ => Ok(Target::Hold(selection.to_owned())),
    }
}

/// Android delivers GPS only to the foreground user, so the main installation cannot take a fix
/// while another profile is active. A phone-level location request then goes to that active
/// companion when it reports GPS support, and the phone rechecks foreground before collecting.
/// While no profile is confirmed in front the request waits for the next one that is.
fn location_target(db: &Connection, phone: String, kind: &str) -> ApiResult<Target> {
    let multi = db
        .query_row(
            "SELECT profiles_enabled FROM devices WHERE id=? AND primary_device_id IS NULL AND revoked=0",
            [&phone],
            |row| row.get::<_, bool>(0),
        )
        .optional()?
        .unwrap_or(false);
    if !multi {
        return Ok(Target::Now {
            id: phone,
            foreground: false,
            wanted: None,
        });
    }
    match focus(db, &phone, now())? {
        Focus::Active {
            id,
            since_ms: Some(_),
        } => location_route(db, &phone, &id, kind),
        Focus::Active { .. } => Ok(Target::Now {
            id: phone,
            foreground: false,
            wanted: None,
        }),
        Focus::Switching | Focus::Unknown => Ok(Target::Hold("active".into())),
    }
}

fn location_route(db: &Connection, phone: &str, active: &str, kind: &str) -> ApiResult<Target> {
    let companion: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM devices WHERE id=? AND primary_device_id=?)",
        params![active, phone],
        |row| row.get(0),
    )?;
    Ok(if companion && has_capability(db, active, kind)? {
        Target::Now {
            id: active.to_owned(),
            foreground: true,
            wanted: Some("active".into()),
        }
    } else {
        Target::Now {
            id: phone.to_owned(),
            foreground: false,
            wanted: None,
        }
    })
}

/// Hands held requests to the installation now in front. Called whenever an installation of the
/// phone connects or reports, so a request runs at the first chance after the phone comes back.
/// A profile request sent to a profile that went quiet before collecting it waits again, within
/// its 24 hours, instead of expiring. Only requests never offered to the phone return: one that
/// was offered may already have run.
pub fn rehold_uncollected(db: &Connection) -> ApiResult<()> {
    let time = now();
    db.execute(
        "UPDATE commands SET status='held',
                device_id=COALESCE((SELECT primary_device_id FROM devices WHERE id=commands.device_id),device_id),
                expires=created+?2,payload=json_remove(payload,'$.require_foreground')
         WHERE status='pending' AND hold_for IS NOT NULL AND expires<=?1 AND created+?2>?1",
        params![time, HOLD_S],
    )?;
    Ok(())
}

/// Whether this installation has requests it has not collected yet, so it can check again at once.
pub fn commands_waiting(db: &Connection, id: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM commands WHERE device_id=? AND status='pending' AND expires>?)",
        params![id, now()],
        |r| r.get(0),
    )
}

pub fn release_held(db: &Connection, member: &str) -> ApiResult<()> {
    rehold_uncollected(db)?;
    let Some(phone) = gps_owner(db, member)? else {
        return Ok(());
    };
    let held = db
        .prepare("SELECT id,kind,payload,hold_for FROM commands WHERE device_id=? AND status='held' AND expires>? ORDER BY created")?
        .query_map(params![phone, now()], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    if held.is_empty() {
        return Ok(());
    }
    let Focus::Active {
        id: active,
        since_ms,
    } = focus(db, &phone, now())?
    else {
        return Ok(());
    };
    for (command, kind, payload, hold_for) in held {
        let target = if hold_for == "active" && LOCATION_ACTIONS.contains(&kind.as_str()) {
            if since_ms.is_some() {
                location_route(db, &phone, &active, &kind)?
            } else {
                Target::Now {
                    id: phone.clone(),
                    foreground: false,
                    wanted: None,
                }
            }
        } else if hold_for == "active" || hold_for == active {
            if since_ms.is_none() && hold_for == "active" && kind != "take_picture" {
                continue;
            }
            Target::Now {
                id: active.clone(),
                foreground: since_ms.is_some(),
                wanted: None,
            }
        } else {
            continue;
        };
        let Target::Now {
            id: target,
            foreground,
            ..
        } = target
        else {
            continue;
        };
        // A profile that cannot do this keeps waiting: another profile may come to the front.
        if !has_capability(db, &target, &kind)? {
            continue;
        }
        let mut payload: Value =
            serde_json::from_str(&payload).unwrap_or_else(|_| serde_json::json!({}));
        if foreground {
            payload["require_foreground"] = Value::Bool(true);
        }
        let expires = now() + command_ttl(check_interval(db, &target)?);
        db.execute(
            "UPDATE commands SET device_id=?,status='pending',payload=?,expires=? WHERE id=? AND status='held'",
            params![target, payload.to_string(), expires, command],
        )?;
    }
    Ok(())
}

/// A profile request that missed its profile waits again, within its original 24 hours.
/// Returns the new request's id.
pub fn requeue(db: &Connection, command: &str) -> ApiResult<Option<String>> {
    let row: Option<(String, String, String, Option<String>, i64)> = db
        .query_row(
            "SELECT device_id,kind,payload,hold_for,created FROM commands WHERE id=?",
            [command],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    let Some((device, kind, payload, Some(hold_for), created)) = row else {
        return Ok(None);
    };
    if created + HOLD_S <= now() {
        return Ok(None);
    }
    let Some(phone) = gps_owner(db, &device)? else {
        return Ok(None);
    };
    let mut payload: Value =
        serde_json::from_str(&payload).unwrap_or_else(|_| serde_json::json!({}));
    if let Some(object) = payload.as_object_mut() {
        object.remove("require_foreground");
    }
    let id = uuid::Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO commands(id,device_id,kind,payload,created,expires,status,hold_for) VALUES(?,?,?,?,?,?,'held',?)",
        params![id, phone, kind, payload.to_string(), created, created + HOLD_S, hold_for],
    )?;
    Ok(Some(id))
}

/// GPS history belongs to the phone: a companion's fixes extend its main installation's history
/// and share its erase generation, so one erase also discards fixes queued in every profile.
pub fn gps_owner(db: &Connection, id: &str) -> rusqlite::Result<Option<String>> {
    db.query_row(
        "SELECT COALESCE(primary_device_id,id) FROM devices WHERE id=? AND revoked=0",
        [id],
        |row| row.get(0),
    )
    .optional()
}

pub fn gps_epoch(db: &Connection, id: &str) -> rusqlite::Result<String> {
    db.query_row(
        "SELECT owner.gps_epoch FROM devices member JOIN devices owner ON owner.id=COALESCE(member.primary_device_id,member.id)
         WHERE member.id=? AND member.revoked=0",
        [id],
        |row| row.get(0),
    )
}

pub fn companion(db: &Connection, id: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM devices WHERE id=? AND primary_device_id IS NOT NULL)",
        [id],
        |r| r.get(0),
    )
}

pub fn require_primary(db: &Connection, id: &str) -> ApiResult<()> {
    if companion(db, id)? {
        return Err(Error(
            StatusCode::FORBIDDEN,
            "Profile companions do not control phone-wide policy",
        ));
    }
    Ok(())
}

pub fn command_allowed(db: &Connection, id: &str, kind: &str) -> ApiResult<()> {
    if companion(db, id)? && !COMMANDS.contains(&kind) {
        return Err(Error(
            StatusCode::FORBIDDEN,
            "This command belongs to the primary phone, not a profile companion",
        ));
    }
    Ok(())
}

// Children first so an explicitly erased phone archive can release its self-FK.
pub fn members(db: &Connection, id: &str) -> rusqlite::Result<Vec<String>> {
    db.prepare("SELECT id FROM devices WHERE id=? OR primary_device_id=? ORDER BY primary_device_id IS NULL")?
        .query_map([id,id], |r| r.get(0))?.collect()
}

pub fn grouped(rows: Vec<Value>) -> Vec<Value> {
    rows.iter()
        .filter(|r| r["primary_device_id"].is_null())
        .map(|r| {
            let mut primary = r.clone();
            let children: Vec<Value> = rows
                .iter()
                .filter(|p| p["primary_device_id"] == r["id"])
                .cloned()
                .collect();
            primary["profile_invitations"] = Value::Array(
                children
                    .iter()
                    .filter(|p| p["enrolled"] != true && p["revoked"] != true)
                    .cloned()
                    .collect(),
            );
            primary["profile_archives"] = Value::Array(
                children
                    .iter()
                    .filter(|p| p["revoked"] == true)
                    .cloned()
                    .collect(),
            );
            primary["profiles"] = Value::Array(
                rows.iter()
                    .filter(|p| {
                        p["primary_device_id"] == r["id"]
                            && p["enrolled"] == true
                            && p["revoked"] != true
                    })
                    .cloned()
                    .collect(),
            );
            primary
        })
        .collect()
}

pub fn check_fingerprint(db: &Connection, id: &str, fingerprint: &str) -> ApiResult<()> {
    let duplicate: bool=db.query_row("SELECT EXISTS(SELECT 1 FROM devices other WHERE other.id<>? AND other.revoked=0 AND other.public_key IS NOT NULL AND other.profile_fingerprint=? AND COALESCE(other.primary_device_id,other.id)=(SELECT COALESCE(primary_device_id,id) FROM devices WHERE id=?))",rusqlite::params![id,fingerprint,id],|r|r.get(0))?;
    if duplicate {
        return Err(Error(
            StatusCode::CONFLICT,
            "This Android profile is already paired to this phone. Reconnect its existing profile instead",
        ));
    }
    Ok(())
}
pub fn metadata(db: &Connection, id: &str) -> ApiResult<Value> {
    let (parent, enabled, label): (Option<String>, bool, Option<String>) = db.query_row(
        "SELECT primary_device_id,profiles_enabled,main_profile_name FROM devices WHERE id=?",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    if let Some(parent) = parent {
        let name: String = db.query_row("SELECT name FROM devices WHERE id=?", [&parent], |r| {
            r.get(0)
        })?;
        Ok(serde_json::json!({"role":"companion","primary_device_id":parent,"primary_name":name}))
    } else if enabled {
        Ok(serde_json::json!({"role":"main","primary_device_id":id,"profile_name":label}))
    } else {
        Ok(Value::Null)
    }
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Setup {
    main_profile_name: String,
}
pub async fn setup(
    axum::extract::State(app): axum::extract::State<crate::App>,
    headers: axum::http::HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
    axum::Json(input): axum::Json<Setup>,
) -> ApiResult<axum::Json<Value>> {
    require_admin(&app, &headers)?;
    if input.main_profile_name.trim().is_empty()
        || input.main_profile_name.chars().count() > 60
        || input.main_profile_name.chars().any(char::is_control)
    {
        return Err(bad(
            "Choose the Android user containing the main installation",
        ));
    }
    let db = app.db.lock().unwrap();
    let changed=db.execute("UPDATE devices SET profiles_enabled=1,main_profile_name=? WHERE id=? AND primary_device_id IS NULL AND revoked=0 AND public_key IS NOT NULL AND profiles_enabled=0",rusqlite::params![input.main_profile_name.trim(),id])?;
    if changed != 1 {
        return Err(Error(
            StatusCode::CONFLICT,
            "Choose a normally paired phone that has not already enabled profiles",
        ));
    }
    crate::store::audit(
        &db,
        "profiles.enabled",
        Some(&id),
        "Existing installation selected as main; awaiting profile confirmation",
    )?;
    Ok(axum::Json(
        serde_json::json!({"enabled":true,"main_profile_name":input.main_profile_name.trim()}),
    ))
}
