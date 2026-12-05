import test from "node:test";
import assert from "node:assert/strict";
import { contactWindow, current, elapsed, interval } from "../web/src/freshness.ts";
import { heldLabel, heldToast, requestTiming } from "../web/src/profileQueue.ts";
import { notReported } from "../web/src/connectionProfile.ts";

const now = 100_000;
const names = { main: "Owner", work: "Work" };
const name = id => names[id] ?? id;
const phone = extra => ({ id: "main", profiles_enabled: true, ...extra });

test("a contact is current for two of the phone's own check intervals, never less than 90 seconds", () => {
  assert.equal(contactWindow(null), 90);
  assert.equal(contactWindow({ contact_window_s: 3600 }), 3600);
  assert.equal(contactWindow({ contact_window_s: 30 }), 90);
  // A phone checking in every 30 minutes is still connected 50 minutes after its last check-in.
  assert.equal(current({ contact_window_s: 3600 }, now, now - 3000), true);
  assert.equal(current({ contact_window_s: 90 }, now, now - 3000), false);
  assert.equal(current({}, now, null), false);
  // A report from the server's future is not trusted beyond a small clock difference.
  assert.equal(current({}, now, now + 60), false);
  assert.equal(elapsed(30), "just now");
  assert.equal(elapsed(600), "10 min ago");
  assert.equal(interval(1800), "30 min");
});

test("a request for the profile in front runs now; anything else waits and says so", () => {
  const active = { state: "active", id: "work", since_ms: 1 };
  assert.deepEqual(requestTiming({ id: "main" }, "active", name, now).now, true);
  assert.equal(requestTiming(phone({ focus: active }), "active", name, now).button, "Run now in Work");
  assert.equal(requestTiming(phone({ focus: active }), "work", name, now).now, true);
  const background = requestTiming(phone({ focus: active }), "main", name, now);
  assert.equal(background.now, false);
  assert.equal(background.button, "Run when Owner is active");
  assert.match(background.detail, /24 hours/);
  assert.equal(requestTiming(phone({ focus: { state: "switching" } }), "active", name, now).button, "Run when the switch finishes");
});

test("while the phone is quiet, a request for the active profile names the last active profile as the guess", () => {
  const quiet = requestTiming(phone({ focus: { state: "unknown" }, last_active: { id: "work", at: now - 1200 } }), "active", name, now);
  assert.equal(quiet.now, false);
  assert.equal(quiet.button, "Run when the phone reconnects");
  assert.match(quiet.detail, /Probably Work, last active 20 min ago/);
  assert.doesNotMatch(requestTiming(phone({ focus: { state: "unknown" } }), "active", name, now).detail, /Probably/);
  // Connected without a profile in front is not described as waiting for a reconnect.
  assert.equal(requestTiming(phone({ focus: { state: "unknown" }, connected: true }), "active", name, now).button, "Run when a profile is in front");
  assert.equal(heldLabel("active", name), "Waiting for the phone's active profile");
  assert.equal(heldLabel("work", name), "Waiting for Work to be active");
  assert.match(heldToast("work", name), /^Queued for Work\./);
});

test("a missing connection profile is explained from the installation's last report", () => {
  const p = extra => ({ last_contact: now - 10, management_report_at: now - 10, contact_window_s: 600,
    management: { app_version_code: 43 }, ...extra });
  assert.match(notReported(p({ report_error: "Invalid report", report_error_at: now - 5 }), now), /refused this profile’s last report just now: Invalid report/);
  // An error older than a report that was accepted no longer applies.
  assert.doesNotMatch(notReported(p({ report_error: "Invalid report", report_error_at: now - 600 }), now), /refused/);
  assert.match(notReported(p({ management_report_at: null }), now), /never sent a status report/);
  assert.match(notReported(p({ management: { app_version_code: 42 } }), now), /version code 42, which predates connection profiles/);
  assert.match(notReported(p({ management: {} }), now), /from before version reporting/);
  assert.match(notReported(p({ last_contact: now - 7200, management_report_at: now - 7200 }), now), /No report since 2 h ago/);
});
