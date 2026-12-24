import test from 'node:test';
import assert from 'node:assert/strict';
import {
  procedureSuggestions,
  corridorAnchor,
  matchReason,
  matchApproachVias,
  routeGeometryFromPlan,
} from '../public/procedure-match.js';

const fix = (ident, lat = 40) => ({ ident, lat, lon: 110 });
const point = (ident, viaAirway = 'DCT', latitude = 40) => ({ ident, viaAirway, latitude, longitude: 110 });
const plan = (flight, navlog) => ({ flight: { origin: 'AAAA', destination: 'BBBB', ...flight }, planned: { navlog } });
const sid = (sid, exit, extra) => ({ sid, exit, runways: ['07R'], ...extra });
const star = (star, entry, extra) => ({ star, entry, runways: ['18'], ...extra });
const depart = (ofp, rows) => procedureSuggestions(ofp, 'departure', '07R', rows);
const arrive = (ofp, rows) => procedureSuggestions(ofp, 'arrival', '18', rows);

test('DEP ranks verified exits above a conflicting filed name and excludes the wrong runway', () => {
  const ofp = plan({ route: 'AAAA/07L N0450F330 OLD4.LUMEN/N0420F310 Y1 NIVOR WEST3 BBBB/18', sid: 'old4',
    departureRunway: '07L', star: 'WEST3' }, [point('AAAA'), point('LUMEN', 'OLD4'), point('NIVOR', 'Y1'), point('BBBB')]);
  const rows = [
    sid('LUMEN5', fix('OTHER')), sid('zulu1', fix('lumen', 40.001)), sid('OLD4', fix('CHANG')),
    sid('AAA', fix('LUMEN', 48)), sid('BETA2', fix('LUMEN')), sid('BETA2', fix('LUMEN')),
    sid('WRONG', fix('LUMEN'), { runways: ['07L'] }), sid('NONE', null), sid('RV', null),
  ];
  const before = structuredClone({ ofp, rows });
  const { fix: ident, items } = depart(ofp, rows);
  assert.equal(ident, 'LUMEN');
  assert.deepEqual(items.map(p => [p.name, p.ofp, p.match, p.exit]), [
    ['BETA2', false, true, 'LUMEN'], ['ZULU1', false, true, 'LUMEN'], ['OLD4', true, false, 'CHANG'],
    ['AAA', false, false, 'LUMEN'], ['LUMEN5', false, false, 'OTHER'],
  ]);
  assert.ok(items.every(item => !item.recommended), 'two verified exits are tied');
  assert.deepEqual({ ofp, rows }, before);
});

test('ARR uses the STAR entry or actual transition entry, independent of transition names and main legs', () => {
  const ofp = plan({ route: 'LUMEN Y1 NIVOR.MAIN.WEST3', star: 'WEST3', starTransition: 'MAIN' },
    [point('LUMEN'), point('NIVOR', 'Y1'), point('INNER', 'MAIN'), point('FINAL', 'WEST3')]);
  const rows = [
    star('WEST3', fix('NIVOR'), { transitions: ['MAIN', 'NIVOR'], transitionFixes: { MAIN: fix('OTHER'), NIVOR: null } }),
    star('WEST3', fix('INNER'), { transitions: ['MAIN', 'Z'], transitionFixes: { MAIN: fix('OTHER'), Z: fix('NIVOR') } }),
    star('OTHER', fix('NIVOR'), { transitions: ['MAIN'], transitionFixes: { MAIN: fix('INNER') } }),
    star('DIRECT', fix('NIVOR')),
  ];
  const { fix: ident, items } = arrive(ofp, rows);
  assert.equal(ident, 'NIVOR');
  assert.deepEqual(items.map(p => [p.name, p.ofp, p.match, p.entry]), [
    ['WEST3', true, true, ''], ['DIRECT', false, true, 'NIVOR'], ['OTHER', false, true, 'NIVOR'],
  ]);
  assert.deepEqual(items[0].transitions.map(t => [t.name, t.ofp, t.match, t.entry]), [
    ['Z', false, true, 'NIVOR'], ['MAIN', true, false, 'OTHER'], ['NIVOR', false, false, ''],
  ]);
  assert.equal(items[0].transitions[0].recommended, true);
  assert.match(arrive(ofp, rows).warning, /Check OFP WEST3 .* MAIN/);
  assert.doesNotMatch(matchReason(items[0], 'arrival', ident), /OFP/);
  assert.equal(items[2].transitions[0].ofp, false);
});

test('missing route falls back to inbound leg labels and ignores synthetic navlog markers', () => {
  const ofp = plan({ sid: 'OLD1', sidTransition: 'DEPX', star: 'OLD2', starTransition: 'ARRX' }, [
    point('AAAA'), point('RW07R'), point('LOW', 'OLD1'), point('TOC'), point('LUMEN', 'DEPX'),
    point('NIVOR', 'Y1'), point('TOD'), point('INNER', 'ARRX'), point('LAST', 'OLD2'), point('BBBB'),
  ]);
  const dep = depart(ofp, [sid('NEW1', fix('LOW'), { transitions: ['EAST'], transitionFixes: { EAST: fix('LUMEN') } })]);
  assert.equal(dep.fix, 'LUMEN');
  assert.equal(dep.items[0].ofp, false);
  assert.equal(dep.items[0].transitions[0].match, true);
  assert.equal(dep.items[0].transitions[0].exit, 'LUMEN');
  assert.equal(arrive(ofp, [star('NEW2', fix('NIVOR'))]).items[0].match, true);
});

test('route without named procedures uses terminal occurrences of repeated fixes without mutating navlog', () => {
  const ofp = plan({ route: 'M082F350 DCT DUP DCT MID Y1 DUP/K0840S1010 DCT' },
    [point('DUP'), point('MID'), point('DUP', 'Y1', 50)]);
  const before = structuredClone(ofp);
  assert.equal(depart(ofp, [sid('A', fix('DUP'))]).items[0].match, true);
  assert.equal(arrive(ofp, [star('A', fix('DUP'))]).items[0].match, false);
  assert.equal(arrive(ofp, [star('B', fix('DUP', 50))]).items[0].match, true);
  assert.deepEqual(ofp, before);
});

test('via labels identify procedures missing from the imported sid and star fields', () => {
  const ofp = plan({ route: 'LEFT1 LUMEN Y1 NIVOR RIGHT1' },
    [point('LUMEN', 'LEFT1'), point('NIVOR', 'Y1'), point('LAST', 'RIGHT1')]);
  assert.equal(depart(ofp, []).fix, 'LUMEN');
  assert.equal(arrive(ofp, []).fix, 'NIVOR');
});

test('TRANS names may also occur as inner points on the SID or STAR', () => {
  const ofp = plan({ route: 'OLD1.LEFT LUMEN Y1 NIVOR RIGHT.OLD2', sid: 'OLD1', sidTransition: 'LEFT',
    star: 'OLD2', starTransition: 'RIGHT' }, [
    point('LEFT', 'OLD1'), point('LUMEN', 'LEFT'), point('NIVOR', 'Y1'), point('RIGHT', 'RIGHT'), point('LAST', 'OLD2'),
  ]);
  assert.equal(depart(ofp, []).fix, 'LUMEN');
  assert.equal(arrive(ofp, []).fix, 'NIVOR');
});

test('DCT, vectors, unlocated points and incomplete route text do not invent matches', () => {
  for (const route of ['AAAA DCT BBBB', 'VECTOR LUMEN', 'MISNG DCT LUMEN', null]) {
    const dep = depart(plan({ route }, [point('LUMEN')]), [sid('A', fix('LUMEN'))]);
    assert.equal(dep.fix, '', route);
    assert.equal(dep.items[0].match, false, route);
  }
  const bad = plan({ route: 'LUMEN' }, [point('LUMEN', 'DCT', null)]);
  assert.equal(depart(bad, [sid('A', fix('LUMEN', 0))]).items[0].match, false);
  assert.deepEqual(depart(null, null), { fix: '', items: [] });
});

test('a vector transition never borrows the main exit and ambiguous duplicate endpoints stay unlabelled', () => {
  const ofp = plan({ route: 'DCT LUMEN' }, [point('LUMEN')]);
  const { items } = depart(ofp, [
    sid('A', fix('LUMEN'), { transitions: ['LUMEN'], transitionFixes: { LUMEN: null } }),
    sid('B', fix('LUMEN')), sid('B', fix('LUMEN', 45)), sid('C', null),
  ]);
  assert.deepEqual(items.map(p => [p.name, p.match, p.exit]), [['A', true, 'LUMEN'], ['B', false, ''], ['C', false, '']]);
  assert.equal(items[0].direct.recommended, true);
  assert.equal(items[0].transitions[0].match, false);
  assert.equal(items[0].transitions[0].exit, '');
});

test('corridorAnchor, matchReason, matchApproachVias and routeGeometryFromPlan expose map-comparison metadata', () => {
  const ofp = plan({
    route: 'AAAA/07R OLD1 LUMEN Y1 NIVOR WEST3 BBBB/18',
    sid: 'OLD1',
    star: 'WEST3',
  }, [
    point('AAAA', 'DCT', 39.9),
    point('LUMEN', 'OLD1', 40.2),
    point('NIVOR', 'Y1', 41.0),
    point('BBBB', 'WEST3', 41.5),
  ]);
  const depAnchor = corridorAnchor(ofp, 'departure');
  assert.deepEqual(depAnchor, { ident: 'LUMEN', lat: 40.2, lon: 110, role: 'exit' });
  const arrAnchor = corridorAnchor(ofp, 'arrival');
  assert.deepEqual(arrAnchor, { ident: 'NIVOR', lat: 41.0, lon: 110, role: 'entry' });
  assert.equal(corridorAnchor(plan({ route: 'VECTOR LUMEN' }, [point('LUMEN')]), 'departure'), null);

  assert.equal(matchReason({ ofp: true, match: true, transitions: [] }, 'departure', 'LUMEN'), 'OFP · exit LUMEN');
  assert.equal(matchReason({ ofp: false, match: true, transitions: [{ name: 'EAST', match: true }] }, 'arrival', 'NIVOR'), 'Matches NIVOR via EAST');
  assert.equal(matchReason({ ofp: false, match: false, transitions: [] }, 'departure', 'LUMEN'), '');

  const vias = matchApproachVias([
    { label: 'ILS Z 34L', transitions: ['CREAM', 'KAIHO'], vias: { CREAM: [{ ident: 'CREAM', at: [139.8, 35.4] }] } },
    { label: 'RNAV Z 34L', transitions: ['OTHER'], vias: { OTHER: [{ ident: 'CREAM', at: [139.8, 35.4] }] } },
  ], { ident: 'CREAM', lat: 35.4, lon: 139.8 });
  assert.equal(vias.starExitIdent, 'CREAM');
  assert.deepEqual(vias.byApproach.get('ILS Z 34L'), ['CREAM']);
  assert.deepEqual(vias.byApproach.get('RNAV Z 34L'), ['OTHER']);

  const routePts = routeGeometryFromPlan(ofp);
  assert.equal(routePts.length, 4);
  assert.equal(routePts[1].ident, 'LUMEN');
});
