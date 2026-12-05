//! Connection & battery profile: how often a phone checks in, samples GPS and reports.
//!
//! There is one household setting per phone, kept here with its own revision. The phone may
//! choose its own profile locally instead; local choice wins, as with every other consent on the
//! phone. Lost mode and haste then shorten some intervals while they are active. The phone
//! reports the values it actually uses and why, so the dashboard can show one effective
//! configuration instead of several settings that silently compete.
use crate::{App, security::*, store};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Intervals {
    /// Connect, collect commands and sync phone status.
    pub command_check_s: u32,
    /// Passive GPS sampling.
    pub gps_sample_s: u32,
    /// Longest wait before newly saved GPS fixes are sent.
    pub gps_upload_s: u32,
    /// Battery and status report when nothing else is sent.
    pub status_s: u32,
}

pub const STANDARD: Intervals = Intervals {
    command_check_s: 15,
    gps_sample_s: 60,
    gps_upload_s: 15,
    status_s: 60,
};
pub const PRESETS: &[(&str, Intervals)] = &[
    (
        "responsive",
        Intervals {
            command_check_s: 15,
            gps_sample_s: 30,
            gps_upload_s: 15,
            status_s: 30,
        },
    ),
    ("standard", STANDARD),
    (
        "battery_saver",
        Intervals {
            command_check_s: 60,
            gps_sample_s: 300,
            gps_upload_s: 300,
            status_s: 300,
        },
    ),
    (
        "low_power",
        Intervals {
            command_check_s: 300,
            gps_sample_s: 900,
            gps_upload_s: 900,
            status_s: 900,
        },
    ),
];
/// Inclusive bounds for a custom profile. Haste may sample GPS faster than a profile can.
pub const LIMITS: [(&str, u32, u32); 4] = [
    ("command_check_s", 15, 1800),
    ("gps_sample_s", 30, 3600),
    ("gps_upload_s", 15, 3600),
    ("status_s", 30, 3600),
];
pub const HASTE_GPS_S: u32 = 10;
pub const LOST_COMMAND_CHECK_S: u32 = 15;
pub const LOST_GPS_UPLOAD_S: u32 = 15;
pub const LOST_STATUS_S: u32 = 30;
const SOURCES: &[&str] = &["household", "phone", "lost_mode", "haste", "limit"];

impl Intervals {
    fn values(&self) -> [u32; 4] {
        [
            self.command_check_s,
            self.gps_sample_s,
            self.gps_upload_s,
            self.status_s,
        ]
    }
    fn within_limits(&self) -> bool {
        self.values()
            .iter()
            .zip(LIMITS)
            .all(|(value, (_, low, high))| (low..=high).contains(value))
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    pub profile: String,
    pub intervals: Intervals,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            profile: "standard".into(),
            intervals: STANDARD,
        }
    }
}
impl Settings {
    /// A preset always means its published values; only "custom" carries its own.
    pub fn normalized(self) -> Option<Self> {
        if self.profile == "custom" {
            return self.intervals.within_limits().then_some(self);
        }
        PRESETS
            .iter()
            .find(|(name, _)| *name == self.profile)
            .map(|(name, intervals)| Self {
                profile: (*name).into(),
                intervals: *intervals,
            })
    }
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Sources {
    pub command_check_s: String,
    pub gps_sample_s: String,
    pub gps_upload_s: String,
    pub status_s: String,
}

/// What the phone reports it is actually using.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Report {
    /// The household revision the phone has stored, whether or not it currently follows it.
    pub revision: i64,
    /// "household" or "phone": whose profile the phone uses as its base.
    pub source: String,
    pub profile: String,
    pub effective: Intervals,
    pub sources: Sources,
    pub reported_at: i64,
}
impl Report {
    /// Every field is in range. The revision is checked separately: a phone can hold a newer
    /// revision than a server restored from a backup, and must still get the current setting.
    pub fn valid(&self) -> bool {
        let e = &self.effective;
        let sources = [
            &self.sources.command_check_s,
            &self.sources.gps_sample_s,
            &self.sources.gps_upload_s,
            &self.sources.status_s,
        ];
        self.revision >= 0
            && ["household", "phone"].contains(&self.source.as_str())
            && (self.profile == "custom" || PRESETS.iter().any(|(name, _)| *name == self.profile))
            && (LIMITS[0].1..=LIMITS[0].2).contains(&e.command_check_s)
            && (HASTE_GPS_S..=LIMITS[1].2).contains(&e.gps_sample_s)
            && (LIMITS[2].1..=LIMITS[2].2).contains(&e.gps_upload_s)
            && (LIMITS[3].1..=LIMITS[3].2).contains(&e.status_s)
            && sources.iter().all(|s| SOURCES.contains(&s.as_str()))
            && self.reported_at > 0
            && self.reported_at <= now() + 120
    }
}

/// The phone that owns a setting: a linked profile follows its main installation.
fn owner(db: &Connection, id: &str) -> rusqlite::Result<String> {
    db.query_row(
        "SELECT COALESCE(primary_device_id,id) FROM devices WHERE id=?",
        [id],
        |r| r.get(0),
    )
}

pub fn read(db: &Connection, id: &str) -> ApiResult<(i64, Settings)> {
    let owner = owner(db, id)?;
    let saved: Option<(i64, String)> = db
        .query_row(
            "SELECT revision,settings FROM connection_profiles WHERE device_id=?",
            [&owner],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match saved {
        Some((revision, settings)) => Ok((
            revision,
            serde_json::from_str(&settings)
                .map_err(|_| bad("Stored connection profile is invalid"))?,
        )),
        None => Ok((0, Settings::default())),
    }
}

/// Sent with every sync. Lost mode and haste are the household request; each installation
/// applies them only with its own local recovery consent.
pub fn payload(db: &Connection, id: &str) -> ApiResult<Value> {
    let (revision, settings) = read(db, id)?;
    let owner = owner(db, id)?;
    let policy: Option<String> = db
        .query_row(
            "SELECT policy FROM device_policies WHERE device_id=?",
            [&owner],
            |r| r.get(0),
        )
        .optional()?;
    let policy: crate::management::Policy = policy
        .and_then(|p| serde_json::from_str(&p).ok())
        .unwrap_or_default();
    Ok(json!({
        "revision": revision,
        "profile": settings.profile,
        "intervals": settings.intervals,
        "lost_mode": policy.lost_mode,
        "haste": policy.lost_mode && policy.haste,
    }))
}

pub async fn get(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    require_admin(&app, &headers)?;
    let db = app.db.lock().unwrap();
    let exists: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM devices WHERE id=? AND revoked=0)",
        [&id],
        |r| r.get(0),
    )?;
    if !exists {
        return Err(Error(StatusCode::NOT_FOUND, "Device not found"));
    }
    let (revision, settings) = read(&db, &id)?;
    // The dashboard previews effective values with the same rules the phone applies.
    Ok(Json(json!({
        "revision": revision,
        "settings": settings,
        "presets": PRESETS.iter().map(|(name, intervals)| json!({"profile":name,"intervals":intervals})).collect::<Vec<_>>(),
        "limits": LIMITS.iter().map(|(key, low, high)| (key.to_string(), json!({"min":low,"max":high}))).collect::<serde_json::Map<_, _>>(),
        "overrides": {
            "haste_gps_sample_s": HASTE_GPS_S,
            "lost_command_check_s": LOST_COMMAND_CHECK_S,
            "lost_gps_upload_s": LOST_GPS_UPLOAD_S,
            "lost_status_s": LOST_STATUS_S,
        },
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Save {
    expected_revision: i64,
    settings: Settings,
}
pub async fn save(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<Save>,
) -> ApiResult<Json<Value>> {
    require_admin(&app, &headers)?;
    let settings = input.settings.normalized().ok_or_else(|| {
        bad("Choose a listed profile, or custom intervals within the allowed range")
    })?;
    let mut db = app.db.lock().unwrap();
    let tx = db.transaction()?;
    crate::profiles::require_primary(&tx, &id)?;
    let enrolled: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM devices WHERE id=? AND revoked=0 AND public_key IS NOT NULL)",
        [&id],
        |r| r.get(0),
    )?;
    if !enrolled {
        return Err(Error(StatusCode::NOT_FOUND, "Enrolled phone not found"));
    }
    let (revision, _) = read(&tx, &id)?;
    if revision != input.expected_revision {
        return Err(Error(
            StatusCode::CONFLICT,
            "Connection profile changed; reload before saving",
        ));
    }
    let revision = revision
        .checked_add(1)
        .ok_or_else(|| bad("Connection profile revision limit reached"))?;
    tx.execute(
        "INSERT INTO connection_profiles(device_id,revision,settings) VALUES(?,?,?)
         ON CONFLICT(device_id) DO UPDATE SET revision=excluded.revision,settings=excluded.settings",
        params![id, revision, serde_json::to_string(&settings).unwrap()],
    )?;
    store::audit(
        &tx,
        "connection.updated",
        Some(&id),
        &format!(
            "Connection profile set to {}; awaiting phone report",
            settings.profile
        ),
    )?;
    tx.commit()?;
    Ok(Json(json!({"revision":revision,"settings":settings})))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn presets_carry_their_published_values() {
        let tampered = Settings {
            profile: "low_power".into(),
            intervals: STANDARD,
        };
        assert_eq!(
            tampered.normalized().unwrap().intervals,
            PRESETS[3].1,
            "a preset name cannot smuggle other values"
        );
        assert!(
            Settings {
                profile: "unknown".into(),
                intervals: STANDARD
            }
            .normalized()
            .is_none()
        );
    }
    #[test]
    fn custom_intervals_stay_within_limits() {
        let custom = |command_check_s, gps_sample_s| Settings {
            profile: "custom".into(),
            intervals: Intervals {
                command_check_s,
                gps_sample_s,
                gps_upload_s: 60,
                status_s: 60,
            },
        };
        assert!(custom(15, 30).normalized().is_some());
        assert!(custom(14, 30).normalized().is_none());
        assert!(
            custom(15, 10).normalized().is_none(),
            "only haste samples faster than 30 s"
        );
        assert!(custom(1801, 60).normalized().is_none());
        for (_, preset) in PRESETS {
            assert!(preset.within_limits());
        }
    }
}
