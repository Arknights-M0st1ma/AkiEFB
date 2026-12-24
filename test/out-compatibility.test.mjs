import assert from 'node:assert/strict';
import test from 'node:test';
import { MsfsService } from '../src/msfs.mjs';
import { LiveFlight } from '../src/live-flight.mjs';
import { OpsRecorder } from '../src/ops.mjs';
import { Cabin } from '../src/cabin.mjs';
import { createDetectionLog } from '../public/oooi-diagnostics.js';

const plan = {
  flight: { airline: { callsign: 'SYNTHETIC' }, originLatitude: 35, originLongitude: 139,
    destinationLatitude: 35, destinationLongitude: 139.1 },
  planned: { times: { offBlockUnix: 1000 }, weightUnit: 'kg', fuel: {}, navlog: [] },
};
const frame = (t, metres = 0, extra = {}) => ({
  simTimeSec: t, zuluTimeSec: 1000 + t, receivedAtMs: 1000 * (2000 + t),
  paused: false, replay: false, onGround: true, trueHeadingDeg: 180, trueAirspeedKt: 0,
  latitude: 35 + metres / 111195, longitude: 139, groundSpeedMps: metres ? 2 : 0,
  fuelKg: 5000 - t, totalMassKg: 20000 - t, engineN1: [0, 0], beaconLightsOn: false, ...extra,
});
const parked = live => { for (let t = 0; t <= 3; ++t) live.update(frame(t)); };

test('SimConnect ground displacement recovers engine-off pushback and powered taxi without relying on a brake cycle', () => {
  for (const signals of [
    { parkingBrake: 1 }, { parkingBrake: 0 }, { parkingBrake: null }, {},
    { parkingBrake: 0, beaconLightsOn: true, engineRunning: [0, 0] },
    { parkingBrake: 1, engineN1: [25, 0] },
    { groundSpeedMps: 0, engineN1: [0, 22] },
    { groundSpeedMps: 0, beaconLightsOn: true },
  ]) {
    const service = new MsfsService();
    service.setPlan(plan);
    for (let t = 0; t <= 3; ++t) service.sample(frame(t, 0, signals));
    for (let t = 4; t <= 13; ++t) {
      service.sample(frame(t, 2 * (t - 3), signals));
      if (t < 7) assert.equal(service.live.events.out, null);
    }
    const { live, efficiency } = service.state();
    assert.equal(live.events.out?.simTimeSec, 4, JSON.stringify(signals));
    assert.equal(live.events.out.fuelKg, 4996);
    assert.equal(efficiency.events.out.time, 4);
    assert.equal(efficiency.events.out.fuelKg, 4996);
    assert.equal(efficiency.invalidReason, null);
    assert.match(live.detection.reason, /displacement/i);
  }
});

test('gate operations, simulated loading, speed spikes and position jitter cannot manufacture a departure', () => {
  for (const profile of [
    t => frame(t, 2 * t, { groundSpeedMps: 2, engineN1: [21] }), // already moving at load
    t => frame(t, 2 * t, { groundSpeedMps: 2, beaconLightsOn: true, parkingBrake: t === 0 ? 1 : 0 }),
    t => frame(t, 0, { parkingBrake: t % 2, beaconLightsOn: true, engineN1: [21], groundSpeedMps: t % 4 ? 0 : 2 }),
    t => frame(t, t > 3 ? t % 2 : 0, { parkingBrake: 0, beaconLightsOn: true, groundSpeedMps: t > 3 ? 2 : 0 }),
    t => frame(t, t > 3 ? 120 + t * 2 : 0), // reposition inside the airport and continue moving
    t => frame(t, t > 3 ? 2 * (t - 3) : 0, { groundSpeedMps: 0 }), // no independent corroboration
    t => frame(t, t === 4 ? 8 : 0, { parkingBrake: 1, engineN1: [20, 20] }),
  ]) {
    const live = new LiveFlight(plan);
    for (let t = 0; t <= 30; ++t) live.update(profile(t));
    assert.equal(live.events.out, null);
  }
});

test('a delayed position update and repeated coordinates while rolling keep the first supported frame', () => {
  const live = new LiveFlight(plan);
  parked(live);
  for (let i = 0; i < 100; ++i) {
    live.update(frame(4 + i / 10, 2 * Math.floor(i / 10), { groundSpeedMps: 2, beaconLightsOn: true }));
  }
  assert.equal(live.events.out?.simTimeSec, 4);

  const slow = new LiveFlight(plan);
  parked(slow);
  for (let i = 1; i <= 150; ++i) {
    slow.update(frame(3 + i / 10, i / 10, { groundSpeedMps: 0, beaconLightsOn: true }));
  }
  assert.equal(slow.events.out?.simTimeSec, 3.8);
});

test('an interrupted pushback cannot continue across missing samples, replay, pause, liftoff, restore or a position reset', () => {
  for (const interruption of ['gap', 'pause', 'restore', 'replay', 'air', 'time', 'jump']) {
    const live = new LiveFlight(plan);
    parked(live);
    for (let t = 4; t < 7; ++t) live.update(frame(t, 2 * (t - 3)));
    if (interruption === 'gap') live.gap();
    if (interruption === 'restore') live.restore(live.serialize());
    if (interruption === 'pause') live.update(frame(7, 8, { paused: true }));
    if (interruption === 'replay') live.update(frame(7, 8, { replay: true }));
    if (interruption === 'air') live.update(frame(7, 8, { onGround: false }));
    if (interruption === 'jump') live.update(frame(7, 200));
    for (let t = 8; t <= 25; ++t) live.update(frame(t + (interruption === 'time' ? 20 : 0), 2 * (t - 3)));
    assert.equal(live.events.out, null, interruption);
  }
});

test('fast brake path ignores missing brake, repeated time, replay and paused roll frames', () => {
  for (const interruption of ['missing', 'duplicate', 'pause', 'replay', 'jump']) {
    const live = new LiveFlight(plan);
    const roll = { parkingBrake: 0, beaconLightsOn: true, groundSpeedMps: 1 };
    live.update(frame(0, 0, { parkingBrake: 1 }));
    if (interruption === 'missing') live.update(frame(0.5));
    live.update(frame(1, 1, roll));
    if (interruption === 'pause') live.update(frame(1.5, 1, { ...roll, paused: true }));
    if (interruption === 'replay') live.update(frame(1.5, 1, { ...roll, replay: true }));
    live.update(frame(interruption === 'duplicate' ? 1 : 2, interruption === 'jump' ? 300 : 2, roll));
    assert.equal(live.events.out, null, interruption);
  }
});

test('a long sample gap discards brake evidence and the first new parked sample can rearm OUT', () => {
  for (const releasedBeforeGap of [false, true]) {
    const service = new MsfsService();
    service.setPlan(plan);
    const roll = { parkingBrake: 0, beaconLightsOn: true, groundSpeedMps: 1 };
    service.sample(frame(0, 0, { parkingBrake: 1 }));
    if (releasedBeforeGap) service.sample(frame(1, 0, { parkingBrake: 0 }));
    service.sample(frame(15, 0, roll));
    service.sample(frame(16, 0, roll));
    assert.equal(service.live.events.out, null);
    assert.equal(service.state().efficiency.events.out, null);

    service.sample(frame(25, 0, { parkingBrake: 1 }));
    service.sample(frame(26, 1, roll));
    service.sample(frame(27, 2, roll));
    assert.equal(service.live.events.out?.simTimeSec, 26);
    assert.equal(service.state().efficiency.events.out?.time, 26);
  }
});

test('fallback uses the original observation clocks, preserves manual OUT and exports no absolute positions', () => {
  const live = new LiveFlight(plan);
  const log = createDetectionLog();
  live.setManualEvent('out', { unix: 999 });
  for (let t = 0; t < 15; ++t) {
    const latest = frame(t, Math.max(0, t - 3) * 2);
    live.update(latest);
    if (t === 5) live.setTimeSource('real');
    log.observe({ latest, live: live.result() }, true, t * 1000);
  }
  assert.equal(live.events.out.unix, 999);
  assert.equal(live.autoEvents.out?.unix, 2004);
  assert.equal(live.resetEvent('out').unix, 2004);
  assert.ok(log.entries.some(entry => entry.outDisplacementM >= 6));
  assert.doesNotMatch(JSON.stringify(log.entries), /latitude|longitude|SYNTHETIC|simTimeSec|unix/i);
});

test('one inferred OUT reaches Cabin, OFF, ON, IN, taxi statistics and OPS with the first rolling fuel sample', t => {
  const service = new MsfsService();
  service.setPlan(plan);
  const ops = new OpsRecorder({ id: 'offline', plan, simulator: 'msfs2024' });
  const cabin = new Cabin({ root: 'test/fixtures/no-cabin-media', play: async () => {}, now: () => service.latest.receivedAtMs });
  t.mock.method(cabin, 'events', () => ['pushback_started']);
  cabin.command({ action: 'pack', pack: 'jal-domestic' });
  cabin.command({ action: 'auto', enabled: true });
  const update = snapshot => {
    service.accept(snapshot);
    const state = service.state();
    cabin.update(state);
    ops.update(snapshot, state.live);
  };
  update(frame(0));
  cabin.command({ action: 'start' });
  for (let t = 1; t < 15; ++t) update(frame(t, Math.max(0, t - 3) * 2));
  assert.equal(cabin.rules.out, true);
  assert.equal(cabin.flight.boardingClosed, true);
  for (let t = 15; t < 85; ++t) update(frame(t, 0, {
    onGround: false, longitude: 139 + (t - 14) / 700, groundSpeedMps: 130, engineN1: [70, 70],
  }));
  for (let t = 85; t < 155; ++t) update(frame(t, 0, {
    longitude: 139.1, engineN1: t < 90 ? [20, 20] : [0, 0],
  }));
  assert.deepEqual(ops.report.actual, { out: 1004, off: 1015, on: 1085, in: 1090 });
  assert.equal(ops.report.fuel.taxiOut.actual, 11);
  assert.equal(ops.report.fuel.block.actual, 86);
  assert.equal(service.state().efficiency.taxiMinutes, 11 / 60);
});

test('a missed OUT leaves taxi empty, rejects a false airborne frame and still allows trip fuel and arrival', () => {
  const service = new MsfsService();
  service.setPlan(plan);
  const cabin = new Cabin({ root: 'test/fixtures/no-cabin-media', play: async () => {}, now: () => service.latest.receivedAtMs });
  const update = sample => {
    service.accept(sample);
    cabin.update(service.state());
  };
  update(frame(0));
  cabin.command({ action: 'start' });
  update(frame(1, 0, { onGround: false }));
  update(frame(2));
  assert.equal(cabin.flight.airborne, false);
  assert.equal(cabin.flight.boardingClosed, false);
  assert.equal(service.tracker.takeoff, null);
  assert.equal(service.tracker.invalidReason, null);
  for (let t = 3; t < 9; ++t) update(frame(t, 0, { onGround: false, engineN1: [50] }));
  assert.equal(cabin.rules.fired.has('pushback_started'), true); // expired, never queued for late manual OUT
  assert.equal(cabin.rules.played.has('pushback_started'), false);
  for (let t = 9; t <= 15; ++t) update(frame(t, 0, { longitude: 139.1 }));
  const { live, efficiency } = service.state();
  assert.deepEqual(Object.values(live.events).map(e => e?.simTimeSec ?? null), [null, 3, 9, 12]);
  assert.equal(efficiency.events.out, null);
  assert.equal(efficiency.taxiMinutes, null);
  assert.equal(efficiency.actualTripKg, 6);
});
