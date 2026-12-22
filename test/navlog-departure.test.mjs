import test from 'node:test';
import assert from 'node:assert/strict';
import { XPlaneService } from '../src/xplane.mjs';
import { NavlogRecorder } from '../src/navlog.mjs';
import { resolveDeparture } from '../src/navlog-procedures.mjs';
import { withDeparture } from '../public/navlog-procedures.js';
import { navlogKey, navlogRows, navlogSignature } from '../public/navlog-model.js';
import { createNavlogSync } from '../public/navlog-sync.js';

const fix = (ident, longitude, viaAirway) => ({ ident, latitude: 0, longitude, viaAirway });
const plan = {
  flight: { origin: 'TEST', destination: 'DEST', airline: { callsign: 'TEST123' }, departureRunway: '07L',
    originLatitude: 0, originLongitude: 0, destinationLatitude: 0, destinationLongitude: 1,
    sid: 'OLD1', sidTransition: 'WEST' },
  planned: { times: { offBlockUnix: 1000 }, weightUnit: 'kg', navlog: [
    fix('OLD', .01, 'SID'), fix('W', .04, 'OLD1'),
    { ...fix('JOIN', .06, 'WEST'), timeTotalSeconds: 100, distanceNm: 12, fuelRemaining: 9876, trackMagDeg: 42 },
    fix('KEEP', .1, 'J1'), fix('OLD', .45, 'OLD1'), fix('DEST', 1, 'STAR'),
  ] },
};
const leg = (ident, lon, type = 'TF') => ({ ident, at: [lon, 0], type, connect: type === 'TF' });
const clearance = { sid: ' new2 ', trans: 'north' };
const selection = resolveDeparture(plan.flight, clearance, query => {
  assert.equal(query.runway, '07L');
  assert.equal(query.procedure, 'NEW2');
  assert.equal(query.transition, 'NORTH');
  return { status: 'ready', unresolved: [], paths: [
    { kind: 'sid', label: 'NEW2', legs: [leg('RW07L', 0), leg('TURN', .01), leg('VEC', .02, 'VM')] },
    { kind: 'transition', label: 'NORTH', legs: [leg('TURN', .01, 'IF'), leg('JOIN', .0601)] },
  ] };
});
const active = withDeparture(plan, selection);
const ids = p => p.planned.navlog.map(f => f.ident);
const sample = (t, longitude) => ({ simTimeSec: t, receivedAtMs: 1000000 + t * 1000, onGround: false,
  latitude: 0, longitude, fuelKg: 9000, groundSpeedMps: 250 });

test('SID and TRANS replace just the leading OFP procedure and preserve the common exit once', () => {
  assert.deepEqual(ids(active), ['TURN', 'JOIN', 'KEEP', 'OLD', 'DEST']);
  const rows = navlogRows(active);
  assert.deepEqual(rows.map(f => f.viaAirway), ['NEW2', 'NORTH', 'J1', 'OLD1', 'STAR']);
  assert.equal(rows[0].fuelRemaining, undefined);
  assert.equal(rows[1].fuelRemaining, 9876);
  assert.equal(rows[1].stage, 'TRANS');
  assert.equal(rows[1].timeTotalSeconds, 100);
  assert.ok(Math.abs(rows[1].distanceNm - 3) < .01);
  assert.equal(rows[1].trackMagDeg, null);
  assert.equal(rows[1].timeLegSeconds, null);
  assert.equal(rows[2].index, 2);
  assert.deepEqual(ids(plan), ['OLD', 'W', 'JOIN', 'KEEP', 'OLD', 'DEST']);
  assert.equal(plan.planned.navlog[2].distanceNm, 12);
  assert.equal(withDeparture(plan, null), plan);
});

test('removing a SID never assigns cumulative OFP time to the new first leg', () => {
  const first = { ...fix('KEEP', .1, 'J1'), timeTotalSeconds: 240, timeLegSeconds: 140 };
  const route = { ...plan, planned: { ...plan.planned, navlog: [...plan.planned.navlog.slice(0, 3), first] } };
  const [row] = navlogRows(withDeparture(route, resolveDeparture(plan.flight, { sid: 'RV' })));
  assert.equal(row.timeTotalSeconds, 240);
  assert.equal(row.timeLegSeconds, null);
});

test('SID joins on the first enroute fix by coordinates, keeps airports and ignores later reused labels', () => {
  const withOrigin = { ...plan, planned: { ...plan.planned, navlog: [
    fix('TEST', 0), fix('RW07L', .001), fix('OLD', .01, 'OLD1'), fix('JOIN', .06, 'DCT'),
    fix('OTHER', .1, 'OLD1'), fix('DEST', 1),
  ] } };
  assert.deepEqual(ids(withDeparture(withOrigin, selection)), ['TEST', 'TURN', 'JOIN', 'OTHER', 'DEST']);
  const distant = { ...selection, fixes: [fix('JOIN', .99, 'NEW2')] };
  assert.deepEqual(ids(withDeparture(withOrigin, distant)), ['TEST', 'JOIN', 'JOIN', 'OTHER', 'DEST']);
  assert.deepEqual(ids(withDeparture({ ...plan, planned: { navlog: [] } }, selection)), ['TURN', 'JOIN']);
});

test('a shared transition tail joins once without swallowing a later repeated fix or its checks', () => {
  const approach = { ...plan, planned: { ...plan.planned, navlog: [
    fix('OLD', .01, 'SID'), fix('TURN', .01, 'DCT'), fix('JOIN', .06, 'J1'),
    fix('KEEP', .1, 'J1'), fix('JOIN', .06, 'J2'), fix('DEST', 1),
  ] } };
  const rec = new NavlogRecorder(approach);
  rec.edit({ index: 4, timeSource: 'simulator', timeUnix: 1800, fuelKg: 7000 });
  rec.setRoute(selection);
  assert.deepEqual(rec.fixes.map(f => f.ident), ['TURN', 'JOIN', 'KEEP', 'JOIN', 'DEST']);
  assert.equal(rec.records[3].manual.fuelKg, 7000);
  assert.equal(rec.records[1], undefined);
  rec.setRoute(null);
  assert.equal(rec.records[4].manual.fuelKg, 7000);
});

test('inherited OFP, radar vectors, no SID, no transition and unresolved navdata stay distinct', () => {
  const select = c => resolveDeparture(plan.flight, c, () => assert.fail('Unexpected navdata lookup'));
  assert.equal(select({}), null);
  assert.equal(select({ sid: 'old1' }), null);
  assert.equal(resolveDeparture({ ...plan.flight, sidTransition: null }, { sid: 'OLD1', trans: 'NONE' }), null);
  for (const sid of ['RV', 'NONE']) {
    const departure = select({ sid, trans: 'WEST' });
    assert.equal(departure.trans, '');
    assert.deepEqual(ids(withDeparture(plan, departure)), ['KEEP', 'OLD', 'DEST']);
  }
  for (const [c, trans] of [[{ trans: 'NONE' }, 'NONE'], [{ rwy: '25R' }, 'WEST'], [{ sid: 'NEW2' }, '']]) {
    assert.throws(() => resolveDeparture(plan.flight, c, q => {
      assert.equal(q.transition, trans);
      return { status: 'ready', unresolved: ['MISSING'] };
    }), /No departure legs/);
  }
  assert.throws(() => resolveDeparture(plan.flight, clearance, () => ({ status: 'missing' })), /Little Navmap/);
  assert.throws(() => resolveDeparture(plan.flight, { sid: 'A'.repeat(41) }), /Invalid/);
  assert.throws(() => resolveDeparture(plan.flight, []), /Invalid/);
  assert.throws(() => resolveDeparture(plan.flight, clearance, () => { throw new Error('database closed'); }), /Little Navmap/);
});

test('new SID fixes participate in live passage, checks, persistent recovery and route isolation', () => {
  const rec = new NavlogRecorder(plan);
  rec.edit({ index: 3, timeSource: 'simulator', timeUnix: 2000, fuelKg: 8765 });
  rec.setRoute(selection);
  assert.equal(rec.records[2].manual.fuelKg, 8765);
  assert.equal(rec.signature, navlogSignature(active));
  assert.equal(rec.result().flightKey, navlogKey(plan));
  rec.update(sample(0, 0), { simulatorUnix: 1000, realUnix: 1200 });
  assert.equal(rec.result().targetIndex, 0);
  rec.update(sample(10, .02), { simulatorUnix: 1010, realUnix: 1210 });
  assert.equal(rec.records[0].sensed.simulatorUnix, 1005);
  assert.equal(rec.result().targetIndex, 1);
  const saved = structuredClone(rec.export());
  const restored = new NavlogRecorder(plan, saved);
  assert.deepEqual(restored.export(), saved);
  assert.throws(() => restored.setRoute(null), /Recorded waypoint TURN/);
  assert.deepEqual(restored.export(), saved);
  const other = new NavlogRecorder({ ...plan, planned: { ...plan.planned, navlog: [fix('OTHER', 1)] } }, saved);
  assert.equal(other.departure, null);
  assert.deepEqual(other.records, {});
  const damaged = new NavlogRecorder(plan, { ...saved, departure: { ...saved.departure, fixes: [null] } });
  assert.equal(damaged.signature, navlogSignature(plan));
  assert.deepEqual(damaged.records, {});
  const incomplete = new NavlogRecorder(plan, { ...saved, departure: { ...saved.departure, fixes: [] } });
  assert.equal(incomplete.departure, null);
});

test('downstream Direct to and manual checks follow their fixes through SID changes and undo', () => {
  const rec = new NavlogRecorder(plan);
  rec.directTo(3, sample(0, 0));
  rec.setRoute(selection);
  assert.equal(rec.route.direct.targetIndex, 2);
  assert.equal(rec.route.holdUntilIndex, 2);
  assert.deepEqual(Object.keys(rec.route.skipped), ['0', '1']);
  rec.setRoute(null);
  assert.equal(rec.route.direct.targetIndex, 3);
  assert.deepEqual(Object.keys(rec.route.skipped), ['0', '1', '2']);
  rec.cancelDirect();
  assert.deepEqual(rec.route.skipped, {});
  rec.directTo(0, sample(0, 0));
  assert.throws(() => rec.setRoute(selection), /Direct to/);
  rec.cancelDirect();
  rec.edit({ index: 2, timeSource: 'real', timeUnix: 3000, fuelKg: 9999 });
  rec.setRoute(selection);
  assert.equal(rec.records[1].manual.realUnix, 3000);
  rec.setRoute(null);
  assert.equal(rec.records[2].manual.realUnix, 3000);
});

test('the bridge validates departure against the OFP, edits against the active route and preserves the live flight', () => {
  const xp = new XPlaneService();
  xp.setPlan(plan);
  const live = xp.live;
  const body = { action: 'departure', clearance: { sid: 'RV' }, flightKey: navlogKey(plan), routeSignature: navlogSignature(plan) };
  assert.throws(() => xp.editNavlog({ ...body, routeSignature: 'stale' }), /route changed/);
  xp.editNavlog(body);
  const { signature, departure } = xp.state().navlog;
  assert.equal(signature, navlogSignature(withDeparture(plan, departure)));
  assert.equal(departure.sid, 'RV');
  assert.throws(() => xp.editNavlog({ ...body, action: 'resume' }), /route changed/);
  xp.editNavlog({ ...body, action: undefined, routeSignature: signature, index: 0, timeSource: 'real', timeUnix: 1500, fuelKg: null });
  xp.setPlan(structuredClone(plan));
  assert.equal(xp.live, live);
  assert.equal(xp.state().navlog.departure.sid, 'RV');
  xp.editNavlog({ ...body, clearance: { sid: '' } });
  assert.equal(xp.state().navlog.records[3].manual.realUnix, 1500);
  assert.equal(xp.state().navlog.departure, null);
});

const snapshot = (departure = null) => ({
  simulator: 'xplane', flightId: 'A', navlog: { flightKey: navlogKey(plan),
    signature: navlogSignature(withDeparture(plan, departure)), departure },
});

test('a saved bridge departure loads once and stale snapshots cannot replace it or close open LOG checks', () => {
  const views = [];
  const sync = createNavlogSync({ show: p => views.push(p), warn() {}, fetcher: () => assert.fail() });
  sync.setFlight(plan, 'A', {}, snapshot(selection));
  sync.observe(snapshot(structuredClone(selection)));
  sync.observe({ ...snapshot(), flightId: 'other' });
  sync.observe({ ...snapshot(), navlog: { ...snapshot().navlog, signature: 'unrelated' } });
  assert.deepEqual(views, [active]);
  sync.observe(snapshot());
  assert.deepEqual(views, [active, plan]);
});

test('a different saved DEP clearance on reload warns without replacing the last valid route', () => {
  const views = [], warnings = [];
  const sync = createNavlogSync({ show: p => views.push(p), warn: (m, side) => { if (side === 'departure') warnings.push(m); }, fetcher: () => assert.fail() });
  sync.setFlight(plan, 'A', { departure: { sid: 'BAD' } }, snapshot(selection));
  assert.match(warnings.at(-1), /LOG still uses NEW2/);
  assert.deepEqual(views, [active]);
  sync.setFlight(plan, 'A', { departure: clearance }, snapshot(selection));
  assert.equal(warnings.at(-1), '');
});

test('rapid SID changes and undo apply the latest response only, and never leak into a new flight', async () => {
  const applied = [], sent = [], warnings = [];
  let release;
  const sync = createNavlogSync({ show() {}, warn: message => warnings.push(message), apply: value => applied.push(value),
    fetcher: async (url, options) => {
      assert.equal(url, '/api/xplane/navlog');
      const body = JSON.parse(options.body);
      assert.equal(body.routeSignature, navlogSignature(plan));
      sent.push(body.clearance.sid);
      if (body.clearance.sid === 'BAD') return Response.json({ error: 'Missing SID' }, { status: 400 });
      if (body.clearance.sid) await new Promise(resolve => { release = resolve; });
      return Response.json(snapshot(body.clearance.sid ? selection : null));
    } });
  sync.setFlight(plan, 'A', {}, snapshot());
  sync.select('departure', clearance);
  await Promise.resolve();
  sync.select('departure', { sid: 'RV' });
  const undo = sync.select('departure', { sid: '' });
  release();
  await undo;
  assert.deepEqual(sent, [clearance.sid, '']);
  assert.deepEqual(applied, [snapshot()]);
  await sync.select('departure', { sid: 'BAD' });
  assert.match(warnings.at(-1), /LOG unchanged.*Missing SID/);
  const pending = sync.select('departure', clearance);
  await Promise.resolve();
  sync.setFlight(null);
  release();
  await pending;
  assert.deepEqual(applied, [snapshot()]);
  assert.equal(warnings.at(-1), '');
});
