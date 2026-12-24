import test from 'node:test';
import assert from 'node:assert/strict';
import { NavlogRecorder } from '../src/navlog.mjs';
import { SimulatorService } from '../src/simulator.mjs';

const fix = (ident, longitude, latitude = 0) => ({ ident, latitude, longitude });
const plan = (navlog = [fix('A', .02), fix('FIX', .06), fix('B', .10), fix('FIX', .14), fix('C', .18)]) => ({
  flight: { airline: { callsign: 'TEST' }, originLatitude: 0, originLongitude: 0,
    destinationLatitude: 0, destinationLongitude: .25 },
  planned: { times: { offBlockUnix: 1700000000 }, weightUnit: 'kg', navlog },
});
const sample = (t, longitude, extra = {}) => ({
  latitude: 0, longitude, onGround: false, paused: false, replay: false, totalMassKg: 18000,
  groundSpeedMps: 240, fuelKg: 6000 - t, simTimeSec: t, receivedAtMs: 1000000 + t * 1000, ...extra,
});
function move(rec, t, longitude, extra) {
  const aircraft = sample(t, longitude, extra);
  rec.update(aircraft, { simulatorUnix: 1000 + t, realUnix: 1200 + t });
  return aircraft;
}

test('adjacent Direct to waits for observed passage and sequences the following leg', () => {
  const rec = new NavlogRecorder(plan());
  rec.directTo(0, move(rec, 0, 0));
  assert.equal(rec.result().targetIndex, 0);
  assert.deepEqual(rec.route.skipped, {});
  move(rec, 5, .015);
  assert.equal(rec.route.direct.targetIndex, 0);
  move(rec, 10, .025);
  assert.equal(rec.route.direct, null);
  assert.ok(rec.records[0].sensed);
  assert.equal(rec.result().targetIndex, 1);
  rec.cancelDirect();
  assert.throws(() => rec.directTo(0, sample(10, .025)), /ahead/);
});

test('retargeting uses the current position and a cancel keeps crossed skips across a restart', () => {
  const filed = plan(), original = structuredClone(filed);
  const rec = new NavlogRecorder(filed);
  move(rec, 0, 0);
  rec.directTo(3, move(rec, 5, .025));
  assert.equal(rec.result().targetIndex, 3);
  assert.deepEqual(Object.keys(rec.route.skipped), ['1', '2']);
  move(rec, 10, .045);
  const aircraft = move(rec, 15, .065);
  assert.equal(rec.records[1], undefined);
  assert.throws(() => rec.directTo(1, aircraft), /ahead/);
  rec.directTo(2, aircraft);
  assert.equal(rec.route.direct.longitude, aircraft.longitude);
  assert.equal(rec.result().targetIndex, 2);
  rec.directTo(4, aircraft);
  const version = rec.revision;
  rec.directTo(4, aircraft);
  assert.equal(rec.revision, version);
  const restored = new NavlogRecorder(filed, structuredClone(rec.export()));
  assert.equal(restored.result().targetIndex, 4);
  move(restored, 20, .08);
  restored.cancelDirect();
  assert.deepEqual(Object.keys(restored.route.skipped), ['1']);
  assert.equal(restored.records[1], undefined);
  assert.ok(restored.records[0].sensed);
  assert.equal(restored.result().targetIndex, 2);
  assert.deepEqual(filed, original);
});

test('a direct rejoin at a repeated fix ignores the coincident earlier leg, including on restore', () => {
  const filed = plan([fix('SAME', .06), fix('OUT', .06, .07), fix('SAME', .06), fix('NEXT', .1)]);
  const rec = new NavlogRecorder(filed);
  rec.directTo(2, move(rec, 0, .03));
  move(rec, 5, .05);
  move(rec, 10, .07);
  assert.ok(rec.records[2].sensed);
  assert.equal(rec.result().targetIndex, 3);
  assert.deepEqual(Object.keys(rec.route.skipped), ['0', '1']);
  const restored = new NavlogRecorder(filed, structuredClone(rec.export()));
  move(restored, 15, .06);
  assert.equal(restored.result().targetIndex, 3);
  move(restored, 20, .08);
  move(restored, 25, .105);
  assert.deepEqual(Object.keys(restored.records), ['2', '3']);
  assert.equal(restored.result().targetIndex, null);
});

test('a direct fly-by uses its real inbound leg instead of the skipped predecessor', () => {
  const rec = new NavlogRecorder(plan([fix('SKIP', .2, -.2), fix('TURN', .2), fix('NEXT', .2, .2)]));
  rec.directTo(1, move(rec, 0, 0));
  rec.gap();
  move(rec, 5, .16, { latitude: .015 });
  move(rec, 15, .185, { latitude: .04 });
  assert.ok(rec.records[1]?.sensed);
  assert.equal(rec.result().targetIndex, 2);
  assert.equal(rec.route.direct, null);
  assert.equal(rec.records[0], undefined);
});

test('invalid telemetry, a gap and a corrupt saved target cannot create a false passage', () => {
  const filed = plan([fix('FIRST', .02), fix('BAD', 181), fix('END', .10)]);
  const rec = new NavlogRecorder(filed);
  for (const invalid of [{ latitude: 91 }, { longitude: NaN }, { onGround: true }, { paused: true }, { replay: true }]) {
    assert.throws(() => rec.directTo(2, sample(0, 0, invalid)));
  }
  assert.throws(() => rec.directTo(1, sample(0, 0)));
  rec.directTo(2, move(rec, 0, .09));
  move(rec, 5, .10, { latitude: null });
  assert.equal(rec.result().targetIndex, 2);
  move(rec, 10, .12);
  assert.deepEqual(rec.records, {});
  const saved = structuredClone(rec.export());
  saved.route.direct.targetIndex = 100;
  const restored = new NavlogRecorder(filed, saved);
  assert.equal(restored.route.direct, null);
  assert.deepEqual(restored.route.skipped, {});
  assert.doesNotThrow(() => move(restored, 15, .13));
});

test('the bridge rejects stale positions and outdated direct actions on both simulators', () => {
  for (const simulator of ['xplane', 'msfs2024']) {
    const saved = {}, filed = plan();
    const bridge = new SimulatorService(simulator, saved);
    bridge.setPlan(filed);
    bridge.connection = 'connected';
    const { flightKey, signature: routeSignature } = bridge.state().navlog;
    const direct = { flightKey, routeSignature, action: 'direct', index: 3, expectedDirectId: null };
    for (const receivedAtMs of [undefined, NaN, Date.now() - 5100, Date.now() + 10000]) {
      bridge.latest = sample(0, .01, { receivedAtMs });
      assert.throws(() => bridge.editNavlog(direct), /Connect/);
    }
    bridge.latest = sample(0, .01, { receivedAtMs: Date.now() });
    bridge.editNavlog(direct);
    const first = bridge.state().navlog.route.direct.id;
    assert.throws(() => bridge.editNavlog({ ...direct, index: 4 }), /changed/);
    bridge.editNavlog({ ...direct, index: 4, expectedDirectId: first });
    const current = bridge.state().navlog.route.direct.id;
    const restored = new SimulatorService(simulator, structuredClone(saved));
    restored.setPlan(filed);
    const resume = { ...direct, action: 'resume', expectedDirectId: first };
    assert.throws(() => restored.editNavlog(resume), /changed/);
    assert.equal(restored.state().navlog.targetIndex, 4);
    restored.editNavlog({ ...resume, expectedDirectId: current });
    assert.equal(restored.state().navlog.route.direct, null);
    assert.deepEqual(restored.state().navlog.route.skipped, {});
  }
});
