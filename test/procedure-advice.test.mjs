import test from 'node:test';
import assert from 'node:assert/strict';
import { procedureSuggestions } from '../public/procedure-match.js';
import { buildStageCandidates } from '../public/procedure-picker.js';
import { approachJoin, trackEvidence } from '../public/procedure-track.js';

// Synthetic terminal geometry. No vendor routes or cached OFPs in fixtures.
const leg = (ident, lon, lat = 40, type = 'TF') => ({ ident, at: [lon, lat], type, connect: type !== 'IF' });
const fix = (ident, lon) => ({ ident, lat: 40, lon });
const point = (ident, longitude) => ({ ident, latitude: 40, longitude, viaAirway: 'DCT' });
const ofp = (flight = {}) => ({
  flight: { origin: 'AAAA', destination: 'BBBB', route: 'DCT GATE U1 END', ...flight },
  planned: { navlog: [point('GATE', 11), point('MID', 12), point('END', 13)] },
  airac: '2608',
});
const sid = (sid, props) => ({ sid, runways: ['09L', '09R'], exit: fix('GATE', 11), ...props });
const star = (star, props) => ({ star, runways: ['27L', '27R'], entry: fix('END', 13), ...props });
const dep = (rows, paths, flight = {}, options) => procedureSuggestions(ofp(flight), 'departure', '09R', rows, {
  catalog: { procedures: paths, airac: '2608' }, ...options,
});
const start = leg('JOIN', 10), gate = leg('GATE', 11), end = leg('END', 13);
const straight = { name: 'STRAIGHT', legs: [start, gate] };

test('same exit and runway: avoid a reversal even on a filed SID, downrank track excess, exclude wrong runway', () => {
  const result = dep([sid('TURN'), sid('LONG'), sid('LEFT', { runways: ['09L'] }), sid('STRAIGHT')], [
    { name: 'TURN', legs: [start, leg('U', 11.5), gate] },
    { name: 'LONG', legs: [start, leg('EXTRA', 10.4, 42), leg('RETURN', 10.75), gate] },
    straight,
  ], { sid: 'TURN' });
  assert.deepEqual(result.items.map(t => t.name), ['STRAIGHT', 'LONG', 'TURN']);
  assert.equal(result.items[0].recommended, true);
  assert.equal(result.items[2].reversal, true);
  assert.equal(result.items[2].recommended, false);
  assert.equal(result.items[2].ofp, true);
  assert.equal(dep([sid('TURN')], [{ name: 'TURN', legs: [leg('U', 11.5), gate] }]).items[0].recommended, false);
});

test('a filed compatible branch breaks a tie without making a different branch ACTIVE', () => {
  const rows = [sid('SIX', {
    exit: fix('JOIN', 10), transitions: ['ALFA', 'ZULU'],
    transitionFixes: { ALFA: fix('GATE', 11), ZULU: fix('GATE', 11) },
  })];
  const plan = ofp({ sid: 'SIX', sidTransition: 'ZULU' });
  const current = { rwy: '09R', sid: 'SIX', trans: 'ALFA' };
  const args = { side: 'departure', stage: 'trans', runway: '09R', plan, airport: { procedures: rows }, current };
  const saved = structuredClone(args);
  const result = buildStageCandidates(args);
  assert.equal(result.activeId, 'ALFA');
  assert.equal(result.candidates[0].id, 'ZULU');
  assert.equal(result.candidates[0].recommended, true);
  assert.equal(result.candidates[0].active, false);
  assert.match(result.warning, /TRANS/);
  assert.deepEqual(args, saved);
  const noFiled = buildStageCandidates({ ...args, plan: ofp() });
  assert.ok(noFiled.candidates.every(c => !c.recommended));
});

test('optional transition does not obscure a verified main route or select an onward extension', () => {
  const procedures = [sid('MAIN', {
    transitions: ['FAR'], transitionFixes: { FAR: fix('AWAY', 11.7) },
  })];
  const args = { side: 'departure', runway: '09R', plan: ofp(), airport: { procedures }, current: { sid: 'MAIN' } };
  const sidCard = buildStageCandidates({ ...args, stage: 'sid' }).candidates[0];
  assert.equal(sidCard.defaultBranch, '');
  assert.equal(sidCard.recommended, true);
  const transition = buildStageCandidates({ ...args, stage: 'trans' });
  assert.equal(transition.candidates[0].id, 'NONE');
  assert.equal(transition.candidates[0].recommended, true);
  assert.equal(transition.activeId, '');
});

test('STAR branch owns its main path and must reach the selected approach and VIA', () => {
  const row = star('COMMON', {
    entry: fix('INNER', 13.3), transitions: ['WEST', 'EAST'],
    transitionFixes: { WEST: fix('END', 13), EAST: fix('END', 13) },
  });
  const left = leg('LEFT', 13.5), right = leg('RIGHT', 13.6), inner = leg('INNER', 13.3);
  const catalog = {
    procedures: [{
      name: 'COMMON', legs: [inner, left], branchPaths: { EAST: { legs: [inner, right] } },
      transitions: { EAST: [end, inner], WEST: [end, inner] },
    }],
    approaches: [
      { label: 'ILS 27L', runway: '27L', vias: { LEFT: [left], DIFFERENT: [right] } },
      { label: 'RNAV 27L', runway: '27L', legs: [right] },
      { label: 'ILS 27R', runway: '27R', legs: [right] },
    ],
  };
  const result = (app, via) => procedureSuggestions(ofp({ star: 'COMMON', starTransition: 'WEST' }),
    'arrival', '27L', [row], { app, via, catalog }).items[0];
  assert.equal(result('ILS 27L', 'AUTO').bestBranch, 'WEST');
  const manual = result('ILS 27L', 'DIFFERENT');
  assert.equal(manual.bestBranch, 'EAST');
  assert.equal(manual.recommended, true);
  assert.equal(manual.transitions.find(t => t.name === 'WEST').recommended, false);
  assert.equal(manual.transitions.find(t => t.name === 'WEST').entryOnly, true);
  assert.equal(result('ILS 27L', 'AUTO').transitions.find(t => t.name === 'EAST').entryOnly, true);
  assert.equal(result('RNAV 27L', 'NONE').join.direct, true);
  assert.equal(result('RNAV 27L').bestBranch, 'EAST');
  assert.equal(result('RNAV 27L').join.direct, true);
  assert.equal(result('ILS 27R').recommended, false);
  assert.equal(result('ILS 27L', 'MISSING').recommended, false);
  assert.deepEqual(approachJoin(catalog.approaches[0], fix('RIGHT', 13.6), 'AUTO'), { via: 'DIFFERENT', manual: true });
  assert.deepEqual(approachJoin(catalog.approaches[0], fix('RIGHT', 13.6), 'NONE'), {});
});

test('two STARs reaching the same corridor are separated by an exact approach join, never by a nearby fix', () => {
  const rows = [star('ALPHA'), star('BRAVO')];
  const join = leg('IAF', 13.4);
  const catalog = {
    procedures: [{ name: 'ALPHA', legs: [end, leg('IAF', 13.42)] }, { name: 'BRAVO', legs: [end, join] }],
    approaches: [{ label: 'ILS Y 27L', vias: { IAF: [join] } }],
  };
  const result = () => procedureSuggestions(ofp({ star: 'ALPHA' }), 'arrival', '27L', rows, { app: 'ILS Y 27L', catalog });
  assert.equal(result().items[0].name, 'BRAVO');
  assert.equal(result().items[0].recommended, true);
  catalog.approaches[0].vias.IAF.unshift({ type: 'VM', at: join.at, ident: 'IAF' });
  assert.ok(result().items.every(row => !row.recommended));
});

test('an unlocated leg cannot lend a heading or a distance across a break', () => {
  const gap = { type: 'VM', at: null };
  for (const [path, dep] of [[[gate, gap, start, end], false], [[start, end, gap, gate], true]]) {
    assert.deepEqual(trackEvidence(path, dep, fix('ROUTE', 12)), { turn: null, extraNm: null, disconnected: true });
  }
  assert.ok(trackEvidence([leg('A', 179.8), leg('B', -179.9)], true, fix('C', -179.5)).turn < 2);
  assert.equal(trackEvidence([start, gate], true, fix('SAME', 11)).turn, null);
});

test('cycle mismatches require local evidence, missing and restricted choices stay unconfirmed', () => {
  const filed = { sid: 'STRAIGHT' };
  const checked = dep([sid('STRAIGHT')], [straight], filed, { catalog: { procedures: [straight], airac: '2607' } });
  assert.match(checked.warning, /2608.*2607/);
  assert.equal(checked.items[0].recommended, true);
  assert.match(dep([sid('STRAIGHT', { runways: ['09L'] })], [], filed).warning, /STRAIGHT.*09R/);
  assert.equal(dep([sid('STRAIGHT')], [straight], filed, { unavailable: ['09R'] }).items[0].recommended, false);
  assert.equal(dep([sid('STRAIGHT')], [straight], filed, { airac: '2607' }).items[0].recommended, false);
  const vector = { name: 'STRAIGHT', legs: [gate, { type: 'VM', ident: 'GATE', at: gate.at }] };
  assert.equal(dep([sid('STRAIGHT')], [vector], filed).items[0].recommended, false);
  const text = procedureSuggestions({ flight: { route: 'GATE DCT END' } }, 'departure', '09R', [sid('MAIN')]);
  assert.equal(text.fix, 'GATE');
  assert.equal(text.items[0].recommended, false);
});

test('coordinate equivalence is explicit, a near named fix with a different identifier is insufficient', () => {
  const rows = [sid('ONE'), sid('TWO', { exit: fix('OTHER', 11.002) })];
  const result = procedureSuggestions({ flight: { route: '4000N/01100E DCT END' } }, 'departure', '09R', rows);
  assert.deepEqual(result.items.map(t => t.recommended), [true, false]);
  assert.equal(dep([sid('TWO', { exit: fix('OTHER', 11) })], []).items[0].recommended, false);
});

test('a saved detour or missing transition cannot inherit the badge or provenance of the better branch', () => {
  const procedures = [sid('BOTH', {
    exit: fix('JOIN', 10), transitions: ['BAD', 'GOOD'],
    transitionFixes: { BAD: fix('GATE', 11), GOOD: fix('GATE', 11) },
  })];
  const catalog = { procedures: [{ name: 'BOTH', legs: [start], transitions: {
    BAD: [start, leg('U', 11.5), gate], GOOD: [start, gate],
  } }] };
  const args = { side: 'departure', runway: '09R', stage: 'sid', airport: { procedures }, catalog };
  const planned = buildStageCandidates({ ...args, plan: ofp({ sid: 'BOTH', sidTransition: 'BAD' }) });
  assert.equal(planned.candidates[0].reason, 'Matches GATE via GOOD');
  assert.equal(planned.candidates[0].previewBranch, 'GOOD');
  assert.equal(planned.candidates[0].defaultBranch, '', 'preview never submits the preferred branch');
  assert.match(planned.warning, /Check OFP BOTH .* BAD/);
  const manual = { ...args, plan: ofp(), current: { sid: 'BOTH', trans: 'BAD' } };
  const card = buildStageCandidates(manual).candidates[0];
  assert.match(card.reason, /Check turn/);
  assert.doesNotMatch(card.reason, /GOOD/);
  const review = buildStageCandidates({ ...manual, stage: 'review', current: { sid: 'BOTH' } });
  assert.match(review.warning, /Check TRANS at GATE/);
  catalog.procedures[0].transitions.GOOD = [leg('NEW', 10.4, 40, 'IF'), gate];
  assert.ok(buildStageCandidates(manual).candidates.every(c => !c.recommended));
});

test('a saved extension cannot claim the main exit, review suggests checking TRANS without editing it', () => {
  const procedures = [sid('MAIN', { transitions: ['FAR'], transitionFixes: { FAR: fix('OTHER', 12) } })];
  const current = { sid: 'MAIN', trans: 'FAR' };
  const args = { side: 'departure', runway: '09R', plan: ofp(), airport: { procedures }, current };
  const card = buildStageCandidates({ ...args, stage: 'sid' }).candidates[0];
  assert.equal(card.active, true);
  assert.equal(card.match, false);
  assert.match(buildStageCandidates({ ...args, stage: 'review' }).warning, /Check TRANS/);
  assert.equal(current.trans, 'FAR');
});

test('a named VIA matching by its initial fix requires a manual edit, and a later IF gap invalidates the join', () => {
  const iaf = leg('IAF', 13.5);
  const app = { label: 'ILS 27L', runway: '27L', transitions: ['OTHER'], vias: { OTHER: [iaf] } };
  const args = {
    side: 'arrival', stage: 'review', runway: '27L', plan: ofp(),
    current: { app: app.label, via: 'AUTO', star: 'COMMON' },
    airport: { approaches: [app], starProcedures: [star('COMMON')] },
    catalog: { approaches: [app], procedures: [{ name: 'COMMON', legs: [end, iaf] }] },
  };
  assert.match(buildStageCandidates(args).warning, /Select APP via OTHER/);
  assert.equal(args.current.via, 'AUTO');
  args.current.via = 'OTHER';
  assert.equal(buildStageCandidates(args).warning, '');
  app.legs = [leg('VECT', 13.7, 40, 'IF')];
  assert.match(buildStageCandidates(args).warning, /Check STAR/);
  assert.ok(buildStageCandidates({ ...args, stage: 'via' }).candidates.every(c => !c.recommended));
});

test('STAR badges distinguish both ends, route entry alone, approach alone and neither', () => {
  const iaf = leg('IAF', 13.4), alt = leg('ALT', 13.5), other = leg('OTHER', 13.1);
  const approach = { label: 'ILS 27L', runway: '27L', transitions: ['IAF', 'ALT'], vias: { IAF: [iaf], ALT: [alt] } };
  const starProcedures = [star('BOTH'), star('PART'), star('APP', { entry: fix('OTHER', 13.1) }),
    star('NEITHER', { entry: fix('OTHER', 13.1) })];
  const catalog = { status: 'ready', approaches: [approach], procedures: [
    { name: 'BOTH', legs: [end, iaf] }, { name: 'PART', legs: [end, alt] },
    { name: 'APP', legs: [other, iaf] }, { name: 'NEITHER', legs: [other, alt] },
  ] };
  const cards = (via, app = approach.label) => {
    const current = Object.freeze({ rwy: '27L', app, via, star: 'PART' });
    const { candidates } = buildStageCandidates({ side: 'arrival', stage: 'star', runway: '27L',
      plan: ofp({ star: 'PART' }), airport: { starProcedures, approaches: [approach] }, catalog, current });
    return Object.fromEntries(candidates.map(c => [c.id, c]));
  };
  const rows = cards('IAF');
  assert.ok(rows.BOTH.match && rows.BOTH.recommended);
  assert.ok(rows.PART.active && rows.PART.entryOnly && !rows.PART.match && !rows.PART.recommended);
  for (const c of [rows.APP, rows.NEITHER]) assert.ok(!c.match && !c.entryOnly && !c.recommended);
  assert.match(rows.APP.reason, /APP via IAF/);
  assert.ok(cards('ALT').BOTH.entryOnly && cards('ALT').PART.match);
  assert.ok(cards('AUTO').PART.match);
  assert.ok(cards('NONE').BOTH.entryOnly);
  for (const app of ['', 'NONE']) {
    const noApp = cards('', app);
    assert.ok(noApp.BOTH.match && noApp.PART.match);
    assert.ok(Object.values(noApp).every(c => !c.entryOnly));
  }
  approach.vias.IAF.push(leg('LOST', 13.7, 40, 'IF'));
  assert.ok(cards('IAF').BOTH.entryOnly);
  catalog.approaches = [];
  assert.ok(cards('AUTO').BOTH.entryOnly);
});

test('SID and TRANS require a continuous exit path, including inside the transition', () => {
  const procedures = [sid('EXIT1', { exit: fix('JOIN', 10), transitions: ['OUT'],
    transitionFixes: { OUT: fix('GATE', 11) } })];
  const entry = { name: 'EXIT1', legs: [leg('RW', 9.7), { type: 'CA' }, start], transitions: {} };
  const args = { plan: ofp({ sid: 'EXIT1', sidTransition: 'OUT' }), airport: { procedures },
    catalog: { procedures: [entry] }, runway: '09R', side: 'departure', current: { sid: 'EXIT1', trans: 'OUT' } };
  const view = stage => buildStageCandidates({ ...args, stage });
  const cards = () => [view('sid').candidates[0], view('trans').candidates.find(c => c.id === 'OUT')];
  const join = leg('JOIN', 10, 40, 'IF'), lost = leg('LOST', 10.3, 40, 'IF');
  for (const path of [[lost, gate], [join, lost, gate], [join, { type: 'VM' }, gate],
    [join, { type: 'TF', ident: 'MISSING' }, gate]]) {
    entry.transitions.OUT = path;
    for (const c of cards()) assert.ok(c.active && !c.match && !c.recommended && !c.entryOnly);
    assert.match(view('review').warning, /SID track discontinuity/);
    assert.ok(!view('sid').candidates[0].branches[0].match);
  }
  entry.transitions.OUT = [join, gate];
  for (const c of cards()) assert.ok(c.match && c.recommended && !c.entryOnly);
  assert.ok(view('sid').candidates[0].branches[0].match);
  assert.equal(trackEvidence([end, { type: 'VM' }], false).disconnected, false);
});
