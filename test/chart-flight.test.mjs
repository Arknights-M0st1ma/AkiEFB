import test from 'node:test';
import assert from 'node:assert/strict';
import { aircraftZoom, createTakeoffDetector, easeAircraftZoom } from '../public/chart-flight.js';

const telemetry = (onGround, receivedAtMs, fields = {}, fresh = true) => ({
  fresh, snapshot: { simulator: 'xplane', latest: { onGround, receivedAtMs, ...fields } },
});

test('takeoff fires once, including when the pilot opens Airport Map again in flight', () => {
  const detect = createTakeoffDetector();
  assert.equal(detect(telemetry(false, 0)), false);
  assert.equal(detect(telemetry(true, 1000)), false);
  assert.equal(detect(telemetry(false, 2000)), true);
  assert.equal(detect(telemetry(false, 3000)), false);
  assert.equal(detect(telemetry(true, 3500)), false);
  assert.equal(detect(telemetry(false, 4000)), false);
  assert.equal(detect(telemetry(true, 5000)), false);
  assert.equal(detect(telemetry(true, 15000)), false);
  assert.equal(detect(telemetry(false, 16000)), true);
});

test('stale, paused and replay samples cannot manufacture a liftoff', () => {
  for (const sample of [
    telemetry(false, 2, {}, false),
    telemetry(false, 2, { paused: true }),
    telemetry(false, 2, { replay: true }),
  ]) {
    const detect = createTakeoffDetector();
    detect(telemetry(true, 1));
    assert.equal(detect(sample), false);
    assert.equal(detect(telemetry(false, 3)), false);
  }
});

test('aircraft zoom responds independently to altitude and speed, and eases both ways', () => {
  const zoom = (altitudeFt, speedKt) => aircraftZoom({ altitudeFt, speedKt });
  assert.equal(zoom(1000, 130) > zoom(10000, 130), true);
  assert.equal(zoom(10000, 130) > zoom(10000, 300), true);
  const close = zoom(2500, 145), cruise = zoom(40000, 480);
  assert.ok(cruise < close);
  assert.equal(zoom(null, 140), null);
  for (const [start, target] of [[close, cruise], [cruise, close]]) {
    const first = easeAircraftZoom(start, target, 40);
    assert.ok(Math.abs(first - target) < Math.abs(start - target));
    assert.notEqual(first, target);
    let current = first;
    for (let i = 0; i < 100; i++) current = easeAircraftZoom(current, target, 40);
    assert.equal(current, target);
  }
});
