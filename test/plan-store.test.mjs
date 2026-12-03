import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPlanStore } from '../src/plan-store.mjs';

test('repairs missing metadata only from the exact pinned OFP and persists it without replacing values',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'akiefb-metadata-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const directory=pathToFileURL(dir+'/');
  const p={generatedUnix:123,release:1,flight:{airline:{callsign:'TEST1'}},planned:{weightUnit:'kg',times:{offBlockUnix:1000},fuel:{ramp:5000},navlog:[{ident:'A',latitude:35,longitude:139,fuelRemaining:4500}]}};
  await writeFile(new URL('plan-100001.json',directory),JSON.stringify({version:4,at:1,plan:p}));
  const candidate=structuredClone(p);candidate.planned.fuel.ramp=9999;candidate.planned.navlog[0].fuelRemaining=9999;
  Object.assign(candidate.planned.navlog[0],{windDirectionDeg:270,windSpeedKt:30,fir:'RJJJ',timeTotalSeconds:120});
  let calls=0;
  const get=createPlanStore({directory,metadataLoader:async()=>{calls++;return candidate;}});
  const repaired=(await get('100001')).plan;
  assert.equal(repaired.planned.fuel.ramp,5000);assert.equal(repaired.planned.navlog[0].fuelRemaining,4500);
  assert.equal(repaired.planned.navlog[0].windSpeedKt,30);assert.equal(repaired.planned.navlog[0].firName,'FUKUOKA');assert.ok(repaired.planned.navlog[0].timeZone);
  await get('100001');assert.equal(calls,1);
  const restored=createPlanStore({directory,metadataLoader:async()=>{throw Error('no network');}});
  assert.equal((await restored('100001')).plan.planned.navlog[0].windSpeedKt,30);
});
test('newer upstream flights cannot fill the locked plan with unrelated weather/FIR metadata',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'akiefb-metadata-lock-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const directory=pathToFileURL(dir+'/'),p={generatedUnix:123,release:1,flight:{airline:{callsign:'OLD'}},planned:{weightUnit:'kg',times:{offBlockUnix:1000},navlog:[{ident:'A',latitude:35,longitude:139}]}};
  await writeFile(new URL('plan-100001.json',directory),JSON.stringify({version:3,at:1,plan:p}));
  const newer=structuredClone(p);newer.generatedUnix=124;newer.flight.airline.callsign='NEW';newer.planned.navlog[0].fir='RJJJ';
  let calls=0;const get=createPlanStore({directory,metadataLoader:async()=>{calls++;return newer;}});
  const retained=(await get('100001')).plan;assert.equal(retained.flight.airline.callsign,'OLD');assert.equal(retained.planned.navlog[0].fir,undefined);
  await get('100001');assert.equal(calls,1);
});

test('a version 3 plan stays pinned after the detailed navlog schema upgrade',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'akiefb-legacy-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const directory=pathToFileURL(dir+'/'),plan={flight:{number:'OLD'},planned:{navlog:[{ident:'FIX'}]}};
  await writeFile(new URL('plan-100001.json',directory),JSON.stringify({version:3,at:1,plan}));
  const get=createPlanStore({directory,loader:async()=>{throw new Error('must not fetch');}});
  assert.equal((await get('100001')).plan.flight.number,'OLD');
});

test('pins a successful plan across time and restarts; refresh failures preserve it', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'akiefb-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const directory = pathToFileURL(dir + '/');
  const plan = { flight: { number: '126' }, planned: {}, actual: null };
  const first = createPlanStore({ directory, loader: async () => plan, now: () => 1000 });
  assert.equal((await first('100001')).stale, false);
  let calls = 0;
  const restored = createPlanStore({ directory, loader: async () => { calls++; throw new TypeError('fetch failed'); }, now: () => 62000 });
  const pinned = await restored('100001');
  assert.equal(pinned.stale,false);assert.equal(calls,0);
  const stale = await restored('100001',true);
  assert.equal(stale.stale, true);
  assert.equal(stale.plan.flight.number, '126');
  assert.match(stale.error, /Could not connect to SimBrief/u);
  assert.equal(calls, 1);
  await assert.rejects(restored('123456'), /SimBrief/);
  await assert.rejects(restored('../100001'), /Invalid/);
});
test('ordinary reloads never fetch a newer flight; only explicit refresh replaces it', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'akiefb-lock-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  let time=1000,calls=0;
  const get=createPlanStore({directory:pathToFileURL(dir+'/'),now:()=>time,loader:async()=>({flight:{number:String(++calls)},planned:{}})});
  assert.equal((await get('100001')).plan.flight.number,'1');
  time+=86400000;assert.equal((await get('100001')).plan.flight.number,'1');assert.equal(calls,1);
  assert.equal((await get('100001',true)).plan.flight.number,'2');
  assert.equal((await get('100001')).plan.flight.number,'2');assert.equal(calls,2);
});
test('coalesces concurrent requests, caches a fresh result, and explicitly refreshes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'akiefb-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let calls = 0;
  const get = createPlanStore({ directory: pathToFileURL(dir + '/'), loader: async () => {
    calls++;
    return { flight: {}, planned: {} };
  }, now: () => 1000 });
  await Promise.all([get('100001'), get('100001'), get('100001')]);
  assert.equal(calls, 1);
  await get('100001');
  assert.equal(calls, 1);
  await get('100001', true);
  assert.equal(calls, 2);
});
