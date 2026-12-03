import test from 'node:test';
import assert from 'node:assert/strict';
import { OpsRecorder, matchTouchdownRunway } from '../src/ops.mjs';
import { createFrame } from '../public/ground-model.js';

const plan = {
  flight: { airline: { callsign: 'TEST123' }, origin: 'RJAA', destination: 'RJTT', aircraft: 'A320' },
  planned: { times: { offBlockUnix: 1000, takeoffUnix: 1050, landingUnix: 4600, onBlockUnix: 4700 },
    weightUnit: 'lb', fuel: { taxi: 1000, trip: 5000 } },
};
const live = { timeSource: 'simulator', events: {
  out: { unix: 1010, fuelKg: 9000 }, off: { unix: 1060, fuelKg: 8600 },
  on: { unix: 4610, fuelKg: 6100 }, in: { unix: 4700, fuelKg: 5900 },
} };
const makeRecorder = () => new OpsRecorder({ id: 'test-flight', plan, simulator: 'msfs2024' });
const sample = (time, values = {}) => ({
  simTimeSec: time, receivedAtMs: (1000 + time) * 1000,
  latitude: 35.55, longitude: 139.78 + Math.min(time, 6) * .0005, trueHeadingDeg: 90,
  onGround: false, groundSpeedMps: 60, engineRunning: [1, 1],
  ...values,
});

function park(recorder, start, engines) {
  const at = time => sample(time, { onGround: true, groundSpeedMps: 0, ...engines });
  for (let time = start; time < start + 60; time++) {
    assert.equal(recorder.update(at(time), live), null);
  }
  return recorder.update(at(start + 60), live);
}

test('keeps the first touchdown rate and each bounce, then concludes on parking and shutdown', () => {
  const ops = makeRecorder();
  const stale = { touchdownLatitude: 30, touchdownLongitude: 100, surfaceVelocityFps: 8 };
  for (let index = 0; index <= 99; index++) {
    const time = .01 + .04 * index;
    ops.update(sample(time, { ...stale, verticalVelocityMps: -2 + 2 * (time - 4), gearCompression: [0, 0, 0], pitchInput: .14 }), live);
  }
  const first = sample(4.01, { ...stale, onGround: true, verticalVelocityMps: 0, gearCompression: [0, .02, 0], normalG: 1.3 });
  ops.update(first, live);
  ops.update(sample(4.05, { onGround: true, gearCompression: [0, .10, 0], normalG: 1.45,
    touchdownLatitude: first.latitude, touchdownLongitude: first.longitude, surfaceVelocityFps: 5 }), live);
  ops.update(sample(4.26, { verticalVelocityMps: -.5 }), live);
  ops.update(sample(4.35, { onGround: true, normalG: 1.7 }), live);
  for (let time = 5; time < 65; time++) {
    assert.equal(ops.update(sample(time, { onGround: true, groundSpeedMps: 0 }), live), null);
  }
  assert.equal(ops.phase, 'shutdown');
  for (let time = 65; time < 68; time++) {
    assert.equal(ops.update(sample(time, { onGround: true, groundSpeedMps: 0, engineRunning: [0, 0] }), live), null);
  }
  const parked = sample(68, { onGround: true, groundSpeedMps: 0, engineRunning: [0, 0] });
  const report = ops.update(parked, live);
  assert.equal(ops.phase, 'complete');
  assert.equal(report.flight.number, 'TEST123');
  assert.equal(report.planned.on, 4600);
  assert.equal(report.actual.on, 4610);
  assert.deepEqual(report.fuel, {
    taxiOut: { actual: 400, planned: 453.59237 },
    airborne: { actual: 2500, planned: 2267.96185 },
    taxiIn: { actual: 200, planned: null },
    block: { actual: 3100, planned: null },
  });
  assert.equal(report.landing.contacts.length, 2);
  const [touchdown, bounce] = report.landing.contacts;
  assert.equal(touchdown.method, 'pre-contact-fit');
  assert.ok(Math.abs(touchdown.rateFpm + 2 * 60 / .3048) < 1e-8);
  assert.ok(Math.abs(touchdown.sampleHz - 25) < .1);
  assert.equal(touchdown.surfaceFpm, -300);
  assert.equal(touchdown.peakG, 1.45);
  assert.equal(bounce.peakG, 1.7);
  assert.ok(bounce.offsetSec > .3);
  assert.ok(report.landing.series.some(point => point.t < 0 && point.input === .14));
  assert.ok(report.landing.series.some(point => point.t < 0 && point.vvi < -2));
  assert.equal(ops.update(parked, live), null);
});

test('legacy samples mark unavailable values and a stable go-around replaces the previous approach', () => {
  const ops = makeRecorder();
  for (let time = 0; time < 5; time++) ops.update(sample(time, { verticalVelocityMps: -2 }), live);
  ops.update(sample(5, { onGround: true, engineRunning: undefined, engineN1: [30, 30] }), live);
  for (let time = 6; time < 11; time++) ops.update(sample(time), live);
  ops.update(sample(11, { onGround: true, surfaceVelocityFps: 8, touchdownLatitude: 0, touchdownLongitude: 0 }), live);
  const report = park(ops, 12, { engineRunning: undefined, engineN1: [0, 0] });
  assert.equal(report.landing.contacts.length, 1);
  assert.equal(report.landing.contacts[0].rateFpm, null);
  assert.equal(report.landing.contacts[0].peakG, null);
  assert.equal(report.landing.contacts[0].surfaceFpm, null);
});

test('replay, gaps and repositioning do not create a touchdown', () => {
  const ops = makeRecorder();
  for (let time = 0; time <= 10; time++) ops.update(sample(time), null);
  ops.update(sample(11, { replay: true, onGround: true }), null);
  ops.update(sample(12, { onGround: true }), null);
  assert.equal(ops.landing, null);
  for (let time = 13; time <= 22; time++) ops.update(sample(time), null);
  ops.update(sample(23, { onGround: true, latitude: 40 }), null);
  assert.equal(ops.landing, null);
  for (let time = 24; time <= 28; time++) ops.update(sample(time), null);
  ops.update(sample(35, { onGround: true }), null);
  assert.equal(ops.landing, null);
});

test('runway measurements use the landing direction and displaced threshold', () => {
  const airport = { icao: 'TEST', lat: 35, lon: 135 };
  const frame = createFrame(airport.lat, airport.lon);
  const geo = (x, y) => frame.toGeo(x * frame.unitsPerMeter, y * frame.unitsPerMeter);
  const { lat: farLat, lon: farLon } = geo(3000, 0);
  const { lat: latitude, lon: longitude } = geo(580, 8);
  const runways = [{ widthM: 45, ends: [
    { ident: '09', lat: airport.lat, lon: airport.lon, displacedM: 200 },
    { ident: '27', lat: farLat, lon: farLon, displacedM: 50 },
  ] }];
  const first = matchTouchdownRunway({ latitude, longitude, trackDeg: 91,
    windFromDeg: 135, windSpeedMps: 10 * (1852 / 3600) }, { airport, runways });
  assert.equal(first.runway, '09');
  assert.ok(Math.abs(first.thresholdM - 380) < .1);
  assert.ok(Math.abs(first.offsetM - 8) < .1);
  assert.ok(Math.abs(first.wind.headwindKt - Math.sqrt(50)) < .01);
  assert.ok(Math.abs(first.wind.crosswindKt - Math.sqrt(50)) < .01);
  const reverse = matchTouchdownRunway({ latitude, longitude, trackDeg: 270 }, { airport, runways });
  assert.equal(reverse.runway, '27');
  assert.equal(reverse.wind, null);
  assert.ok(Math.abs(reverse.thresholdM - 2370) < .1);
  assert.ok(Math.abs(reverse.offsetM + 8) < .1);
  assert.equal(matchTouchdownRunway({ latitude, longitude, trackDeg: 180 }, { airport, runways }), null);
});
