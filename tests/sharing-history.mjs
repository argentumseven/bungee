import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fixture } from "./support/server.mjs";
import { phone } from "./support/phone.mjs";
const event = (reason, at = Math.floor(Date.now() / 1000)) => ({ id: randomUUID(), reason, at, recorded_at: Math.floor(Date.now() / 1000) });
const negotiate = async p => (await (await p.request("/v1/sync", { report: {} })).json()).sharing_epoch;
const send = (p, sharing_epoch, sharing_events, extra = {}, options) => p.request("/v1/sync", { report: { sharing_epoch, sharing_events, ...extra } }, options);

test("every Android health reason syncs with its original classification and no diagnostic payload", async t => {
  const source = await readFile(new URL("../android/app/src/main/java/org/bungee/app/SharingEvent.kt", import.meta.url), "utf8");
  const reasons = [...source.matchAll(/(\w+)\("sharing_health", "(\w+)", "([^"]+)"\)/g)];
  assert.ok(reasons.length > 20, "exercise multiple batches");
  const f = await fixture(t), p = await phone(f), epoch = await negotiate(p);
  for (let offset = 0; offset < reasons.length; offset += 20) {
    const batch = reasons.slice(offset, offset + 20);
    const sent = batch.map(([, code]) => event(code.toLowerCase()));
    const reply = await send(p, epoch, sent);
    assert.equal(reply.status, 200);
    assert.deepEqual((await reply.json()).accepted_sharing_events, sent.map(e => e.id));
    const latest = (await (await f.admin(`/api/devices/${p.id}/sharing-history`)).json()).events;
    for (const [, code, category, label] of batch) {
      const received = latest.find(row => row.reason === code.toLowerCase());
      assert.equal(received.kind, "sharing_health");
      assert.equal(received.category, category);
      assert.equal(received.label, label);
      assert.ok(received.detail == null);
    }
  }
});

test("health is bounded, authenticated, installation-scoped and subject to history erasure", async t => {
  const f = await fixture(t), main = await phone(f, { profiles: true });
  const linked = await phone(f, { primaryDeviceId: main.id, name: "Sandbox" });
  const epoch = await negotiate(linked);
  const at = Math.floor(Date.now() / 1_000);
  const health = { last_cycle_at: at - 65, last_poll_at: at - 64, connection_recovering: true, sampler_recovering: false,
    gps_access: "inactive_profile", queue_unavailable: false, power_save: true, background_restricted: false };
  const rows = async () => (await (await f.admin("/api/devices")).json()).devices[0];
  for (const device of [main, linked]) assert.equal((await (await device.request("/v1/commands", {})).json()).supports_sharing_health, true);
  const events = ["worker_restart", "tunnel_rebuild", "connection_restored", "highly_sensitive"].map(code => event(code));
  assert.equal((await send(linked, epoch, events)).status, 400);
  events.pop();
  assert.equal((await send(linked, epoch, [{ ...events[0], detail: { network: "wifi" } }])).status, 400);
  for (const invalid of [{ gps_access: "custom text" }, { ssid: "private" }, { stack: "secret" },
    { last_cycle_at: at + 200 }, { last_poll_at: -10 }, { background_restricted: 1 }]) {
    assert.equal((await send(linked, epoch, [], { sharing_health: { ...health, ...invalid } })).status, 400);
  }
  const accepted = await send(linked, epoch, events, { sharing_health: health });
  assert.equal(accepted.status, 200);
  assert.deepEqual((await accepted.json()).accepted_sharing_events, events.map(e => e.id));
  const data = await rows();
  assert.deepEqual(data.profiles[0].management.sharing_health, health);
  assert.match(data.profiles[0].last_interruption.label, /tunnel/);
  assert.equal(data.last_interruption, null);
  assert.equal(data.management?.sharing_health, undefined);
  const late = await send(linked, epoch, [], { sharing_health: { ...health, power_save: false }, runtime_sequence: 1 }, { raw: true });
  assert.equal((await late.json()).report_accepted, false);
  assert.deepEqual((await rows()).profiles[0].management.sharing_health, health);
  assert.equal((await f.admin(`/api/activity?device=${main.id}&scope=phone`, "DELETE")).status, 200);
  assert.equal((await rows()).profiles[0].management.sharing_health, undefined);
  assert.equal((await rows()).profiles[0].last_interruption, null);
  const stale = await send(linked, epoch, events, { sharing_health: health });
  assert.deepEqual((await stale.json()).accepted_sharing_events, []);
  assert.equal((await rows()).profiles[0].management.sharing_health, undefined);
});

test("an activity purge and a GPS purge each fence old diagnostic timestamps", async t => {
  const f = await fixture(t), p = await phone(f), epoch = await negotiate(p);
  const at = Math.floor(Date.now() / 1000);
  const management = async () => (await (await f.admin("/api/devices")).json()).devices[0].management;
  const sync = async () => send(p, epoch, [], {
    sharing_health: { gps_access: "foreground", queue_unavailable: false, connection_recovering: false,
      sampler_recovering: false, last_cycle_at: at - 86400 * 10, last_poll_at: at - 15 },
    delivery: { reported_at: at, last_fix_at: at - 10, gps_access: "foreground" },
  });
  assert.equal((await sync()).status, 200);
  assert.equal((await management()).sharing_health.last_cycle_at, at - 86400 * 10);
  assert.equal((await f.admin(`/api/activity?device=${p.id}&scope=phone&older_than_days=2`, "DELETE")).status, 200);
  assert.equal((await management()).sharing_health.last_cycle_at, undefined);
  assert.equal((await management()).delivery.last_fix_at, at - 10);
  assert.equal((await f.admin(`/api/devices/${p.id}/location`, "DELETE")).status, 200);
  assert.equal((await management()).delivery.last_fix_at, undefined);
  assert.equal((await sync()).status, 200);
  const updated = await management();
  assert.equal(updated.delivery.last_fix_at, null);
  assert.equal(updated.sharing_health.last_cycle_at, null);
  assert.equal(updated.sharing_health.last_poll_at, at - 15);
});

test("an older phone can still send a stop and desktop health never stores a duplicate event payload", async t => {
  const f = await fixture(t), p = await phone(f), epoch = await negotiate(p);
  const rows = async () => (await (await f.admin("/api/devices")).json()).devices[0];
  const stop = event("user_stop");
  assert.equal((await send(p, epoch, [stop, event("user_start")])).status, 200);
  const row = await rows();
  assert.equal(row.last_interruption.manual, true);
  assert.equal(row.last_interruption.at, stop.at);
  assert.equal(row.management.sharing_health, undefined);
  assert.equal(JSON.stringify(row.management).includes(stop.id), false);
  assert.equal((await f.admin(`/api/devices/${p.id}/history`, "DELETE")).status, 200);
  assert.equal((await rows()).last_interruption, null);
});

test("sharing history distinguishes manual, crash, error, system and unknown events with exact retries", async t => {
  const f = await fixture(t), p = await phone(f), epoch = await negotiate(p), path = `/api/devices/${p.id}/sharing-history`;
  assert.match(epoch, /^[a-f0-9]{64}$/);
  const events = [event("user_start"), event("notification_stop"), event("crash"), event("anr"), event("low_memory"), event("unexpected_exit", null)];
  const missingEpoch = await send(p, undefined, events); assert.deepEqual((await missingEpoch.json()).accepted_sharing_events, []);
  for (let i = 0; i < 2; i++) { const r = await send(p, epoch, events); assert.equal(r.status, 200); assert.deepEqual((await r.json()).accepted_sharing_events, events.map(e => e.id)); }
  const rows = (await (await f.admin(path)).json()).events;
  assert.equal(rows.length, events.length);
  assert.deepEqual(Object.fromEntries(rows.map(e => [e.reason, e.category])), { user_start: "manual", notification_stop: "manual", crash: "crash", anr: "error", low_memory: "system", unexpected_exit: "unknown" });
  assert.equal(rows.find(e => e.reason === "unexpected_exit").at, null);
  const report = (await (await f.admin(`/api/devices/${p.id}/policy`)).json()).report;
  assert.equal(JSON.stringify(report).includes(events[0].id), false, "event payloads must have one canonical history store");
  assert.equal((await fetch(f.origin + path)).status, 401);
  assert.equal((await f.admin(path + "?before=-1")).status, 400);
  assert.equal((await send(p, epoch, [{ ...events[2], reason: "user_stop" }])).status, 409);
  assert.equal((await send(p, epoch, [{ ...event("crash"), category: "manual" }])).status, 400);
  assert.equal((await send(p, epoch, [event("user_stop", null)])).status, 400);
  assert.equal((await send(p, epoch, [event("invented")])).status, 400);
  assert.equal((await send(p, epoch, Array.from({ length: 21 }, () => event("user_start")))).status, 400);
  await f.stop(); await f.launch(); assert.equal(await negotiate(p), epoch);
  assert.equal((await (await f.admin(path)).json()).events.length, events.length);
});

test("offline sharing events are paginated, profile-scoped, ordered and fenced against erasure", async t => {
  const f = await fixture(t), main = await phone(f, { profiles: true }), sandbox = await phone(f, { primaryDeviceId: main.id, name: "Sandbox" }), other = await phone(f);
  const epoch = await negotiate(sandbox), path = `/api/devices/${main.id}/sharing-history`;
  const records = Array.from({ length: 43 }, (_, i) => event(i % 2 ? "user_stop" : "automatic_start", Math.floor(Date.now() / 1000) - 86400 + i));
  for (let i = 0; i < records.length; i += 20) assert.equal((await send(sandbox, epoch, records.slice(i, i + 20), { sharing_events_dropped: 2 })).status, 200);
  const first = await (await f.admin(path)).json(); assert.equal(first.events.length, 20); assert.ok(first.next_before); assert.equal(first.dropped, 2);
  assert.ok(first.events.every(e => e.profile_name === "Sandbox" && e.device_id === sandbox.id && e.at < e.received_at));
  const second = await (await f.admin(path + `?before=${first.next_before}`)).json();
  const third = await (await f.admin(path + `?before=${second.next_before}`)).json();
  assert.equal(new Set([...first.events, ...second.events, ...third.events].map(e => e.id)).size, 43);
  assert.deepEqual((await (await f.admin(`/api/devices/${other.id}/sharing-history`)).json()).events, []);
  assert.equal((await f.admin(`/api/devices/${main.id}/location`, "DELETE")).status, 200);
  assert.equal((await (await f.admin(path)).json()).events.length, 20, "GPS-only erasure preserves the sharing timeline");
  assert.equal((await f.admin(`/api/devices/${main.id}/history`, "DELETE")).status, 200);
  assert.deepEqual((await (await f.admin(path)).json()).events, []);
  const stale = await send(sandbox, epoch, records.slice(0, 1)); assert.deepEqual((await stale.json()).accepted_sharing_events, []);
  const newEpoch = await negotiate(sandbox); assert.notEqual(newEpoch, epoch);
  assert.equal((await send(sandbox, newEpoch, [event("user_start")])).status, 200);
  assert.equal((await f.admin(`/api/devices/${main.id}`, "DELETE")).status, 200);
  assert.deepEqual((await (await f.admin(path)).json()).events, []);
});

test("stale runtime reports cannot insert new sharing events", async t => {
  const f = await fixture(t), p = await phone(f, { runtime: true }), epoch = await negotiate(p);
  const one = event("user_start"), late = event("crash");
  assert.equal((await send(p, epoch, [one], { runtime_sequence: 2 }, { raw: true })).status, 200);
  const stale = await send(p, epoch, [late], { runtime_sequence: 1 }, { raw: true });
  const result = await stale.json(); assert.equal(result.report_accepted, false); assert.deepEqual(result.accepted_sharing_events, []);
  const rows = (await (await f.admin(`/api/devices/${p.id}/sharing-history`)).json()).events; assert.deepEqual(rows.map(e => e.id), [one.id]);
});

test("disconnect keeps sharing history and deleting its archive removes it", async t => {
  const f = await fixture(t), p = await phone(f), epoch = await negotiate(p), path = `/api/devices/${p.id}/sharing-history`;
  assert.equal((await send(p, epoch, [event("local_recovery")])).status, 200);
  assert.equal((await f.admin(`/api/devices/${p.id}/disconnect`, "POST", {})).status, 200);
  assert.equal((await (await f.admin(path)).json()).events.length, 1);
  assert.equal((await f.admin(`/api/devices/${p.id}/archive`, "DELETE")).status, 200);
  assert.equal(f.sql("SELECT COUNT(*) FROM sharing_events")[0][0], 0);
});
