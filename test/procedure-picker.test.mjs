import test from 'node:test';
import assert from 'node:assert/strict';
import { procedurePage } from '../public/procedure-picker.js';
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
