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
  worker.send({...sample,simTimeSec:103.1,zuluTimeSec:1003.1,onGround:false,groundSpeedMps:61,landingLightsOn:true});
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

test('VHHH -> RJCC MSFS flight still detects ON and IN after mid-flight SimConnect waiting gaps and preflight time jump', t => {
  const vhhhRjccPlan = {
    flight: {
      airline: { icao: 'CPA', callsign: 'CX584' },
      originLatitude: 22.308889, originLongitude: 113.914722,
      destinationLatitude: 42.775278, destinationLongitude: 141.6925,
    },
    planned: {
      weightUnit: 'kg',
      times: {
        offBlockUnix: 1797148800, estimatedOffBlockUnix: 1797148800,
        takeoffUnix: 1797150000, landingUnix: 1797164100, onBlockUnix: 1797164700,
        enrouteSeconds: 14194, taxiInSeconds: 600,
      },
      fuel: { ramp: 45882 },
      navlog: [],
    },
  };

  for (const timeSource of ['real', 'simulator']) {
    const worker = new Worker(), msfs = new MsfsService({ spawnWorker: () => worker });
    t.after(() => msfs.disconnect());
    msfs.setTimeSource(timeSource);
    msfs.setPlan(vhhhRjccPlan);
    msfs.connect();

    const frame = (simTimeSec, zuluTimeSec, extra = {}) => ({
      ...sample,
      simTimeSec,
      zuluTimeSec,
      latitude: 22.3089,
      longitude: 113.9147,
      fuelKg: 45882,
      totalMassKg: 258245,
      beaconLightsOn: true,
      engineN1: [22, 22],
      engineRunning: [1, 1],
      ...extra,
    });

    // 1. Spawn at VHHH on default live MSFS time, then adjust sim time backwards to OFP departure.
    worker.send(frame(63932744331, 27531, { parkingBrake: 1, beaconLightsOn: false }));
    worker.send(frame(63932723458, 6658, { parkingBrake: 1, beaconLightsOn: true }));
    worker.send(frame(63932723459, 6659, { parkingBrake: 1, beaconLightsOn: true }));

    // 2. Pushback (OUT) and takeoff (OFF) at VHHH.
    worker.send(frame(63932723461, 6661, { parkingBrake: 0, groundSpeedMps: 1.0 }));
    worker.send(frame(63932723462, 6662, { parkingBrake: 0, groundSpeedMps: 1.4 }));
    assert.ok(msfs.state().live.events.out, `${timeSource}: OUT must be detected`);

    // Continuous runway roll leading into liftoff (dt = 1s).
    worker.send(frame(63932724233, 7433, { onGround: true, parkingBrake: 0, groundSpeedMps: 75, engineN1: [95, 95] }));
    worker.send(frame(63932724234, 7434, { onGround: false, parkingBrake: 0, groundSpeedMps: 80, engineN1: [95, 95] }));
    worker.send(frame(63932724234.1, 7434.1, { onGround: false, parkingBrake: 0, groundSpeedMps: 81, engineN1: [95, 95] }));
    assert.ok(msfs.state().live.events.off, `${timeSource}: OFF must be detected`);

    // 3. Three mid-flight MSFS SimConnect "waiting" interruptions over the East China Sea.
    for (const [tCruise, zCruise, lat, lon] of [
      [63932726000, 9200, 22.075, 117.648],
      [63932729000, 12200, 25.884, 122.972],
      [63932729500, 12700, 26.222, 123.417],
    ]) {
      worker.send(frame(tCruise, zCruise, { onGround: false, parkingBrake: 0, latitude: lat, longitude: lon, groundSpeedMps: 240, engineN1: [85, 85] }));
      worker.send({ status: 'waiting' });
      assert.equal(msfs.state().latest, null);
      // Resume airborne a few seconds later.
      worker.send(frame(tCruise + 4, zCruise + 4, { onGround: false, parkingBrake: 0, latitude: lat + 0.01, longitude: lon + 0.01, groundSpeedMps: 240, engineN1: [85, 85] }));
    }

    // 4. Final approach & high-frequency main-gear-first touchdown at RJCC (42.7649, 141.6960).
    const rjccBase = {
      latitude: 42.7649, longitude: 141.6960, parkingBrake: 0,
      fuelKg: 15900, totalMassKg: 228330, engineN1: [62, 62],
    };
    worker.send(frame(63932738657.76, 21857.76, { ...rjccBase, onGround: false, groundSpeedMps: 75.5, aglM: 12 }));
    worker.send(frame(63932738658.76, 21858.76, { ...rjccBase, onGround: false, groundSpeedMps: 75.5, aglM: 6 }));
    // 5 seconds of continuous rollout at ~10 Hz (simulating MSFS sim-frame touchdown sampling).
    for (let i = 0; i <= 50; i++) {
      const tSec = 63932738658.79 + i * 0.1;
      const zSec = 21858.79 + i * 0.1;
      worker.send(frame(tSec, zSec, {
        ...rjccBase,
        onGround: true,
        groundSpeedMps: 74.8 - i * 0.4,
        gearCompression: [i < 5 ? 0 : 0.08, 0.42, 0.49],
      }));
    }
    assert.ok(msfs.state().live.events.on, `${timeSource}: ON must be detected after mid-flight gaps`);
    assert.equal(msfs.state().live.events.on.source, 'sensed');
    assert.ok(Math.abs(msfs.state().live.events.on.simTimeSec - 63932738658.79) < 0.05);

    // 5. Gate arrival & engine shutdown at RJCC (< 5 nm from destination).
    worker.send(frame(63932739240, 22440, {
      ...rjccBase, latitude: 42.7804, longitude: 141.6750, onGround: true,
      groundSpeedMps: 0.1, parkingBrake: 1, engineN1: [0, 0], engineRunning: [0, 0],
    }));
    assert.ok(msfs.state().live.events.in, `${timeSource}: IN must be detected at gate shutdown`);
    assert.equal(msfs.state().live.events.in.source, 'inferred');
    msfs.disconnect();
  }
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
