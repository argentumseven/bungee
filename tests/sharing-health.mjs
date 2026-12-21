import assert from "node:assert/strict";
import test from "node:test";
import { sharingHealth } from "../web/src/sharingHealth.ts";

const now = 10_000;
const phone = (changes = {}, health = {}) => ({
  enrolled: true, last_contact: now, management_report_at: now, contact_window_s: 90, check_interval_s: 15,
  management: { sharing_health: { last_cycle_at: now - 15, gps_access: "background", ...health } },
  ...changes,
});

test("a fresh report never invents successful work or changes intentional GPS choices", () => {
  assert.equal(sharingHealth(phone(), now).label, "Healthy");
  assert.equal(sharingHealth(phone({}, { gps_access: "disabled" }), now).label, "Healthy");
  assert.equal(sharingHealth(phone({}, { gps_access: "inactive_profile" }), now).label, "Healthy");
  assert.equal(sharingHealth(phone({ management: null }), now).label, "Unconfirmed");
  assert.equal(sharingHealth(phone({}, { last_cycle_at: null }), now).label, "Unconfirmed");
  assert.equal(sharingHealth(phone({ enrolled: false }), now).label, "Unconfirmed");
  assert.equal(sharingHealth(phone({ revoked: true }), now).label, "Unconfirmed");
});

test("offline and delayed use the installation's interval, never a queued command or a historical stop", () => {
  for (const interval of [15, 60, 300, 1_800]) {
    const window = Math.max(interval * 2, 90);
    const installation = phone({ check_interval_s: interval, contact_window_s: window,
      last_interruption: { manual: true, label: "Stopped", at: now - 100, recorded_at: now - 100 } });
    assert.equal(sharingHealth(installation, now + interval).label, "Healthy");
    assert.equal(sharingHealth(installation, now + window - 1).label, "Delayed check-in");
    assert.equal(sharingHealth(installation, now + window).label, "Offline");
  }
  assert.equal(sharingHealth(phone({ last_contact: now - 100 }, { sampler_recovering: true }), now).label, "Offline");
});

test("recent contact alone cannot conceal stalled check-ins or an affected capability", () => {
  for (const issue of [{ gps_access: "permission_denied" }, { gps_access: "start_restricted" },
    { background_restricted: true }, { queue_unavailable: true }, { last_cycle_at: now - 500 }]) {
    assert.equal(sharingHealth(phone({}, issue), now).label, "Partially operational");
  }
  for (const state of [{ report_error: "Invalid" }, { management_report_at: now - 100 }, { last_poll: now - 100 },
    { management: { delivery: { gps_access: "foreground", fix_failures: 5 } } }]) {
    assert.equal(sharingHealth(phone(state), now).label, "Partially operational");
  }
  for (const flag of ["connection_recovering", "sampler_recovering"]) {
    assert.equal(sharingHealth(phone({}, { [flag]: true }), now).label, "Recovering");
  }
  assert.equal(sharingHealth(phone({}, { power_save: true }), now).label, "Healthy");
});
