import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fixture } from "./support/server.mjs";
import { phone } from "./support/phone.mjs";

test("Recover sharing uses the main phone's last report and waits for an actual receipt", async t => {
  const f = await fixture(t), main = await phone(f, { profiles: true, name: "Household phone" });
  const sandbox = await phone(f, { primaryDeviceId: main.id, name: "Sandbox" });
  const epoch = (await (await main.request("/v1/sync", { report: {} })).json()).sharing_epoch;
  const report = async (recovery_consent, gps_access, recovering = false) => {
    const now = Math.floor(Date.now() / 1000);
    const response = await main.request("/v1/sync", { report: {
      recovery_consent, delivery: { gps_access, restart_allowed: false, reported_at: now, last_fix_at: now - 300 },
      sharing_epoch: epoch, sharing_health: { gps_access, last_poll_at: now - 16, last_cycle_at: now - 15,
        queue_unavailable: false, connection_recovering: recovering, sampler_recovering: false },
    } });
    assert.equal(response.status, 200);
  };
  await report(true, "provider_disabled");
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || "/usr/bin/chromium", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 }, colorScheme: "dark" });
  const [name, value] = f.cookie.split("=");
  await context.addCookies([{ name, value, url: f.origin }]);
  const page = await context.newPage();
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event("bungee:refresh")));
  await page.goto(f.origin);
  await page.getByRole("button", { name: /^Devices/ }).click();
  const button = page.getByRole("button", { name: "Recover sharing", exact: true });
  const details = page.locator("#sharing-recovery-details");
  const health = details.locator(".sharing-title");
  await details.getByText(/Check Android Location/).waitFor();
  assert.equal(await button.isDisabled(), true, "unsupported phone");
  assert.equal((await main.request("/v1/telemetry", { battery: 55, charging: false, device_owner: false, capabilities: ["recover_sharing", "stop_all"] })).status, 200);
  await report(false, "permission_denied");
  await refresh();
  await details.getByText(/Approve Household commands/).waitFor();
  assert.equal(await button.isDisabled(), true);
  await report(true, "background", true);
  await refresh();
  await health.getByText("Recovering").waitFor();
  await report(true, "background");
  await refresh();
  await health.getByText("Healthy").waitFor();
  f.sql("UPDATE devices SET last_contact=last_contact-50 WHERE id=?", [main.id]);
  await refresh();
  await health.getByText("Delayed check-in").waitFor();
  await report(true, "start_restricted");
  await refresh();
  await health.getByText("Partially operational").waitFor();
  await details.getByText(/Android blocked GPS startup/).waitFor();
  await details.getByText(/Resume after restart/).waitFor();
  assert.equal(await button.isEnabled(), true);
  await page.locator(".sharing-recovery").screenshot({ path: "work/recover-sharing-desktop.png" });
  await details.getByText("Check-ins and recovery details").click();
  await details.getByText(/Previous completed cycle/).first().waitFor();
  await details.getByText(/Last usable GPS fix/).waitFor();
  await details.getByText("Check-ins and recovery details").click();
  await report(true, "disabled");
  await sandbox.request("/v1/commands", {});
  f.sql("UPDATE devices SET last_contact=last_contact-3600,management_report_at=management_report_at-3600 WHERE id=?", [main.id]);
  await refresh();
  await health.getByText("Offline").waitFor();
  await details.getByText(/Main phone offline/).waitFor();
  await details.getByText(/Automatic GPS sharing is off/).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".sharing-recovery").screenshot({ path: "work/recover-sharing-mobile.png" });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await button.click();
  await page.getByRole("status").filter({ hasText: "Sharing recovery queued" }).waitFor();
  await details.getByText(/Request queued/).waitFor();
  assert.equal(await button.isDisabled(), true);
  assert.deepEqual(f.sql("SELECT device_id,kind,status FROM commands"), [[main.id, "recover_sharing", "pending"]]);
  const [{ id }] = (await (await main.request("/v1/commands", {})).json()).commands;
  const result = "Check-in accepted. Automatic GPS sharing is off.";
  await main.request("/v1/ack", { id, status: "executed", result, attempted_at: Math.floor(Date.now() / 1000) });
  await refresh();
  await page.locator(".command-row").filter({ hasText: result }).waitFor();
  assert.equal(await button.isEnabled(), true);
  await details.getByText("Check-ins and recovery details").click();
  await details.getByRole("button", { name: "View sharing history" }).click();
  await page.getByRole("region", { name: "Sharing start and stop history" }).waitFor();
});

test("sharing timeline separates manual actions from crashes/errors and retains unknown stop times", async t => {
  const f = await fixture(t), p = await phone(f), now = Math.floor(Date.now() / 1000);
  const epoch = (await (await p.request("/v1/sync", { report: {} })).json()).sharing_epoch;
  const events = ["user_start", "notification_stop", "crash", "consent_storage_error", "unexpected_exit"].map(reason => ({ id: randomUUID(), reason, at: reason === "unexpected_exit" ? null : now - 3600, recorded_at: now }));
  assert.equal((await p.request("/v1/sync", { report: { sharing_epoch: epoch, sharing_events: events } })).status, 200);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || "/usr/bin/chromium", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 }, timezoneId: "UTC", colorScheme: "dark" }), [name, value] = f.cookie.split("=");
  await context.addCookies([{ name, value, url: f.origin }]);
  const page = await context.newPage(), errors = []; page.on("pageerror", e => errors.push(e.message));
  await page.goto(f.origin);
  await page.getByRole("button", { name: "Tracking", exact: true }).click();
  await page.getByRole("button", { name: "Sharing history", exact: true }).click();
  const timeline = page.getByRole("region", { name: "Sharing start and stop history" });
  await timeline.getByText("Android reported an app crash", { exact: true }).waitFor();
  assert.equal(await timeline.locator(".sharing-event-manual").count(), 2);
  assert.equal(await timeline.locator(".sharing-event-crash").count(), 1);
  assert.equal(await timeline.locator(".sharing-event-error").count(), 1);
  await timeline.getByText(/Stop time unknown · detected on phone/).waitFor();
  assert.equal(await timeline.locator(".sharing-event-crash").getByText("Manual", { exact: true }).count(), 0);
  await timeline.getByLabel("From (local time)").fill(new Date((now - 300) * 1000).toISOString().slice(0, 16));
  await timeline.getByRole("button", { name: "Apply filter", exact: true }).click();
  await timeline.getByText(/Stop time unknown · detected on phone/).waitFor();
  assert.equal(await timeline.locator(".sharing-event").count(), 1);
  await timeline.getByRole("button", { name: "Clear filter", exact: true }).click();
  await timeline.getByText("Android reported an app crash", { exact: true }).waitFor();
  await timeline.screenshot({ path: "docs/screenshots/sharing-history.png" });
  f.sql("UPDATE devices SET last_contact=? WHERE id=?", [now - 86400, p.id]);
  await timeline.getByRole("button", { name: "Refresh sharing history", exact: true }).click();
  assert.equal(f.sql("SELECT COUNT(*) FROM sharing_events WHERE device_id=?", [p.id])[0][0], 5, "loss of contact must not invent a manual stop");
  await page.setViewportSize({ width: 390, height: 844 });
  await timeline.screenshot({ path: "docs/screenshots/mobile-sharing-history.png" });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
});

test("manual Locate stays available with passive GPS off and leaves that setting unchanged", async t => {
  const f = await fixture(t), p = await phone(f), now = Math.floor(Date.now() / 1000);
  assert.equal((await p.request("/v1/telemetry", { battery: 70, charging: false, device_owner: false, capabilities: ["locate"] })).status, 200);
  assert.equal((await p.request("/v1/sync", { report: { recovery_consent: true, delivery: { reported_at: now, gps_access: "disabled" } } })).status, 200);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || "/usr/bin/chromium", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  t.after(() => browser.close());
  const context = await browser.newContext(), [name, value] = f.cookie.split("=");
  await context.addCookies([{ name, value, url: f.origin }]); const page = await context.newPage();
  await page.goto(f.origin); await page.getByRole("button", { name: /^Devices/ }).click();
  await page.getByRole("button", { name: /Refresh location/ }).click();
  const offered = (await (await p.request("/v1/commands", {})).json()).commands;
  assert.equal(offered[0].kind, "locate");
  assert.equal((await (await p.request("/v1/command-check", { id: offered[0].id })).json()).allowed, true);
  const response = await p.request("/v1/telemetry", { battery: 70, charging: false, device_owner: false, capabilities: ["locate"], gps_epoch: p.epoch, locate_command: offered[0].id, location: { latitude: 33, longitude: -80, accuracy: 10, observed_at: now, source: "homing", samples: 1 } });
  assert.equal(response.status, 200); assert.equal((await response.json()).gps_accepted, true);
  const policy = await (await f.admin(`/api/devices/${p.id}/policy`)).json();
  assert.equal(policy.report.delivery.gps_access, "disabled");
  assert.equal(policy.policy.lost_mode, false);
});


test("diagnostics reports return to their own panel and activity filters use event time", async t => {
  const f = await fixture(t), p = await phone(f, { name: "Avery’s Pixel", capabilities: ["diagnostics"] });
  const now = Math.floor(Date.now() / 1000);
  f.sql("INSERT INTO audit(at,action,device_id,detail) VALUES(?,?,?,?)", [now - 3600, "fixture.previous", p.id, "Earlier activity fixture"]);
  // An app one release behind: the server flags it even though the phone's own checks cannot.
  const release = JSON.parse(await readFile("release.json", "utf8"));
  assert.equal((await p.request("/v1/sync", { report: { recovery_consent: true, app_version_code: release.android_version_code - 1 } })).status, 200);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || "/usr/bin/chromium", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "UTC", colorScheme: "dark" });
  const [name, value] = f.cookie.split("=");
  await context.addCookies([{ name, value, url: f.origin }]);
  const page = await context.newPage();
  await page.goto(f.origin);
  await page.getByRole("button", { name: /^Devices/ }).click();
  await page.getByRole("button", { name: /Check phone diagnostics/ }).click();
  const report = page.getByRole("region", { name: "Phone diagnostics" });
  await report.getByText(/Waiting for .+ to connect and run the checks/).waitFor();
  const poll = (await (await p.request("/v1/commands", {})).json()).commands;
  assert.equal(poll.length, 1);
  assert.equal(poll[0].kind, "diagnostics");
  const receipt = {
    id: poll[0].id, status: "executed", result: "Phone diagnostics completed",
    attempted_at: Math.floor(Date.now() / 1000),
    diagnostic_checks: [
      { label: "Android location services", status: "attention", detail: "Location is disabled in Android Settings." },
      { label: "Server connection", status: "ok", detail: "The phone received this authenticated request over Wi-Fi." },
      { label: "Battery and power", status: "ok", detail: "82% remaining. Not charging." },
      { label: "Background activity", status: "info", detail: "Bungee is not exempt from Android battery optimization." },
      { label: "Local storage", status: "ok", detail: "9,840 MiB available to Bungee." },
    ],
  };
  assert.equal((await p.request("/v1/ack", { ...receipt, diagnostic_checks: [] })).status, 400);
  assert.equal((await p.request("/v1/ack", receipt)).status, 200);
  const retry = await (await p.request("/v1/ack", receipt)).json();
  assert.equal(retry.receipt_status, "already_terminal");
  await report.getByText("Location is disabled in Android Settings.", { exact: true }).waitFor();
  await report.getByText("2 checks need attention", { exact: true }).waitFor();
  await report.getByText(/^Out of date\. The phone runs version code/).waitFor();
  await report.getByText("Checked by the server now", { exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  await report.screenshot({ path: "docs/screenshots/mobile-phone-diagnostics.png", animations: "disabled" });
  assert.equal(await report.getByText("Likely out of date").count(), 0);

  // Three days later the request is gone and the phone has changed. The whole report is still there, marked as old.
  f.sql("DELETE FROM commands");
  f.sql("UPDATE diagnostic_reports SET ran_at=?,received_at=?", [now - 3 * 86400, now - 3 * 86400]);
  f.sql("INSERT INTO sharing_events(device_id,event_id,reason,at,recorded_at,received_at) VALUES(?,'location-on','location_services_on',?,?,?)", [p.id, now - 7200, now - 7200, now - 7200]);
  await report.getByText("Likely out of date").first().waitFor();
  await report.getByText("The checks ran 3 d ago. Battery, network and storage change within hours.", { exact: true }).waitFor();
  await report.getByText("Location was turned on 2 h ago, after the checks ran.", { exact: true }).waitFor();
  for (const check of receipt.diagnostic_checks) assert.equal(await report.getByText(check.detail, { exact: true }).count(), 1, check.label);
  assert.equal(await report.getByText("Reported 3 d ago", { exact: true }).count(), receipt.diagnostic_checks.length);
  await report.screenshot({ path: "docs/screenshots/mobile-phone-diagnostics-out-of-date.png", animations: "disabled" });
  // A page opened now finds it too, and asking again does not hide it, whether or not the phone answers.
  await page.reload();
  await page.getByRole("button", { name: /^Devices/ }).click();
  await report.getByText("Location is disabled in Android Settings.", { exact: true }).waitFor();
  await page.getByRole("button", { name: /Check phone diagnostics/ }).click();
  await report.getByText(/Waiting for .+ The report below is from the previous run\.$/).waitFor();
  assert.equal(await report.getByText("Location is disabled in Android Settings.", { exact: true }).count(), 1);
  f.sql("UPDATE commands SET expires=?", [now - 1]);
  await report.getByText(/^The last request to .+ expired before a report came back\./).waitFor();
  assert.equal(await report.getByText("Location is disabled in Android Settings.", { exact: true }).count(), 1);
  // Even when every old check passed, an old report does not read as a clean bill of health now.
  f.sql("UPDATE diagnostic_reports SET checks=?", [JSON.stringify([{ label: "Android location services", status: "ok", detail: "Location was on." }])]);
  assert.equal((await p.request("/v1/sync", { report: { recovery_consent: true, app_version_code: release.android_version_code } })).status, 200);
  await report.getByText("Location was on.", { exact: true }).waitFor();
  await report.getByText(/check needs? attention/).waitFor({ state: "detached" });
  assert.equal(await report.getByText("No issues flagged").count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  await page.getByText(/Earlier activity fixture/).waitFor();
  await page.getByLabel("From (local time)").fill(new Date((now - 300) * 1000).toISOString().slice(0, 16));
  await page.getByRole("button", { name: "Apply filter", exact: true }).click();
  // The feed keeps its previous rows until the filtered response arrives, so wait for the older entry to leave
  // instead of asserting at once (that row, not the receipt, is what the filter changes).
  await page.getByText(/Earlier activity fixture/).waitFor({ state: "detached" });
  await page.getByText("Command receipt received", { exact: true }).waitFor();
});
