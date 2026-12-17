import test from 'node:test';
import assert from 'node:assert/strict';
import { aircraftZoom, appendTrackDelta, createTakeoffDetector, easeAircraftZoom } from '../public/chart-flight.js';
import { FlightTrack, MAX_TRACK_POINTS } from '../src/flight-track.mjs';

const telemetry = (onGround, receivedAtMs, fields = {}, fresh = true) => ({
  fresh, snapshot: { simulator: 'xplane', latest: { onGround, receivedAtMs, ...fields } },
});

test('MAP waits for liftoff confirmation when OOOI is available', () => {
  const detect = createTakeoffDetector();
  const pending = telemetry(false, 1000);
  pending.snapshot.live = { detection: { state: 'liftoff' } };
  assert.equal(detect(telemetry(true, 0)), false);
  assert.equal(detect(pending), false);
  assert.equal(detect(telemetry(true, 1050)), false);
  pending.snapshot.latest.receivedAtMs = 1075;
  assert.equal(detect(pending), false);
  const confirmed = telemetry(false, 1100);
  confirmed.snapshot.live = { detection: { state: 'airborne' } };
  assert.equal(detect(confirmed), true);
  assert.equal(detect(confirmed), false);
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
  assert.equal(zoom(0, 100), 10.5);
  assert.equal(zoom(-50, 0), 10.5);
  assert.equal(zoom(17500, 275), 8.25);
  assert.equal(zoom(35000, 450), 6);
  assert.equal(zoom(41000, 500), 6);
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

test('browser track follows server eviction through the cap and across segment breaks', () => {
  const server = new FlightTrack();
  const segments = [];
  let count = 0;
  for (let i = 0; i < MAX_TRACK_POINTS + 60; i++) {
    // Evict a one-point segment first, then reduce and remove a longer one.
    if (i === 1 || i === 4 || i === MAX_TRACK_POINTS) server.breakSegment();
    assert.ok(server.record({ latitude: 0, longitude: i * .02 }));
    const summary = server.summary();
    assert.ok(appendTrackDelta(segments, summary, count));
    count = summary.count;
    if (i >= MAX_TRACK_POINTS - 1 && i <= MAX_TRACK_POINTS + 3) assert.deepEqual(segments, server.segments);
  }
  assert.equal(count, MAX_TRACK_POINTS);
  assert.deepEqual(segments, server.segments);
});

test('restored flight track respects the reported count without a hard-coded client cap', () => {
  const segments = [[[1, 2], [3, 4]]];
  assert.ok(appendTrackDelta(segments, { count: 2, last: [5, 6], break: true }, 2));
  assert.deepEqual(segments, [[[3, 4]], [[5, 6]]]);
  assert.ok(appendTrackDelta(segments, { count: 2, last: [7, 8], break: false }, 2));
  assert.deepEqual(segments, [[[5, 6], [7, 8]]]);
  assert.equal(appendTrackDelta(segments, { count: 2, last: null }, 2), false);
  assert.deepEqual(segments, [[[5, 6], [7, 8]]]);
});
