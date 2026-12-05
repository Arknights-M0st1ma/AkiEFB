import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OpsRecorder, matchTouchdownRunway } from '../src/ops.mjs';
import { readGroundNavdata } from '../src/navdata.mjs';
import { icaoRunwayMarkings } from '../public/ops-charts.js';
import { parseSimBrief } from '../src/simbrief.mjs';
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

test('Conclusion PLAN times strictly prefer SimBrief ESTIMATED times and fall back to SKED when missing', () => {
  const parsed = parseSimBrief({
    general: { flight_number: '1700', icao_airline: 'AFL' },
    origin: { icao_code: 'UUEE' },
    destination: { icao_code: 'VHHH' },
    aircraft: { icaocode: 'B77W' },
    times: {
      sched_out: '1000', sched_off: '1900', sched_on: '39000', sched_in: '39900',
      est_out: '1000', est_off: '1900', est_on: '46240', est_in: '47140',
      est_time_enroute: '44340', est_block: '46140',
    },
  });
  assert.equal(parsed.planned.times.estimatedTakeoffUnix, 1900);
  assert.equal(parsed.planned.times.estimatedBlockSeconds, 46140);

  const ops = new OpsRecorder({ id: 'longhaul-est', plan: parsed, simulator: 'xplane' });
  for (let time = 0; time < 5; time++) ops.update(sample(time, { aglM: 3 - time * 0.5, onGround: false }), live);
  // Touchdown occurs only on onGround: false -> true, not during low-AGL float above.
  assert.equal(ops.landing, null);
  ops.update(sample(5, { aglM: 0, onGround: true }), live);
  assert.equal(ops.landing.contacts.length, 1);
  const report = park(ops, 6, { engineRunning: [0, 0] });
  assert.deepEqual(report.planned, { out: 1000, off: 1900, on: 46240, in: 47140 });
  assert.deepEqual(report.plannedDurations, { airborneSec: 44340, blockSec: 46140 });
});

test('icaoRunwayMarkings follows ICAO Annex 14 aiming point placement by runway LDA', () => {
  // VHHH 07L (LDA 3,626 m >= 2,400 m): 400 m aiming point, no overlapping 450 m bar.
  const longRwy = icaoRunwayMarkings(3626);
  assert.equal(longRwy.aimingM, 400);
  assert.deepEqual(longRwy.tdz, [150, 300, 600, 750, 900]);

  // Medium runway (1,800 m): 300 m aiming point.
  const medRwy = icaoRunwayMarkings(1800);
  assert.equal(medRwy.aimingM, 300);
  assert.ok(!medRwy.tdz.includes(300));
  assert.ok(medRwy.tdz.includes(150) && medRwy.tdz.includes(450));

  // Short runways.
  assert.equal(icaoRunwayMarkings(1000).aimingM, 250);
  assert.equal(icaoRunwayMarkings(700).aimingM, 150);
});

test('navdata offset_threshold advances physical runway end along runway heading without double-counting', t => {
  const folder = mkdtempSync(join(tmpdir(), 'akiefb-ops-disp-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const dbPath = join(folder, 'navdata.sqlite');
  const db = new DatabaseSync(dbPath);
  // Build a realistic VHHH 07L/25R runway: 12,467 ft (3,800 m) long, 571 ft (174 m) displaced threshold at both ends.
  const originLat = 22.3210754, originLon = 113.8806915;
  const frame = createFrame(originLat, originLon);
  const hdgRad = 70.6 * Math.PI / 180;
  const east = Math.sin(hdgRad), south = -Math.cos(hdgRad);
  const atAlong = (m, rightM = 0) => frame.toGeo(
    (east * m - south * rightM) * frame.unitsPerMeter,
    (south * m + east * rightM) * frame.unitsPerMeter,
  );
  const farEnd = atAlong(3800, 0);
  db.exec(`
    CREATE TABLE metadata (airac_cycle, data_source);
    INSERT INTO metadata VALUES ('2611', 'NAVIGRAPH');
    CREATE TABLE airport (airport_id, ident, icao, name, altitude, transition_altitude, transition_level, mag_var, lonx, laty);
    INSERT INTO airport VALUES (1, 'VHHH', 'VHHH', 'Hong Kong Intl', 28, 9000, 110, -3, ${originLon}, ${originLat});
    CREATE TABLE runway_end (runway_end_id, name, offset_threshold);
    INSERT INTO runway_end VALUES (1, '07L', 571), (2, '25R', 571);
    CREATE TABLE runway (airport_id, primary_end_id, secondary_end_id, length, width, primary_lonx, primary_laty, secondary_lonx, secondary_laty);
    INSERT INTO runway VALUES (1, 1, 2, 12467, 197, ${originLon}, ${originLat}, ${farEnd.lon}, ${farEnd.lat});
    CREATE TABLE parking (airport_id, name, number, suffix, heading, lonx, laty);
  `);
  db.close();

  const ground = readGroundNavdata('VHHH', dbPath);
  assert.equal(ground.runways[0].ends[0].displacedM, 174);
  assert.equal(ground.runways[0].ends[1].displacedM, 174);

  // 1. Touchdown at physical pavement start (0 m) -> 174 m BEFORE displaced landing threshold.
  const atPhysicalStart = matchTouchdownRunway({ latitude: originLat, longitude: originLon, trackDeg: 71 }, ground);
  assert.equal(atPhysicalStart.runway, '07L');
  assert.equal(atPhysicalStart.displacedM, 174);
  assert.ok(Math.abs(atPhysicalStart.thresholdM - (-174)) < 0.5, `expected -174 m, got ${atPhysicalStart.thresholdM}`);

  // 2. Touchdown exactly at the displaced landing threshold (174 m along physical pavement) -> 0 m past threshold.
  const atThreshold = atAlong(174, 0);
  const onThr = matchTouchdownRunway({ latitude: atThreshold.lat, longitude: atThreshold.lon, trackDeg: 71 }, ground);
  assert.ok(Math.abs(onThr.thresholdM) < 0.5, `expected 0 m, got ${onThr.thresholdM}`);
  assert.ok(Math.abs(onThr.lengthM - 3626) < 1.5, `expected LDA ~3626 m, got ${onThr.lengthM}`);

  // 3. Touchdown at the 400 m aiming point (574 m from physical pavement start, 2 m right of centerline) -> 400 m past threshold.
  const atAim = atAlong(174 + 400, 2);
  const onAim = matchTouchdownRunway({ latitude: atAim.lat, longitude: atAim.lon, trackDeg: 71 }, ground);
  assert.equal(onAim.runway, '07L');
  assert.ok(Math.abs(onAim.thresholdM - 400) < 0.5, `expected 400 m past threshold, got ${onAim.thresholdM}`);
  assert.ok(Math.abs(onAim.offsetM - 2) < 0.5, `expected +2 m right, got ${onAim.offsetM}`);

  // 4. Opposite end (25R, heading ~250.6 deg) advances along 25R's direction by 174 m:
  //    A point 574 m inward from 25R physical end (3800 - 574 = 3226 m from 07L) is 400 m past 25R displaced threshold.
  const at25RAim = atAlong(3800 - (174 + 400), -3);
  const on25RAim = matchTouchdownRunway({ latitude: at25RAim.lat, longitude: at25RAim.lon, trackDeg: 251 }, ground);
  assert.equal(on25RAim.runway, '25R');
  assert.equal(on25RAim.displacedM, 174);
  assert.ok(Math.abs(on25RAim.thresholdM - 400) < 0.5, `expected 400 m past 25R threshold, got ${on25RAim.thresholdM}`);
  assert.ok(Math.abs(on25RAim.offsetM - 3) < 0.5, `expected +3 m right on 25R, got ${on25RAim.offsetM}`);
});
