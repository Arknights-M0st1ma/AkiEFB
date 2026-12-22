import test from 'node:test';
import assert from 'node:assert/strict';
import {
  procedurePage, createPickerPreviewState, buildStageCandidates, formatCardSubtitle,
} from '../public/procedure-picker.js';
import {
  haversineNm, formatAltitudeConstraint, formatSpeedConstraint,
  collectProcedureGeometry, summarizeConstraints, createLabelPlacer, computeFixLabelLayout,
} from '../public/procedure-map.js';
import { terminalSelection } from '../public/clearance-procedures.js';
import { arrivalChecks } from '../public/arrival-model.js';

const flight = {
  origin: 'AAAA', destination: 'BBBB', route: 'DEPA1 LUMEN DCT NIVOR WEST3',
  departureRunway: '34R', sid: 'DEPA1', sidTransition: 'LUMEN',
  arrivalRunway: '24L', star: 'WEST3', starTransition: 'NIVOR', arrivalApproach: 'ILS Z',
};
const plan = { flight, planned: { navlog: [] } };
const airport = {
  procedures: [
    { sid: 'DEPA1', runways: ['34R'], transitions: ['LUMEN', 'SOUTH'] },
    { sid: 'DEP2', runways: ['34R'], transitions: ['SOLO'] },
    { sid: 'DEP3', runways: ['34L'], transitions: [] },
  ],
  approaches: [
    { label: 'ILS Z 24L', runway: '24L', transitions: ['ROSEL', 'MAVEN'] },
    { label: 'ILS Y 24L', runway: '24L', transitions: [] },
    { label: 'ILS 24R', runway: '24R', transitions: [] },
  ],
  stars: { '24L': ['WEST3'] },
  starProcedures: [
    { star: 'WEST3', runways: ['24L'], transitions: ['NIVOR', 'SOUTH'] },
    { star: 'EAST3', runways: ['24R'], transitions: [] },
  ],
};
const dep = draft => procedurePage(plan, airport, 'departure', draft);
const arr = draft => procedurePage(plan, airport, 'arrival', draft);
const pick = (page, label) => page.choices.find(choice => choice.label === label);
const query = (patch, side = 'arrival') => new URLSearchParams(terminalSelection(side, patch, flight).query);

test('changing runway through STAR or NO STAR clears an incompatible APP and VIA in the undoable patch', () => {
  const picker = createPickerPreviewState();
  const apply = (id, currentValues) => picker.buildApplyPatch({
    side: 'arrival', stage: 'star', runway: '24R', candidate: { id }, plan, currentValues,
  });
  for (const id of ['EAST3', 'NONE']) {
    const expected = { rwy: '24R', star: id, trans: '' };
    assert.deepEqual(apply(id, { app: 'ILS Z 24L', via: 'ROSEL' }), { ...expected, app: '', via: '' });
    assert.deepEqual(apply(id, { rwy: '24L', via: 'ROSEL' }), { ...expected, app: '', via: '' });
    assert.deepEqual(apply(id, { rwy: '24L', app: 'ILS 24R' }), expected);
    assert.deepEqual(apply(id, { rwy: '24R', app: 'ILS 24R' }), expected);
  }
});

test('DEP limits choices to the runway and finishes a zero or single branch SID without a confirmation', () => {
  const first = dep({ rwy: '34R' });
  assert.deepEqual(first.choices.map(item => item.label), ['DEPA1', 'DEP2', 'RV', 'NO SID']);
  assert.deepEqual(pick(first, 'DEP2').patch, { rwy: '34R', sid: 'DEP2', trans: 'SOLO' });
  assert.equal(pick(first, 'DEP2').detail, 'TRANS SOLO');
  assert.deepEqual(pick(dep({ rwy: '34L' }), 'DEP3').patch, { rwy: '34L', sid: 'DEP3', trans: '' });
  assert.equal(pick(first, 'RV').patch.sid, 'RV');
  assert.equal(query(pick(first, 'NO SID').patch, 'departure').get('procedure'), 'NONE');
});

test('a multi-branch SID stays a draft until a branch or explicit NO TRANS is chosen', () => {
  const first = pick(dep({ rwy: '34R' }), 'DEPA1');
  assert.equal(first.patch, undefined);
  const second = dep(first.next);
  assert.equal(second.title, 'TRANS');
  assert.equal(second.choices[0].ofp, true);
  assert.deepEqual(pick(second, 'SOUTH').patch, { rwy: '34R', sid: 'DEPA1', trans: 'SOUTH' });
  assert.equal(query(pick(second, 'NO TRANS').patch, 'departure').get('transition'), 'NONE');
  const stale = procedurePage(plan, { procedures: [{ ...airport.procedures[0], transitions: [] }] }, 'departure', { rwy: '34R' });
  assert.equal(query(pick(stale, 'DEPA1').patch, 'departure').get('transition'), 'NONE');
});

test('ARR keeps coded approaches distinct and applies runway, approach, STAR and TRANS as a single change', () => {
  const before = structuredClone(plan);
  const apps = arr({ rwy: '24L' });
  assert.deepEqual(apps.choices.map(x => x.label), ['ILS Z 24L', 'ILS Y 24L', 'NO APP']);
  assert.deepEqual(apps.choices.filter(x => x.ofp).map(x => x.label), ['ILS Z 24L']);
  const app = pick(apps, 'ILS Z 24L');
  assert.equal(app.patch, undefined);
  const stars = arr(app.next);
  assert.deepEqual(stars.choices.map(x => x.label), ['WEST3', 'NO STAR']);
  const star = pick(stars, 'WEST3');
  assert.equal(star.patch, undefined);
  const branches = arr(star.next);
  assert.equal(branches.title, 'STAR TRANS');
  const { patch } = pick(branches, 'SOUTH');
  assert.deepEqual(patch, { rwy: '24L', app: 'ILS Z 24L', star: 'WEST3', trans: 'SOUTH', via: '' });
  const vias = arr({ rwy: patch.rwy, app: patch.app, editVia: true });
  assert.deepEqual(pick(vias, 'ROSEL').patch, { via: 'ROSEL' });
  const updated = query({ ...patch, ...pick(vias, 'ROSEL').patch });
  assert.equal(updated.get('transition'), 'SOUTH');
  assert.equal(updated.get('via'), 'ROSEL');
  assert.deepEqual(pick(vias, 'AUTO').patch, { via: '' });
  assert.deepEqual(pick(vias, 'NO VIA').patch, { via: 'NONE' });
  assert.deepEqual(plan, before);
});

test('opting out of APP and STAR suppresses planned procedures without a spurious runway mismatch', () => {
  const { patch } = pick(arr(pick(arr({ rwy: '24L' }), 'NO APP').next), 'NO STAR');
  assert.equal(query(patch).get('procedure'), 'NONE');
  assert.equal(query(patch).get('approach'), 'NONE');
  assert.equal(query(patch).get('transition'), '');
  assert.equal(arrivalChecks(airport, patch).starMismatch, false);
  assert.deepEqual(pick(arr(pick(arr({ rwy: '24R' }), 'ILS 24R').next), 'EAST3').patch,
    { rwy: '24R', app: 'ILS 24R', star: 'EAST3', trans: '', via: '' });
});

test('Option B preview state supports non-committing hover, immediate click-to-apply patches, keyboard navigation, and deduplicated subtitles', () => {
  const sm = createPickerPreviewState();
  assert.equal(sm.get().showGhosts, false, 'defaults to Clean Initial State');
  sm.open({ runway: '34R', stage: 'sid' });

  const stage = buildStageCandidates({
    side: 'departure', stage: 'sid', runway: '34R', plan, airport, catalog: null,
    current: { rwy: '34R', sid: 'DEPA1', trans: 'LUMEN' },
  });
  const dep2 = stage.candidates.find(c => c.id === 'DEP2');
  const depa1 = stage.candidates.find(c => c.id === 'DEPA1');

  // Hover previews ephemerally without committing, and clears back cleanly.
  sm.hover(dep2);
  assert.equal(sm.activePreview().id, 'DEP2');
  assert.equal(sm.get().focused, null);
  sm.clearHover();
  assert.equal(sm.activePreview(), null);

  // Immediate click-to-apply patch uses the candidate's default/matched branch or an explicitly tapped chip.
  assert.deepEqual(sm.buildApplyPatch({
    side: 'departure', stage: 'sid', runway: '34R',
    candidate: dep2, plan, currentValues: { rwy: '34R', sid: 'DEPA1', trans: 'LUMEN' },
  }), { rwy: '34R', sid: 'DEP2', trans: 'SOLO' });

  assert.deepEqual(sm.buildApplyPatch({
    side: 'departure', stage: 'sid', runway: '34R',
    candidate: depa1, branch: 'SOUTH', plan, currentValues: { rwy: '34R', sid: 'DEPA1', trans: 'LUMEN' },
  }), { rwy: '34R', sid: 'DEPA1', trans: 'SOUTH' });

  // Keyboard ArrowDown / ArrowUp / ArrowRight navigation previews before Enter.
  sm.focus(depa1, 'LUMEN');
  sm.moveCandidate(stage.candidates, 1);
  assert.equal(sm.get().focused.id, 'DEP2');
  sm.moveCandidate(stage.candidates, -1);
  assert.equal(sm.get().focused.id, 'DEPA1');
  sm.cycleBranch(stage.candidates, 1);
  assert.notEqual(sm.get().focused.branch, 'LUMEN');

  // Toggle ghosts & clear preview.
  sm.setShowGhosts(true);
  assert.equal(sm.get().showGhosts, true);
  sm.clearPreview();
  assert.equal(sm.activePreview(), null);

  // Subtitle deduplication removes repetitive entry/exit/transition names.
  assert.equal(formatCardSubtitle('OFP · entry XAC', 'Entry XAC'), 'OFP · entry XAC');
  assert.equal(formatCardSubtitle('Matches entry XAC', 'Entry XAC'), 'Matches entry XAC');
  assert.equal(formatCardSubtitle('OFP · via LUMEN', 'TRANS LUMEN'), 'OFP · via LUMEN');
  assert.equal(formatCardSubtitle('OFP', '2 TRANS'), 'OFP · 2 TRANS');
  assert.equal(formatCardSubtitle('', 'Exit ITE'), 'Exit ITE');
});

test('touch/no-hover preview mode vs desktop click-to-apply, non-destructive branch inspection, and undo revert', () => {
  const stage = buildStageCandidates({
    side: 'departure', stage: 'sid', runway: '34R', plan, airport, catalog: null,
    current: { rwy: '34R', sid: 'DEPA1', trans: 'LUMEN' },
  });
  const dep2 = stage.candidates.find(c => c.id === 'DEP2');
  const depa1 = stage.candidates.find(c => c.id === 'DEPA1');

  // Desktop default (previewOnTap = false): card tap applies immediately, while explicit Preview toggles non-committing pin.
  const desktop = createPickerPreviewState({ previewOnTap: false });
  desktop.open({ runway: '34R', stage: 'sid' });
  assert.deepEqual(desktop.cardTapAction(dep2), { action: 'apply', branch: 'SOLO' });
  desktop.togglePin(dep2);
  assert.deepEqual(desktop.activePreview(), { id: 'DEP2', branch: 'SOLO' });
  // While pinned on DEPA1, tapping a branch chip updates preview non-destructively instead of committing.
  desktop.togglePin(depa1, 'LUMEN');
  assert.equal(desktop.branchTapAction(depa1, 'SOUTH').action, 'preview');
  assert.deepEqual(desktop.activePreview(), { id: 'DEPA1', branch: 'SOUTH' });
  // Tapping Preview again on same pinned card+branch clears preview.
  desktop.togglePin(depa1, 'SOUTH');
  assert.equal(desktop.activePreview(), null);

  // Touch / iPad default (previewOnTap = true): tapping a card previews without committing; branches stay non-destructive.
  const touch = createPickerPreviewState({ previewOnTap: true });
  touch.open({ runway: '34R', stage: 'sid' });
  assert.equal(touch.cardTapAction(dep2).action, 'preview');
  assert.deepEqual(touch.activePreview(), { id: 'DEP2', branch: 'SOLO' });
  assert.equal(touch.branchTapAction(depa1, 'SOUTH').action, 'preview');
  assert.deepEqual(touch.activePreview(), { id: 'DEPA1', branch: 'SOUTH' });

  // Turning Preview on tap OFF allows immediate apply, and saving the pre-apply snapshot lets Undo restore cleanly.
  touch.setPreviewOnTap(false);
  const current = { rwy: '34R', sid: 'DEPA1', trans: 'LUMEN' };
  const outcome = touch.cardTapAction(dep2);
  assert.equal(outcome.action, 'apply');
  const patch = touch.buildApplyPatch({
    side: 'departure', stage: 'sid', runway: '34R', candidate: dep2, branch: outcome.branch, plan, currentValues: current,
  });
  assert.deepEqual(patch, { rwy: '34R', sid: 'DEP2', trans: 'SOLO' });
  const undoSnapshot = Object.fromEntries(Object.keys(patch).map(k => [k, current[k]]));
  assert.deepEqual(undoSnapshot, { rwy: '34R', sid: 'DEPA1', trans: 'LUMEN' });
});

test('procedure-map geometry helpers compute distance, format constraints, and prevent label collisions', () => {
  assert.ok(haversineNm([139.78, 35.55], [139.78, 36.55]) > 59 && haversineNm([139.78, 35.55], [139.78, 36.55]) < 61);
  assert.equal(formatAltitudeConstraint(['+', 6000, 0], 14000), '6000A');
  assert.equal(formatAltitudeConstraint(['B', 7000, 5000], 14000), '5000–7000');
  assert.equal(formatAltitudeConstraint(['+', 14000, 0], 14000), 'FL140A');
  assert.equal(formatSpeedConstraint(['-', 220]), 'MAX 220 KT');
  assert.equal(formatSpeedConstraint(['+', 180]), 'MIN 180 KT');
  assert.equal(formatSpeedConstraint([null, 160]), 'AT 160 KT');

  const geom = collectProcedureGeometry({
    legs: [
      { type: 'IF', ident: 'FIXA', at: [139.78, 35.60], connect: false, altitude: ['+', 3000, 0], speed: ['-', 210] },
      { type: 'TF', ident: 'FIXB', at: [139.78, 35.80], connect: true, altitude: ['+', 9000, 0], speed: null },
    ],
    transitions: {
      EXIT1: [
        { type: 'IF', ident: 'FIXB', at: [139.78, 35.80], connect: false },
        { type: 'TF', ident: 'EXIT1', at: [139.78, 36.00], connect: true },
      ],
    },
  }, { side: 'departure', kind: 'sid', transitionName: 'EXIT1', transitionAltFt: 14000 });
  assert.equal(geom.hasGeometry, true);
  assert.ok(geom.distanceNm > 23 && geom.distanceNm < 25);
  assert.match(summarizeConstraints(geom.constraints), /FIXA 3000A\/MAX 210 KT/);

  const placer = createLabelPlacer(400, 300, [{ x: 0, y: 0, w: 120, h: 36 }]);
  const first = placer.place(150, 150, 60, 20);
  const second = placer.place(150, 150, 60, 20);
  assert.ok(first && second);
  const overlaps = first.x < second.x + second.w && first.x + first.w > second.x &&
    first.y < second.y + second.h && first.y + first.h > second.y;
  assert.equal(overlaps, false, 'adjacent labels at same point must not overlap');

  // Fix callout vertical spacing prevents altitude bars (y-7 / y+6) from touching fix name, speed text, or box border.
  const callout = computeFixLabelLayout(1, true);
  const identBottom = callout.identY + 5.5;
  const altOverline = callout.altYs[0] - 7;
  const altUnderline = callout.altYs[0] + 6;
  const speedTop = callout.speedY - 5;
  const speedBottom = callout.speedY + 5;
  assert.ok(altOverline - identBottom >= 4, 'fix name must stay clear of altitude overline');
  assert.ok(speedTop - altUnderline >= 5, 'altitude underline must stay clear of speed row');
  assert.ok(callout.height - speedBottom >= 5, 'speed row must stay clear of bottom card border');
});
