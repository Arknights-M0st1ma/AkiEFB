import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveFlight } from '../src/live-flight.mjs';
import { OpsRecorder } from '../src/ops.mjs';

const plan = {
  flight: { airline: { callsign: 'DEMO' }, originLatitude: 0, originLongitude: 0, destinationLatitude: 0, destinationLongitude: 10 },
  planned: { times: { offBlockUnix: 1000 } },
};
const frame = (t, extra = {}) => ({
  simTimeSec: t, zuluTimeSec: 1000 + t, receivedAtMs: (2000 + t) * 1000,
  latitude: 0, longitude: 10, onGround: true, groundSpeedMps: 65, parkingBrake: 0,
  fuelKg: 2000, totalMassKg: 10000, engineN1: [22, 22], ...extra,
});
const air = (t, extra = {}) => frame(t, { onGround: false, ...extra });
const depart = (t, extra = {}) => frame(t, { longitude: 0, ...extra });
const state = l => l.result().detection.state;

test('OOOI accepts the same three seconds of airborne evidence as OPS even if OUT and OFF were missed', () => {
  const live = new LiveFlight(plan);
  const ops = new OpsRecorder({ id: 'synthetic', plan, simulator: 'msfs2024' });
  for (const s of [air(0), air(1), air(2), frame(3), frame(4), frame(5), frame(6)]) {
    live.update(s);
    ops.update(s, live.result());
  }
  assert.equal(ops.landing.contacts[0].time, 3);
  assert.equal(live.events.on?.simTimeSec, 3);
  assert.equal(live.events.out, null);
  assert.equal(live.events.off, null);
});

test('each non-terminal phase can reach a new observed landing through flight, interruptions or restore', () => {
  const path = [depart(0), air(1), air(2), frame(3), frame(6)];
  const phases = ['waiting', 'ground', 'liftoff', 'airborne', 'touchdown', 'taxi-in'];
  for (const [index, initial] of phases.entries()) {
    for (const interruption of ['none', 'gap', 'pause', 'replay', 'restore']) {
      let live = new LiveFlight(plan);
      for (const s of path.slice(0, index)) live.update(s);
      assert.equal(state(live), initial);
      if (interruption === 'gap') live.gap();
      if (interruption === 'pause') live.update(frame(7, { paused: true }));
      if (interruption === 'replay') live.update(frame(7, { replay: true }));
      if (interruption === 'restore') {
        const saved = live.serialize();
        live = new LiveFlight(plan);
        live.restore(saved);
      }
      for (const s of [air(10), air(11), air(13), frame(20), frame(23), frame(24, { engineN1: [0, 0] })]) live.update(s);
      const scenario = initial + ' / ' + interruption;
      assert.equal(live.events.on?.simTimeSec, 20, scenario);
      assert.equal(live.events.in?.simTimeSec, 24, scenario);
      assert.equal(state(live), 'complete', scenario);
    }
  }
});

test('one erroneous liftoff at runway speed and repeated frames cannot consume the real departure', () => {
  const l = new LiveFlight(plan);
  for (const s of [depart(0), depart(1, { onGround: false }), depart(1, { onGround: false }), depart(2), depart(5)]) l.update(s);
  assert.deepEqual(l.events, { out: null, off: null, on: null, in: null });
  l.update(depart(6, { onGround: false }));
  assert.equal(state(l), 'liftoff');
  l.setTimeSource('real');
  l.update(depart(6.1, { onGround: false, totalMassKg: 9999 }));
  assert.equal(l.events.off.unix, 2006);
  assert.equal(l.events.off.massKg, 10000);
  assert.equal(state(l), 'airborne');
  l.update(frame(20));
  l.update(frame(23));
  assert.equal(l.events.on.unix, 2020);
});

test('short disconnect after observed contact preserves ON time and mass without counting unobserved seconds', () => {
  for (const restore of [false, true]) {
    let l = new LiveFlight(plan);
    for (const s of [air(0), air(3), frame(4), frame(5)]) l.update(s);
    if (restore) {
      const saved = JSON.parse(JSON.stringify(l.serialize()));
      l = new LiveFlight(plan);
      l.restore(saved);
    } else l.gap();
    l.update(frame(11, { totalMassKg: 9990 }));
    assert.equal(l.events.on, null);
    l.update(frame(13));
    assert.equal(l.events.on?.unix, 1004);
    assert.equal(l.result().lwKg, 10000);
  }
});

test('a long pause freezes contact confirmation, while a touchdown seen only in replay is ignored', () => {
  const l = new LiveFlight(plan);
  for (const s of [air(0), air(4), frame(5), frame(6, { paused: true }), frame(200)]) l.update(s);
  assert.equal(l.events.on, null);
  l.update(frame(203));
  assert.equal(l.events.on?.unix, 1005);

  const replay = new LiveFlight(plan);
  for (const s of [air(0), air(4), frame(5, { replay: true }), frame(8, { replay: true }), frame(12), frame(15)]) replay.update(s);
  assert.equal(replay.events.on, null);
  assert.equal(replay.events.in, null);
});

test('do not create an ON across a wholly missed touchdown or a stale, interrupted contact', () => {
  for (const contact of [false, true]) {
    const l = new LiveFlight(plan);
    l.update(air(0));
    l.update(air(5));
    if (contact) l.update(frame(6));
    l.gap();
    l.update(frame(30));
    l.update(frame(34));
    assert.equal(l.events.on, null);
    assert.equal(l.events.in, null);
    assert.match(l.result().detection.reason, /manual/i);
  }
});

test('re-entry in air after a clock reset, repeated interruptions, or replay leaves ON reachable', () => {
  for (const mode of ['simulator', 'real']) {
    const l = new LiveFlight(plan, mode);
    for (const s of [air(0), air(3), frame(4, { replay: true }), frame(8, { replay: true })]) l.update(s);
    assert.equal(l.events.on, null);
    l.gap();
    l.gap();
    l.update(air(9, { zuluTimeSec: 500 }));
    l.update(frame(10, { zuluTimeSec: 501 }));
    l.update(frame(13, { zuluTimeSec: 504 }));
    assert.equal(l.events.on?.unix, mode === 'real' ? 2010 : 501);
    assert.equal(l.events.off, null);
  }
});

test('manual OFF is a record, not an airborne observation, and cannot synthesize ON on the ramp', () => {
  const l = new LiveFlight(plan);
  l.setManualEvent('off', { unix: 980 });
  for (const s of [frame(1), frame(4)]) l.update(s);
  assert.equal(l.events.on, null);
  for (const s of [air(5), air(8), frame(9), frame(12)]) l.update(s);
  assert.equal(l.events.on?.unix, 1009);
  assert.equal(l.events.off.unix, 980);
});

test('one false airborne frame during taxi-in cannot erase ON, but a confirmed go-around permits a new ON', () => {
  const l = new LiveFlight(plan);
  for (const s of [air(0), air(4), frame(5), frame(8), air(9), frame(10), frame(14)]) l.update(s);
  assert.equal(l.events.on?.unix, 1005);
  for (const s of [air(15), air(18)]) l.update(s);
  assert.equal(l.events.on, null);
  for (const s of [frame(21), frame(24)]) l.update(s);
  assert.equal(l.events.on?.unix, 1021);
});

test('the fast OUT path needs actual brake telemetry, IN waits for noncontradictory shutdown and events latch once', () => {
  const l = new LiveFlight(plan);
  assert.equal(state(l), 'waiting');
  for (const s of [depart(0, { parkingBrake: 1 }), depart(1, { parkingBrake: null }), depart(2, { parkingBrake: null })]) l.update(s);
  assert.equal(l.events.out, null);
  assert.match(l.result().detection.reason, /brake/i);
  assert.equal(state(l), 'ground');
  for (const s of [depart(3, { parkingBrake: 1, groundSpeedMps: 0 }),
    depart(4, { groundSpeedMps: 1 }), depart(5, { groundSpeedMps: 1 }), air(6), air(7), frame(8)]) l.update(s);
  assert.equal(state(l), 'touchdown');
  l.update(frame(11, { engineN1: [0, 0], engineRunning: [1, 0] }));
  assert.equal(l.events.in, null);
  assert.match(l.result().detection.reason, /disagree/i);
  assert.equal(state(l), 'taxi-in');
  l.update(frame(12, { engineN1: [4, 0], engineRunning: [0, 0] }));
  assert.equal(l.events.in, null);
  l.update(frame(12.5, { engineN1: null }));
  assert.match(l.result().detection.reason, /unavailable/i);
  l.update(frame(13, { engineN1: null, engineRunning: [false, false] }));
  for (const s of [frame(14), air(15), air(20), frame(25)]) l.update(s);
  assert.equal(state(l), 'complete');
  assert.deepEqual(Object.values(l.events).map(e => e.simTimeSec), [4, 6, 8, 13]);
});
