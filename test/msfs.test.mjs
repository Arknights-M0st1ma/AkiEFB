import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { MsfsService } from '../src/msfs.mjs';
import { XPlaneService } from '../src/xplane.mjs';

const plan={flight:{airline:{callsign:'TEST1'},originLatitude:0,originLongitude:0,
  destinationLatitude:0,destinationLongitude:.1},planned:{weightUnit:'kg',times:{offBlockUnix:1000},fuel:{},
  navlog:[{ident:'FIX',latitude:0,longitude:.05}]}};
const sample={simTimeSec:100,zuluTimeSec:1000,latitude:0,longitude:0,trueHeadingDeg:90,onGround:true,
  paused:false,replay:false,groundSpeedMps:0,trueAirspeedKt:0,parkingBrake:1,fuelKg:5000,totalMassKg:15000};

class Worker extends EventEmitter {
  stdin=new PassThrough();
  stdout=new PassThrough();
  stderr=new PassThrough();
  send(data) { this.stdout.write(JSON.stringify(data)+'\n'); }
  kill() {
    this.killed=true;
    this.stdout.end();this.stderr.end();this.stdin.end();
    this.emit('close',null);
  }
}

test('SimConnect samples drive the existing flight trackers and waiting clears live telemetry',t=>{
  const worker=new Worker(), msfs=new MsfsService({spawnWorker:()=>worker});
  t.after(()=>msfs.disconnect());
  msfs.setPlan(plan);
  msfs.connect();
  worker.send({...sample,totalMassKg:0});
  assert.equal(msfs.state().connection,'connecting');
  assert.equal(msfs.state().latest,null);
  worker.send(sample);
  assert.equal(msfs.state().simulator,'msfs2024');
  assert.equal(msfs.state().latest.landingLightsOn,undefined);
  assert.equal(msfs.state().live.zfwKg,10000);
  assert.equal(msfs.state().live.clockSource,'MSFS UTC + OFP date');
  worker.send({...sample,simTimeSec:101,zuluTimeSec:1001,parkingBrake:0,beaconLightsOn:true,groundSpeedMps:1,landingLightsOn:false});
  worker.send({...sample,simTimeSec:102,zuluTimeSec:1002,parkingBrake:0,beaconLightsOn:true,groundSpeedMps:1.2,landingLightsOn:false});
  assert.equal(msfs.state().latest.landingLightsOn,false);
  assert.equal(msfs.state().live.events.out.simTimeSec,101);
  worker.send({...sample,simTimeSec:103,zuluTimeSec:1003,onGround:false,groundSpeedMps:60,landingLightsOn:true});
  assert.equal(msfs.state().latest.landingLightsOn,true);
  assert.equal(msfs.state().live.events.off.massKg,15000);
  worker.send({status:'waiting'});
  assert.equal(msfs.state().latest,null);
  assert.match(msfs.state().efficiency.invalidReason,/interrupted/);
  for (let second=103;second<=107;second++) {
    worker.send({...sample,simTimeSec:second,zuluTimeSec:900+second,longitude:.1});
  }
  assert.equal(msfs.state().live.events.on,null);
  msfs.disconnect();
  assert.ok(worker.killed);
  assert.equal(msfs.state().connection,'idle');
});

test('SimConnect pauses suppress takeoff and a position jump breaks continuity',()=>{
  const msfs=new MsfsService();
  msfs.setPlan(plan);
  msfs.sample(sample);
  msfs.sample({...sample,paused:true,onGround:false,simTimeSec:101,zuluTimeSec:1001});
  msfs.sample({...sample,onGround:false,simTimeSec:102,zuluTimeSec:1002});
  assert.equal(msfs.state().live.events.off,null);
  msfs.sample({...sample,onGround:false,simTimeSec:103,zuluTimeSec:1003,longitude:.1});
  assert.match(msfs.state().efficiency.invalidReason,/jumped/);
  assert.deepEqual(msfs.state().navlog.records,{});
});

test('MSFS uses its own waypoint records and restores legacy X-Plane records',()=>{
  const navlogRecords={}, xp=new XPlaneService({navlogRecords}), msfs=new MsfsService({navlogRecords});
  xp.setPlan(plan);msfs.setPlan(plan);
  const check={flightKey:xp.navlog.key,routeSignature:xp.navlog.signature,index:0,timeSource:'real',timeUnix:1000};
  xp.editNavlog({...check,fuelKg:5000});
  assert.deepEqual(msfs.state().navlog.records,{});
  msfs.editNavlog({...check,fuelKg:4000});
  const oldXp=new XPlaneService({navlogRecords}), oldMsfs=new MsfsService({navlogRecords});
  oldXp.setPlan(plan);oldMsfs.setPlan(plan);
  assert.equal(oldXp.state().navlog.records[0].manual.fuelKg,5000);
  assert.equal(oldMsfs.state().navlog.records[0].manual.fuelKg,4000);
});
