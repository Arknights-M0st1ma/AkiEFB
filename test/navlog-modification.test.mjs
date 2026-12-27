import test from 'node:test';
import assert from 'node:assert/strict';
import { SimulatorService } from '../src/simulator.mjs';
import { NavlogRecorder } from '../src/navlog.mjs';
import { resolveModification } from '../src/navlog-procedures.mjs';
import { withProcedures } from '../public/navlog-procedures.js';
import { navlogEstimates, navlogKey, navlogRows, navlogSignature, navlogSource, routeDistance } from '../public/navlog-model.js';
import { withRouteSummary } from '../public/route-summary.js';
import { createNavlogSync } from '../public/navlog-sync.js';

const fix = (ident, longitude, viaAirway = 'DCT') => ({ ident, latitude: 0, longitude, viaAirway });
const flight = { origin: 'AAAA', destination: 'BBBB', airline: { callsign: 'TEST' },
  originLatitude: 0, originLongitude: 0, destinationLatitude: 0, destinationLongitude: 5,
  sid: 'LEAVE1', star: 'LAND1', distanceNm: 300 };
const plan = { flight, planned: {
  times: { offBlockUnix: 500, takeoffUnix: 1000, enrouteSeconds: 3600, taxiInSeconds: 300 },
  weightUnit: 'kg', fuel: { takeoff: 8000, trip: 3000, landing: 5000 },
  navlog: [fix('EXIT', 1, 'LEAVE1'), fix('OLD', 2), fix('ENTRY', 3), fix('APP', 4, 'LAND1'), fix('BBBB', 5)]
    .map((point, i) => ({ ...point, distanceNm: 60, timeTotalSeconds: (i+1)*720, timeLegSeconds: 720, fuelRemaining: 7400-600*i })),
} };
const changes = resolveModification(flight, '  aaaa LEAVE1 EXIT   J3 ENTRY LAND1 bbbb ', query => {
  assert.deepEqual(query, { origin: 'AAAA', destination: 'BBBB', route: 'EXIT J3 ENTRY' });
  return { status: 'ready', points: [
    { ident: 'EXIT', lat: 0, lon: 1, viaAirway: 'DCT' },
    { ident: 'NEW', lat: 1, lon: 2, viaAirway: 'J3' },
    { ident: 'ENTRY', lat: 0, lon: 3, viaAirway: 'J3' },
  ] };
});
const keys = active => active.planned.navlog.map(f => f.ident);
const active = withProcedures(plan, null, null, changes);

test('MAP changes replace only the enroute fixes and preserve terminal joins and the original OFP', () => {
  assert.deepEqual(keys(active), ['EXIT', 'NEW', 'ENTRY', 'APP', 'BBBB']);
  assert.deepEqual(keys(plan), ['EXIT', 'OLD', 'ENTRY', 'APP', 'BBBB']);
  assert.equal(active.planned.navlog[1].viaAirway, 'J3');
  assert.equal(active.planned.navlog[2].timeLegSeconds, null);
  assert.equal(active.planned.navlog[2].fuelRemaining, 6200);
  assert.equal(active.planned.navlog[3].timeLegSeconds, 720);
  const departure = { fixes: [fix('FIRST', .5, 'SID'), fix('EXIT', 1, 'SID')] };
  const arrival = { fixes: [fix('ENTRY', 3, 'STAR'), fix('FINAL', 4.5, 'APP')] };
  const both = withProcedures(plan, departure, arrival, changes);
  assert.equal(navlogSource(both), 'DEP + MAP + ARR');
  assert.deepEqual(keys(both), ['FIRST', 'EXIT', 'NEW', 'ENTRY', 'FINAL', 'BBBB']);
  assert.deepEqual(keys(withProcedures(plan, departure, arrival)), ['FIRST', 'EXIT', 'OLD', 'ENTRY', 'FINAL', 'BBBB']);
});

test('modified LOG estimates distance, ETA and EFOB on the ground, preserves OFP comparisons and reanchors to checks', () => {
  const shape = navlogRows(active);
  const revised = navlogEstimates(active, shape);
  const nm = routeDistance(active);
  assert.ok(nm > 349 && nm < 351);
  assert.equal(revised.remainingNm, nm);
  assert.ok(Math.abs(revised.landingUnix - (1000 + nm*12)) < .01);
  assert.ok(Math.abs(revised.efob - (8000 - nm*10)) < .01);
  assert.equal(revised.rows[1].plannedUnix, null);
  assert.equal(revised.rows[1].fuelRemaining, undefined);
  assert.ok(revised.rows[1].correctedUnix > 1720 && revised.rows[1].predictedFuel < 7400);
  assert.equal(revised.rows[2].plannedUnix, 3160);
  const checked = navlogEstimates(active, shape, { 2: { manual: { fuelKg: 5500, simulatorUnix: 3500 } } });
  assert.equal(checked.landingUnix, 4940);
  assert.equal(checked.efob, 4300);
  const noData = { ...active, planned: { ...active.planned, fuel: {}, times: {} } };
  const unknown = navlogEstimates(noData, navlogRows(noData));
  assert.equal(unknown.landingUnix, null);
  assert.equal(unknown.efob, null);
});

test('direct legs are replaced even when the OFP labels missing terminal procedures DCT or NONE', () => {
  for (const placeholder of ['DCT', 'NONE']) {
    const filed = { flight: { ...flight, sid: placeholder, sidTransition: placeholder,
      star: placeholder, starTransition: placeholder }, planned: { ...plan.planned,
      navlog: [fix('AAAA', 0), fix('OLD', 1, placeholder), fix('END', 4, placeholder), fix('BBBB', 5)] } };
    const edit = { text: 'NEW', fixes: [fix('NEW', 2)] };
    const ids = active => active.planned.navlog.map(row => row.ident);
    assert.deepEqual(ids(withProcedures(filed, null, null, edit)), ['AAAA', 'NEW', 'BBBB']);
    const departure = { fixes: [fix('EXIT', .5, 'SID')] };
    assert.deepEqual(ids(withProcedures(filed, departure, null, edit)), ['AAAA', 'EXIT', 'NEW', 'BBBB']);
    assert.deepEqual(ids(filed), ['AAAA', 'OLD', 'END', 'BBBB']);
  }
});

test('a direct route with no filed airport row gets a destination, including across the date line', () => {
  const direct = withProcedures({ flight: { ...flight, originLongitude: 179, destinationLongitude: -179 },
    planned: { ...plan.planned, navlog: [fix('OLD', 1)] } }, null, null, { text: 'DCT', fixes: [] });
  assert.deepEqual(keys(direct), ['BBBB']);
  assert.ok(Math.abs(routeDistance(direct)-120) < .1);
});

test('revised flight state survives a restart and all displays follow the same revision and reversion', () => {
  let saved;
  const recorder = new NavlogRecorder(plan, null, data => { saved = structuredClone(data); });
  recorder.edit({ index: 2, timeSource: 'simulator', timeUnix: 2600, fuelKg: 5500 });
  recorder.setRoute(null, null, changes);
  recorder.changed();
  const restored = new NavlogRecorder(plan, saved);
  assert.equal(restored.signature, navlogSignature(active));
  assert.deepEqual(restored.modification, changes);
  assert.equal(restored.records[2].manual.fuelKg, 5500);
  const outputs = [];
  const sync = createNavlogSync({ show: p => outputs.push(keys(p)), warn() {} });
  const state = () => ({ flightId: '123', simulator: 'xplane', navlog: restored.result() });
  sync.setFlight(plan, '123', {}, state());
  assert.deepEqual(outputs, [keys(active)]);
  const service = new SimulatorService('xplane', {});
  service.navlog = restored;
  const revert = { action: 'revert', flightKey: navlogKey(plan), routeSignature: restored.signature, expectedRevision: 0 };
  assert.throws(() => service.editNavlog({ ...revert, expectedRevision: 8 }), /LOG changed/);
  service.editNavlog(revert);
  sync.observe(state());
  assert.deepEqual(outputs, [keys(active), keys(plan)]);
  assert.equal(restored.records[2].manual.fuelKg, 5500);
  assert.throws(() => service.editNavlog(revert), /route changed/);
  assert.equal(new NavlogRecorder(plan, { ...saved, ofpSignature: 'wrong' }).modification, null);
});

test('route edits reject lost checks, active Direct To, invalid text, missing data and invalid positions', () => {
  const recorder = new NavlogRecorder(plan);
  recorder.edit({ index: 1, timeSource: 'real', timeUnix: 2000, fuelKg: 7000 });
  assert.throws(() => recorder.setRoute(null, null, changes), /Recorded waypoint OLD/);
  assert.equal(recorder.signature, navlogSignature(plan));
  assert.equal(recorder.modification, null);
  const service = new SimulatorService('xplane', {});
  service.navlog = recorder;
  recorder.directTo(2, { ...fix('NOW', 2.2), onGround: false });
  assert.throws(() => service.editNavlog({ action: 'modify', flightKey: recorder.key, routeSignature: recorder.signature,
    expectedRevision: recorder.revision, text: 'DCT' }), /Cancel Direct/);
  for (const bad of [null, 8, '', '  ', 'A'.repeat(1201)]) assert.throws(() => resolveModification(flight, bad), /Enter a route/);
  assert.throws(() => resolveModification(flight, 'AAA', () => ({status:'missing'})), /Install/);
  assert.throws(() => resolveModification(flight, 'AAA', () => ({status:'invalid', error:'Unknown airway'})), /Unknown airway/);
  assert.throws(() => resolveModification(flight, 'AAA', () => ({status:'ready', points:[{ident:'AAA',lat:91,lon:1}]})), /Invalid waypoint/);
});

test('airborne estimates follow the modified route from the aircraft and keep measured events separate', () => {
  const log = new NavlogRecorder(plan);
  log.setRoute(null, null, changes);
  log.progress = 1.5;
  log.trendKgPerHour = 3000;
  const snapshot = { flightId: 'id', live: { flightKey: log.key, simulatorUnix: 4000, clockUnix: 4000, events: {} },
    latest: { latitude: 0, longitude: 2.5, onGround: false, fuelKg: 6300, groundSpeedMps: 154.333 },
    navlog: log.result() };
  const summary = withRouteSummary(plan, 'id', snapshot, true);
  assert.ok(Math.abs(summary.routeEstimates.remainingNm-150) < .1);
  assert.ok(Math.abs(summary.routeEstimates.efob-4800) < 1);
  assert.ok(Math.abs(summary.routeEstimates.landingUnix-5800) < 1);
  assert.equal(summary.live.etaUnix, summary.routeEstimates.landingUnix + 300);
  assert.equal(snapshot.live.etaUnix, undefined);
});
