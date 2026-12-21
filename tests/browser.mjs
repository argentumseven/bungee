import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import {
  randomBytes,
  generateKeyPairSync,
  sign,
  createHash,
  randomUUID,
} from "node:crypto";
import { createServer } from "node:net";
async function freePort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  return port;
}
test("dashboard browser: sign in, enrollment, navigation, and mobile layout", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bungee-browser-")),
    port = await freePort(),
    devicePort = await freePort(),
    origin = `http://127.0.0.1:${port}`;
  const password = randomBytes(24).toString("base64url");
  await writeFile(join(dir, "admin-password"), password, { mode: 0o600 });
  await mkdir(join(dir, "wireguard"));
  await writeFile(
    join(dir, "wireguard/server-public-key"),
    randomBytes(32).toString("base64"),
  );
  execFileSync("python3", ["tests/fixtures/geodata.py", join(dir, "datasets")]);
  const server = spawn(resolve("server/target/debug/bungee-server"), [], {
    env: {
      ...process.env,
      BUNGEE_STATE_DIR: dir,
      BUNGEE_GEODATA_DIR: join(dir, "datasets"),
      BUNGEE_ADMIN_BIND: `127.0.0.1:${port}`,
      BUNGEE_DEVICE_BIND: `127.0.0.1:${devicePort}`,
      BUNGEE_PUBLIC_ORIGIN: origin,
      BUNGEE_WG_ENDPOINT: "203.0.113.10:47937",
      BUNGEE_WEB_DIR: resolve("web/dist"),
    },
    stdio: "ignore",
  });
  t.after(async () => {
    server.kill("SIGINT");
    await new Promise((r) => server.once("exit", r));
    await rm(dir, { recursive: true, force: true });
  });
  for (let n = 0; n < 100; n++) {
    try {
      if ((await fetch(origin + "/healthz")).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({
      viewport: { width: 1440, height: 1050 },
      colorScheme: "dark",
    }),
    page = await context.newPage();
  context.setDefaultTimeout(10000);
  const errors = [],
    external = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    process.stderr.write(e.stack + "\n");
  });
  context.on("request", (r) => {
    if (!r.url().startsWith(origin) && !r.url().startsWith("data:"))
      external.push(r.url());
  });
  await page.goto(origin);
  await page.getByRole("heading", { name: "Sign in to Bungee" }).waitFor();
  async function assertTheme(theme) {
    await page.waitForFunction((expected) => document.documentElement.dataset.theme === expected, theme);
    assert.equal(await page.locator("html").evaluate((el) => getComputedStyle(el).colorScheme), theme);
  }
  async function assertReadable(selectors) {
    const ratios = await page.evaluate((selectors) => {
      const luminance = (color) => {
        const values = color.match(/[\d.]+/g).slice(0, 3).map((v) => Number(v) / 255)
          .map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
      };
      return selectors.map((selector) => {
        const el = document.querySelector(selector);
        if (!el) throw new Error(`Missing contrast target: ${selector}`);
        let parent = el, background;
        do {
          background = getComputedStyle(parent).backgroundColor;
          parent = parent.parentElement;
        } while (parent && background === "rgba(0, 0, 0, 0)");
        const fg = luminance(getComputedStyle(el).color), bg = luminance(background);
        return [selector, (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)];
      });
    }, selectors);
    for (const [selector, ratio] of ratios) assert.ok(ratio >= 4.5, `${selector}: contrast ${ratio.toFixed(2)} < 4.5`);
  }
  async function screenshot(name) {
    // Dismiss real transient UI so it cannot cover the history or connection details.
    await page.evaluate(() => document.querySelector('button[aria-label="Dismiss notification"]')?.click());
    await assertTheme("dark");
    // An inner list scrolled by an earlier click would clip the first navigation row.
    await page.evaluate(() => { scrollTo(0, 0); for (const e of document.querySelectorAll("*")) if (e.scrollTop) e.scrollTop = 0; });
    await page.screenshot({ path: `docs/screenshots/${name}.png`, fullPage: true, animations: "disabled" });
  }
  await t.test("appearance follows the OS, saves overrides and synchronizes tabs", async () => {
    const appearance = page.getByRole("combobox", { name: "Appearance", exact: true });
    const readable = [".login-form h2", ".login-form > p", ".login-form label", ".primary", "input", ".appearance-control"];
    await assertTheme("dark");
    assert.equal(await appearance.inputValue(), "system");
    await assertReadable(readable);
    await page.emulateMedia({ colorScheme: "light" });
    await assertTheme("light");
    await assertReadable(readable);
    await appearance.selectOption("dark");
    await page.reload();
    await assertTheme("dark");
    assert.equal(await appearance.inputValue(), "dark");
    await appearance.selectOption("light");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    await assertTheme("light");
    assert.equal(await appearance.inputValue(), "light");
    const other = await context.newPage();
    other.on("pageerror", (e) => errors.push(e.message));
    await other.goto(origin);
    const otherAppearance = other.getByRole("combobox", { name: "Appearance", exact: true });
    assert.equal(await otherAppearance.inputValue(), "light");
    await otherAppearance.selectOption("system");
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    assert.equal(await appearance.inputValue(), "system");
    await other.close();
    // Invalid old/browser-edited values fall back to the OS without breaking sign-in.
    await page.evaluate(() => localStorage.setItem("bungee.appearance", "unknown"));
    await page.reload();
    await assertTheme("dark");
    assert.equal(await appearance.inputValue(), "system");
    await appearance.selectOption("system");
  });
  await t.test("appearance remains usable when browser storage is disabled", async () => {
    const isolated = await browser.newContext({ colorScheme: "dark" });
    try {
      await isolated.addInitScript(() => Object.defineProperty(window, "localStorage", {
        get() { throw new DOMException("Disabled by browser test", "SecurityError"); },
      }));
      const restricted = await isolated.newPage();
      restricted.on("pageerror", (e) => errors.push(e.message));
      await restricted.goto(origin);
      await restricted.getByRole("combobox", { name: "Appearance", exact: true }).selectOption("light");
      await restricted.waitForFunction(() => document.documentElement.dataset.theme === "light");
      await restricted.getByRole("status").filter({ hasText: "Browser storage is unavailable" }).waitFor();
      await restricted.reload();
      await restricted.waitForFunction(() => document.documentElement.dataset.theme === "dark");
      await restricted.getByRole("heading", { name: "Sign in to Bungee" }).waitFor();
    } finally { await isolated.close(); }
  });
  await mkdir("docs/screenshots", { recursive: true });
  await page.evaluate(() => scrollTo(0, 0));
  await screenshot("sign-in");
  await page.getByLabel("Server administrator password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page
    .getByRole("heading", { name: "Overview" })
    .waitFor();
  await page
    .getByRole("heading", { name: "No paired phones" })
    .waitFor();
  await page.evaluate(() => scrollTo(0, 0));
  await screenshot("dashboard");
  let phone;
  const phoneRequest = async (path, data) => {
    const body = JSON.stringify(data),
      time = String(Math.floor(Date.now() / 1000)),
      nonce = randomUUID();
    const signature = sign(
      "sha256",
      Buffer.from(
        `BUNGEE-V1\nPOST\n${path}\n${time}\n${nonce}\n${createHash("sha256").update(body).digest("hex")}`,
      ),
      phone.key.privateKey,
    ).toString("base64");
    const result = await fetch(`http://127.0.0.1:${devicePort}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Bungee-Device": phone.bundle.device_id,
        "X-Bungee-Time": time,
        "X-Bungee-Nonce": nonce,
        "X-Bungee-Signature": signature,
      },
      body,
    });
    assert.equal(result.status, 200);
    return result.json();
  };
  await t.test("an empty dashboard has usable enrollment", async () => {
    await page.getByRole("button", { name: "Add a device" }).click();
    await page
      .getByLabel("Device name", { exact: true })
      .fill("Avery's Pixel");
    await page
      .getByLabel("Phone’s WireGuard public key", { exact: true })
      .fill(randomBytes(32).toString("base64"));
    await page
      .getByRole("button", { name: "Create one-time enrollment" })
      .click();
    await page
      .getByRole("img", { name: "One-time Bungee enrollment QR code" })
      .waitFor();
    const bundle = JSON.parse(
      await page
        .getByRole("textbox", {
          name: "Enrollment bundle",
          includeHidden: true,
        })
        .inputValue(),
    );
    const key = generateKeyPairSync("ec", { namedCurve: "P-256" });
    phone = { bundle, key };
    const publicKey = key.publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64");
    const proof = sign(
      "sha256",
      Buffer.from(
        `BUNGEE-ENROLL-V1\n${bundle.token}\n${bundle.wireguard.client_public_key}\n${publicKey}`,
      ),
      key.privateKey,
    ).toString("base64");
    const enrolled = await fetch(`http://127.0.0.1:${devicePort}/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: bundle.token,
        public_key: publicKey,
        wg_public_key: bundle.wireguard.client_public_key,
        proof,
        capabilities: ["reboot", "locate", "ring", "message", "lock"],
      }),
    });
    assert.equal(enrolled.status, 200);
    const enrolledState = await enrolled.json();
    await writeFile(
      join(dir, "wireguard/endpoints.json"),
      JSON.stringify({
        sampled_at: Math.floor(Date.now() / 1000),
        peers: [
          {
            public_key: bundle.wireguard.client_public_key,
            ip: "81.2.69.142",
            observed_at: Math.floor(Date.now() / 1000),
          },
        ],
      }),
    );
    const time = String(Math.floor(Date.now() / 1000)),
      nonce = randomUUID();
    const body = JSON.stringify({
      gps_epoch: enrolledState.gps_epoch,
      battery: 72,
      charging: false,
      device_owner: false,
      capabilities: ["reboot", "locate", "ring", "message", "lock", "recover_sharing"],
      locations: Array.from({ length: 10 }, (_, i) => ({
        latitude: 37.78 + i * 0.0003,
        longitude: -122.42 + i * 0.0005,
        accuracy: 12,
        observed_at: Number(time) - 600 + i * 60,
      })),
      location: {
        latitude: 37.78,
        longitude: -122.42,
        accuracy: 12,
        observed_at: Number(time),
      },
    });
    const signature = sign(
      "sha256",
      Buffer.from(
        `BUNGEE-V1\nPOST\n/v1/telemetry\n${time}\n${nonce}\n${createHash("sha256").update(body).digest("hex")}`,
      ),
      key.privateKey,
    ).toString("base64");
    const uploaded = await fetch(
      `http://127.0.0.1:${devicePort}/v1/telemetry`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Bungee-Device": bundle.device_id,
          "X-Bungee-Time": time,
          "X-Bungee-Nonce": nonce,
          "X-Bungee-Signature": signature,
        },
        body,
      },
    );
    assert.equal(uploaded.status, 200);
    const { sharing_epoch } = await phoneRequest("/v1/sync", { report: {} });
    phone.health = { sharing_epoch, sharing_health: { gps_access: "background", last_cycle_at: Number(time) - 15,
      last_poll_at: Number(time) - 16, connection_recovering: false, sampler_recovering: false, queue_unavailable: false } };
    await phoneRequest("/v1/sync", {
      report: {
        ...phone.health,
        owner: false,
        consent: false,
        recovery_consent: true,
        delivery: {
          reported_at: Math.floor(Date.now() / 1000),
          queued_fixes: 246,
          dropped_fixes: 3,
          oldest_queued_at: Math.floor(Date.now() / 1000) - 14400,
          pending_receipts: 2,
          gps_access: "background",
        },
        revision: 0,
        android_version: "16",
        security_patch: "2026-10-05",
        secure_lock: true,
        screen_locked: true,
        unlock_monitoring: true,
        failed_unlocks: 2,
        last_failed_at: Number(time) - 90,
      },
    });
    await page.getByRole("button", { name: "Close dialog" }).click();
    await page.locator(".nav-phones").getByRole("button", { name: "Avery's Pixel", exact:true }).waitFor();
  });
  await page.locator(".nav-phones").getByRole("button",{name:"Avery's Pixel",exact:true}).click();
  await page.evaluate(() => scrollTo(0, 0));
  await page
    .getByRole("img", { name: "Last-known GPS and approximate IP location" })
    .waitFor();
  await page.locator(".leaflet-tile-loaded").first().waitFor();
  await page.getByText("London, England, GB", { exact: true }).waitFor();
  await t.test("both dashboard palettes keep key text and controls readable", async () => {
    const appearance = page.getByRole("combobox", { name: "Appearance", exact: true });
    for (const theme of ["light", "dark"]) {
      await appearance.selectOption(theme);
      await assertTheme(theme);
      await assertReadable([".phone-hero h2", ".phone-facts dt", ".phone-hero .connection-badge", ".sharing-title .sharing-state", ".network-card p", ".private-map-status", ".primary", ".nav-item.active"]);
    }
    await appearance.selectOption("system");
    await assertTheme("dark");
  });
  await screenshot("dashboard");
  await t.test("message previews stay local and show both Android notification placements", async () => {
    const commandsBefore = await page.evaluate(async () => (await (await fetch("/api/devices")).json()).commands.map((c) => c.id));
    await page.getByRole("button", { name: /Leave a message/ }).click();
    const preview = page.getByRole("figure", { name: "Illustrative recovery notification preview" });
    const message = page.getByLabel("Recovery message", { exact: true });
    const markup = '<img src="https://example.invalid/photo" onerror="alert(1)">';
    await message.fill(markup);
    await preview.getByText(markup, { exact: true }).waitFor();
    assert.equal(await preview.locator("img").count(), 1, "message content must remain plain text");
    await message.fill("This phone is lost. Please call +1 202 555 0142 to arrange its safe return. Thank you.");
    await preview.getByRole("button", { name: "Heads-up", exact: true }).click();
    await preview.getByText("Your app stays open", { exact: true }).waitFor();
    await preview.getByRole("button", { name: "Lock screen", exact: true }).click();
    await preview.getByText("Unlock as usual", { exact: true }).waitFor();
    await assertTheme("dark");
    await page.getByRole("dialog").screenshot({ path: "docs/screenshots/message-preview.png", animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    await preview.scrollIntoViewIfNeeded();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, JSON.stringify(await page.evaluate(()=>Array.from(document.querySelectorAll("body *")).filter(el=>el.getBoundingClientRect().right>innerWidth+1).slice(0,12).map(el=>({tag:el.tagName,cls:el.className,width:el.getBoundingClientRect().width,right:el.getBoundingClientRect().right})))));
    await preview.screenshot({ path: "docs/screenshots/notification-preview.png", animations: "disabled" });
    const commandsAfter = await page.evaluate(async () => (await (await fetch("/api/devices")).json()).commands.map((c) => c.id));
    assert.deepEqual(commandsAfter, commandsBefore, "preview controls must not queue a phone command");
    await page.getByRole("button", { name: "Close dialog", exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 1050 });
    await page.evaluate(() => scrollTo(0, 0));
  });
  await t.test(
    "device care exposes reversible recovery and no persistent management or reboot controls",
    async () => {
      await page
        .getByRole("button", { name: "Device care", exact: true })
        .click();
      await page
        .getByRole("heading", { name: "Recovery & management", exact: true })
        .waitFor();
      assert.equal(await page.locator(".dns-panel").count(),0);
      assert.equal(await page.getByRole("button",{name:"DNS",exact:true}).count(),0);
      await page
        .getByRole("heading", { name: "Delivery & offline queue" })
        .waitFor();
      await page.getByText("246", { exact: true }).waitFor();
      await page.getByLabel("Lost mode", { exact: false }).check();
      await page
        .getByLabel("Recovery contact message")
        .fill(
          "This test phone is lost. Contact the household at +1 202 555 0142.",
        );
      assert.equal(
        await page.getByLabel("Use home DNS", { exact: false }).count(),
        0,
      );
      assert.equal(await page.getByLabel("Suspend selected apps").count(), 0);
      await page.getByRole("button", { name: "Save device care" }).click();
      await page
        .getByRole("status")
        .filter({ hasText: "Saved. Wait for the phone to report the new revision and check for errors." })
        .waitFor();
      const desired = await phoneRequest("/v1/sync", {
        report: {
          owner: false,
          consent: false,
          recovery_consent: true,
          delivery: {
            reported_at: Math.floor(Date.now() / 1000),
            queued_fixes: 246,
            dropped_fixes: 3,
            oldest_queued_at: Math.floor(Date.now() / 1000) - 14400,
            pending_receipts: 2,
            gps_access: "needs_foreground_start",
          },
          revision: 0,
        },
      });
      assert.equal("managed_dns" in desired.policy, false);
      assert.deepEqual(desired.policy.blocked_apps, []);
      // The connection profile sits beside lost mode. Lost mode shortens some intervals while active.
      const connection = page.getByRole("region", { name: "Connection & battery" });
      await connection.getByRole("radio", { name: "Battery saver", exact: true }).check();
      await connection.getByRole("button", { name: "Save connection profile", exact: true }).click();
      await connection.getByRole("status").filter({ hasText: "Saved. The phone applies it at its next command check" }).waitFor();
      const connected = (await phoneRequest("/v1/sync", { report: { owner: false, consent: false, recovery_consent: true, revision: desired.revision } })).connection;
      assert.deepEqual(connected, { revision: 1, profile: "battery_saver", intervals: { command_check_s: 60, gps_sample_s: 300, gps_upload_s: 300, status_s: 300 }, lost_mode: true, haste: false });
      await phoneRequest("/v1/sync", {
        report: {
          owner: false,
          consent: false,
          recovery_consent: true,
          delivery: {
            reported_at: Math.floor(Date.now() / 1000),
            queued_fixes: 246,
            dropped_fixes: 3,
            oldest_queued_at: Math.floor(Date.now() / 1000) - 14400,
            pending_receipts: 2,
            gps_access: "needs_foreground_start",
          },
          revision: desired.revision,
          lost_mode_active: true,
          connection_policy: {
            revision: 1, source: "household", profile: "battery_saver", reported_at: Math.floor(Date.now() / 1000),
            effective: { command_check_s: 15, gps_sample_s: 300, gps_upload_s: 15, status_s: 30 },
            sources: { command_check_s: "lost_mode", gps_sample_s: "household", gps_upload_s: "lost_mode", status_s: "lost_mode" },
          },
          android_version: "16",
          security_patch: "2026-10-05",
          secure_lock: true,
          screen_locked: true,
          unlock_monitoring: true,
          failed_unlocks: 2,
        },
      });
      await page
        .getByText("Requested state reported", { exact: true })
        .waitFor();
      await connection.getByText("Applied as shown.", { exact: true }).waitFor();
      await page.getByText("Paused · open Bungee to resume GPS", {exact:true}).waitFor();
      await page.evaluate(() => scrollTo(0, 0));
      await screenshot("device-care");
      await page.setViewportSize({ width: 390, height: 844 });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await page.evaluate(() => scrollTo(0, 0));
      await screenshot("mobile-device-care");
      await page.setViewportSize({ width: 1440, height: 1050 });
      await page.locator(".nav-phones").getByRole("button",{name:"Avery's Pixel",exact:true}).click();
      assert.equal(
        await page
          .getByRole("button", { name: "Secure reboot", exact: true })
          .count(),
        0,
      );
    },
  );
  await t.test("locally armed camera reports and authenticated photo gallery remain bounded and erasable", async () => {
    const epoch = (await phoneRequest("/v1/commands", {})).photo_epoch;
    const fixtureImage = await readFile("tests/fixtures/recovery-test.jpg");
    const captured = await phoneRequest("/v1/telemetry", {battery:72,charging:false,device_owner:false,capabilities:["locate","ring","message","lock","recover_sharing"],photo_epoch:epoch,
      recovery_photo:{id:randomUUID(),captured_at:Math.floor(Date.now()/1000),failed_attempts:0,reason:"local_test",jpeg:fixtureImage.toString("base64")}});
    assert.ok(captured.accepted_photo);
    const saved = await page.evaluate(async id => (await fetch(`/api/devices/${id}/policy`)).json(), phone.bundle.device_id);
    // The phone's own opt-in decides what the dashboard shows: a camera disabled on the phone is never armed.
    await phoneRequest("/v1/sync",{report:{revision:saved.revision,recovery_consent:true,lost_mode_active:true,delivery:{reported_at: Math.floor(Date.now()/1000),gps_access:"background"},camera:{enabled:false,armed:false,pending:0,dropped:0,status:"Off",reported_at:Math.floor(Date.now()/1000)}}});
    await page.getByRole("button",{name:"Device care",exact:true}).click();
    const protection = page.getByRole("list",{name:"Theft-photo protection by Android profile"});
    await protection.getByText("Off on the phone",{exact:true}).waitFor();
    await phoneRequest("/v1/sync",{report:{...phone.health,revision:saved.revision,recovery_consent:true,lost_mode_active:true,camera:{enabled:true,armed:true,pending:0,dropped:0,status:"Armed · synthetic fixture report",reported_at:Math.floor(Date.now()/1000)}}});
    await page.evaluate(() => window.dispatchEvent(new Event("bungee:refresh")));
    await protection.getByText("Armed",{exact:true}).waitFor();
    await protection.getByText("Armed · synthetic fixture report.",{exact:true}).waitFor();
    await page.getByRole("button", {name:"Recovery captures",exact:true}).click();
    const gallery = page.locator("section.recovery-photos");
    const image = gallery.getByRole("img",{name:"Labelled local camera test"});
    await image.waitFor();
    await page.waitForFunction(() => { const image=document.querySelector(".recovery-photos img");return image?.complete && image.naturalWidth===320; });
    await gallery.screenshot({path:"docs/screenshots/recovery-photos.png",animations:"disabled"});
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
    await gallery.screenshot({path:"docs/screenshots/mobile-recovery-photos.png",animations:"disabled"});
    await gallery.getByRole("button",{name:"Erase all captures",exact:true}).click();
    assert.equal(await image.count(),1,"confirmation must precede deletion");
    await gallery.getByRole("button",{name:"Confirm capture erasure",exact:true}).click();
    await gallery.getByText("No saved captures in this view.",{exact:true}).waitFor();
    assert.equal(await gallery.locator("img").count(),0);
    await page.setViewportSize({width:1440,height:1050});
    await page.locator(".nav-phones").getByRole("button",{name:"Avery's Pixel",exact:true}).click();
  });
  await t.test(
    "offered commands are not labeled as confirmed delivery",
    async () => {
      await page.getByRole("button", { name: /Sound alarm/ }).click();
      const offered = await phoneRequest("/v1/commands", {});
      assert.equal(offered.commands[0].kind, "ring");
      await page.getByText("Offered · awaiting receipt", {exact:true}).waitFor();
      await phoneRequest("/v1/ack", {id:offered.commands[0].id,status:"executed",result:"Sound started"});
      await page.getByText("executed", {exact:true}).waitFor();
    },
  );
  await t.test(
    "private map shows locally served tiles and a distinct approximate IP area",
    async () => {
      await page.getByRole("button", { name: "Show IP estimate" }).click();
      await page.getByText(/Database radius: 10 km/).waitFor();
      await page.setViewportSize({ width: 390, height: 844 });
      await screenshot("mobile-dashboard");
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await page.setViewportSize({ width: 1440, height: 1050 });
    },
  );
  await t.test("activity and settings show real state", async () => {
    await page.getByRole("button", { name: "Activity", exact: true }).click();
    await page.getByText("Invitation created", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const updates = page.getByRole("region", { name: "Server updates" });
    await updates.getByRole("heading", { name: "Update this server" }).waitFor();
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await updates.getByRole("button", { name: "Copy update command" }).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "cd /usr/local/src/bungee &&\ngit pull --ff-only origin main &&\nsudo python3 scripts/bungee-host.py rebuild &&\nsudo python3 /opt/bungee/bungee-host.py status");
    await page.evaluate(() => document.fonts.ready);
    await updates.screenshot({ path: "docs/screenshots/server-updates.png", animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    await updates.screenshot({ path: "docs/screenshots/mobile-server-updates.png", animations: "disabled" });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.setViewportSize({ width: 1440, height: 1050 });
    await page
      .getByRole("heading", { name: "Device consent & management" })
      .waitFor();
    await page.getByRole("button",{name:"Open pairing & history",exact:true}).click();
    await page.getByRole("region",{name:"Pairing and history for Avery's Pixel"}).waitFor();
  });
  await t.test(
    "history supports time slices, selecting a point, state logs and private CSV export",
    async () => {
      await page.getByRole("button", { name: "Tracking", exact: true }).click();
      await page.getByRole("button", { name: "GPS history", exact: true }).click();
      await page
        .getByRole("heading", { name: "Saved history", exact: true })
        .waitFor();
      await page
        .getByRole("img", {
          name: "OpenStreetMap GPS history",
        })
        .waitFor();
      await page.getByText(/Selected:.*37.780000, -122.420000/).waitFor();
      await page.evaluate(() => scrollTo(0, 0));
      await screenshot("history");
      await page.setViewportSize({ width: 390, height: 844 });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
        true,
      );
      await page.setViewportSize({ width: 1440, height: 1050 });
      const download = page.waitForEvent("download");
      await page
        .getByRole("button", { name: "Export CSV", exact: true })
        .click();
      const file = await download;
      await page.getByText(/CSV streams directly to your browser/).waitFor();
      const stream = await file.createReadStream();
      let csv = "";
      for await (const part of stream) csv += part.toString();
      assert.match(
        csv,
        /observed_at_utc,received_at_utc,latitude,longitude,accuracy_m/,
      );
      assert.match(csv, /37.78,-122.42,12/);
      await page.getByLabel("History recurrence").selectOption("interval");
      await page
        .getByLabel("History interval", { exact: true })
        .selectOption("5");
      await page.getByRole("button", { name: "Look up history" }).click();
      await page.getByText(/Showing the newest saved record/).waitFor();
      await page.evaluate(() => scrollTo(0, 0));
      await screenshot("history-interval");
      await page.getByLabel("History recurrence").selectOption("daily");
      const now = new Date();
      await page
        .getByLabel("History daily time")
        .fill(now.toTimeString().slice(0, 5));
      await page.getByRole("button", { name: "Look up history" }).click();
      await page.getByText(/Showing the closest saved record/).waitFor();
      await page
        .getByRole("img", {
          name: "OpenStreetMap GPS history",
        })
        .waitFor();
      await page.evaluate(() => scrollTo(0, 0));
      await screenshot("history-daily");
      await page.getByLabel("History recurrence").selectOption("all");
      await page.getByLabel("History from").fill("2000-01-01T00:00");
      await page.getByLabel("History to").fill("2000-01-02T00:00");
      await page.getByRole("button", { name: "Look up history" }).click();
      await page.getByText(/No saved records in this time range/).waitFor();
      await page.getByLabel("History to").fill("2099-01-01T00:00");
      await page.getByLabel("History records").selectOption("state");
      await page.getByRole("button", { name: "Look up history" }).click();
    await page.getByRole("cell", { name: "72%", exact: true }).first().waitFor();
      await page.getByLabel("History records").selectOption("network");
      await page.getByRole("button", { name: "Look up history" }).click();
      await page
        .getByRole("cell", { name: "81.2.69.142", exact: true })
        .waitFor();
      await page
        .getByRole("img", { name: "Historical approximate IP location" })
        .waitFor();
      await screenshot("history-ip");
      const networkDownload = page.waitForEvent("download");
      await page
        .getByRole("button", { name: "Export CSV", exact: true })
        .click();
      const networkFile = await networkDownload;
      let networkCsv = "";
      for await (const part of await networkFile.createReadStream())
        networkCsv += part.toString();
      const parsedNetworkCsv = JSON.parse(
        execFileSync(
          "python3",
          [
            "-c",
            "import csv,io,json,sys; print(json.dumps(list(csv.DictReader(io.StringIO(sys.stdin.read())))))",
          ],
          { input: networkCsv, encoding: "utf8" },
        ),
      );
      assert.equal(parsedNetworkCsv[0].ip, "81.2.69.142");
      assert.equal(JSON.parse(parsedNetworkCsv[0].geoip_json).city, "London");

      await page.getByRole("button", { name: "Settings", exact: true }).click();
    },
  );
  await t.test(
    "saved history can be erased from Pairing & history while the phone stays paired",
    async () => {
      await page.getByRole("button",{name:"Pairing & history",exact:true}).click();
      await page
        .getByRole("button", { name: "Erase saved history", exact: true })
        .click();
      await page
        .getByRole("heading", { name: "Erase this saved history?" })
        .waitFor();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Erase saved history", exact: true })
        .click();
      await page
        .getByRole("status")
        .filter({ hasText: "Saved history erased" })
        .waitFor();
      assert.equal(
        await page
          .getByRole("button", { name: "Erase saved history", exact: true })
          .count(),
        1,
      );
      await page.locator(".nav-phones").getByRole("button",{name:"Avery's Pixel",exact:true}).click();
      await page.getByText("Waiting for a location", { exact: true }).waitFor();
      await page.locator(".nav-phones").getByRole("button", { name: "Avery's Pixel", exact:true }).waitFor();
    },
  );
  await t.test("an expired invitation can be reissued from device settings",async()=>{
    const key=randomBytes(32).toString("base64");
    const original=await page.evaluate(async key=>{
      const r=await fetch("/api/enrollments",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:"Expired invitation fixture",wg_public_key:key})});
      return r.json();
    },key);
    execFileSync("python3",["-c","import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute('DELETE FROM enrollments WHERE device_id=?',(sys.argv[2],)); c.commit()",join(dir,"bungee.sqlite3"),original.device_id]);
    await page.getByRole("button",{name:"Pairing & history",exact:true}).click();
    const deviceRow=page.locator(".record-card").filter({hasText:"Expired invitation fixture"});
    await deviceRow.getByRole("button",{name:"Reissue invitation"}).click();
    assert.equal(await page.getByLabel("Phone’s WireGuard public key",{exact:true}).inputValue(),key);
    await page.getByRole("button",{name:"Create one-time enrollment"}).click();
    await page.getByRole("img",{name:"One-time Bungee enrollment QR code"}).waitFor();
    const next=JSON.parse(await page.getByRole("textbox",{name:"Enrollment bundle",includeHidden:true}).inputValue());
    assert.equal(next.device_id,original.device_id);assert.notEqual(next.token,original.token);
    await page.getByRole("button",{name:"Close dialog"}).click();
    await page.evaluate(async id=>{await fetch(`/api/devices/${id}`,{method:"DELETE"});},original.device_id);
  });
  await t.test("purge requires the current phone key and permits explicit reuse of the old one", async () => {
    const key = randomBytes(32).toString("base64");
    const old = await page.evaluate(async key => {
      const response = await fetch("/api/enrollments", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({name:"Stale binding fixture",wg_public_key:key})});
      return response.json();
    }, key);
    execFileSync("python3", ["-c", "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute('UPDATE enrollments SET expires=1 WHERE device_id=?',(sys.argv[2],)); c.commit()", join(dir,"bungee.sqlite3"), old.device_id]);
    await page.getByRole("button", {name:"Pairing & history",exact:true}).click();
    const row = page.locator(".record-card").filter({hasText:"Stale binding fixture"});
    await row.getByRole("button",{name:"Remove inactive pairing",exact:true}).click();
    await page.getByRole("heading",{name:"Remove this inactive pairing?"}).waitFor();
    await page.getByRole("dialog").getByRole("button",{name:"Remove inactive pairing",exact:true}).click();
    await page.getByRole("dialog").waitFor({state:"hidden"});
    await page.getByRole("button",{name:"Create another invitation",exact:true}).click();
    assert.equal(await page.getByLabel("Phone’s WireGuard public key",{exact:true}).inputValue(), "");
    await page.getByRole("button",{name:"Use previous phone key",exact:true}).click();
    assert.equal(await page.getByLabel("Phone’s WireGuard public key",{exact:true}).inputValue(),key);
    const currentPhoneKey = randomBytes(32).toString("base64");
    await page.getByLabel("Phone’s WireGuard public key",{exact:true}).fill(currentPhoneKey);
    await page.getByRole("button",{name:"Create one-time enrollment"}).click();
    await page.getByRole("img",{name:"One-time Bungee enrollment QR code"}).waitFor();
    const next = JSON.parse(await page.getByRole("textbox",{name:"Enrollment bundle",includeHidden:true}).inputValue());
    assert.equal(next.wireguard.client_public_key,currentPhoneKey);
    assert.notEqual(next.device_id,old.device_id);
    assert.notEqual(next.token,old.token);
    await page.getByRole("button",{name:"Close dialog"}).click();
    await page.evaluate(async id => { await fetch(`/api/devices/${id}`,{method:"DELETE"}); }, next.device_id);
  });
  await t.test("mobile layout fits a 390-pixel viewport", async () => {
    await page.locator(".nav-phones").getByRole("button",{name:"Avery's Pixel",exact:true}).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => scrollTo(0, 0));

    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      true,
    );
  });
  await t.test(
    "browser reports no runtime errors or third-party requests",
    () => {
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
    },
  );
  await t.test(
    "session loss clears the household view on the next refresh",
    async () => {
      await context.clearCookies();
      await page
        .getByRole("heading", { name: "Sign in to Bungee" })
        .waitFor({ timeout: 10000 });
      assert.equal(
        await page.getByText("Avery's Pixel", { exact: true }).count(),
        0,
      );
      await page.getByLabel("Server administrator password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page
        .getByRole("heading", { name: "Overview" })
        .waitFor();
    },
  );
  await t.test("administrator changes password in Settings and signs back in", async () => {
    await page.getByRole("button", {name:"Settings", exact:true}).click();
    const next = "a new browser administrator passphrase";
    await page.getByLabel("Current password", {exact:true}).fill(password);
    await page.getByLabel("New password", {exact:true}).fill(next);
    await page.getByLabel("Confirm new password", {exact:true}).fill("mismatch");
    await page.getByRole("button", {name:"Change password", exact:true}).click();
    await page.getByRole("alert").filter({hasText:"New passwords do not match"}).waitFor();
    await page.getByLabel("Confirm new password", {exact:true}).fill(next);
    await page.getByRole("button", {name:"Change password", exact:true}).click();
    await page.getByRole("heading", {name:"Sign in to Bungee"}).waitFor();
    await page.getByRole("status").filter({hasText:"Password changed"}).waitFor();
    await page.getByLabel("Server administrator password").fill(next);
    await page.getByRole("button", {name:"Sign in", exact:true}).click();
    await page.getByRole("heading", {name:"Overview", exact:true}).waitFor();
  });
  await t.test("locking the dashboard returns to sign-in", async () => {
    await page.setViewportSize({ width: 1440, height: 1050 });
    await page.getByRole("button", { name: "Lock dashboard" }).click();
    await page.getByRole("heading", { name: "Sign in to Bungee" }).waitFor();
  });
});
