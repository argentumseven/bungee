import test from "node:test";
import assert from "node:assert/strict";
import { agreement, duration, resolve, validCustom } from "../web/src/connectionProfile.ts";
import { attentionCount, diagnosticsReadiness, outOfDateText } from "../web/src/diagnosticsReadiness.ts";
import { cameraProtection } from "../web/src/cameraProtection.ts";

// The same values the server sends from GET /api/devices/{id}/connection.
const rules = {
  presets: [
    { profile: "responsive", intervals: { command_check_s: 15, gps_sample_s: 30, gps_upload_s: 15, status_s: 30 } },
    { profile: "standard", intervals: { command_check_s: 15, gps_sample_s: 60, gps_upload_s: 15, status_s: 60 } },
    { profile: "battery_saver", intervals: { command_check_s: 60, gps_sample_s: 300, gps_upload_s: 300, status_s: 300 } },
    { profile: "low_power", intervals: { command_check_s: 300, gps_sample_s: 900, gps_upload_s: 900, status_s: 900 } },
  ],
  limits: { command_check_s: { min: 15, max: 1800 }, gps_sample_s: { min: 30, max: 3600 }, gps_upload_s: { min: 15, max: 3600 }, status_s: { min: 30, max: 3600 } },
  overrides: { haste_gps_sample_s: 10, lost_command_check_s: 15, lost_gps_upload_s: 15, lost_status_s: 30 },
};
const lowPower = rules.presets[3].intervals;
const household = { profile: "low_power", intervals: lowPower };
const reported = (extra = {}) => ({ revision: 2, source: "household", profile: "low_power", effective: lowPower,
  sources: { command_check_s: "household", gps_sample_s: "household", gps_upload_s: "household", status_s: "household" }, reported_at: 1, ...extra });

test("lost mode and haste only shorten intervals, and nothing is sent more often than the phone connects", () => {
  const lost = resolve(lowPower, "household", true, true, rules);
  assert.deepEqual(lost.intervals, { command_check_s: 15, gps_sample_s: 10, gps_upload_s: 15, status_s: 30 });
  assert.deepEqual(lost.sources, { command_check_s: "lost_mode", gps_sample_s: "haste", gps_upload_s: "lost_mode", status_s: "lost_mode" });
  // Haste without lost mode does nothing.
  assert.deepEqual(resolve(lowPower, "household", false, true, rules).intervals, lowPower);
  // A faster profile is never slowed down by lost mode.
  assert.equal(resolve(rules.presets[0].intervals, "household", true, false, rules).sources.status_s, "household");
  const custom = resolve({ command_check_s: 600, gps_sample_s: 60, gps_upload_s: 15, status_s: 60 }, "phone", false, false, rules);
  assert.deepEqual(custom.intervals, { command_check_s: 600, gps_sample_s: 60, gps_upload_s: 600, status_s: 600 });
  assert.equal(custom.sources.gps_upload_s, "limit");
  assert.equal(custom.sources.gps_sample_s, "phone");
});

test("custom intervals must be whole seconds within the limits", () => {
  assert.equal(validCustom(lowPower, rules), true);
  assert.equal(validCustom({ ...lowPower, command_check_s: 10 }, rules), false);
  assert.equal(validCustom({ ...lowPower, status_s: 30.5 }, rules), false);
  assert.equal(validCustom({ ...lowPower, gps_sample_s: 7200 }, rules), false);
  assert.deepEqual([45, 60, 300, 5400].map(duration), ["45 s", "1 min", "5 min", "1.5 h"]);
});

test("reports show whether the household setting, a phone choice or an unexplained value is in use", () => {
  assert.deepEqual(agreement(household, 2, null, rules), { state: "not_reported" });
  assert.deepEqual(agreement(household, 2, reported({ source: "phone", profile: "responsive" }), rules), { state: "phone", profile: "responsive" });
  assert.deepEqual(agreement(household, 3, reported(), rules), { state: "waiting", revision: 3 });
  assert.deepEqual(agreement(household, 2, reported(), rules), { state: "applied" });
  const lost = resolve(lowPower, "household", true, true, rules);
  assert.deepEqual(agreement(household, 2, reported({ effective: lost.intervals, sources: lost.sources }), rules), { state: "applied" });
  // Fifteen-second checks that no rule explains mean something else controls the phone.
  assert.deepEqual(agreement(household, 2, reported({ effective: { ...lowPower, command_check_s: 15 } }), rules), { state: "mismatch", keys: ["command_check_s"] });
});

test("diagnostics readiness names out-of-date installations; when it runs is decided by focus separately", () => {
  const release = { version: "1.1.27", code: 43 };
  const p = extra => ({ id: "a", enrolled: true, last_contact: 1000, capabilities: [], management: { recovery_consent: true, app_version_code: 43 }, ...extra });
  assert.equal(diagnosticsReadiness(p({ capabilities: ["diagnostics"] }), 1000, release).ready, true);
  assert.match(diagnosticsReadiness(p({ management: { recovery_consent: true, app_version_code: 40 } }), 1000, release).detail, /Out of date\. Install Bungee 1\.1\.27/);
  assert.match(diagnosticsReadiness(p({ management: { recovery_consent: false, app_version_code: 43 } }), 1000, release).detail, /Approve recovery commands/);
  assert.match(diagnosticsReadiness(p({ last_contact: 800 }), 1000, release).detail, /Waiting for this installation to connect/);
  assert.equal(diagnosticsReadiness(p({ revoked: true }), 1000, release).detail, "Not paired.");
  const attention = { label: "App version", status: "attention", detail: "Out of date." };
  assert.equal(attentionCount([{ label: "GPS", status: "ok", detail: "" }], [attention]), 1);
  assert.equal(attentionCount(null, []), 0);
});

test("an out-of-date diagnostics report says why in plain words", () => {
  const ran = 1_000_000;
  assert.equal(outOfDateText({ reason: "age" }, ran, ran + 3 * 86400), "The checks ran 3 d ago. Battery, network and storage change within hours.");
  assert.equal(outOfDateText({ reason: "app_version" }, ran, ran + 60), "Bungee's version on the phone has changed since the checks ran.");
  assert.equal(outOfDateText({ reason: "location_services_off", at: ran + 600 }, ran, ran + 1200), "Location was turned off 10 min ago, after the checks ran.");
  // A later server may know reasons this page does not.
  assert.equal(outOfDateText({ reason: "something_new" }, ran, ran + 60), "A setting on the phone has changed since the checks ran.");
});

test("theft-photo protection follows the phone's opt-in, and old reports say so", () => {
  const camera = extra => ({ armed: false, status: "Ready", ...extra });
  assert.equal(cameraProtection(camera({ enabled: false }), 1000, 1010).label, "Off on the phone");
  assert.equal(cameraProtection(camera({ enabled: false }), 1000, 2000).label, "Off at last report");
  assert.deepEqual(cameraProtection(camera({ enabled: true, armed: true }), 1000, 1010), { tone: "ok", label: "Armed", detail: "Ready." });
  const stale = cameraProtection(camera({ enabled: true, armed: true }), 1000, 1600);
  assert.equal(stale.label, "Armed at last report");
  assert.equal(stale.tone, "attention");
  assert.match(stale.detail, /10 min ago/);
  assert.equal(cameraProtection(camera({ enabled: true }), 1000, 1010).label, "Enabled, not armed");
  assert.match(cameraProtection(camera({}), 1000, 1010).detail, /does not report whether theft photos are enabled/);
  assert.equal(cameraProtection(null, null, 1010).label, "Not reported");
});
