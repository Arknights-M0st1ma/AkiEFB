import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSimBrief } from '../src/simbrief.mjs';
import { isCoordinate, routeContext } from '../public/procedure-corridor.js';

const point = (ident, viaAirway = 'DCT', latitude = 40, longitude = 110) => ({ ident, viaAirway, latitude, longitude });
const plan = (route, navlog, flight = {}) => ({ flight: { route, ...flight }, planned: { navlog } });
const dep = (ofp, rows) => routeContext(ofp, 'departure', rows);
const arr = (ofp, rows) => routeContext(ofp, 'arrival', rows);
const sids = [{ sid: 'EAST2', transitions: ['BRANCH', 'ALPHA'] }];
const stars = [{ star: 'WEST3', transitions: ['VIA', 'BRAVO'] }];

test('SimBrief import keeps terminal fields ahead of route hints and excludes procedure legs from cruise direction', () => {
  const ofp = parseSimBrief({
    fetch: { status: 'Success' },
    origin: { icao_code: 'RJTT' }, destination: { icao_code: 'RJCC' },
    general: {
      sid_ident: 'east2', sid_trans: 'branch', star_ident: 'west3', star_trans: 'via',
      route: 'RJTT/34R N0440F310 EAST2.ALPHA Y10 BRAVO.WEST3 RJCC/01L',
    },
    navlog: { fix: [
      ['RJTT'], ['RW34R'], ['BRANCH', 'EAST2'], ['ALPHA', 'BRANCH'], ['TOC'],
      ['MID', 'Y10'], ['TOD'], ['BRAVO', 'Y10'], ['VIA', 'VIA'], ['END', 'WEST3'], ['RJCC'],
    ].map(([ident, via_airway], i) => ({ ident, via_airway, pos_lat: String(35 + i), pos_long: '140' })) },
  });
  const before = structuredClone(ofp);
  const adjacent = { ident: 'MID', lat: 40, lon: 140 };
  assert.deepEqual(dep(ofp, sids), {
    procedure: 'EAST2', transition: 'BRANCH', anchor: { ident: 'ALPHA', lat: 38, lon: 140, role: 'exit' }, adjacent,
  });
  assert.deepEqual(arr(ofp, stars), {
    procedure: 'WEST3', transition: 'VIA', anchor: { ident: 'BRAVO', lat: 42, lon: 140, role: 'entry' }, adjacent,
  });
  assert.deepEqual(ofp, before);
});

test('fallback to ICAO field 15 ignores callsign, alternates, remarks and speed changes', () => {
  const ofp = plan(null, [point('ALPHA'), point('MID', 'UL620'), point('BRAVO', 'UL620')]);
  ofp.atcFlightPlan = '(FPL-N1234-IS\n-B77W/H-SDE2/S\n-VHHH0115\n-M082F350 EAST2.ALPHA UL620\n' +
    'BRAVO/K0840S1010 WEST3\n-KJFK1430 EAST2\n-RMK/WEST3 DCT OTHER)';
  const outbound = dep(ofp, sids), inbound = arr(ofp, stars);
  assert.equal(outbound.procedure, 'EAST2');
  assert.equal(outbound.transition, 'ALPHA');
  assert.equal(outbound.anchor.ident, 'ALPHA');
  assert.equal(inbound.procedure, 'WEST3');
  assert.equal(inbound.transition, 'BRAVO');
  assert.equal(inbound.anchor.ident, 'BRAVO');
  ofp.flight.route = 'ALPHA UL620 BRAVO';
  assert.deepEqual(dep(ofp, sids), outbound);
  assert.deepEqual(arr(ofp, stars), inbound);
});

test('dotted procedure tokens require the exact branch under that procedure and the correct side', () => {
  const ofp = plan('EAST2.BRANCH ALPHA DCT BRAVO VIA.WEST3', [point('ALPHA'), point('BRAVO')]);
  assert.equal(dep(ofp, sids).transition, 'BRANCH');
  assert.equal(arr(ofp, stars).transition, 'VIA');
  assert.equal(dep(ofp, [{ sid: 'EAST2' }, { sid: 'EAST3', transitions: ['BRANCH'] }]).transition, '');
  assert.equal(dep(ofp, [{ sid: 'EAST3' }]).procedure, '');
  assert.equal(arr(ofp, [{ star: 'EAST2' }]).procedure, '');
});

test('an internal transition waypoint never replaces the last SID fix or first STAR fix', () => {
  const ofp = plan('EAST2.BRANCH DCT VIA.WEST3', [
    point('BRANCH', 'EAST2'), point('ALPHA', 'BRANCH'), point('BRAVO'), point('VIA', 'VIA'), point('END', 'WEST3'),
  ]);
  assert.equal(dep(ofp, sids).anchor.ident, 'ALPHA');
  assert.equal(arr(ofp, stars).anchor.ident, 'BRAVO');
});

test('coordinate anchors support degrees, minutes, both hemispheres and an optional slash', () => {
  const ofp = plan('N0450F310 DCT 5030N/02045W DCT 04S110E', []);
  const west = { ident: '5030N02045W', lat: 50.5, lon: -20.75 };
  const east = { ident: '04S110E', lat: -4, lon: 110 };
  assert.deepEqual(dep(ofp).anchor, { ...west, role: 'exit' });
  assert.deepEqual(dep(ofp).adjacent, east);
  assert.deepEqual(arr(ofp).anchor, { ...east, role: 'entry' });
  assert.deepEqual(arr(ofp).adjacent, west);
  ofp.planned.navlog = [point('PLOT', 'DCT', 50.5, -20.75), point('NEXT')];
  assert.equal(dep(ofp).anchor.ident, west.ident);
  assert.equal(dep(ofp).adjacent.ident, 'NEXT');
  assert.equal(isCoordinate('5030N/02045W'), true);
  assert.equal(isCoordinate('04S110E'), true);
  for (const invalid of ['5060N02045W', '90N181W', '9001S15000E']) {
    assert.equal(isCoordinate(invalid), false);
    assert.equal(dep(plan(invalid, [])).anchor, null);
  }
});

test('DCT and airway designators are not evidence of a SID or STAR, remote homonyms are ignored', () => {
  const ofp = plan('DCT DUP UL620 END DCT', [
    point('DUP', 'DCT', 5), point('NEXT', 'UL620'), point('DUP', 'UL620', 45), point('END', 'UL620'),
  ]);
  assert.equal(dep(ofp, [{ sid: 'DUP' }]).procedure, '');
  assert.equal(dep(ofp).anchor.lat, 5);
  assert.equal(arr(ofp).anchor.ident, 'END');
  assert.equal(arr(ofp).procedure, '');
  ofp.planned.navlog.shift();
  assert.equal(dep(ofp).anchor, null);
  ofp.flight.route = 'UL620 NEXT DUP UL620';
  assert.equal(dep(ofp).anchor.ident, 'NEXT');
  assert.equal(arr(ofp).anchor, null);
});

test('text-only DCT and airway endpoints retain names without invented positions or intermediate tracks', () => {
  for (const route of ['DCT ALPHA DCT BRAVO DCT', 'N0440F320 ALPHA Y1 BRAVO/N0420A090', 'EAST2.ALPHA UL620 BRAVO.WEST3']) {
    const ofp = plan(route, []);
    assert.deepEqual(dep(ofp, sids).anchor, { ident: 'ALPHA', lat: null, lon: null, role: 'exit' });
    assert.deepEqual(arr(ofp, stars).anchor, { ident: 'BRAVO', lat: null, lon: null, role: 'entry' });
    if (route.includes('UL620')) assert.equal(dep(ofp, sids).adjacent, null);
  }
  for (const route of ['DCT', 'VECTORS ALPHA', 'EAST2', 'K0830S1010 UL620', 'RWY01L']) {
    assert.equal(dep(plan(route, []), sids).anchor, null);
  }
  const onlyProcedures = plan('EAST2 DCT WEST3', [], { sid: 'EAST2', star: 'WEST3' });
  assert.equal(dep(onlyProcedures).anchor, null);
  assert.equal(arr(onlyProcedures).anchor, null);
});

test('unlabelled SID and STAR legs stop at the first named enroute point in the correct direction', () => {
  const navlog = ['LOW', 'ALPHA', 'MID', 'BRAVO', 'FINAL'].map((ident, i) => point(ident, '', 20 + i));
  const ofp = plan('EAST2.ALPHA DCT MID Y1 BRAVO.WEST3', navlog, { sid: 'EAST2', star: 'WEST3' });
  assert.equal(dep(ofp, sids).anchor.lat, 21);
  assert.equal(dep(ofp, sids).adjacent.ident, 'MID');
  assert.equal(arr(ofp, stars).anchor.lat, 23);
  assert.equal(arr(ofp, stars).adjacent.ident, 'MID');
  ofp.flight.route = 'ALPHA DCT MID Y1 BRAVO';
  assert.equal(dep(ofp).anchor.ident, 'ALPHA');
  assert.equal(arr(ofp).anchor.ident, 'BRAVO');
  ofp.flight.route = 'MISNG DCT ALPHA Y1 BRAVO DCT OTHER';
  navlog.splice(2, 0, point('OTHER', '', 70), point('MISNG', '', 80));
  assert.equal(dep(ofp).anchor, null);
  assert.equal(arr(ofp).anchor, null);
});

test('compound OFP fields and unambiguous navlog transition labels identify the correct branch', () => {
  const ofp = plan(null, [
    point('INNER', 'EAST2'), point('ALPHA', 'BRANCH'), point('BRAVO'), point('ONAPP', 'VIA'), point('END', 'WEST3'),
  ], { sid: 'EAST2.BRANCH', star: 'VIA.WEST3' });
  assert.equal(dep(ofp).transition, 'BRANCH');
  assert.equal(arr(ofp).transition, 'VIA');
  ofp.flight = { sid: 'EAST2', star: 'WEST3' };
  assert.equal(dep(ofp, sids).transition, 'BRANCH');
  assert.equal(dep(ofp, sids).anchor.ident, 'ALPHA');
  assert.equal(arr(ofp, stars).transition, 'VIA');
  assert.equal(arr(ofp, stars).anchor.ident, 'BRAVO');
});

test('a filed fix that shares a local procedure name stays a fix, and approach labels are not fixes', () => {
  const ofp = plan('ALPHA Y1 BRAVO WEST3 ILS Y RJCC/01L', [point('ALPHA'), point('BRAVO', 'Y1')],
    { destination: 'RJCC', arrivalApproach: 'ILS Y' });
  const outbound = dep(ofp, [{ sid: 'ALPHA' }]);
  assert.equal(outbound.procedure, '');
  assert.equal(outbound.anchor.ident, 'ALPHA');
  assert.equal(arr(ofp, stars).procedure, 'WEST3');
  assert.equal(arr(ofp, stars).anchor.ident, 'BRAVO');
});

test('a shared SID/STAR fix does not borrow a direction from either terminal procedure', () => {
  const ofp = plan('EAST2 LINK WEST3', [
    point('LOW', 'EAST2'), point('LINK', 'EAST2'), point('FINAL', 'WEST3'),
  ], { sid: 'EAST2', star: 'WEST3' });
  for (const result of [dep(ofp), arr(ofp)]) {
    assert.equal(result.anchor.ident, 'LINK');
    assert.equal(result.adjacent, null);
  }
});

test('degrade without matching a vector, missing point or invalid position', () => {
  assert.deepEqual(dep(null, null), { procedure: '', transition: '', anchor: null, adjacent: null });
  for (const route of ['DCT', 'MISSING DCT ALPHA', 'VECTORS ALPHA', null]) {
    assert.equal(dep(plan(route, [point('ALPHA')])).anchor, null);
  }
  for (const lat of [null, 91, Infinity]) {
    assert.deepEqual(dep(plan('ALPHA', [point('ALPHA', 'DCT', lat)])).anchor,
      { ident: 'ALPHA', lat: null, lon: null, role: 'exit' });
  }
});
