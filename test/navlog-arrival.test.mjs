import test from 'node:test';
import assert from 'node:assert/strict';
import { NavlogRecorder } from '../src/navlog.mjs';
import { resolveArrival, resolveDeparture } from '../src/navlog-procedures.mjs';
import { arrivalSummary, withArrival, withProcedures } from '../public/navlog-procedures.js';
import { navlogKey, navlogRows, navlogSignature, navlogSource } from '../public/navlog-model.js';
import { createNavlogSync } from '../public/navlog-sync.js';

const fix = (ident, longitude, viaAirway) => ({ ident, latitude: 0, longitude, viaAirway });
const plan = {
  flight: { origin: 'ORIG', destination: 'DEST', airline: { callsign: 'TEST123' },
    originLatitude: 0, originLongitude: 0, destinationLatitude: 0, destinationLongitude: 1,
    sid: 'SID1', arrivalRunway: '09', star: 'OLD1', starTransition: 'WEST', arrivalApproach: 'ILS Y' },
  planned: { times: { offBlockUnix: 1000 }, weightUnit: 'kg', navlog: [
    fix('OUT', .1, 'SID1'), fix('LOOP', .2, 'OLD1'), fix('ENRT', .4, 'J1'), fix('JOIN', .5, 'J1'),
    fix('OLD', .6, 'WEST'), fix('TURN', .7, 'STAR'),
    { ...fix('FAF', .9, 'ILS Y 09'), timeTotalSeconds: 700, timeLegSeconds: 200, fuelRemaining: 1500,
      trackMagDeg: 91, moraFt: 3400, distanceNm: 12 },
    fix('RW09', .98, 'APP'), fix('DEST', 1, 'ILS Y'),
  ] },
};
const leg = (ident, lon, type = 'TF') => ({ ident, type, at: [lon, 0], connect: type === 'TF' });
const clearance = { rwy: '27', star: 'NEW2', trans: 'NORTH', app: 'ILS 27', via: 'EAST' };
const arrival = resolveArrival(plan.flight, clearance, () => ({
  status: 'ready', unresolved: [], runway: { ident: '27', ends: [[1.02, 0], [.98, 0]] },
  paths: [
    { kind: 'transition', label: 'NORTH', legs: [leg('ENRT', .4), leg('JOIN', .5), leg('ENTRY', .55)] },
    { kind: 'star', label: 'NEW2', legs: [leg('ENTRY', .5501, 'IF'), leg('VECT', .6, 'VM'), leg('BEND', .65)] },
    { kind: 'approach-transition', label: 'EAST', legs: [leg('BEND', .65), leg('IAF', .8)] },
    { kind: 'approach', label: 'ILS 27', legs: [leg('IAF', .8), leg('FAF', .9), leg('RW27', 1.02), leg('DEST', 1)] },
  ],
  missed: [leg('MISSED', 1.1)],
}));
const departure = resolveDeparture(plan.flight, { sid: 'RV' });
const ids = p => p.planned.navlog.map(f => f.ident);
const active = withArrival(plan, arrival);

test('arrival joins once, replaces only the filed tail and keeps comparisons without stale inbound legs', () => {
  assert.deepEqual(ids(active), ['OUT', 'LOOP', 'ENRT', 'JOIN', 'ENTRY', 'BEND', 'IAF', 'FAF', 'RW27', 'DEST']);
  const rows = navlogRows(active);
  assert.deepEqual(rows.slice(4).map(f => f.stage), ['STAR TRANS', 'STAR', 'APP VIA', 'APP', 'RWY', 'ARR']);
  assert.deepEqual(rows.slice(4).map(f => f.viaAirway), ['NORTH', 'NEW2', 'EAST', 'ILS 27', 'ILS 27', 'RWY 27']);
  assert.equal(rows[3].viaAirway, 'J1');
  assert.equal(rows[4].fuelRemaining, undefined);
  assert.equal(rows[7].fuelRemaining, 1500);
  assert.equal(rows[7].timeTotalSeconds, 700);
  for (const key of ['trackMagDeg', 'moraFt', 'timeLegSeconds']) assert.equal(rows[7][key], null);
  assert.ok(Math.abs(rows[7].distanceNm - 6) < .01);
  assert.ok(Math.abs(rows[7].distanceToGoNm - 7.2) < .02);
  assert.equal(rows[8].distanceToGoNm, 0);
  assert.equal(rows[9].distanceToGoNm, 0);
  assert.equal(arrivalSummary(arrival), 'NORTH NEW2 · VIA EAST · ILS 27');
  assert.equal(plan.planned.navlog[6].distanceNm, 12);
  assert.equal(withArrival(plan, null), plan);
  const noAirport = { ...plan, planned: { ...plan.planned, navlog: plan.planned.navlog.slice(0, -1) } };
  const last = navlogRows(withArrival(noAirport, arrival)).at(-1);
  assert.equal(last.ident, 'RW27');
  assert.equal(last.distanceToGoNm, 0);
});

test('blank fields inherit the OFP, a runway change drops the filed approach and NONE remains explicit', () => {
  const unexpected = () => assert.fail('Unexpected lookup');
  assert.equal(resolveArrival(plan.flight, {}, unexpected), null);
  assert.equal(resolveArrival(plan.flight, { rwy: '09', star: 'old1', app: 'ILS Y 09' }, unexpected), null);
  for (const [input, expected] of [
    [{ rwy: '27' }, ['27', 'OLD1', 'WEST', '', '']],
    [{ star: 'new2' }, ['09', 'NEW2', '', 'ILS Y', '']],
    [{ trans: ' north ' }, ['09', 'OLD1', 'NORTH', 'ILS Y', '']],
    [{ trans: 'NONE', via: 'NONE' }, ['09', 'OLD1', 'NONE', 'ILS Y', 'NONE']],
    [{ app: 'RNAV 09', via: 'IAF' }, ['09', 'OLD1', 'WEST', 'RNAV 09', 'IAF']],
    [{ star: 'NONE', trans: 'WEST', app: 'NONE', via: 'IAF' }, ['09', 'NONE', '', 'NONE', '']],
  ]) {
    assert.throws(() => resolveArrival(plan.flight, input, query => {
      assert.equal(query.side, 'arrival');
      assert.deepEqual([query.runway, query.procedure, query.transition, query.approach, query.via], expected);
      return { status: 'ready', unresolved: ['UNKNOWN'] };
    }), /No arrival legs for UNKNOWN/);
  }
  for (const bad of [null, [], { star: false }, { via: 'A'.repeat(41) }, { app: {} }]) {
    assert.throws(() => resolveArrival(plan.flight, bad, unexpected), /Invalid arrival/);
  }
  assert.throws(() => resolveArrival(plan.flight, clearance, () => ({ status: 'missing' })), /Little Navmap/);
  assert.throws(() => resolveArrival(plan.flight, clearance, () => { throw Error('closed'); }), /Little Navmap/);
});

test('DEP and ARR can each be changed, restored and undone while retaining enroute and destination checks', () => {
  const recorder = new NavlogRecorder(plan);
  recorder.edit({ index: 2, timeSource: 'simulator', timeUnix: 1800, fuelKg: 7000 });
  recorder.edit({ index: 8, timeSource: 'real', timeUnix: 2000, fuelKg: 1400 });
  recorder.setRoute(departure);
  recorder.setRoute(departure, arrival);
  const both = withProcedures(plan, departure, arrival);
  assert.equal(navlogSource(both), 'DEP + ARR');
  assert.equal(recorder.signature, navlogSignature(both));
  assert.equal(recorder.records[1].manual.fuelKg, 7000);
  assert.equal(recorder.records[8].manual.fuelKg, 1400);
  const saved = structuredClone(recorder.export());
  const restored = new NavlogRecorder(plan, saved);
  assert.deepEqual(restored.export(), saved);
  restored.setRoute(null);
  assert.equal(restored.signature, navlogSignature(active));
  assert.deepEqual(restored.result().arrival, arrival);
  restored.setRoute(null, null);
  assert.equal(restored.signature, navlogSignature(plan));
  assert.equal(restored.records[2].manual.fuelKg, 7000);
  assert.equal(restored.records[8].manual.fuelKg, 1400);
  const damaged = new NavlogRecorder(plan, { ...saved, arrival: { fixes: [null] } });
  assert.equal(damaged.arrival, null);
  assert.deepEqual(damaged.records, {});
});

test('NO STAR and NO APP can remove generic OFP labels, and vectors alone cannot replace an arrival', () => {
  const flight = { ...plan.flight, star: null, starTransition: null, arrivalRunway: null, arrivalApproach: null };
  const filed = { flight, planned: { navlog: [fix('ENRT', .4, 'DCT'), fix('OLD', .6, 'STAR'), fix('FAF', .9, 'APP')] } };
  const none = resolveArrival(flight, { star: 'NONE', app: 'NONE' }, () => assert.fail('Unexpected lookup'));
  assert.deepEqual(ids(withArrival(filed, none)), ['ENRT']);
  assert.equal(arrivalSummary(none), 'NO STAR · NO APP');
  assert.throws(() => resolveArrival(flight, { star: 'VECTOR', rwy: '27' }, () => ({
    status: 'ready', unresolved: [], runway: { ident: '27', ends: [[1.02, 0], [.98, 0]] },
    paths: [{ kind: 'star', label: 'VECTOR', legs: [leg('VECT', .6, 'VM')] }],
  })), /No fixed waypoints for VECTOR/);
});

test('new STAR waypoints participate in live passage detection and protect the sensed record on Undo', () => {
  const recorder = new NavlogRecorder(plan);
  recorder.setRoute(null, arrival);
  const update = (t, longitude) => recorder.update({
    simTimeSec: t, receivedAtMs: 1000000 + t * 1000, onGround: false,
    latitude: 0, longitude, fuelKg: 5000, groundSpeedMps: 200,
  }, { simulatorUnix: 1800 + t, realUnix: 2000 + t });
  update(0, .54);
  assert.equal(recorder.result().targetIndex, 4);
  update(10, .56);
  assert.equal(recorder.records[4].sensed.simulatorUnix, 1805);
  assert.equal(recorder.result().targetIndex, 5);
  assert.throws(() => recorder.setRoute(null, null), /Recorded waypoint ENTRY/);
  assert.equal(recorder.result().signature, navlogSignature(active));
});

test('a later occurrence of an enroute fix cannot take its check when changing or undoing an arrival', () => {
  const recorder = new NavlogRecorder(plan);
  recorder.edit({ index: 1, timeSource: 'real', timeUnix: 1700, fuelKg: 8000 });
  recorder.setRoute(null, { ...arrival, fixes: [fix('LOOP', .2, 'NEW2'), ...arrival.fixes.slice(-2)] });
  assert.equal(recorder.records[1].manual.fuelKg, 8000);
  assert.equal(recorder.records[4], undefined);
  recorder.setRoute(null, null);
  assert.equal(recorder.records[1].manual.realUnix, 1700);
});

test('a changed STAR keeps the Direct to origin, remaps skips and refuses to discard targets or records', () => {
  const recorder = new NavlogRecorder(plan);
  const aircraft = { latitude: 0, longitude: .3, receivedAtMs: 2000 };
  recorder.progress = 1.5;
  recorder.directTo(6, aircraft);
  recorder.setRoute(null, arrival);
  assert.equal(recorder.route.direct.targetIndex, 7);
  assert.equal(recorder.route.direct.fromProgress, 1.5);
  assert.equal(recorder.route.holdUntilIndex, 7);
  assert.deepEqual(Object.keys(recorder.route.skipped), ['0', '1', '2', '3', '4', '5', '6']);
  recorder.cancelDirect();
  assert.deepEqual(recorder.route.skipped, {});
  recorder.directTo(4, aircraft);
  assert.throws(() => recorder.setRoute(null, null), /Cancel Direct to/);
  recorder.cancelDirect();
  recorder.edit({ index: 4, timeSource: 'real', timeUnix: 2000, fuelKg: 4800 });
  const saved = structuredClone(recorder.export());
  assert.throws(() => recorder.setRoute(null, null), /Recorded waypoint ENTRY/);
  assert.deepEqual(recorder.export(), saved);
});

const snapshot = (dep = null, arr = null) => ({
  simulator: 'xplane', flightId: 'A', navlog: { flightKey: navlogKey(plan),
    signature: navlogSignature(withProcedures(plan, dep, arr)), departure: dep, arrival: arr },
});

test('saved ARR and DEP restore independently, arrival errors survive DEP edits and stale responses are ignored', async () => {
  const sent = [], views = [], warnings = {};
  let dep, arr, release;
  const sync = createNavlogSync({
    warn: (msg, side) => { warnings[side] = msg; },
    show: p => views.push(navlogSource(p)), apply: state => sync.observe(state),
    fetcher: async (_, options) => {
      const body = JSON.parse(options.body);
      sent.push(body.action);
      if (body.action === 'departure') dep = body.clearance.sid ? departure : null;
      else {
        if (body.clearance.star === 'BAD') return Response.json({ error: 'Bad STAR' }, { status: 400 });
        if (body.clearance.star === 'SLOW') await new Promise(resolve => { release = resolve; });
        arr = body.clearance.star ? arrival : null;
      }
      return Response.json(snapshot(dep, arr));
    },
  });
  sync.setFlight(plan, 'A', { departure: { sid: 'RV' }, arrival: clearance }, snapshot());
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, ['departure', 'arrival']);
  assert.deepEqual(views, ['OFP', 'DEP', 'DEP + ARR']);
  await sync.select('arrival', { star: 'BAD' });
  await sync.select('departure', {});
  assert.match(warnings.arrival, /Bad STAR/);
  assert.equal(views.at(-1), 'ARR');
  sync.select('arrival', { star: 'SLOW' });
  await Promise.resolve();
  sync.select('departure', { sid: 'RV' });
  const undo = sync.select('arrival', {});
  release();
  await undo;
  assert.equal(views.at(-1), 'DEP');
  assert.equal(warnings.arrival, '');
  sync.setFlight(plan, 'A', { arrival: { star: 'BAD' } }, snapshot(departure, arrival));
  assert.match(warnings.arrival, /LOG still uses .*NEW2.*ARR/);
  const pending = sync.select('arrival', { star: 'SLOW' });
  await Promise.resolve();
  sync.observe({ ...snapshot(null, arrival), simulator: 'msfs' });
  release();
  await pending;
  assert.equal(views.at(-1), 'ARR');
  assert.match(warnings.arrival, /Check the ARR clearance/);
});
