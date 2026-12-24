import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { fixture } from "./support/server.mjs";
import { phone } from "./support/phone.mjs";

async function dashboard(t, f, time = Date.now()) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || "/usr/bin/chromium", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
  const [name, value] = f.cookie.split("=");
  await context.addCookies([{ name, value, url: f.origin }]);
  const page = await context.newPage();
  await page.clock.install({ time });
  await page.goto(f.origin);
  await page.getByRole("button", { name: "Tracking", exact: true }).click();
  await page.getByRole("button", { name: "GPS history", exact: true }).click();
  return page;
}
const report = (p, locations) => p.request("/v1/telemetry", { battery: 60, charging: false, device_owner: false, capabilities: ["locate"], gps_epoch: p.epoch, locations });
const point = (at, latitude = 33) => ({ observed_at: at, latitude, longitude: -80, accuracy: 10 });

test("an offline phone's saved history remains visible beyond the last 24 hours", async t => {
  const f = await fixture(t), p = await phone(f), now = Math.floor(Date.now() / 1000);
  assert.equal((await report(p, [point(now - 7 * 86400, 32.99), point(now - 3 * 86400), point(now - 3 * 86400 + 60, 33.001)])).status, 200);
  f.sql("UPDATE devices SET last_contact=?,last_seen=? WHERE id=?", [now - 3 * 86400, now - 3 * 86400, p.id]);
  const page = await dashboard(t, f);
  await page.getByRole("table").waitFor({ timeout: 5000 });
  assert.equal(await page.locator(".history-table tbody tr").count(), 2);
  await page.clock.fastForward(26 * 3600 * 1000);
  await page.getByRole("img", { name: "OpenStreetMap GPS history" }).waitFor();
  assert.equal(await page.locator(".history-table tbody tr").count(), 2);
  await page.getByRole("button", { name: "Show all saved history", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".history-table tbody tr").length === 3);
  assert.equal(f.sql("SELECT COUNT(*) FROM location_history WHERE device_id=?", [p.id])[0][0], 3);
});

test("history retains loaded fixes on refresh failure and shows reconnect backfill without reopening", async t => {
  const f = await fixture(t), p = await phone(f), now = Math.floor(Date.now() / 1000);
  assert.equal((await report(p, [point(now - 10800)])).status, 200);
  const page = await dashboard(t, f, (now - 7200) * 1000);
  await page.getByRole("table").waitFor();
  await page.route("**/api/devices/*/history?*", route => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "History temporarily unavailable" }) }));
  const failed = page.waitForResponse(response => response.url().includes("/history?") && response.status() === 503, { timeout: 5000 });
  await page.clock.fastForward(15000);
  await failed;
  assert.equal(await page.locator(".history-table tbody tr").count(), 1);
  await page.unroute("**/api/devices/*/history?*");
  assert.equal((await report(p, [point(now - 60, 33.002)])).status, 200);
  const refreshed = page.waitForResponse(response => response.url().includes("/history?") && response.status() === 200);
  await page.clock.fastForward(7200 * 1000);
  await refreshed;
  await page.waitForFunction(() => document.querySelectorAll(".history-table tbody tr").length === 2);
  assert.equal((await f.admin(`/api/devices/${p.id}/history`, "DELETE")).status, 200);
  const erased = page.waitForResponse(response => response.url().includes("/history?") && response.status() === 200);
  await page.clock.fastForward(15000);
  await erased;
  await page.getByText(/No saved records in this time range/).waitFor();
  assert.equal(await page.locator(".history-table tbody tr").count(), 0);
});

test("paging and custom time ranges remain stable until latest history is requested", async t => {
  const f = await fixture(t), p = await phone(f), now = Math.floor(Date.now() / 1000);
  const points = Array.from({ length: 205 }, (_, i) => point(now - 60 - i * 60, 33 + i * 0.00001));
  for (let i = 0; i < points.length; i += 100) assert.equal((await report(p, points.slice(i, i + 100))).status, 200);
  const page = await dashboard(t, f);
  await page.waitForFunction(() => document.querySelectorAll(".history-table tbody tr").length === 200);
  await page.getByRole("button", { name: "Load older records", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".history-table tbody tr").length === 205);
  await page.clock.fastForward(60000);
  assert.equal(await page.locator(".history-table tbody tr").count(), 205);
  const localTime = seconds => { const date = new Date(seconds * 1000); return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  await page.getByLabel("History from", { exact: true }).fill(localTime(now + 3600));
  await page.getByLabel("History to", { exact: true }).fill(localTime(now + 7200));
  await page.getByRole("button", { name: "Look up history", exact: true }).click();
  await page.getByText(/No saved records in this time range/).waitFor();
  let requests = 0;
  page.on("request", request => { if (request.url().includes("/history?")) requests++; });
  await page.clock.fastForward(60000);
  assert.equal(requests, 0, "custom lookups must keep their chosen time range");
  await page.getByRole("button", { name: "Show all saved history", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".history-table tbody tr").length === 200);
  const refreshed = page.waitForResponse(response => response.url().includes("/history?") && response.status() === 200);
  await page.clock.fastForward(15000);
  await refreshed;
  assert.equal(f.sql("SELECT COUNT(*) FROM location_history WHERE device_id=?", [p.id])[0][0], 205);
});

test("a lookup shows a trip made hours before the phone settled down for the night", async t => {
  const f = await fixture(t), p = await phone(f), now = Math.floor(Date.now() / 1000), start = now - 86400;
  // One fix a minute for a day: a two-hour drive that ends ten hours ago, otherwise at home.
  const drive = at => at >= now - 12 * 3600 && at <= now - 10 * 3600;
  const points = Array.from({ length: 1440 }, (_, i) => start + i * 60)
    .map(at => point(at, drive(at) ? 33.2 + (at - now + 12 * 3600) / 72000 : 33));
  for (let i = 0; i < points.length; i += 100) assert.equal((await report(p, points.slice(i, i + 100))).status, 200);
  const page = await dashboard(t, f);
  const localTime = seconds => { const date = new Date(seconds * 1000); return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  await page.getByLabel("History from", { exact: true }).fill(localTime(start - 60));
  await page.getByLabel("History to", { exact: true }).fill(localTime(now));
  const answered = page.waitForResponse(response => response.url().includes(`from=${start - 60 - (start - 60) % 60}&`) && response.status() === 200);
  await page.getByRole("button", { name: "Look up history", exact: true }).click();
  await answered;
  await page.waitForFunction(() => document.querySelectorAll(".history-table tbody tr").length === 200 && !document.body.innerText.includes("Loading saved history"));
  await page.getByText("GPS HISTORY · 1,440 POINTS · LOCAL DATA ONLY", { exact: true }).waitFor();
  await page.getByText(/Showing every saved record in this range/).waitFor();
  assert.equal(await page.locator(".history-partial").count(), 0);
  // The table stays short; the map does not depend on how many rows it lists.
  assert.equal(await page.locator(".history-table tbody tr").count(), 200);
  await page.getByText(/The table lists the newest 200 of 1,440 loaded records/).waitFor();
  // Height of everything drawn on the map, as a share of the map: the drive is 20 to 33 km north of home.
  const drawn = () => page.evaluate(() => {
    const map = document.querySelector(".private-map"), canvas = map.querySelector("canvas");
    const { data, width, height } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const rows = [];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 200) { rows.push(y); break; }
    return (rows.at(-1) - rows[0]) / (map.clientHeight * height / canvas.clientHeight);
  });
  // Leaflet zooms in whole steps, so a trail that fits can fill as little as 37% of the map; one point fills a few percent.
  assert.ok(await drawn() > 0.3, `the map opens on home and the drive together (${await drawn()})`);
  await page.locator(".history-table tbody tr").nth(5).getByRole("button").click();
  await page.waitForFunction(() => document.querySelectorAll(".private-map canvas").length === 1);
  assert.ok(await drawn() < 0.3, "choosing a record zooms in on it");
});

test("a range too large to load says so and can be continued", async t => {
  const f = await fixture(t), p = await phone(f), now = Math.floor(Date.now() / 1000);
  f.sql("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10050) INSERT INTO location_history(device_id,observed_at,received_at,latitude,longitude,accuracy) SELECT ?,?-i*60,?-i*60,33+i*0.00001,-80,10 FROM n", [p.id, now, now]);
  const page = await dashboard(t, f);
  await page.getByRole("table").waitFor();
  await page.getByRole("button", { name: "Show all saved history", exact: true }).click();
  await page.getByText(/Only the newest 10,000 of 10,050 records of this range are loaded/).waitFor();
  assert.equal(await page.getByText(/Showing every saved record in this range/).count(), 0);
  await page.getByRole("button", { name: "Load earlier records", exact: true }).click();
  await page.getByText(/Showing every saved record in this range/).waitFor();
  assert.equal(await page.locator(".history-partial").count(), 0);
  await page.getByText(/of 10,050 loaded records/).waitFor();
});

test("a slow lookup shows that it is working, and a dead connection ends in an explanation", async t => {
  const f = await fixture(t), p = await phone(f), now = Math.floor(Date.now() / 1000);
  f.sql("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2500) INSERT INTO location_history(device_id,observed_at,received_at,latitude,longitude,accuracy) SELECT ?,?-i*60,?-i*60,33,-80,10 FROM n", [p.id, now, now]);
  const page = await dashboard(t, f);
  await page.getByRole("table").waitFor();
  // Hold the second page back, then never answer it.
  await page.route("**/api/devices/*/history?*", route => route.request().url().includes("before=") ? undefined : route.continue());
  await page.getByRole("button", { name: "Show all saved history", exact: true }).click();
  const loading = page.locator(".history-loading[role=status]");
  await loading.getByText(/1,000 of 2,500 records/).waitFor();
  assert.equal(await loading.locator("svg.spin").count(), 1);
  assert.equal(await page.getByText(/Showing every saved record in this range/).count(), 0);
  await page.clock.fastForward(31000);
  await page.getByRole("alert").getByText(/did not answer within 30 seconds/).waitFor();
  assert.equal(await page.locator(".history-loading").count(), 0);
  // What did arrive stays on the page, is labelled as partial, and can be continued.
  await page.getByText(/Only the newest 1,000 of 2,500 records of this range are loaded/).waitFor();
  await page.unroute("**/api/devices/*/history?*");
  await page.getByRole("button", { name: "Load earlier records", exact: true }).click();
  await page.getByText(/of 2,500 loaded records/).waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
});
