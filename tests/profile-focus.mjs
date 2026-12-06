import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./support/server.mjs";
import { phone } from "./support/phone.mjs";

// How the server decides which Android profile is active, scenario by scenario. The phone supplies a claim
// (foreground_user plus the time its profile last became foreground); the server never guesses between two.
const caps = ["locate", "message", "clear_message", "stop_all", "take_picture", "ring"];
async function household(t) {
  const f = await fixture(t), main = await phone(f, { profiles: true, name: "Owner phone", capabilities: caps });
  const sandbox = await phone(f, { primaryDeviceId: main.id, name: "Sandbox", capabilities: ["message", "clear_message", "stop_all"] });
  const work = await phone(f, { primaryDeviceId: main.id, name: "Work", capabilities: ["message", "clear_message", "stop_all"] });
  const sync = async (p, report, expected = 200) => {
    const response = await p.request("/v1/sync", { report: { recovery_consent: true, ...report } });
    assert.equal(response.status, expected, `sync ${JSON.stringify(report)}`);
    return response;
  };
  const focus = async () => (await (await f.admin("/api/devices")).json()).devices[0].focus;
  return { f, main, sandbox, work, sync, focus };
}
const T = Date.now() - 600_000; // a phone-clock millisecond ten minutes ago

test("without focus timestamps (older apps) one foreground claim is active, two are a switch, none is unknown", async t => {
  const { main, sandbox, sync, focus } = await household(t);
  assert.deepEqual(await focus(), { state: "unknown" });
  assert.equal((await sync(main, { foreground_user: true })).status, 200);
  assert.equal((await sync(sandbox, { foreground_user: false })).status, 200);
  assert.deepEqual(await focus(), { state: "active", id: main.id, since_ms: null });
  assert.equal((await sync(sandbox, { foreground_user: true })).status, 200);
  assert.deepEqual(await focus(), { state: "switching" }, "two unqualified claims are never resolved by guessing");
  assert.equal((await sync(main, { foreground_user: false })).status, 200);
  assert.equal((await sync(sandbox, { foreground_user: false })).status, 200);
  assert.deepEqual(await focus(), { state: "unknown" });
});

test("with focus timestamps the newest transition wins and an older positive report cannot come back", async t => {
  const { main, sandbox, work, sync, focus } = await household(t);
  await sync(main, { foreground_user: true, foreground_since_ms: T, app_version_code: 40 });
  assert.deepEqual(await focus(), { state: "active", id: main.id, since_ms: T });
  // The user switches to Sandbox. Main never managed to report that it left, so its positive claim is stale.
  await sync(sandbox, { foreground_user: true, foreground_since_ms: T + 5000, app_version_code: 40 });
  assert.deepEqual(await focus(), { state: "active", id: sandbox.id, since_ms: T + 5000 });
  // Work becomes active, then leaves. Sandbox and Main still hold older positive reports.
  await sync(work, { foreground_user: true, foreground_since_ms: T + 9000, app_version_code: 40 });
  await sync(work, { foreground_user: false, app_version_code: 40 });
  assert.deepEqual(await focus(), { state: "unknown" }, "the newest transition's owner left; nothing older is promoted");
});

test("an identical timestamp from two profiles is a switch in progress, and a stale report is unknown", async t => {
  const { f, main, sandbox, sync, focus } = await household(t);
  await sync(main, { foreground_user: true, foreground_since_ms: T, app_version_code: 40 });
  await sync(sandbox, { foreground_user: true, foreground_since_ms: T, app_version_code: 40 });
  assert.deepEqual(await focus(), { state: "switching" });
  await sync(sandbox, { foreground_user: true, foreground_since_ms: T + 1, app_version_code: 40 });
  assert.equal((await focus()).id, sandbox.id);
  f.sql("UPDATE devices SET management_report_at=management_report_at-200 WHERE id=?", [sandbox.id]);
  assert.deepEqual(await focus(), { state: "unknown" }, "a claim older than 90 seconds is not trusted");
});

test("a background report without a timestamp keeps the last claim in the database", async t => {
  const { f, sandbox, sync } = await household(t);
  await sync(sandbox, { foreground_user: true, foreground_since_ms: T, app_version_code: 40 });
  await sync(sandbox, { foreground_user: false, app_version_code: 40 });
  const report = JSON.parse(f.sql("SELECT management_report FROM devices WHERE id=?", [sandbox.id])[0][0]);
  assert.equal(report.foreground_user, false);
  assert.equal(report.foreground_since_ms, T);
});

test("impossible focus claims are rejected", async t => {
  const { main, sync } = await household(t);
  await sync(main, { foreground_since_ms: T, app_version_code: 40 }, 400);
  await sync(main, { foreground_user: true, foreground_since_ms: 0, app_version_code: 40 }, 400);
  await sync(main, { foreground_user: true, foreground_since_ms: (Math.floor(Date.now() / 1000) + 3600) * 1000, app_version_code: 40 }, 400);
  await sync(main, { foreground_user: true, foreground_since_ms: T, app_version_code: 0 }, 400);
});

test("requests for a profile not confirmed in front wait, then run in the profile that comes to the front", async t => {
  const { f, main, sandbox, work, sync } = await household(t);
  const send = async profile => {
    const response = await f.admin(`/api/devices/${main.id}/commands`, "POST", { kind: "message", message: "Please call the household.", profile });
    return { status: response.status, body: response.status === 200 ? await response.json() : null };
  };
  const offered = async p => (await (await p.request("/v1/commands", {})).json()).commands;
  // No profile has reported foreground: the request waits on the server instead of guessing.
  const waiting = await send("active");
  assert.equal(waiting.status, 200);
  assert.equal(waiting.body.status, "held");
  assert.equal(waiting.body.hold_for, "active");
  assert.ok(waiting.body.expires - Date.now() / 1000 > 86000, "a held request waits up to a day");
  assert.deepEqual(await offered(sandbox), []);
  // Sandbox reports that it is in front: the waiting request goes there, with a foreground recheck.
  await sync(sandbox, { foreground_user: true, foreground_since_ms: T, app_version_code: 40 });
  const now = await send("active");
  assert.equal(now.body.status, "pending");
  assert.equal(now.body.device_id, sandbox.id);
  const first = await offered(sandbox);
  assert.equal(first.length, 2);
  assert.ok(first.every(c => c.payload.require_foreground === true), "the phone rechecks that this profile is still foreground before acting");
  assert.deepEqual(await offered(work), []);
  // Two profiles claiming the same moment is a switch in progress: requests wait again.
  await sync(work, { foreground_user: true, foreground_since_ms: T, app_version_code: 40 });
  assert.equal((await send("active")).body.status, "held");
  // An explicit choice waits for that profile rather than running in the background.
  const explicit = await send(work.id);
  assert.equal(explicit.body.status, "held");
  assert.equal(explicit.body.hold_for, work.id);
  assert.equal((await send("not-a-profile")).status, 404);
  await sync(work, { foreground_user: true, foreground_since_ms: T + 1, app_version_code: 40 });
  assert.equal((await offered(work)).length, 2);
  assert.equal((await offered(sandbox)).length, 2, "requests already offered to Sandbox stay there until it answers");
});

test("a request that misses its profile because Android switched waits for it again", async t => {
  const { f, main, sandbox, sync } = await household(t);
  await sync(sandbox, { foreground_user: true, foreground_since_ms: T, app_version_code: 40 });
  const sent = await (await f.admin(`/api/devices/${main.id}/commands`, "POST", { kind: "message", message: "Please call the household.", profile: "active" })).json();
  const [command] = (await (await sandbox.request("/v1/commands", {})).json()).commands;
  assert.equal(command.id, sent.id);
  const result = "Android switched profiles before this command ran. Check the active profile and retry.";
  const ack = await (await sandbox.request("/v1/ack", { id: command.id, status: "rejected", result })).json();
  assert.equal(ack.settled, true);
  const listed = (await (await f.admin("/api/devices")).json()).commands.filter(c => c.kind === "message");
  assert.deepEqual(listed.map(c => c.status).sort(), ["held", "rejected"]);
  assert.equal(listed.find(c => c.status === "rejected").result, result, "the phone's own result stays as sent");
  assert.equal(listed.find(c => c.status === "held").hold_for, "active");
  // Other rejections are final.
  const again = await (await f.admin(`/api/devices/${main.id}/commands`, "POST", { kind: "message", message: "Second.", profile: "active" })).json();
  await sync(sandbox, { foreground_user: true, foreground_since_ms: T, app_version_code: 40 });
  const offered = (await (await sandbox.request("/v1/commands", {})).json()).commands;
  assert.ok(offered.some(c => c.id === again.id));
  await sandbox.request("/v1/ack", { id: again.id, status: "rejected", result: "Permission or local consent was revoked" });
  const held = (await (await f.admin("/api/devices")).json()).commands.filter(c => c.status === "held");
  assert.equal(held.length, 0, "the first request was released again and nothing new waits");
});

test("held requests can be canceled and stop waiting after a day", async t => {
  const { f, main, sandbox, sync } = await household(t);
  const hold = async () => (await (await f.admin(`/api/devices/${main.id}/commands`, "POST", { kind: "message", message: "Hello.", profile: "active" })).json());
  const canceled = await hold();
  assert.equal((await f.admin(`/api/devices/${canceled.device_id}/commands/${canceled.id}`, "DELETE")).status, 200);
  const expired = await hold();
  f.sql("UPDATE commands SET expires=? WHERE id=?", [Math.floor(Date.now() / 1000) - 1, expired.id]);
  const statuses = Object.fromEntries((await (await f.admin("/api/devices")).json()).commands.map(c => [c.id, c.status]));
  assert.equal(statuses[canceled.id], "canceled");
  assert.equal(statuses[expired.id], "expired");
  await sync(sandbox, { foreground_user: true, foreground_since_ms: T, app_version_code: 40 });
  assert.deepEqual((await (await sandbox.request("/v1/commands", {})).json()).commands, []);
});

test("a location request waits for the profile in front while the phone is quiet", async t => {
  const { f, main, sync } = await household(t);
  const held = await (await f.admin(`/api/devices/${main.id}/commands`, "POST", { kind: "locate" })).json();
  assert.equal(held.status, "held");
  assert.deepEqual((await (await main.request("/v1/commands", {})).json()).commands, []);
  await sync(main, { foreground_user: true, foreground_since_ms: T, app_version_code: 40 });
  const offered = (await (await main.request("/v1/commands", {})).json()).commands;
  assert.deepEqual(offered.map(c => c.id), [held.id]);
});

test("freshness and command lifetimes follow each installation's check-in interval", async t => {
  const { f, main, sandbox, sync, focus } = await household(t);
  const lowPower = { command_check_s: 300, gps_sample_s: 900, gps_upload_s: 900, status_s: 900 };
  assert.equal((await f.admin(`/api/devices/${main.id}/connection`, "POST", { expected_revision: 0, settings: { profile: "low_power", intervals: lowPower } })).status, 200);
  const report = { revision: 1, source: "household", profile: "low_power", effective: lowPower, reported_at: Math.floor(Date.now() / 1000),
    sources: { command_check_s: "household", gps_sample_s: "household", gps_upload_s: "household", status_s: "household" } };
  await sync(sandbox, { foreground_user: true, foreground_since_ms: T, app_version_code: 43, connection_policy: report });
  const listed = async () => (await (await f.admin("/api/devices")).json()).devices[0];
  const profile = (await listed()).profiles.find(p => p.id === sandbox.id);
  assert.equal(profile.check_interval_s, 300);
  assert.equal(profile.contact_window_s, 600);
  // Four minutes without a check-in is normal at five-minute intervals.
  const age = seconds => f.sql("UPDATE devices SET management_report_at=management_report_at-?,last_contact=last_contact-? WHERE id=?", [seconds, seconds, sandbox.id]);
  age(240);
  assert.equal((await focus()).id, sandbox.id);
  // Two missed check-ins: no longer confirmed, but remembered as the last active profile.
  age(400);
  assert.deepEqual(await focus(), { state: "unknown" });
  const last = (await listed()).last_active;
  assert.equal(last.id, sandbox.id);
  assert.ok(Math.floor(Date.now() / 1000) - last.at < 5, "the time the profile was last reported in front");
  // The main installation has not reported its own interval and follows the household setting.
  const ring = await (await f.admin(`/api/devices/${main.id}/commands`, "POST", { kind: "ring" })).json();
  const lifetime = ring.expires - Math.floor(Date.now() / 1000);
  assert.ok(lifetime >= 655 && lifetime <= 660, `a command waits two check-ins plus a minute (${lifetime} s)`);
});

test("a refused report is kept with its reason until a report is accepted", async t => {
  const { f, sandbox, sync } = await household(t);
  await sync(sandbox, { foreground_user: true, foreground_since_ms: 0, app_version_code: 40 }, 400);
  const refused = async () => (await (await f.admin("/api/devices")).json()).devices[0].profiles.find(p => p.id === sandbox.id);
  assert.equal((await refused()).report_error, "Invalid profile foreground or diagnostics report");
  assert.ok((await refused()).report_error_at > 0);
  await sync(sandbox, { foreground_user: true, foreground_since_ms: T, app_version_code: 40 });
  assert.equal((await refused()).report_error, null);
});

test("a released request the profile never collected waits again, and the profile is told to collect at once", async t => {
  const { f, main, sandbox, sync } = await household(t);
  await sync(sandbox, { foreground_user: false, foreground_since_ms: T, app_version_code: 40 });
  const sent = await (await f.admin(`/api/devices/${main.id}/commands`, "POST", { kind: "message", message: "Please call.", profile: sandbox.id })).json();
  assert.equal(sent.status, "held");
  // The report that puts Sandbox in front releases the request and says so, so the phone polls again now.
  const released = await (await sync(sandbox, { foreground_user: true, foreground_since_ms: T + 1000, app_version_code: 40 })).json();
  assert.equal(released.commands_waiting, true);
  assert.deepEqual(f.sql("SELECT device_id,status FROM commands WHERE id=?", [sent.id]), [[sandbox.id, "pending"]]);
  // Sandbox went quiet before collecting it: the request returns to waiting within its day.
  f.sql("UPDATE commands SET expires=? WHERE id=?", [Math.floor(Date.now() / 1000) - 1, sent.id]);
  const listed = (await (await f.admin("/api/devices")).json()).commands.find(c => c.id === sent.id);
  assert.equal(listed.status, "held");
  assert.equal(listed.hold_for, sandbox.id);
  assert.equal(listed.device_id, main.id);
  assert.equal(JSON.parse(f.sql("SELECT payload FROM commands WHERE id=?", [sent.id])[0][0]).require_foreground, undefined);
  // Once offered, a request is never returned: it may already have run.
  const quiet = await (await sync(sandbox, { foreground_user: true, foreground_since_ms: T + 1000, app_version_code: 40 })).json();
  assert.equal(quiet.commands_waiting, true);
  assert.deepEqual((await (await sandbox.request("/v1/commands", {})).json()).commands.map(c => c.id), [sent.id]);
  assert.equal((await (await sync(sandbox, { foreground_user: true, foreground_since_ms: T + 1000, app_version_code: 40 })).json()).commands_waiting, false);
  f.sql("UPDATE commands SET expires=? WHERE id=?", [Math.floor(Date.now() / 1000) - 1, sent.id]);
  assert.equal((await (await f.admin("/api/devices")).json()).commands.find(c => c.id === sent.id).status, "expired");
});

test("diagnostics that fail because Android switched mid-run wait again, and the report says which profile is in front now", async t => {
  const { f, main, sandbox, sync } = await household(t);
  f.sql("UPDATE devices SET capabilities=? WHERE id=?", [JSON.stringify(["message", "clear_message", "stop_all", "diagnostics"]), sandbox.id]);
  await sync(sandbox, { foreground_user: true, foreground_since_ms: T, app_version_code: 40, profile_capabilities: ["message", "clear_message", "stop_all", "diagnostics"] });
  const sent = await (await f.admin(`/api/devices/${main.id}/commands`, "POST", { kind: "diagnostics", profile: sandbox.id })).json();
  assert.equal(sent.status, "pending");
  const [command] = (await (await sandbox.request("/v1/commands", {})).json()).commands;
  await sandbox.request("/v1/ack", { id: command.id, status: "failed", result: "Android switched profiles before the checks finished. Check the active profile and retry." });
  const held = (await (await f.admin("/api/devices")).json()).commands.filter(c => c.kind === "diagnostics" && c.status === "held");
  assert.deepEqual(held.map(c => c.hold_for), [sandbox.id]);
  const now = async () => (await (await f.admin(`/api/devices/${main.id}/diagnostics?device=${sandbox.id}`)).json()).server_checks.find(c => c.label === "Active profile now");
  assert.match((await now()).detail, /^Sandbox is the active profile\./);
  await sync(sandbox, { foreground_user: false, app_version_code: 40, profile_capabilities: ["message", "clear_message", "stop_all", "diagnostics"] });
  const quiet = await now();
  assert.equal(quiet.status, "info");
  assert.match(quiet.detail, /^No profile is confirmed in front\. Sandbox was last active less than a minute ago\./);
});
