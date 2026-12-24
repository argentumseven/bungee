import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fixture } from "./support/server.mjs";
import { phone } from "./support/phone.mjs";

// The last diagnostics report of each installation stays available after its request is gone, and
// says when it likely no longer describes the phone. All names and results are fixtures.
const now = () => Math.floor(Date.now() / 1000);
const DAY = 86400;
const checks = detail => [{ label: "Android location services", status: "ok", detail }];
const latest = async (f, id, scope = "") => (await (await f.admin(`/api/devices/${id}/diagnostics${scope}`)).json());
const reasons = async (f, id) => (await latest(f, id)).report.out_of_date.map(r => r.reason);
const ask = async (f, p, profile) => {
  const sent = await f.admin(`/api/devices/${p.id}/commands`, "POST", { kind: "diagnostics", ...(profile ? { profile } : {}) });
  assert.equal(sent.status, 200);
  return sent.json();
};
const collect = async p => (await (await p.request("/v1/commands", {})).json()).commands.find(c => c.kind === "diagnostics");
const answer = async (p, id, detail, attempted_at = now()) => (await (await p.request("/v1/ack", {
  id, status: "executed", result: "Diagnostics complete", attempted_at, diagnostic_checks: checks(detail),
})).json()).receipt_status;
const run = async (f, p, detail) => {
  const { id } = await ask(f, p);
  await collect(p);
  assert.equal(await answer(p, id, detail), "recorded");
  return id;
};
/** Moves a finished request and its report into the past, then lets the server delete the request. */
const age = async (f, p, seconds) => {
  f.sql("UPDATE commands SET created=created-?1,expires=expires-?1,receipt_received_at=receipt_received_at-?1 WHERE kind='diagnostics'", [seconds]);
  f.sql("UPDATE diagnostic_reports SET ran_at=ran_at-?1,received_at=received_at-?1", [seconds]);
  await p.request("/v1/commands", {});
};
const pair = (f, extra) => phone(f, { capabilities: ["diagnostics"], ...extra });

test("the last full report outlives its request and is marked out of date after a day", async t => {
  const f = await fixture(t), p = await pair(f);
  assert.deepEqual([(await latest(f, p.id)).report, (await latest(f, p.id)).request], [null, null]);
  const id = await run(f, p, "First run.");
  const fresh = await latest(f, p.id);
  assert.equal(fresh.request, null, "a finished request is described by its report");
  assert.deepEqual([fresh.report.id, fresh.report.checks, fresh.report.out_of_date], [id, checks("First run."), []]);
  await age(f, p, DAY - 60);
  assert.deepEqual(await reasons(f, p.id), []);
  await age(f, p, 30 * DAY);
  assert.equal(f.sql("SELECT COUNT(*) FROM commands")[0][0], 0, "the request itself is still deleted after a day");
  const old = await latest(f, p.id);
  assert.deepEqual([old.report.checks, old.report.out_of_date], [checks("First run."), [{ reason: "age" }]]);
  // A new run replaces it.
  await run(f, p, "Second run.");
  assert.deepEqual([(await latest(f, p.id)).report.checks, await reasons(f, p.id)], [checks("Second run."), []]);
});

test("a newer request that is waiting, failed, expired or canceled is shown beside the report, not instead of it", async t => {
  const f = await fixture(t), p = await pair(f);
  await run(f, p, "Good run.");
  const both = async () => { const r = await latest(f, p.id); return [r.request?.status, r.report?.checks[0].detail]; };
  const failing = await ask(f, p);
  assert.deepEqual(await both(), ["pending", "Good run."]);
  await collect(p);
  assert.deepEqual(await both(), ["delivered", "Good run."]);
  await p.request("/v1/ack", { id: failing.id, status: "failed", result: "Checks could not run." });
  assert.deepEqual(await both(), ["failed", "Good run."]);
  const expiring = await ask(f, p);
  f.sql("UPDATE commands SET expires=? WHERE id=?", [now() - 1, expiring.id]);
  assert.deepEqual(await both(), ["expired", "Good run."]);
  // Retries are stopped after the phone received the request, but it still finished the checks.
  const stopped = await ask(f, p);
  await collect(p);
  await f.admin(`/api/devices/${p.id}/commands/${stopped.id}`, "DELETE");
  assert.deepEqual(await both(), ["canceled", "Good run."]);
  assert.equal(await answer(p, stopped.id, "Finished anyway."), "canceled");
  assert.deepEqual(await both(), [undefined, "Finished anyway."]);
});

test("a receipt delivered late never replaces the results of a newer run", async t => {
  const f = await fixture(t), p = await pair(f);
  const early = await ask(f, p);
  await collect(p);
  f.sql("UPDATE commands SET created=created-100 WHERE id=?", [early.id]);
  await f.admin(`/api/devices/${p.id}/commands/${early.id}`, "DELETE");
  await run(f, p, "Newer run.");
  await answer(p, early.id, "Older run.", now() - 50);
  assert.equal((await latest(f, p.id)).report.checks[0].detail, "Newer run.");
});

test("changes the phone reports after a run mark it out of date, unless they were undone", async t => {
  const f = await fixture(t), p = await pair(f);
  const epoch = (await (await p.request("/v1/sync", { report: { app_version_code: 40, android_version: "16", security_patch: "2026-11-05" } })).json()).sharing_epoch;
  const event = async (reason, at) => {
    const sent = { id: randomUUID(), reason, at, recorded_at: at };
    const reply = await p.request("/v1/sync", { report: { sharing_epoch: epoch, sharing_events: [sent], app_version_code: 40, android_version: "16", security_patch: "2026-11-05" } });
    assert.deepEqual((await reply.json()).accepted_sharing_events, [sent.id]);
  };
  const start = now() - 3600;
  await event("location_services_off", start - 60);
  await run(f, p, "Location is off.");
  f.sql("UPDATE diagnostic_reports SET ran_at=?", [start]);
  assert.deepEqual(await reasons(f, p.id), [], "a change before the run is already in it");
  await event("network_changed", start + 10);
  await event("gps_no_fix", start + 20);
  assert.deepEqual(await reasons(f, p.id), [], "events the checks do not cover do not count");
  await event("location_services_on", start + 60);
  assert.deepEqual((await latest(f, p.id)).report.out_of_date, [{ reason: "location_services_on", at: start + 60 }]);
  await event("location_services_off", start + 120);
  assert.deepEqual(await reasons(f, p.id), [], "Location is off again, as the report says");
  await event("location_permission_lost", start + 180);
  assert.deepEqual(await reasons(f, p.id), ["location_permission_lost"]);
  await p.request("/v1/sync", { report: { app_version_code: 41, android_version: "16", security_patch: "2026-12-05" } });
  assert.deepEqual(await reasons(f, p.id), ["app_version", "android_version", "location_permission_lost"]);
});

test("each Android profile keeps its own report, and a request without results leaves another profile's report in view", async t => {
  const f = await fixture(t), main = await pair(f, { profiles: true, name: "Owner phone" });
  const work = await pair(f, { primaryDeviceId: main.id, name: "Work" });
  const save = (p, detail, ran) => f.sql("INSERT INTO diagnostic_reports(device_id,command_id,ran_at,received_at,checks) VALUES(?,?,?,?,?)",
    [p.id, randomUUID(), ran, ran, JSON.stringify(checks(detail))]);
  save(main, "Main results.", now() - 60);
  f.sql("INSERT INTO commands(id,device_id,kind,payload,created,expires,status,result) VALUES('work-failed',?,'diagnostics','{}',?,?,'failed','Checks could not run.')", [work.id, now() - 30, now() + 60]);
  const phoneWide = await latest(f, main.id);
  assert.deepEqual([phoneWide.device_id, phoneWide.report.checks[0].detail, phoneWide.request.profile_name], [main.id, "Main results.", "Work"]);
  const scoped = await latest(f, main.id, `?device=${work.id}`);
  assert.deepEqual([scoped.device_id, scoped.report, scoped.request.status], [work.id, null, "failed"]);
  save(work, "Work results.", now() - 90 * DAY);
  assert.equal((await latest(f, main.id)).report.checks[0].detail, "Work results.", "the newest request chooses the profile");
  assert.equal((await latest(f, main.id, `?device=${main.id}`)).report.checks[0].detail, "Main results.");
});

test("an upgrade keeps the reports still stored with their requests, and erased reports stay erased", async t => {
  const f = await fixture(t), p = await pair(f), other = await pair(f, { name: "Other phone" });
  await run(f, p, "Before the upgrade.");
  await run(f, p, "Newest before the upgrade.");
  await run(f, other, "Other phone.");
  await f.stop();
  f.sql("DROP TABLE diagnostic_reports");
  await f.launch();
  assert.equal((await latest(f, p.id)).report.checks[0].detail, "Newest before the upgrade.");
  assert.deepEqual(await reasons(f, p.id), []);
  const saved = () => f.sql("SELECT device_id FROM diagnostic_reports").flat();
  assert.equal((await f.admin(`/api/devices/${p.id}/history`, "DELETE")).status, 200);
  assert.deepEqual(saved(), [other.id]);
  await f.stop();
  await f.launch();
  assert.equal((await latest(f, p.id)).report, null, "a restart must not bring an erased report back");
  const third = await pair(f, { name: "Third phone" });
  await run(f, third, "Third phone.");
  assert.equal((await f.admin(`/api/devices/${other.id}`, "DELETE")).status, 200);
  assert.deepEqual(saved(), [third.id]);
  assert.equal((await f.admin(`/api/devices/${third.id}/disconnect`, "POST")).status, 200);
  assert.deepEqual(saved(), []);
});
