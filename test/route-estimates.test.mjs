import assert from 'node:assert/strict';
import test from 'node:test';
import { distanceNm, kgToPlan, navlogEstimates, navlogRows } from '../public/navlog-model.js';

// Two occurrences of DUP, the first reached by an intentional detour.
const makePlan = () => ({
  flight: { originLatitude: 0, originLongitude: -1, destinationLatitude: 0, destinationLongitude: 4 },
  planned: {
    weightUnit: 'kg',
    times: { takeoffUnix: 10000, enrouteSeconds: 3600 },
    fuel: { trip: 4500, landing: 4500 },
    navlog: [
      { ident: 'START', latitude: 0, longitude: 0, timeTotalSeconds: 500, fuelRemaining: 8500 },
      { ident: 'DUP', latitude: 2, longitude: 1, timeTotalSeconds: 1500, fuelRemaining: 7000 },
      { ident: 'DUP', latitude: 0, longitude: 2, timeTotalSeconds: 2400, fuelRemaining: 5500 },
      { ident: 'END', latitude: 0, longitude: 3, distanceNm: 60, timeTotalSeconds: 3000, fuelRemaining: 5000 },
    ],
  },
});
const position = { latitude: 0, longitude: 1, groundSpeedMps: 185.2, fuelKg: 8200, onGround: false };
const live = { simulatorUnix: 11000, realUnix: 30000, events: { off: { unix: 10000 } } };
const records = { 0: { sensed: { simulatorUnix: 10510, realUnix: 29510, fuelKg: 8600 } } };
const direct = { direct: { targetIndex: 2 }, skipped: { 1: { reason: 'direct' } }, holdUntilIndex: 2 };
const project = ({ plan = makePlan(), flight = live, route = direct, latest = position,
  trendKgPerHour = 3600, fresh = true, source = 'simulator' } = {}) => {
  const snapshot = { latest, navlog: { targetIndex: route.direct?.targetIndex ?? 1, trendKgPerHour } };
  return navlogEstimates(plan, navlogRows(plan), records, flight, source, route, { snapshot, fresh });
};
const close = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-6, value + ' vs ' + expected);

test('DCT uses the live inbound leg, OFP onward legs and the final distance to landing', () => {
  const plan = makePlan(), saved = structuredClone(plan);
  const projected = project({ plan }), [past, skipped, target, next] = projected.rows;
  const nm = distanceNm(position, target), seconds = nm * 10;
  assert.equal(past.correctedUnix, 10510);
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.correctedUnix, null);
  assert.equal(skipped.predictedFuel, null);
  assert.equal(skipped.actual, null);
  assert.equal(target.plannedUnix, 12400);
  assert.equal(target.actual, null);
  assert.ok(target.distanceNm > nm);
  close(target.remainingLegNm, nm);
  close(target.cumulativeNm, nm);
  close(target.remainingSeconds, seconds);
  close(target.correctedUnix, 11000 + seconds);
  close(target.deltaSeconds, 11000 + seconds - 12400);
  close(target.predictedFuel, 8200 - seconds);
  assert.equal(next.remainingLegNm, 60);
  close(next.cumulativeNm, nm + 60);
  close(next.correctedUnix, 11600 + seconds);
  close(next.predictedFuel, 8200 - seconds - 500);
  close(projected.remainingNm, nm + 60 + nm);
  close(projected.remainingSeconds, seconds + 1200);
  close(projected.landingUnix, 11000 + seconds + 1200);
  close(projected.efob, 8200 - seconds - 1000);
  assert.deepEqual(plan, saved);
});

test('a new direct target, real clock and live motion reproject without stale estimates', () => {
  const route = { direct: { targetIndex: 3 }, skipped: { 1: {}, 2: {} } };
  const near = { ...position, longitude: 2.5 };
  const far = project({ route, source: 'real' });
  const moved = project({ route, latest: near, source: 'real' });
  assert.ok(moved.remainingNm < far.remainingNm);
  assert.ok(moved.remainingSeconds < far.remainingSeconds);
  assert.equal(moved.rows[2].correctedUnix, null);
  close(moved.rows[3].correctedUnix, 30000 + distanceNm(near, moved.rows[3]) * 10);
  close(moved.landingUnix, moved.rows[3].correctedUnix + 600);
  const resumed = project({ route: { skipped: {} } });
  assert.equal(resumed.rows[1].skipped, false);
  assert.equal(resumed.rows[1].correctedUnix, 11510);
  assert.equal(resumed.landingUnix, 13610);
  assert.equal(resumed.efob, 4600);
});

test('a clearance without filed timings uses measured speed and burn, and stops at the runway', () => {
  const plan = makePlan();
  plan.arrival = { rwy: '18' };
  plan.planned.navlog[3] = { ident: 'RW18', latitude: 0, longitude: 3, revisedLeg: true };
  plan.planned.navlog.push({ ident: 'DEST', stage: 'ARR', latitude: 0, longitude: 4, revisedLeg: true, distanceNm: 0 });
  const projection = project({ plan, trendKgPerHour: null });
  const nm = distanceNm(position, projection.rows[3]);
  close(projection.remainingNm, nm);
  close(projection.remainingSeconds, nm * 10);
  close(projection.efob, 8200 - nm * 10 * 4500 / 3600);
  close(projection.rows[3].correctedUnix, projection.landingUnix);
});

test('after crossing an inserted direct target without OFP anchors, the next leg still projects', () => {
  const plan = makePlan();
  plan.planned.navlog[2] = { ident: 'NEW', latitude: 0, longitude: 2, revisedLeg: true };
  const checks = { ...records, 2: { sensed: { direct: true, simulatorUnix: 10995, fuelKg: 8205 } } };
  const latest = { ...position, longitude: 2.1 };
  const snapshot = { latest, navlog: { targetIndex: 3, trendKgPerHour: 3600 } };
  const route = { skipped: direct.skipped, holdUntilIndex: 2 };
  const estimate = navlogEstimates(plan, navlogRows(plan), checks, live, 'simulator', route, { snapshot, fresh: true });
  const seconds = distanceNm(latest, estimate.rows[3]) * 10;
  assert.equal(estimate.rows[2].correctedUnix, 10995);
  close(estimate.rows[3].correctedUnix, 11000 + seconds);
  close(estimate.landingUnix, 11000 + seconds + 600);
  close(estimate.efob, 8200 - seconds - 500);
});

test('kg/h trend is converted to plan units and unreliable telemetry never projects a stale shortcut', () => {
  const lb = makePlan();
  lb.planned.weightUnit = 'lb';
  const projected = project({ plan: lb });
  close(projected.efob, kgToPlan(8200 - projected.rows[2].remainingSeconds, 'lb') - 1000);
  for (const invalid of [{ fresh: false }, { flight: { ...live, events: { on: { unix: 10900 } } } },
    ...[{ replay: true }, { latitude: 91 }, { longitude: null },
    { onGround: true }].map(fields => ({ latest: { ...position, ...fields } }))]) {
    const pending = project(invalid);
    assert.equal(pending.landingUnix, null);
    assert.equal(pending.efob, null);
    assert.equal(pending.remainingNm, null);
    assert.equal(pending.rows[1].skipped, true);
    assert.equal(pending.rows[2].correctedUnix, null);
  }
  const stationary = project({ latest: { ...position, groundSpeedMps: 0 } });
  assert.ok(stationary.remainingNm > 0);
  assert.equal(stationary.landingUnix, null);
  assert.equal(stationary.efob, null);
  const noClock = project({ flight: null });
  assert.equal(noClock.landingUnix, null);
  assert.ok(noClock.remainingSeconds > 0);
  const noFuel = project({ latest: { ...position, fuelKg: null } });
  assert.equal(noFuel.efob, null);
  assert.ok(noFuel.landingUnix > live.simulatorUnix);
});
