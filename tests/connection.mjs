import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fixture } from "./support/server.mjs";
import { phone } from "./support/phone.mjs";

// Connection profiles, theft-photo opt-in reports and server diagnostics checks against a real
// ephemeral server. All names, keys and reports are fixtures.
const now = () => Math.floor(Date.now() / 1000);
const standard = { command_check_s: 15, gps_sample_s: 60, gps_upload_s: 15, status_s: 60 };
const lowPower = { command_check_s: 300, gps_sample_s: 900, gps_upload_s: 900, status_s: 900 };
const report = (extra = {}) => ({
  revision: 0, source: "household", profile: "standard", effective: standard,
  sources: { command_check_s: "household", gps_sample_s: "household", gps_upload_s: "household", status_s: "household" },
  reported_at: now(), ...extra,
});
const release = JSON.parse(await readFile("release.json", "utf8"));

test("the household profile is saved with revisions, normalized and sent to every installation", async t => {
  const f = await fixture(t), main = await phone(f, { profiles: true, name: "Owner phone" });
  const sandbox = await phone(f, { primaryDeviceId: main.id, name: "Sandbox", capabilities: ["message"] });
  const path = `/api/devices/${main.id}/connection`;
  const initial = await (await f.admin(path)).json();
  assert.equal(initial.revision, 0);
  assert.deepEqual(initial.settings, { profile: "standard", intervals: standard });
  assert.deepEqual(initial.presets.map(p => p.profile), ["responsive", "standard", "battery_saver", "low_power"]);
  assert.deepEqual(initial.limits.command_check_s, { min: 15, max: 1800 });
  assert.equal(initial.overrides.haste_gps_sample_s, 10);

  // A preset name cannot carry other values; custom values must be within the limits.
  const saved = await f.admin(path, "POST", { expected_revision: 0, settings: { profile: "low_power", intervals: standard } });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { revision: 1, settings: { profile: "low_power", intervals: lowPower } });
  assert.equal((await f.admin(path, "POST", { expected_revision: 0, settings: { profile: "standard", intervals: standard } })).status, 409);
  assert.equal((await f.admin(path, "POST", { expected_revision: 1, settings: { profile: "custom", intervals: { ...standard, command_check_s: 5 } } })).status, 400);
  assert.equal((await f.admin(path, "POST", { expected_revision: 1, settings: { profile: "fastest", intervals: standard } })).status, 400);
  // A linked profile follows its main installation; it has no setting of its own.
  assert.equal((await f.admin(`/api/devices/${sandbox.id}/connection`, "POST", { expected_revision: 1, settings: { profile: "standard", intervals: standard } })).status, 403);
  assert.equal((await (await f.admin(`/api/devices/${sandbox.id}/connection`)).json()).settings.profile, "low_power");

  // Every sync carries the setting with the household lost-mode request. Haste needs lost mode.
  const synced = await (await main.request("/v1/sync", { report: { recovery_consent: true } })).json();
  assert.deepEqual(synced.connection, { revision: 1, profile: "low_power", intervals: lowPower, lost_mode: false, haste: false });
  assert.equal((await f.admin(`/api/devices/${main.id}/policy`, "POST", { expected_revision: 0, policy: { lost_mode: true, haste: true, recovery_message: "Find this phone" } })).status, 200);
  const companion = await (await sandbox.request("/v1/sync", { report: { recovery_consent: true } })).json();
  assert.deepEqual(companion.connection, { revision: 1, profile: "low_power", intervals: lowPower, lost_mode: true, haste: true });
  const audit = await (await f.admin("/api/audit")).json();
  assert.ok(JSON.stringify(audit).includes("connection.updated"));
});

test("phones report the profile they use; impossible or unknown reports never show as applied", async t => {
  const f = await fixture(t), p = await phone(f, { runtime: true, name: "Avery’s Pixel" });
  const poll = await (await p.request("/v1/commands", {})).json();
  assert.equal(poll.connection_policy_supported, true);
  assert.equal(poll.camera_opt_in_supported, true);
  const sync = report => p.request("/v1/sync", { report: { recovery_consent: true, ...report } });
  const stored = async () => (await (await f.admin("/api/devices")).json()).devices[0].management?.connection_policy ?? null;

  assert.equal((await sync({ connection_policy: report({ source: "phone", profile: "battery_saver" }) })).status, 200);
  assert.equal((await stored()).profile, "battery_saver");
  // Values outside every limit are refused, as are unknown sources and fields.
  assert.equal((await sync({ connection_policy: report({ effective: { ...standard, command_check_s: 2 } }) })).status, 400);
  assert.equal((await sync({ connection_policy: report({ sources: { ...report().sources, status_s: "server" } }) })).status, 400);
  assert.equal((await sync({ connection_policy: { ...report(), extra: 1 } })).status, 400);
  // Haste may sample every 10 seconds; nothing else may.
  assert.equal((await sync({ connection_policy: report({ effective: { ...standard, gps_sample_s: 10 }, sources: { ...report().sources, gps_sample_s: "haste" } }) })).status, 200);
  // A revision this server never issued (for example after a restore from backup) is not stored,
  // and the reply carries the current setting so the phone corrects itself.
  const ahead = await sync({ connection_policy: report({ revision: 7 }) });
  assert.equal(ahead.status, 200);
  assert.equal((await ahead.json()).connection.revision, 0);
  assert.equal(await stored(), null);
});

test("a disabled theft-photo camera can never be reported as armed", async t => {
  const f = await fixture(t), p = await phone(f, { runtime: true, name: "Avery’s Pixel" });
  const camera = extra => ({ armed: false, pending: 0, dropped: 0, status: "Off", failed_in_row: 0, queued: [], reported_at: now(), ...extra });
  const sync = c => p.request("/v1/sync", { report: { recovery_consent: true, camera: c } });
  assert.equal((await sync(camera({ enabled: false, armed: true }))).status, 400);
  assert.equal((await sync(camera({ enabled: false }))).status, 200);
  const devices = await (await f.admin("/api/devices")).json();
  assert.equal(devices.devices[0].management.camera.enabled, false);
  assert.equal((await sync(camera({ enabled: true, armed: true, status: "Ready" }))).status, 200);
  // Older apps do not send the opt-in.
  assert.equal((await sync(camera({ armed: true }))).status, 200);
});

test("diagnostics include the server's app version check for the chosen installation", async t => {
  const f = await fixture(t), main = await phone(f, { profiles: true, name: "Owner phone" });
  const sandbox = await phone(f, { primaryDeviceId: main.id, name: "Sandbox", capabilities: ["message"] });
  await main.request("/v1/sync", { report: { recovery_consent: true, app_version_code: release.android_version_code } });
  await sandbox.request("/v1/sync", { report: { recovery_consent: true, app_version_code: release.android_version_code - 1 } });
  const latest = async scope => (await (await f.admin(`/api/devices/${main.id}/diagnostics${scope}`)).json());
  const own = await latest("");
  assert.equal(own.report, null);
  assert.equal(own.device_id, main.id);
  // A phone with profiles also gets the server's view of which profile is in front now.
  assert.deepEqual(own.server_checks.map(c => [c.label, c.status]), [["App version", "ok"], ["Active profile now", "info"]]);
  const behind = await latest(`?device=${sandbox.id}`);
  assert.equal(behind.device_id, sandbox.id);
  assert.equal(behind.server_checks[0].status, "attention");
  assert.match(behind.server_checks[0].detail, new RegExp(`Out of date.*Bungee ${release.version.replaceAll(".", "\\.")}`));
  // Another phone's installation is not part of this phone.
  const other = await phone(f, { name: "Other phone" });
  assert.equal((await f.admin(`/api/devices/${main.id}/diagnostics?device=${other.id}`)).status, 404);
  assert.equal((await f.admin(`/api/devices/${main.id}/diagnostics?other=1`)).status, 400);
});
