import test from 'node:test';
import assert from 'node:assert/strict';
import { NavlogRecorder } from '../src/navlog.mjs';
import { XPlaneService } from '../src/xplane.mjs';
import { navlogRows,navlogEstimates,actualNavlogValues,nextWaypointIndex,effectiveRecord,coordinate,kgToPlan,planToKg } from '../public/navlog-model.js';
const plan=()=>({flight:{airline:{callsign:'TEST1'},originLatitude:0,originLongitude:0,destinationLatitude:0,destinationLongitude:.1},planned:{weightUnit:'kg',times:{offBlockUnix:900,takeoffUnix:1000,enrouteSeconds:400},fuel:{landing:6000},navlog:[{ident:'FIX',latitude:0,longitude:.01,timeTotalSeconds:100,fuelRemaining:9000},{ident:'FIX',latitude:0,longitude:.05,timeTotalSeconds:300,fuelRemaining:7000}]}});
const sample=(t,lon,extra={})=>({simTimeSec:t,receivedAtMs:1000000+t*1000,onGround:false,paused:false,replay:false,latitude:0,longitude:lon,fuelKg:9000-t*10,groundSpeedMps:250,...extra});
const update=(rec,s)=>rec.update(s,{simulatorUnix:1000+s.simTimeSec,realUnix:s.receivedAtMs/1000});

test('records observed waypoint passage, interpolates fuel/time and distinguishes duplicate identifiers',()=>{
  const recorder=new NavlogRecorder(plan());
  update(recorder,sample(0,0));update(recorder,sample(10,.02));
  assert.equal(Object.keys(recorder.records).length,1);
  assert.ok(Math.abs(recorder.records[0].sensed.simulatorUnix-1005)<.001);
  assert.ok(Math.abs(recorder.records[0].sensed.fuelKg-8950)<.001);
  update(recorder,sample(20,.06));
  assert.ok(recorder.records[1].sensed);
  const original=recorder.records[0].sensed;
  update(recorder,sample(30,0));update(recorder,sample(40,.02));
  assert.equal(recorder.records[0].sensed,original);
});
test('pause, replay, gaps, ground taxi and teleports do not backfill waypoint actuals',()=>{
  for(const extra of [{paused:true},{replay:true},{onGround:true}]) {
    const recorder=new NavlogRecorder(plan());update(recorder,sample(0,0));update(recorder,sample(10,.02,extra));
    assert.deepEqual(recorder.records,{});
  }
  const r=new NavlogRecorder(plan());update(r,sample(0,0));r.gap();update(r,sample(10,.1));update(r,sample(20,.11));assert.deepEqual(r.records,{});
  const jump=new NavlogRecorder(plan());update(jump,sample(0,-1));update(jump,sample(1,1));assert.deepEqual(jump.records,{});
});
test('manual override retains sensed values and survives restore; reset restores sensed record',()=>{
  const r=new NavlogRecorder(plan());update(r,sample(0,0));update(r,sample(10,.02));
  const sensed=r.records[0].sensed;
  r.edit({index:0,timeSource:'real',timeUnix:12345,fuelKg:8000});
  assert.equal(effectiveRecord(r.records[0]).simulatorUnix,sensed.simulatorUnix);
  assert.equal(effectiveRecord(r.records[0]).realUnix,12345);
  const restored=new NavlogRecorder(plan(),JSON.parse(JSON.stringify(r.export())));
  assert.equal(effectiveRecord(restored.records[0]).fuelKg,8000);
  restored.edit({index:0,reset:true});assert.deepEqual(restored.records[0].sensed,sensed);assert.equal(restored.records[0].manual,undefined);
  const changed=plan();changed.planned.navlog[0].longitude=10;
  assert.deepEqual(new NavlogRecorder(changed,r.export()).records,{});
  assert.throws(()=>r.edit({index:5,timeSource:'real',timeUnix:1,fuelKg:1}));
  assert.throws(()=>r.edit({index:0,timeSource:'real',timeUnix:1,fuelKg:-1}));
});
test('fuel trend excludes pauses, requires a time window and ignores repeated sim timestamps',()=>{
  const r=new NavlogRecorder(plan());
  for(let t=0;t<=20;t+=5){update(r,sample(t,.2));update(r,sample(t,.2));}
  assert.equal(r.trendKgPerHour,36000);
  update(r,sample(25,.2,{fuelKg:10000}));assert.equal(r.trendKgPerHour,null);
  update(r,sample(30,.2,{paused:true}));assert.equal(r.trendKgPerHour,null);
});
test('forward estimates compare the same waypoint and respect selected clocks and pounds',()=>{
  const p=plan(),rows=navlogRows(p),records={0:{sensed:{simulatorUnix:1200,realUnix:2200,fuelKg:8000}}};
  const result=navlogEstimates(p,rows,records);
  assert.equal(result.rows[0].plannedUnix,1100);assert.equal(result.rows[1].correctedUnix,1400);
  assert.equal(result.rows[1].predictedFuel,6000);assert.equal(result.efob,5000);assert.equal(result.landingUnix,1500);
  assert.equal(navlogEstimates(p,rows,records,null,'real').rows[1].correctedUnix,2400);
  const noActual=navlogEstimates(p,rows);assert.equal(noActual.efob,null);assert.equal(noActual.rows[0].correctedUnix,null);
  assert.ok(Math.abs(planToKg(kgToPlan(10000,'lb'),'lb')-10000)<1e-6);
  assert.equal(kgToPlan(1,null),null);
});
test('coordinate minutes carry into degrees; legacy plans derive distances without inventing winds',()=>{
  assert.equal(coordinate(12.999999,true),'N13 00.0');assert.equal(coordinate(-179.5,false),'W179 30.0');
  const rows=navlogRows(plan());assert.ok(rows[0].distanceNm>0);assert.equal(rows[0].timeLegSeconds,100);
  assert.equal(rows[0].windSpeedKt,undefined);
});

test('bridge records without a browser and rejects edits for a changed route',()=>{
  const p=plan(),xp=new XPlaneService();let persisted=null;
  xp.on('navlog',records=>{persisted=structuredClone(records);});
  xp.setPlan(p);
  xp.accept({...sample(0,0),zuluTimeSec:1000,totalMassKg:15000});
  xp.accept({...sample(10,.02),zuluTimeSec:1010,totalMassKg:14900});
  assert.ok(xp.state().navlog.records[0].sensed);
  assert.ok(persisted[xp.navlog.key]);
  assert.throws(()=>xp.editNavlog({flightKey:xp.navlog.key,routeSignature:'old',index:0,reset:true}),/route/);
  const restored=new XPlaneService({navlogRecords:persisted});restored.setPlan(p);
  assert.deepEqual(restored.state().navlog.records,xp.state().navlog.records);
  const changed=plan();changed.planned.navlog[0].longitude=.5;
  restored.setPlan(changed);assert.deepEqual(restored.state().navlog.records,{});
});

const shortcutPlan=()=>{
  const p=plan();p.planned.navlog=[
    {ident:'A',latitude:0,longitude:.01,timeTotalSeconds:100,fuelRemaining:9000},
    {ident:'B',latitude:.06,longitude:.02,timeTotalSeconds:200,fuelRemaining:8500},
    {ident:'C',latitude:0,longitude:.03,timeTotalSeconds:300,fuelRemaining:8000},
    {ident:'D',latitude:0,longitude:.05,timeTotalSeconds:400,fuelRemaining:7500},
  ];return p;
};
test('direct-to skips intermediate fixes without actuals, persists and reanchors at the target',()=>{
  const p=shortcutPlan(),r=new NavlogRecorder(p);
  update(r,sample(0,0));update(r,sample(10,.02));
  r.directTo(2,sample(10,.02));
  assert.ok(r.route.skipped[1]);assert.equal(r.result().targetIndex,2);assert.equal(r.records[1],undefined);
  const pending=navlogEstimates(p,navlogRows(p),r.records,null,'simulator',r.route);
  assert.equal(pending.rows[1].skipped,true);assert.equal(pending.rows[1].correctedUnix,null);
  assert.equal(pending.rows[2].correctedUnix,null);assert.equal(pending.efob,null);
  const restored=new NavlogRecorder(p,JSON.parse(JSON.stringify(r.export())));
  assert.equal(restored.result().route.direct.targetIndex,2);
  update(r,sample(20,.04));
  assert.ok(r.records[2].sensed);assert.equal(r.route.direct,null);assert.equal(r.records[1],undefined);
  const completed=navlogEstimates(p,navlogRows(p),r.records,null,'simulator',r.route);
  assert.equal(completed.rows[3].correctedUnix,r.records[2].sensed.simulatorUnix+100);
  assert.equal(completed.rows[3].predictedFuel,r.records[2].sensed.fuelKg-500);
});
test('cancel direct-to restores only pending skips and rejects past targets without mutation',()=>{
  const r=new NavlogRecorder(shortcutPlan());update(r,sample(0,0));update(r,sample(10,.02));
  r.directTo(3,sample(10,.02));const before=JSON.stringify(r.export());
  assert.throws(()=>r.directTo(0,sample(10,.02)));assert.equal(JSON.stringify(r.export()),before);
  r.cancelDirect();assert.deepEqual(r.route.skipped,{});assert.equal(r.route.holdUntilIndex,undefined);
  assert.throws(()=>r.directTo(3,sample(10,.02,{onGround:true})));
});
test('continuous observed bypass marks SKIP, while an interruption leaves missing points unknown',()=>{
  const r=new NavlogRecorder(shortcutPlan());update(r,sample(0,0));update(r,sample(10,.02));update(r,sample(20,.04));
  assert.equal(r.route.skipped[1]?.reason,'bypassed');assert.equal(r.records[1],undefined);
  const g=new NavlogRecorder(shortcutPlan());update(g,sample(0,0));update(g,sample(10,.02));g.gap();update(g,sample(15,.02));update(g,sample(20,.04));
  assert.equal(g.route.skipped[1],undefined);
});

test('standard 90-degree fly-by turn cutting inside corner sequences waypoint instead of marking bypassed/DCT',()=>{
  // HH342 (22.0, 113.80) -> RAMEN (22.0, 114.00) -> HH381 (22.20, 114.00): ~11 NM east then 12 NM north (90 deg left turn).
  const turnPlan={
    flight:{airline:{callsign:'CPA888'},originLatitude:22.0,originLongitude:113.70,destinationLatitude:22.35,destinationLongitude:114.00},
    planned:{weightUnit:'kg',times:{offBlockUnix:900,takeoffUnix:1000,enrouteSeconds:1200},fuel:{landing:6000},navlog:[
      {ident:'HH342',latitude:22.0,longitude:113.80,timeTotalSeconds:100,fuelRemaining:9000},
      {ident:'RAMEN',latitude:22.0,longitude:114.00,timeTotalSeconds:260,fuelRemaining:8500},
      {ident:'HH381',latitude:22.20,longitude:114.00,timeTotalSeconds:420,fuelRemaining:8000},
    ]},
  };
  const r=new NavlogRecorder(turnPlan);
  const gsMps=280*1852/3600; // 280 kt groundspeed (~0.39 NM per 5s)
  let t=0;
  const step=(lat,lon)=>{
    t+=5;
    update(r,{simTimeSec:t,receivedAtMs:1000000+t*1000,onGround:false,paused:false,replay:false,latitude:lat,longitude:lon,fuelKg:9000-t*2,groundSpeedMps:gsMps});
  };
  // Pass HH342 heading east.
  step(22.0,113.792);
  step(22.0,113.806);
  assert.ok(r.records[0]?.sensed,'HH342 sequenced');
  // Fly east along leg, initiate standard fly-by turn ~3 NM before RAMEN, cutting ~1.8 NM inside the 90 deg corner.
  for(const [lat,lon] of [
    [22.0,113.820],[22.0,113.834],[22.0,113.848],[22.0,113.862],[22.0,113.876],
    [22.0,113.890],[22.0,113.904],[22.0,113.918],[22.0,113.932],[22.0,113.946],
    [22.004,113.958],[22.012,113.968],[22.022,113.978],[22.034,113.986],[22.047,113.993],[22.060,113.998],
  ]) step(lat,lon);
  assert.ok(r.records[1]?.sensed,'RAMEN sequenced via fly-by bisector capture');
  assert.equal(r.route.skipped[1],undefined,'RAMEN must not be marked bypassed');
  // Continue north through HH381.
  for(let lat=22.072;lat<=22.212;lat+=0.012) step(lat,114.00);
  assert.ok(r.records[2]?.sensed,'HH381 sequenced');
  assert.equal(r.route.skipped[1],undefined,'RAMEN stays sequenced after HH381');
});

test('actual fuel, GS, TAS and weight use XP samples/records, never OFP speeds or predicted fuel',()=>{
  const row={index:1,groundSpeedKt:999,trueAirspeedKt:999,predictedFuel:999999};
  const latest={fuelKg:12000,totalMassKg:50000,groundSpeedMps:200,trueAirspeedKt:430};
  const current=actualNavlogValues(row,latest,true,1,'kg');
  assert.equal(current.fuel,12000);assert.equal(current.tasKt,430);assert.ok(Math.abs(current.gsKt-388.7689)<.001);assert.equal(current.basis,'LIVE');
  assert.equal(actualNavlogValues(row,latest,true,2,'kg').fuel,null);
  assert.equal(actualNavlogValues(row,latest,false,1,'kg').tasKt,null);
  const passed=actualNavlogValues({...row,actual:{source:'sensed',fuelKg:10000,massKg:48000,groundSpeedMps:150,trueAirspeedKt:420}},latest,true,1,'kg');
  assert.equal(passed.fuel,10000);assert.equal(passed.tasKt,420);assert.equal(passed.weight,48000);assert.equal(passed.basis,'ACT');
});
test('automatic waypoint snapshots capture interpolated simulator GS and TAS',()=>{
  const r=new NavlogRecorder(plan());
  update(r,sample(0,0,{trueAirspeedKt:400,totalMassKg:50000}));
  update(r,sample(10,.02,{trueAirspeedKt:420,totalMassKg:49900}));
  assert.ok(Math.abs(r.records[0].sensed.trueAirspeedKt-410)<.001);
  assert.equal(r.records[0].sensed.groundSpeedMps,250);
  assert.ok(Math.abs(r.records[0].sensed.massKg-49950)<.001);
});

test('next waypoint follows XP position without advancing early inside the capture radius',()=>{
  const r=new NavlogRecorder(plan());
  update(r,sample(0,0));assert.equal(r.result().targetIndex,0);
  update(r,sample(5,.005));assert.ok(r.records[0].sensed);assert.equal(r.result().targetIndex,0);
  update(r,sample(10,.015));assert.equal(r.result().targetIndex,1);
  update(r,sample(20,.045));assert.ok(r.records[1].sensed);assert.equal(r.result().targetIndex,1);
  update(r,sample(25,.055));assert.equal(r.result().targetIndex,null);
});
test('target skips omitted/invalid fixes, honors direct-to and clears after gaps or replay',()=>{
  const fixes=shortcutPlan().planned.navlog;
  assert.equal(nextWaypointIndex(fixes,.4,{}, {skipped:{1:{}}}),2);
  assert.equal(nextWaypointIndex(fixes,.4,{}, {direct:{targetIndex:3}}),3);
  assert.equal(nextWaypointIndex([{latitude:null,longitude:0},fixes[1]],0),1);
  const r=new NavlogRecorder(plan());update(r,sample(0,.025));assert.equal(r.result().targetIndex,1);
  update(r,sample(1,.025,{paused:true}));assert.equal(r.result().targetIndex,1);assert.deepEqual(r.records,{});
  r.gap();assert.equal(r.result().targetIndex,null);
  update(r,sample(2,.025,{replay:true}));assert.equal(r.result().targetIndex,null);
});
