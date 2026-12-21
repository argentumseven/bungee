import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID,generateKeyPairSync,sign} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from './support/server.mjs';
import {phone} from './support/phone.mjs';

const caps=['locate','flash','ring','message','clear_message','stop_all'];
const invite=(f,parent,name='Work')=>f.admin('/api/enrollments','POST',{name,wg_public_key:randomBytes(32).toString('base64'),primary_device_id:parent});

test('only an explicit correction can replace an unused invitation from another record', async t => {
  const f = await fixture(t);
  const main = await phone(f, { profiles: true });
  const other = await phone(f, { profiles: true });
  const issue = (key, cancel, parent = main.id) => f.admin('/api/enrollments', 'POST', {
    name: 'Work', wg_public_key: key, primary_device_id: parent, cancel_invitation_id: cancel,
  });
  const ownerKey = main.bundle.wireguard.client_public_key;
  const ownerConflict = await issue(ownerKey);
  assert.equal(ownerConflict.status, 400);
  assert.match((await ownerConflict.json()).error, /main profile/);
  assert.equal((await issue(ownerKey, main.id)).status, 409);
  assert.equal((await issue(other.bundle.wireguard.client_public_key, other.id)).status, 409);

  const key = randomBytes(32).toString('base64');
  const earlier = await (await issue(key, undefined, null)).json();
  assert.equal((await issue(key)).status, 400);
  assert.equal((await issue(key, other.id)).status, 409);
  assert.equal((await issue(randomBytes(32).toString('base64'), earlier.device_id)).status, 409);
  assert.equal((await issue(key, earlier.device_id, null)).status, 409);
  // A reconnect invitation can still have saved history. Never move it with the key.
  f.sql('INSERT INTO location_history(device_id,observed_at,received_at,latitude,longitude,accuracy) VALUES(?,1,1,1,2,3)', [earlier.device_id]);
  f.sql("CREATE TRIGGER refuse_new BEFORE INSERT ON enrollments BEGIN SELECT RAISE(ABORT,'storage error'); END");
  assert.equal((await issue(key, earlier.device_id)).status, 500);
  f.sql('DROP TRIGGER refuse_new');
  assert.deepEqual(f.sql('SELECT d.wg_key FROM devices d JOIN enrollments e ON e.device_id=d.id WHERE d.id=?', [earlier.device_id]), [[key]]);
  const corrected = await issue(key, earlier.device_id);
  assert.equal(corrected.status, 200);
  const bundle = await corrected.json();
  assert.notEqual(bundle.device_id, earlier.device_id);
  assert.equal(bundle.profile.primary_device_id, main.id);
  assert.notEqual(bundle.token, earlier.token);
  assert.notEqual(bundle.wireguard.preshared_key, earlier.wireguard.preshared_key);
  assert.deepEqual(f.sql('SELECT revoked,binding_released,primary_device_id FROM devices WHERE id=?', [earlier.device_id]), [[1, 1, null]]);
  assert.deepEqual(f.sql('SELECT device_id FROM location_history'), [[earlier.device_id]]);
  assert.deepEqual(f.sql('SELECT device_id FROM enrollments'), [[bundle.device_id]]);
  assert.equal((await issue(key, earlier.device_id)).status, 409, 'stale confirmation');
  assert.equal((await issue(key, bundle.device_id)).status, 409, 'same phone uses normal reissue');
  const paired = await phone(f, { bundle, primaryDeviceId: main.id });
  f.sql('UPDATE devices SET last_contact=0,last_seen=0 WHERE id=?', [paired.id]);
  assert.equal((await issue(key, paired.id, other.id)).status, 409, 'even if redeemed after the dialog opened and now offline');
  for (const device of [paired, main, other]) {
    assert.equal((await device.request('/v1/commands', {})).status, 200);
  }
  assert.equal((await f.admin(`/api/devices/${paired.id}`, 'DELETE')).status, 200);
  assert.equal((await issue(key, paired.id, other.id)).status, 409, 'revocation still requires explicit purge');

  const expired = await (await invite(f, other.id)).json();
  f.sql('DELETE FROM enrollments WHERE device_id=?', [expired.device_id]);
  const replacement = await issue(expired.wireguard.client_public_key, expired.device_id);
  assert.equal(replacement.status, 200);
  assert.equal((await replacement.json()).profile.primary_device_id, main.id);
});

test('one phone groups independent profile credentials and enforces the action-only role',async t=>{
 const f=await fixture(t),main=await phone(f,{profiles:true,name:'My phone',capabilities:caps});
 const profile=await phone(f,{name:'Sandbox',primaryDeviceId:main.id,capabilities:caps});
 assert.equal(profile.bundle.profile.primary_device_id,main.id);assert.equal(profile.bundle.profile.primary_name,'My phone');
 const at=Math.floor(Date.now()/1000);
 await writeFile(join(f.dir,'wireguard/endpoints.json'),JSON.stringify({sampled_at:at,peers:[main,profile].map(p=>({public_key:p.bundle.wireguard.client_public_key,ip:'203.0.113.20',observed_at:at}))}));
 const list=await (await f.admin('/api/devices')).json();
 assert.equal(list.devices.length,1);assert.equal(list.devices[0].id,main.id);
 assert.equal(list.devices[0].profiles.length,1);assert.equal(list.devices[0].profiles[0].id,profile.id);
 assert.notEqual(list.devices[0].address,list.devices[0].profiles[0].address);
 assert.deepEqual(list.devices[0].profiles[0].capabilities,['locate','message','clear_message','stop_all']);
 // A companion's GPS joins the phone's history; its battery and capabilities never become phone telemetry.
 assert.equal(profile.epoch,main.epoch,'a companion queues GPS under its phone erase generation');
 assert.equal((await profile.request('/v1/telemetry',{battery:50,charging:false,capabilities:caps,device_owner:false,gps_epoch:profile.epoch,location:{latitude:12,longitude:34,accuracy:4,observed_at:Math.floor(Date.now()/1000)}})).status,200);
 assert.deepEqual(f.sql('SELECT count(*) FROM location_history WHERE device_id=?',[main.id]),[[1]]);
 assert.deepEqual(f.sql('SELECT telemetry,last_location FROM devices WHERE id=?',[profile.id]),[[null,null]]);
 assert.equal((await profile.request('/v1/sync',{report:{connection_health:{}}})).status,400);
 const camera={armed:true,pending:0,dropped:0,status:'Ready in Sandbox',failed_in_row:2,queued:[],reported_at:Math.floor(Date.now()/1000)};
 const status=await profile.request('/v1/sync',{report:{foreground_user:true,camera}});assert.equal(status.status,200);assert.equal((await status.json()).profile_companion,true);
 assert.deepEqual(f.sql('SELECT count(*) FROM location_history WHERE device_id=?',[profile.id]),[[0]]);
 assert.deepEqual(f.sql('SELECT count(*) FROM state_history WHERE device_id=?',[profile.id]),[[0]]);
 assert.deepEqual(f.sql('SELECT count(*) FROM network_history WHERE device_id=?',[profile.id]),[[0]]);
 assert.deepEqual(f.sql('SELECT count(*) FROM network_history WHERE device_id=?',[main.id]),[[1]],'only the primary contributes observed network history');
 assert.equal(f.sql('SELECT management_report FROM devices WHERE id=?',[main.id])[0][0],null);
 // Even a forged capability report or old queued command cannot grant a shared action.
 f.sql('UPDATE devices SET capabilities=? WHERE id=?',[JSON.stringify(caps),profile.id]);
 assert.equal((await f.admin(`/api/devices/${profile.id}/commands`,'POST',{kind:'flash'})).status,403);
 assert.equal((await f.admin(`/api/devices/${profile.id}/policy`,'POST',{expected_revision:0,policy:{lost_mode:true,recovery_message:'x'}})).status,403);
 assert.equal((await f.admin(`/api/devices/${main.id}/commands`,'POST',{kind:'flash'})).status,200);
 assert.equal((await f.admin(`/api/devices/${profile.id}/commands`,'POST',{kind:'message',message:'Only in Sandbox'})).status,200);
 const polled=await (await profile.request('/v1/commands',{})).json();assert.deepEqual(polled.commands.map(c=>c.kind),['message']);
 assert.equal(polled.commands[0].payload.message,'Only in Sandbox');
 assert.deepEqual((await (await main.request('/v1/commands',{})).json()).commands.map(c=>c.kind),['flash']);
 const forged=profile.prepare('/v1/commands',{});forged.headers['X-Bungee-Device']=main.id;
 assert.equal((await fetch(f.deviceOrigin+'/v1/commands',{method:'POST',headers:forged.headers,body:forged.text})).status,401);
 assert.equal((await invite(f,profile.id)).status,400,'companions cannot own another profile');
 assert.equal((await f.admin(`/api/devices/${main.id}/commands`,'POST',{kind:'stop_all'})).status,200);
 assert.deepEqual((await (await profile.request('/v1/commands',{})).json()).commands.map(c=>c.kind),['stop_all'],'phone stop clears pending actions in linked profiles');
});

test('profile photos join the same phone album with source labels and independent erasure fences',async t=>{
 const f=await fixture(t),main=await phone(f,{profiles:true}),profile=await phone(f,{name:'Sandbox',primaryDeviceId:main.id});
 const jpeg=await readFile('tests/fixtures/recovery-test.jpg');
 const photo={id:randomUUID(),captured_at:Math.floor(Date.now()/1000),failed_attempts:3,reason:'failed_unlock',jpeg:jpeg.toString('base64')};
 const body={photo_epoch:profile.photoEpoch,photo};
 assert.equal((await profile.request('/v1/photos',body)).status,200);
 const album=await (await f.admin(`/api/devices/${main.id}/photos`)).json();
 assert.equal(album.photos.length,1);assert.equal(album.photos[0].profile_name,'Sandbox');assert.equal(album.photos[0].source_device_id,profile.id);
 assert.equal((await f.admin(`/api/devices/${profile.id}/photos/${photo.id}`)).status,200);
 const all=await (await f.admin('/api/photos')).json();assert.equal(all.photos[0].device_id,main.id);assert.equal(all.photos[0].source_device_id,profile.id);
 assert.equal((await f.admin(`/api/devices/${main.id}/photos`,'DELETE')).status,200);
 const stale=await profile.request('/v1/photos',body);assert.equal(stale.status,200);
 assert.equal((await stale.json()).accepted_photo,null,'an older companion queue cannot resurrect an erased album');
 assert.deepEqual((await (await f.admin(`/api/devices/${main.id}/photos`)).json()).photos,[]);
 assert.notEqual((await (await main.request('/v1/commands',{})).json()).photo_epoch,main.photoEpoch);
 assert.equal((await f.admin(`/api/devices/${profile.id}/disconnect`,'POST',{})).status,200);
 assert.equal((await profile.request('/v1/commands',{})).status,401);
 assert.equal((await main.request('/v1/commands',{})).status,200,'disconnecting one profile preserves primary access');
});

test('primary disconnection and archive deletion include all linked profile credentials and saved photos',async t=>{
 const f=await fixture(t),main=await phone(f,{profiles:true}),profile=await phone(f,{primaryDeviceId:main.id});
 assert.equal((await f.admin(`/api/devices/${main.id}/disconnect`,'POST',{})).status,200);
 assert.equal((await main.request('/v1/commands',{})).status,401);
 assert.equal((await profile.request('/v1/commands',{})).status,401);
 assert.deepEqual(f.sql('SELECT count(*) FROM devices WHERE (id=? OR primary_device_id=?) AND (revoked=0 OR binding_released=0)',[main.id,main.id]),[[0]]);
 assert.equal((await f.admin(`/api/devices/${main.id}/archive`,'DELETE')).status,200);
 assert.deepEqual(f.sql('SELECT count(*) FROM devices'),[[0]]);
});

test('phone revocation disables profile access while an unrelated phone stays connected',async t=>{
 const f=await fixture(t),main=await phone(f,{profiles:true}),profile=await phone(f,{primaryDeviceId:main.id}),other=await phone(f);
 assert.equal((await f.admin(`/api/devices/${main.id}`,'DELETE')).status,200);
 assert.equal((await profile.request('/v1/commands',{})).status,401);
 assert.equal((await other.request('/v1/commands',{})).status,200);
 assert.equal((await invite(f,main.id)).status,400,'a revoked primary cannot accept another profile');
 assert.deepEqual(f.sql('SELECT revoked FROM devices WHERE id=?',[profile.id]),[[1]]);
});

test('profile-local message approval refreshes capabilities without sending device telemetry',async t=>{
 const f=await fixture(t),main=await phone(f,{profiles:true}),profile=await phone(f,{primaryDeviceId:main.id,capabilities:[]});
 assert.equal((await f.admin(`/api/devices/${profile.id}/commands`,'POST',{kind:'message',message:'Hello'})).status,400);
 const update=report=>profile.request('/v1/sync',{report});
 assert.equal((await update({recovery_consent:true,profile_capabilities:['message','clear_message','stop_all']})).status,200);
 assert.equal((await f.admin(`/api/devices/${profile.id}/commands`,'POST',{kind:'message',message:'Hello'})).status,200);
 assert.equal((await update({recovery_consent:true,profile_capabilities:['flash']})).status,400);
 assert.equal((await update({recovery_consent:false,profile_capabilities:[]})).status,200);
 assert.equal((await f.admin(`/api/devices/${profile.id}/commands`,'POST',{kind:'message',message:'Hello'})).status,400);
 assert.deepEqual(f.sql('SELECT count(*) FROM state_history'),[[0]]);
});

test('an older app cannot redeem a profile invitation as a normal telemetry phone',async t=>{
 const f=await fixture(t),main=await phone(f,{profiles:true}),wg=randomBytes(32).toString('base64');
 const invitation=await (await f.admin('/api/enrollments','POST',{name:'Sandbox',wg_public_key:wg,primary_device_id:main.id})).json();
 const keys=generateKeyPairSync('ec',{namedCurve:'P-256'}),publicKey=keys.publicKey.export({type:'spki',format:'der'}).toString('base64');
 const proof=sign('sha256',Buffer.from(`BUNGEE-ENROLL-V1\n${invitation.token}\n${wg}\n${publicKey}`),keys.privateKey).toString('base64');
 const body={token:invitation.token,public_key:publicKey,wg_public_key:wg,proof,capabilities:['locate']};
 assert.equal((await f.device('/v1/enroll',body)).status,400);
 assert.equal((await f.device('/v1/enroll',{...body,profile_companion:true,runtime_protocol:1,profile_fingerprint:randomBytes(32).toString("hex")})).status,200,'the rejected legacy request does not consume the invitation');
 assert.equal(f.sql('SELECT telemetry FROM devices WHERE id=?',[invitation.device_id])[0][0],null);
});

test('eight companion slots are enforced through reconnect while an enabled profile can rotate its key',async t=>{
 const f=await fixture(t),main=await phone(f,{profiles:true}),retired=await phone(f,{name:'Retired',primaryDeviceId:main.id});
 assert.equal((await f.admin(`/api/devices/${retired.id}/disconnect`,'POST',{})).status,200);
 const active=[];
 for(let n=0;n<8;n++)active.push(await phone(f,{name:`Profile ${n+1}`,primaryDeviceId:main.id}));
 assert.equal((await invite(f,main.id,'Ninth profile')).status,400);
 assert.equal((await f.admin(`/api/devices/${retired.id}/reconnect`,'POST',{wg_public_key:randomBytes(32).toString('base64')})).status,400,'reconnect cannot reactivate a ninth companion');
 assert.equal((await f.admin('/api/enrollments','POST',{name:'Duplicate',wg_public_key:active[1].bundle.wireguard.client_public_key,primary_device_id:main.id})).status,400,'one bound profile key cannot create a second binding');
 const replacement=await f.admin(`/api/devices/${active[0].id}/reconnect`,'POST',{wg_public_key:randomBytes(32).toString('base64')});
 assert.equal(replacement.status,200,'rotating an enabled profile keeps its reserved slot');
 const bundle=await replacement.json();assert.equal(bundle.device_id,active[0].id);assert.equal(bundle.profile.primary_device_id,main.id);
 assert.equal((await active[0].request('/v1/commands',{})).status,401,'the earlier profile identity is retired before its replacement pairs');
 assert.deepEqual(f.sql('SELECT count(*) FROM devices WHERE primary_device_id=? AND revoked=0',[main.id]),[[8]]);
});

test('simultaneously connected companions keep reports and messages separate from a delayed main profile',async t=>{
 const f=await fixture(t),main=await phone(f,{profiles:true}),first=await phone(f,{name:'Sandbox',primaryDeviceId:main.id,capabilities:['message']}),second=await phone(f,{name:'Work',primaryDeviceId:main.id,capabilities:['message']});
 const stale=Math.floor(Date.now()/1000)-600;f.sql('UPDATE devices SET last_contact=? WHERE id=?',[stale,main.id]);
 const report=label=>({report:{foreground_user:true,camera:{armed:true,pending:0,dropped:0,status:label,failed_in_row:0,queued:[],reported_at:Math.floor(Date.now()/1000)}}});
 const responses=await Promise.all([first.request('/v1/sync',report('Sandbox ready')),second.request('/v1/sync',report('Work ready'))]);
 for(const response of responses)assert.equal(response.status,200);
 const devices=await (await f.admin('/api/devices')).json(),device=devices.devices[0];
 assert.equal(devices.devices.length,1);assert.equal(device.last_contact,stale,'a companion does not make the main profile appear fresh');
 assert.equal(device.management,null);
 for(const [p,label]of [[first,'Sandbox ready'],[second,'Work ready']])assert.equal(device.profiles.find(r=>r.id===p.id).management.camera.status,label);
 const queued=await Promise.all([f.admin(`/api/devices/${first.id}/commands`,'POST',{kind:'message',message:'Sandbox only'}),f.admin(`/api/devices/${second.id}/commands`,'POST',{kind:'message',message:'Work only'})]);
 for(const response of queued)assert.equal(response.status,200);
 const polled=await Promise.all([first.request('/v1/commands',{}).then(r=>r.json()),second.request('/v1/commands',{}).then(r=>r.json())]);
 assert.deepEqual(polled.map(r=>r.commands.map(c=>c.payload.message)),[['Sandbox only'],['Work only']]);
 assert.notEqual(polled[0].commands[0].id,polled[1].commands[0].id);
});

const fix=(at,extra={})=>({latitude:52.5+at%7/1000,longitude:13.4,accuracy:6,observed_at:at,...extra});
const telemetry=(p,body)=>p.request('/v1/telemetry',{battery:77,charging:false,capabilities:['locate'],device_owner:false,gps_epoch:p.epoch,...body});

test('an active companion continues the phone GPS trail under the phone erase generation',async t=>{
 // Android gives GPS only to the foreground user; while Sandbox is active the main installation gets no fixes.
 const f=await fixture(t),main=await phone(f,{profiles:true,capabilities:['locate','ring','stop_all']}),sandbox=await phone(f,{name:'Sandbox',primaryDeviceId:main.id,capabilities:['message']});
 const now=Math.floor(Date.now()/1000);
 assert.equal((await telemetry(main,{battery:64,capabilities:['locate','ring','stop_all'],locations:[fix(now-600)]})).status,200);
 const polled=await (await sandbox.request('/v1/commands',{})).json();
 assert.equal(polled.gps_epoch,main.epoch);assert.equal(polled.profile_gps_supported,true);
 assert.equal((await (await sandbox.request('/v1/sync',{report:{foreground_user:true}})).json()).gps_epoch,main.epoch);
 const sent=await telemetry(sandbox,{battery:12,charging:true,capabilities:['locate','ring','flash','lock'],locations:[fix(now-120),fix(now-60)]});
 assert.equal(sent.status,200);
 const body=await sent.json();assert.equal(body.gps_accepted,true);assert.deepEqual(body.accepted_observations,[now-120,now-60]);assert.equal(body.gps_epoch,main.epoch);
 assert.deepEqual(f.sql('SELECT observed_at FROM location_history WHERE device_id=? ORDER BY observed_at',[main.id]),[[now-600],[now-120],[now-60]]);
 assert.deepEqual(f.sql('SELECT count(*) FROM location_history WHERE device_id=?',[sandbox.id]),[[0]]);
 const device=(await (await f.admin('/api/devices')).json()).devices[0];
 assert.equal(device.last_location.observed_at,now-60,'the newest fix from any profile is the phone position');
 assert.equal(device.telemetry.location.observed_at,now-60);
 assert.equal(device.telemetry.battery,64,'battery stays the main installation report');
 assert.deepEqual(device.capabilities,['locate','ring','stop_all'],'a companion cannot add shared hardware actions');
 assert.deepEqual(f.sql('SELECT count(*) FROM state_history WHERE device_id IN (?,?)',[main.id,sandbox.id]),[[1]]);
 // A delayed older fix extends history without moving the position backwards.
 assert.equal((await telemetry(sandbox,{locations:[fix(now-300)]})).status,200);
 assert.equal(f.sql('SELECT json_extract(last_location,\'$.observed_at\') FROM devices WHERE id=?',[main.id])[0][0],now-60);
 // When the main profile is active again its newer fixes continue the same trail.
 assert.equal((await telemetry(main,{locations:[fix(now-10)]})).status,200);
 assert.equal(f.sql('SELECT json_extract(last_location,\'$.observed_at\') FROM devices WHERE id=?',[main.id])[0][0],now-10);
 // A companion photo goes through its own upload, never through phone telemetry.
 assert.equal((await telemetry(sandbox,{recovery_photo:{id:randomUUID(),captured_at:now,failed_attempts:3,reason:'failed_unlock',jpeg:'AA=='}})).status,400);
 // Erasing the phone's GPS discards fixes still queued in the companion.
 assert.equal((await f.admin(`/api/devices/${main.id}/location`,'DELETE')).status,200);
 const fresh=(await (await sandbox.request('/v1/commands',{})).json()).gps_epoch;
 assert.notEqual(fresh,main.epoch);
 const stale=await (await telemetry(sandbox,{locations:[fix(now-30)]})).json();
 assert.equal(stale.gps_accepted,false);assert.equal(stale.gps_epoch,fresh);
 assert.deepEqual(f.sql('SELECT count(*) FROM location_history WHERE device_id IN (?,?)',[main.id,sandbox.id]),[[0]]);
 assert.equal((await telemetry({...sandbox,epoch:fresh},{locations:[fix(now-20)]})).status,200);
 assert.deepEqual(f.sql('SELECT observed_at FROM location_history WHERE device_id=?',[main.id]),[[now-20]]);
});

test('a phone location request goes to the active companion that collects GPS, and otherwise to the main installation',async t=>{
 const f=await fixture(t),main=await phone(f,{profiles:true,capabilities:['locate','best_guess','ring','stop_all']});
 const sandbox=await phone(f,{name:'Sandbox',primaryDeviceId:main.id,capabilities:[]}),work=await phone(f,{name:'Work',primaryDeviceId:main.id,capabilities:[]});
 const sync=(p,report)=>p.request('/v1/sync',{report:{recovery_consent:true,app_version_code:42,...report}});
 const locate=async(kind='locate')=>{const r=await f.admin(`/api/devices/${main.id}/commands`,'POST',{kind});assert.equal(r.status,200);return r.json();};
 const T=Date.now()-60_000;
 assert.equal((await sync(main,{foreground_user:true,foreground_since_ms:T})).status,200);
 assert.equal((await locate()).device_id,main.id,'the main profile is active');
 assert.equal((await sync(sandbox,{foreground_user:true,foreground_since_ms:T+1000,profile_capabilities:['message','clear_message','stop_all','locate','best_guess']})).status,200);
 assert.equal((await sync(main,{foreground_user:false})).status,200);
 const routed=await locate();
 assert.equal(routed.device_id,sandbox.id,'Android gives GPS only to the active Sandbox user');
 assert.equal((await locate('best_guess')).device_id,sandbox.id);
 const offered=(await (await sandbox.request('/v1/commands',{})).json()).commands;
 assert.deepEqual(offered.map(c=>c.kind),['locate','best_guess']);
 assert.equal(offered[0].payload.require_foreground,true,'the phone rechecks foreground before collecting');
 assert.equal((await (await sandbox.request('/v1/command-check',{id:offered[0].id})).json()).allowed,true);
 const now=Math.floor(Date.now()/1000);
 const answer=await telemetry(sandbox,{locate_command:offered[0].id,location:fix(now,{source:'homing',samples:8})});
 assert.equal(answer.status,200);assert.deepEqual((await answer.json()).accepted_observations,[now]);
 assert.deepEqual(f.sql('SELECT source FROM location_history WHERE device_id=?',[main.id]),[['homing']]);
 assert.equal((await telemetry(work,{locate_command:offered[1].id,location:fix(now+1)})).status,409,'another profile cannot answer the request');
 // Work becomes active without GPS support: the request stays with the main installation.
 assert.equal((await sync(work,{foreground_user:true,foreground_since_ms:T+2000,profile_capabilities:['message']})).status,200);
 assert.equal((await locate()).device_id,main.id);
 // Unknown focus never guesses a companion.
 f.sql('UPDATE devices SET management_report_at=management_report_at-200');
 assert.equal((await locate()).device_id,main.id);
 // Shared hardware never follows focus, and a companion cannot advertise it.
 assert.equal((await sync(sandbox,{foreground_user:true,foreground_since_ms:T+3000,profile_capabilities:['locate','ring']})).status,400);
});

test('a shared hardware command queued for a companion is still rejected at delivery',async t=>{
 const f=await fixture(t),main=await phone(f,{profiles:true}),sandbox=await phone(f,{primaryDeviceId:main.id,capabilities:[]});
 const command=randomUUID(),now=Math.floor(Date.now()/1000);
 f.sql("INSERT INTO commands(id,device_id,kind,payload,created,expires) VALUES(?,?,'ring','{}',?,?)",[command,sandbox.id,now,now+300]);
 assert.deepEqual((await (await sandbox.request('/v1/commands',{})).json()).commands,[]);
 assert.deepEqual(f.sql('SELECT status FROM commands WHERE id=?',[command]),[['rejected']]);
});
