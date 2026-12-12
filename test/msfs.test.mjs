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

function connectedRadio(t) {
  const worker = new Worker();
  const msfs = new MsfsService({ spawnWorker: () => worker });
  t.after(() => msfs.disconnect());
  msfs.connect();
  worker.send(sample);
  return { worker, msfs };
}

test('COM1 accepts only an explicit matching ACK and protects the single collector slot', async t => {
  const { worker, msfs } = connectedRadio(t);
  const tuning = msfs.tuneCom1Standby('132.450');
  await assert.rejects(msfs.tuneCom1Standby('133.450'), /in progress/);
  assert.equal(worker.stdin.read().toString(), 'TUNE_COM1_STBY 132450000\n');
  worker.send({ ack: 'com1_stby', hz: 133450000, ok: true });
  worker.send({ ack: 'com1_stby', hz: 132450000, ok: false });
  await assert.rejects(tuning, /rejected/);

  for (const ok of [undefined, 'true', 1]) {
    const retry = msfs.tuneCom1Standby('132.450');
    worker.send({ ack: 'com1_stby', hz: 132450000, ok });
    await assert.rejects(retry, /Invalid/);
  }
});

test('COM1 times out, isolates a late ACK and releases the same frequency after it arrives', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { worker, msfs } = connectedRadio(t);
  const first = assert.rejects(msfs.tuneCom1Standby('132.450'), /timed out/);
  t.mock.timers.tick(2500);
  await first;
  await assert.rejects(msfs.tuneCom1Standby('132.450'), /unconfirmed/);

  const second = msfs.tuneCom1Standby('133.450');
  worker.send({ ack: 'com1_stby', hz: 132450000, ok: true });
  worker.send({ ack: 'com1_stby', hz: 133450000, ok: false });
  await assert.rejects(second, /rejected/);
  const retry = msfs.tuneCom1Standby('132.450');
  worker.send({ ack: 'com1_stby', hz: 132450000, ok: true });
  assert.equal((await retry).hz, 132450000);
});

test('COM1 write failures settle one request even if the worker acknowledges then exits', async t => {
  const { worker, msfs } = connectedRadio(t);
  worker.stdin.write = () => { throw new Error('Write failed'); };
  await assert.rejects(msfs.tuneCom1Standby('132.450'), /Write failed/);
  worker.stdin.write = (line, encoding, callback) => {
    worker.send({ ack: 'com1_stby', hz: 132450000, ok: true });
    callback(new Error('EPIPE'));
  };
  await assert.rejects(msfs.tuneCom1Standby('132.450'), /EPIPE/);
  worker.stdin.write = (line, encoding, callback) => callback(new Error('Broken pipe'));
  await assert.rejects(msfs.tuneCom1Standby('133.450'), /Broken pipe/);
  worker.kill();
});

test('COM1 reconnect permits same-frequency retry and ignores an old worker pipe failure', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const workers = [new Worker(), new Worker()];
  const msfs = new MsfsService({ spawnWorker: () => workers.shift() });
  t.after(() => msfs.disconnect());
  msfs.connect();
  const old = msfs.child;
  old.send(sample);
  const expired = assert.rejects(msfs.tuneCom1Standby('132.450'), /timed out/);
  t.mock.timers.tick(2500);
  await expired;
  msfs.connect();
  msfs.child.send(sample);
  const retry = msfs.tuneCom1Standby('132.450');
  old.stdin.emit('error', new Error('EPIPE'));
  msfs.child.send({ ack: 'com1_stby', hz: 132450000, ok: true });
  assert.equal((await retry).frequency, '132.450');
});

for (const [reason, interrupt, expected] of [
  ['disconnect', ({ msfs }) => msfs.disconnect(), /disconnected/],
  ['worker exit', ({ worker }) => worker.kill(), /worker exited/],
  ['telemetry loss', ({ worker }) => worker.send({ status: 'waiting' }), /interrupted/],
  ['pipe error', ({ worker }) => worker.stdin.emit('error', new Error('EPIPE')), /EPIPE/],
  ['pipe close', ({ worker }) => worker.stdin.emit('close'), /pipe closed/],
]) {
  test(`COM1 rejects a pending write on ${reason}`, async t => {
    const radio = connectedRadio(t);
    let completeWrite;
    radio.worker.stdin.write = (line, encoding, callback) => { completeWrite = callback; };
    const result = assert.rejects(radio.msfs.tuneCom1Standby('132.450'), expected);
    interrupt(radio);
    await result;
    completeWrite(new Error('Late write failure'));
  });
}
