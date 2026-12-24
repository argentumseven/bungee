import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {fixture} from './support/server.mjs';
import {phone} from './support/phone.mjs';

// Disposable WireGuard public key with both a plus sign and a slash.
const exampleKey = '+hcjrGk5ZzSuVpJLBkGlHVXVU8s9/wvrurVmfyzMXEQ=';

test('pair and reconnect keep the exact WireGuard key, and late or mismatched responses stay hidden', async t => {
  const f = await fixture(t);
  const main = await phone(f, { name: 'Saved Pixel' });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/chromium', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const [name, value] = f.cookie.split('=');
  await context.addCookies([{ name, value, url: f.origin }]);
  const page = await context.newPage();
  const dialog = page.getByRole('dialog');
  const click = label => page.getByRole('button', { name: label, exact: true }).click();
  const open = async key => {
    await click('Add a device');
    await dialog.getByLabel('Device name', { exact: true }).fill('New phone');
    await dialog.getByLabel('WireGuard public key').fill(key);
  };
  const submit = () => click('Create invitation');
  const checkInvitation = async expected => {
    const img = dialog.getByRole('img', { name: 'One-time Bungee enrollment QR code' });
    await img.waitFor();
    const size = await img.evaluate(async el => {
      await el.decode();
      return [el.naturalWidth, el.naturalHeight, el.width];
    });
    assert.equal(size[0], size[1]);
    assert.equal(size[0], size[2]);
    assert.equal((size[0] / 3 - 8 - 21) % 4, 0, 'square modules and a four-module margin');
    const bundle = JSON.parse(await dialog.getByLabel('Enrollment bundle').inputValue());
    assert.equal(bundle.wireguard.client_public_key, expected);
    const original = await img.getAttribute('src');
    await click('Redraw QR code');
    await page.waitForFunction(src => document.querySelector('.qr')?.src !== src, original);
    await img.evaluate(el => el.decode());
    assert.notEqual(await img.getAttribute('src'), original);
    assert.deepEqual(JSON.parse(await dialog.getByLabel('Enrollment bundle').inputValue()), bundle);
    return bundle;
  };
  await page.goto(f.origin);
  const url = '**/api/enrollments';
  const other = randomBytes(32).toString('base64');
  await page.route(url, route => route.fulfill({ json: { wireguard: { client_public_key: other } } }), { times: 1 });
  await open(exampleKey);
  await submit();
  await dialog.getByRole('alert').filter({ hasText: 'different public key' }).waitFor();
  assert.equal(await dialog.locator('img, [aria-label="Enrollment bundle"]').count(), 0);

  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route(url, async route => {
    await pending;
    await route.fulfill({ json: { wireguard: { client_public_key: exampleKey } } });
  }, { times: 1 });
  await Promise.all([page.waitForRequest(url), submit()]);
  assert.equal(await dialog.getByLabel('WireGuard public key').isDisabled(), true);
  await click('Close dialog');
  await click('Add a device');
  release();
  await dialog.locator('button.primary:enabled').waitFor();
  assert.equal(await dialog.getByLabel('WireGuard public key').inputValue(), '');
  assert.equal(await dialog.locator('img, [aria-label="Enrollment bundle"]').count(), 0);
  await click('Close dialog');

  await open(exampleKey);
  const [request] = await Promise.all([page.waitForRequest(url), submit()]);
  assert.deepEqual(request.postDataJSON(), {name: 'New phone', wg_public_key: exampleKey});
  await checkInvitation(exampleKey);
  await click('Close dialog');
  await click('Pairing & history');
  await page.locator('#records-phone').selectOption(main.id);
  await click('Reconnect · keep history');
  const replacement = dialog.getByLabel('WireGuard public key');
  const reconnect = () => click('Create replacement invitation');
  const replacementKey = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';
  await replacement.fill(replacementKey.slice(0, 43));
  await reconnect();
  await dialog.getByRole('alert').filter({ hasText: 'valid WireGuard public key' }).waitFor();
  assert.equal((await main.request('/v1/commands', {})).status, 200, 'a malformed key cannot disconnect a phone');
  await replacement.fill(replacementKey);
  await reconnect();
  const bundle = await checkInvitation(replacementKey);
  assert.equal(bundle.device_id, main.id);
});

test('pairing conflicts stay visible, explain the right key and offer only safe corrections', async t => {
  const f = await fixture(t);
  const main = await phone(f, { profiles: true, name: 'Avery’s Pixel' });
  const active = await phone(f, { primaryDeviceId: main.id, name: 'Personal' });
  const other = await phone(f, { profiles: true, name: 'Other phone' });
  const reserved = exampleKey;
  const old = await (await f.admin('/api/enrollments', 'POST', { name: 'Work phone', wg_public_key: reserved })).json();
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/chromium', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1200, height: 470 }, colorScheme: 'dark' });
  const [name, value] = f.cookie.split('=');
  await context.addCookies([{ name, value, url: f.origin }]);
  const page = await context.newPage();
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const visibleError = async (scope, text) => {
    const alert = scope.getByRole('alert').filter({ hasText: text });
    await alert.waitFor();
    // Measure before any interaction or screenshot can scroll a hidden error into view.
    assert.equal(await alert.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const dialog = el.closest('[role=dialog]')?.getBoundingClientRect();
      return el === document.activeElement && rect.top >= (dialog?.top ?? 0) &&
        rect.bottom <= (dialog?.bottom ?? innerHeight) && rect.left >= 0 && rect.right <= innerWidth;
    }), true, 'the focused error is fully visible without scrolling');
    return alert;
  };
  await page.goto(f.origin);
  await button(page, 'Add a device').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Device name', { exact: true }).fill('Work');
  assert.equal(await dialog.locator('select,input[type=checkbox]').count(), 0);
  await dialog.getByLabel('WireGuard public key').fill(active.bundle.wireguard.client_public_key);
  await button(dialog, 'Create invitation').click();
  const modalAlert = await visibleError(dialog, /Pairing & history/);
  await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/devices')), page.evaluate(() => window.dispatchEvent(new Event('bungee:refresh')))]);
  assert.equal(await modalAlert.isVisible(), true);
  await button(dialog, 'Close dialog').click();

  await button(page, 'Pairing & history').click();
  await button(page.getByRole('region', { name: 'Pairing and history for Avery’s Pixel' }), 'Add Android profile').click();
  const setup = page.getByRole('region', { name: 'Android profiles' });
  const key = setup.getByLabel('WireGuard public key');
  const create = button(setup, 'Create profile invitation');
  const close = button(setup, 'Close invitation setup');
  assert.equal(await button(setup, 'Add Android profile').count(), 0, 'no duplicate add button while editing');
  const aligned = async (primary, stacked) => {
    const a = await primary.boundingBox(), b = await close.boundingBox();
    assert.equal(a.width, b.width);
    assert.equal(a.height, b.height);
    assert.ok(a.height >= 44);
    assert.ok(stacked ? a.x === b.x && a.y + a.height < b.y : a.y === b.y && a.x + a.width < b.x);
  };
  await setup.getByLabel('Profile name', { exact: true }).fill('Work');
  await aligned(create, false);
  await key.fill(main.bundle.wireguard.client_public_key);
  await create.click();
  await visibleError(setup, /Owner on Avery’s Pixel/);
  await page.setViewportSize({ width: 390, height: 380 });
  await aligned(create, true);
  await key.fill('invalid');
  assert.equal(await setup.getByRole('alert').count(), 0);
  await create.click();
  await visibleError(setup, /valid WireGuard public key/);
  let requests = 0;
  page.on('request', request => { if (request.url().endsWith('/api/enrollments')) requests++; });
  await key.fill(exampleKey.replace('/', '_'));
  await create.click();
  await visibleError(setup, /valid WireGuard public key/);
  assert.equal(requests, 0);
  await key.fill(other.bundle.wireguard.client_public_key);
  await create.click();
  const foreign = await visibleError(setup, /paired with Other phone/);
  assert.equal(await foreign.getByRole('button').count(), 0);
  await key.fill('');
  await key.pressSequentially(exampleKey);
  assert.equal(await key.inputValue(), exampleKey);
  await setup.getByText('44 / 44').waitFor();
  await create.click();
  const unused = await visibleError(setup, /unused invitation for “Work phone”/);
  await aligned(create, true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mkdir('docs/screenshots', { recursive: true });
  await setup.locator('.profile-setup').screenshot({ path: 'docs/screenshots/profile-workflow-key-conflict.png' });
  page.once('dialog', d => d.dismiss());
  await button(unused, 'Replace unused invitation').click();
  assert.deepEqual(f.sql('SELECT device_id FROM enrollments'), [[old.device_id]]);
  page.once('dialog', d => d.accept());
  await button(unused, 'Replace unused invitation').click();
  const invitation = setup.getByLabel('Invitation text');
  const corrected = JSON.parse(await invitation.inputValue());
  assert.equal(corrected.profile.primary_device_id, main.id);
  assert.equal(corrected.wireguard.client_public_key, reserved);
  assert.notEqual(corrected.device_id, old.device_id);
  await setup.getByRole('img', { name: 'Private pairing invitation for Work' }).waitFor();
  const beforeRedraw = requests;
  await button(setup, 'Redraw QR code').click();
  assert.equal(requests, beforeRedraw);
  assert.deepEqual(JSON.parse(await invitation.inputValue()), corrected);
  await key.fill(active.bundle.wireguard.client_public_key);
  assert.equal(await invitation.count(), 0);
  assert.equal(await setup.getByRole('img', { name: /Private pairing invitation/ }).count(), 0);
  await create.click();
  const saved = await visibleError(setup, /already saved for Personal/);
  await button(saved, 'Reconnect profile').click();
  const reconnect = button(setup, 'Create reconnect invitation');
  await aligned(reconnect, true);
  page.once('dialog', d => d.dismiss());
  await reconnect.click();
  assert.equal((await active.request('/v1/commands', {})).status, 200);
  page.once('dialog', d => d.accept());
  await reconnect.click();
  assert.equal(JSON.parse(await invitation.inputValue()).device_id, active.id);
  await close.click();
  assert.equal(await invitation.count(), 0);
  const pending = setup.locator('article').filter({ hasText: 'Work' });
  await button(pending, 'Reissue profile invitation').click();
  assert.equal(await key.inputValue(), reserved);
  await create.click();
  const renewed = JSON.parse(await invitation.inputValue());
  assert.equal(renewed.device_id, corrected.device_id);
  assert.notEqual(renewed.token, corrected.token);
  await close.click();
  await button(page.getByRole('region', { name: 'Pairing and history for Avery’s Pixel' }), 'Add Android profile').click();
  assert.equal(await key.inputValue(), '');
  assert.equal(await invitation.count(), 0);
  assert.equal(await setup.getByRole('alert').count(), 0);
  assert.equal((await main.request('/v1/commands', {})).status, 200);
  assert.equal((await other.request('/v1/commands', {})).status, 200);
});

// Real UI against a real ephemeral server. All names, keys and telemetry are fixtures.
test('one phone view supports profile pairing, verified focus, diagnostics, manual targeting and revocation',async t=>{
 const f=await fixture(t),main=await phone(f,{runtime:true,name:'Avery’s Pixel',capabilities:['locate','message','clear_message','stop_all','ring','ring_flash','flash','best_guess']});
 const now=Math.floor(Date.now()/1000);
 const camera=(status='Ready in this profile')=>({armed:true,pending:0,dropped:0,status,failed_in_row:0,queued:[],reported_at:now});
 await main.request('/v1/telemetry',{battery:84,charging:false,device_owner:false,capabilities:['locate','message','clear_message','stop_all','ring','ring_flash','flash','best_guess'],gps_epoch:main.epoch});
 await main.request('/v1/sync',{report:{foreground_user:true,recovery_consent:true,secure_lock:true,unlock_monitoring:true,camera:camera(),android_version:'16',connection_health:{since:now-3600,reported_at:now,connection:'wifi',system_vpn:false,signal_dbm:-51,attempts:62,succeeded:62,last_rtt_ms:24,mean_rtt_ms:26,jitter_ms:3}}});
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});t.after(()=>browser.close());
 const context=await browser.newContext({viewport:{width:1440,height:1080},colorScheme:'dark',timezoneId:'America/New_York'}),[name,value]=f.cookie.split('=');await context.addCookies([{name,value,url:f.origin}]);
 const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await mkdir('docs/screenshots',{recursive:true});
 const shot=async(name,locator=page.locator('.shell'))=>{await page.evaluate(()=>scrollTo(0,0));await page.evaluate(()=>document.fonts.ready);await locator.screenshot({path:`docs/screenshots/profile-workflow-${name}.png`,animations:'disabled'});};
 const refresh=async()=>{await page.evaluate(()=>window.dispatchEvent(new Event('bungee:refresh')));};
 const openPhone=async()=>{await page.locator('.nav-phones').getByRole('button',{name:'Avery’s Pixel',exact:true}).click();};
 await page.goto(f.origin);await openPhone();await page.getByRole('region',{name:'Overall phone status'}).waitFor();
 assert.equal(await page.locator('.nav-profiles').count(),0);assert.equal(await page.getByRole('navigation',{name:'Phone profiles'}).count(),0);
 await shot('normal-phone');
 // Pairing a phone needs just its name and the exact WireGuard key.
 await page.getByRole('button',{name:'Add a device',exact:true}).click();
 const dialog=page.getByRole('dialog');
 assert.equal(await dialog.getByRole('textbox').count(),2);
 assert.equal(await dialog.locator('select,input[type=checkbox]').count(),0);
 await page.getByLabel('Device name',{exact:true}).fill('Rowan’s Pixel');
 const field=dialog.getByLabel('WireGuard public key');
 await field.pressSequentially(exampleKey);
 await field.blur();
 const fits = el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight;
 assert.equal(await field.inputValue(),exampleKey);
 assert.ok(await field.evaluate(fits));
 await shot('choose-main',dialog);
 await page.setViewportSize({width:390,height:844});
 assert.ok(await field.evaluate(fits));
 assert.ok(await dialog.evaluate(fits));
 await shot('pair-mobile',dialog);
 await page.setViewportSize({width:1440,height:1080});
 await page.getByRole('button',{name:'Close dialog',exact:true}).click();
 // The saved installation stays main without asking which Android user owns it.
 await page.getByRole('button',{name:'Add Android profile',exact:true}).click();
 const optIn=page.getByRole('region',{name:'Android profile setup'});
 assert.equal(await optIn.locator('select,input').count(),0);
 await optIn.getByRole('button',{name:'Enable Android profiles',exact:true}).click();
 await page.getByRole('status').filter({hasText:'Open the paired Bungee app'}).waitFor();
 const confirmed=await (await main.request('/v1/sync',{report:{profile_fingerprint:main.fingerprint,recovery_consent:true,foreground_user:false,camera:camera()}})).json();main.bundle.profile=confirmed.profile;
 assert.equal(confirmed.profile.role,'main');
 assert.equal(confirmed.profile.primary_device_id,main.id);
 await refresh();
 const setup=page.getByRole('region',{name:'Android profiles'});
 await setup.getByLabel('Profile name',{exact:true}).fill('Sandbox');await setup.getByLabel('WireGuard public key').fill(exampleKey);
 await setup.getByRole('button',{name:'Create profile invitation',exact:true}).click();await setup.getByLabel('Invitation text').waitFor();
 const bundle=JSON.parse(await setup.getByLabel('Invitation text').inputValue());
 assert.equal(bundle.profile.primary_device_id,main.id);
 await setup.getByRole('button',{name:'Hide invitation',exact:true}).click();
 await setup.getByText('Invitation pending',{exact:true}).waitFor();
 assert.equal(await page.locator('.nav-profiles').count(),0,'pending companions have no profile navigation');
 await shot('pending-invitation',setup);
 const sandbox=await phone(f,{bundle,primaryDeviceId:main.id,capabilities:['message','clear_message','stop_all']});
 const work=await phone(f,{primaryDeviceId:main.id,name:'Work',capabilities:['message','clear_message','stop_all']});
 const sandboxStart=Date.now()-5000, workStart=sandboxStart+3000;
 const syncProfile=async(phone, report)=>{
   const response=await phone.request('/v1/sync',{report});
   assert.equal(response.status,200,await response.text());
 };
 await syncProfile(sandbox,{foreground_user:true,foreground_since_ms:sandboxStart,app_version_code:40,recovery_consent:true,profile_capabilities:['message','clear_message','stop_all'],camera:camera()});
 await syncProfile(work,{foreground_user:false,app_version_code:40,recovery_consent:false,diagnostics_ready:false,profile_capabilities:[]});
 await refresh();await openPhone();
 const overview=page.getByRole('region',{name:'Overall phone status'});
 const statusList=overview.getByRole('list',{name:'Android profile status'});
 assert.equal(await statusList.locator('.profile-role').count(),0,'the Main label already identifies the primary installation');
 await statusList.getByRole('listitem').filter({hasText:'Sandbox'}).getByText('Active',{exact:true}).waitFor();
 assert.equal(await statusList.getByRole('button').count(),0);
 assert.equal(await statusList.locator('.profile-dot').count(),3);
 assert.equal(await page.locator('.nav-phones button').count(),1,'one physical phone');
 await shot('phone-overview');

 // Android gives GPS only to the active user, so a location request follows Sandbox while it collects GPS.
 await syncProfile(sandbox,{foreground_user:true,foreground_since_ms:sandboxStart,app_version_code:42,recovery_consent:true,profile_capabilities:['message','clear_message','stop_all','locate','best_guess'],camera:camera()});
 await refresh();
 const refreshLocation=page.getByRole('button',{name:/^Refresh location/});
 await refreshLocation.getByText(/uses Sandbox, the active profile/).waitFor();
 await refreshLocation.click();
 await page.getByRole('status').filter({hasText:'Command queued for Sandbox'}).waitFor();
 const located=(await (await sandbox.request('/v1/commands',{})).json()).commands;
 assert.deepEqual(located.map(c=>[c.kind,c.payload.require_foreground]),[['locate',true]]);
 assert.equal((await sandbox.request('/v1/ack',{id:located[0].id,status:'failed',result:'No timely, authorized location fix available',attempted_at:Math.floor(Date.now()/1000)})).status,200);

 // Work's newer Android foreground transition wins even when Sandbox still reports
 // its earlier claim and the main installation polls more recently.
 await syncProfile(work,{foreground_user:true,foreground_since_ms:workStart,app_version_code:40,recovery_consent:false,diagnostics_ready:false,profile_capabilities:[]});
 await syncProfile(sandbox,{foreground_user:true,foreground_since_ms:sandboxStart,app_version_code:40,recovery_consent:true,profile_capabilities:['message','clear_message','stop_all'],camera:camera()});
 await main.request('/v1/commands',{});
 await refresh();
 await statusList.getByRole('listitem').filter({hasText:'Work'}).getByText('Active',{exact:true}).waitFor();
 await statusList.getByRole('listitem').filter({hasText:'Sandbox'}).getByText('Background',{exact:true}).waitFor();
 const diagnostics=page.getByRole('button',{name:/Check phone diagnostics/});
 await diagnostics.getByText(/Approve recovery commands/).waitFor();
 assert.equal(await diagnostics.isDisabled(),true);

 await syncProfile(work,{foreground_user:true,foreground_since_ms:workStart,app_version_code:40,recovery_consent:true,diagnostics_ready:true,profile_capabilities:['diagnostics','message','clear_message','stop_all']});
 await refresh();
 await diagnostics.click();
 const report=page.getByRole('region',{name:'Phone diagnostics'});
 await report.getByText(/Waiting for Work/).waitFor();
 const workCommands=(await (await work.request('/v1/commands',{})).json()).commands;
 assert.equal(workCommands.length,1);
 assert.equal(workCommands[0].kind,'diagnostics');
 assert.equal(workCommands[0].payload.require_foreground,true);
 assert.equal((await work.request('/v1/ack',{
   id:workCommands[0].id, status:'executed', result:'Diagnostics complete',
   attempted_at:Math.floor(Date.now()/1000),
   diagnostic_checks:[{label:'Android location services',status:'ok',detail:'Location is on.'}],
 })).status,200);
 await report.getByText('Location is on.',{exact:true}).waitFor();
 await report.getByText(/^Work ran these checks at/).waitFor();

 // When the most recent foreground profile leaves focus, a delayed older
 // positive report must not become active again.
 await syncProfile(work,{foreground_user:false,app_version_code:40,recovery_consent:true,diagnostics_ready:true,profile_capabilities:['diagnostics','message','clear_message','stop_all']});
 await refresh();
 // With no profile in front, the overview names the last one that was, and a request waits for one.
 await overview.locator("dd").filter({hasText:/^Work · last active/}).waitFor();
 await diagnostics.getByText(/Run when a profile is in front/).waitFor();
 assert.equal(await diagnostics.isDisabled(),false);
 // The diagnostics panel stays on a multi-profile phone; a chosen background profile runs its checks once it is in front.
 const perProfile=report.getByRole('list',{name:'Diagnostics by Android profile'});
 assert.equal(await perProfile.getByRole('listitem').count(),3);
 await perProfile.getByRole('listitem').filter({hasText:'Sandbox'}).getByText(/^Out of date\. Install Bungee/).waitFor();
 assert.equal(await perProfile.getByRole('button',{name:/in Sandbox$/}).isDisabled(),true);
 await perProfile.getByRole('button',{name:'Run when active in Work'}).click();
 await report.getByText(/Queued\. Waiting for Work to be active/).waitFor();
 // Asking again keeps the last results in view until new ones arrive.
 await report.getByText(/The report below is from the previous run\./).waitFor();
 assert.equal(await report.getByText('Location is on.',{exact:true}).count(),1);
 // A waiting request can be withdrawn from its row, so the row is never stuck.
 await perProfile.getByRole('listitem').filter({hasText:'Work'}).getByText(/^Queued\. Runs when Work is in front\./).waitFor();
 await perProfile.getByRole('button',{name:'Cancel request for Work'}).waitFor();
 assert.deepEqual((await (await work.request('/v1/commands',{})).json()).commands,[]);
 await page.locator('.command-row').filter({hasText:'Work · diagnostics'}).getByText('queued',{exact:true}).waitFor();
 await syncProfile(work,{foreground_user:true,foreground_since_ms:workStart+60000,app_version_code:40,recovery_consent:true,diagnostics_ready:true,profile_capabilities:['diagnostics','message','clear_message','stop_all']});
 const background=(await (await work.request('/v1/commands',{})).json()).commands;
 assert.deepEqual(background.map(c=>[c.kind,c.payload.require_foreground===true]),[['diagnostics',true]]);
 assert.equal((await work.request('/v1/ack',{id:background[0].id,status:'executed',result:'Diagnostics complete',attempted_at:Math.floor(Date.now()/1000),
   diagnostic_checks:[{label:'Theft photos',status:'info',detail:'Off in this profile. Enable theft photos in Bungee in this profile to arm the camera.'}]})).status,200);
 await report.getByText(/^Off in this profile\./).waitFor();
 // Both server checks name Work: its app version, and that it is the profile in front now.
 assert.equal(await report.getByText('Checked by the server now for Work',{exact:true}).count(),2);
 await report.getByText(/^Work is the active profile\./).waitFor();
 // The row refreshes separately from the report; it offers another run once it knows this one finished.
 await perProfile.getByRole('button',{name:'Run diagnostics in Work'}).waitFor();
 await shot('diagnostics',report);

 // Manual targeting stays on the phone page. A background profile gets its message once it is in front.
 await page.getByLabel('Target for profile commands').selectOption(sandbox.id);
 await page.getByRole('button',{name:/^Leave a message.*Run when Sandbox is active/}).click();
 await page.getByLabel('Recovery message',{exact:true}).fill('Please contact Avery to return this phone.');
 await page.getByRole('button',{name:'Queue message',exact:true}).click();
 await page.getByRole('status').filter({hasText:'Queued for Sandbox'}).waitFor();
 assert.deepEqual((await (await sandbox.request('/v1/commands',{})).json()).commands,[]);
 await syncProfile(sandbox,{foreground_user:true,foreground_since_ms:workStart+120000,app_version_code:40,recovery_consent:true,profile_capabilities:['message','clear_message','stop_all'],camera:camera()});
 const queued=(await (await sandbox.request('/v1/commands',{})).json()).commands;
 assert.equal(queued[0].kind,'message');
 assert.equal(queued[0].payload.require_foreground,true);
 assert.equal((await f.admin(`/api/devices/${main.id}/commands`,'POST',{kind:'ring',profile:sandbox.id})).status,400);
 await shot('sandbox-actions');

 f.sql('UPDATE devices SET last_contact=?,last_seen=? WHERE id=?',[now-5400,now-5400,main.id]);
 await refresh();
 await statusList.getByRole('listitem').filter({hasText:'Main'}).getByText('No recent contact',{exact:true}).waitFor();
 assert.equal(await overview.locator('.phone-hero-heading').getByText('Connected',{exact:true}).count(),1);
 await shot('limited-connection');
 assert.equal((await sandbox.acquire({instance:'8c87740d-4bfc-4c38-96d0-55b53356c7a4',secret:randomBytes(32).toString('base64url')})).status,423);
 await refresh();await overview.getByText('Duplicate instance blocked',{exact:true}).waitFor();
 await shot('duplicate-blocked');
 await page.setViewportSize({width:390,height:844});await shot('mobile');
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.setViewportSize({width:1440,height:1080});

 await page.getByRole('button',{name:'Pairing & history settings',exact:true}).click();
 await page.getByRole('button',{name:'Manage Android profiles',exact:true}).click();
 page.on('dialog',d=>d.accept());
 await setup.locator('article').filter({hasText:'Sandbox'}).getByRole('button',{name:'Revoke profile & erase data',exact:true}).click();
 await setup.getByRole('status').filter({hasText:'Sandbox revoked and its saved data erased'}).waitFor();
 await setup.locator('article').filter({hasText:'Sandbox'}).getByText('Disconnected',{exact:true}).waitFor();
 assert.equal((await main.request('/v1/commands',{})).status,200);
 assert.equal((await work.request('/v1/commands',{})).status,200);
 assert.equal((await sandbox.request('/v1/commands',{})).status,401);
 assert.equal(f.sql('SELECT COUNT(*) FROM commands WHERE device_id=?',[sandbox.id])[0][0],0);
 assert.deepEqual(errors,[]);
});
