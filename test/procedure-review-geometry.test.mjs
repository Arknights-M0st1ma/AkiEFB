import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  collectProcedureGeometry, combineProcedureGeometry, exactApproachVia,
} from '../public/procedure-map.js';

const runwayObj = { ident: '19', ends: [[0, 0], [0, -0.02]] };
const leg = (ident, lat, type = 'TF') => ({
  ident, at: lat == null ? null : [0, lat], type, connect: type !== 'IF',
});
const departure = { side: 'departure', kind: 'sid', runwayObj };
const arrival = { side: 'arrival', kind: 'star', runwayObj };
const approach = { side: 'arrival', kind: 'approach', runwayObj };

test('SID uses the catalog runway link exactly once and never assumes the first transition', () => {
  const first = leg('FIRST', -0.12, 'DF');
  const sid = { legs: [first], transitions: { ONE: [leg('ONE', -0.3)] } };
  const geom = collectProcedureGeometry(sid, departure);
  assert.equal(geom.segments.length, 0);
  assert.deepEqual(geom.fixes.map(f => f.ident), ['FIRST']);
  sid.runwayLink = { to: first.at, approximate: true };
  const linked = collectProcedureGeometry(sid, departure);
  assert.deepEqual(linked.segments, [{ pts: [runwayObj.ends[1], first.at], approximate: true }]);
  assert.equal(linked.distanceNm, 6);
  assert.equal(linked.legRows[0].distNm, 6);
  const missing = collectProcedureGeometry(sid, { ...departure, transitionName: 'UNKNOWN' });
  assert.equal(missing.discontinuous, true);
  assert.equal(missing.distanceNm, 6);
});

test('breaks on missing coordinates, vectors and disconnected IF legs across sections', () => {
  const sid = {
    legs: [
      leg('A', 0.2, 'IF'), leg('UNKNOWN', null), leg('B', 0.3),
      leg('VECTORS', 0.4, 'VM'), leg('C', 0.5), leg('D', 0.6),
    ],
    transitions: { ENRT: [leg('E', 1.8, 'IF'), leg('ENRT', 1.9)] },
  };
  const geom = collectProcedureGeometry(sid, { ...departure, transitionName: 'ENRT' });
  assert.equal(geom.discontinuous, true);
  assert.deepEqual(geom.segments.map(s => s.pts), [[[0, 0.5], [0, 0.6]], [[0, 1.8], [0, 1.9]]]);
  assert.equal(geom.distanceNm, 12);
});

test('STAR and APP keep named branches in flight order and avoid a straight line for an unresolved RF arc', () => {
  const star = collectProcedureGeometry({
    legs: [leg('B', 0.4), leg('C', 0.3, 'RF')],
    transitions: { ENTRY: [leg('ENTRY', 0.5, 'IF')] },
  }, { ...arrival, transitionName: 'ENTRY' });
  assert.deepEqual(star.fixes.map(f => f.ident), ['ENTRY', 'B', 'C']);
  assert.deepEqual(star.segments.map(seg => seg.pts), [[[0, 0.5], [0, 0.4]]]);
  assert.equal(star.discontinuous, true);
  const entry = { legs: [leg('FINAL', 0.1)], vias: { IAF: [leg('IAF', 0.2, 'IF')] } };
  const full = collectProcedureGeometry(entry, { ...approach, viaName: 'IAF' });
  assert.deepEqual(full.fixes.map(f => f.ident), ['IAF', 'FINAL']);
  assert.equal(full.distanceNm, 6);
  const direct = collectProcedureGeometry(entry, { ...approach, viaName: 'NONE' });
  assert.deepEqual(direct.fixes.map(f => f.ident), ['FINAL']);
  assert.equal(direct.distanceNm, null);
});

test('no implicit threshold extension or missed approach bridge across vectors', () => {
  const geom = collectProcedureGeometry({
    legs: [leg('FAF', 0.1, 'IF')],
    missed: [leg('MA', 0.3), leg('', null, 'VA'), leg('RETURN', 0.4), { ...leg('HOLD', 0.4, 'HM'), course: 140 }],
  }, approach);
  assert.deepEqual(geom.segments, []);
  assert.deepEqual(geom.missedSegments.map(s => s.pts), [[runwayObj.ends[0], [0, 0.3]]]);
  assert.equal(geom.missedHoldings.length, 1);
  assert.equal(geom.distanceNm, null);
});

test('AUTO via follows only a published, exact STAR exit and first fixed via leg as on MAP', () => {
  const star = { legs: [leg('JOIN', 0.3)] };
  const app = { vias: { JOIN: [leg('JOIN', 0.3005, 'IF'), leg('IAF', 0.2)] } };
  assert.equal(exactApproachVia(star, app), 'JOIN');
  assert.equal(exactApproachVia(null, app), '');
  assert.equal(exactApproachVia(star, { vias: { OTHER: app.vias.JOIN } }), '');
  assert.equal(exactApproachVia(star, { vias: { JOIN: [leg('JOIN', 0.31)] } }), '');
  assert.equal(exactApproachVia(star, { vias: { JOIN: [leg('OTHER', 0.3)] } }), '');
  assert.equal(exactApproachVia(star, { vias: { JOIN: [leg('JOIN', 0.3, 'VM')] } }), '');
  assert.equal(exactApproachVia({ legs: [...star.legs, leg('', null, 'VM')] }, app), '');
});

test('REVIEW preserves published legs and restrictions without adding STAR to approach distance', () => {
  const star = collectProcedureGeometry({ legs: [leg('A', 0.5, 'IF'), leg('B', 0.4)] }, arrival);
  const app = collectProcedureGeometry({
    legs: [leg('C', 0.2, 'IF'), { ...leg('D', 0.1), speed: ['-', 160] }],
    missed: [leg('MA', 0.3)],
  }, approach);
  const review = combineProcedureGeometry([star, app]);
  assert.equal(review.hasGeometry, true);
  assert.equal(review.discontinuous, true);
  assert.equal(review.distanceNm, 12);
  assert.deepEqual(review.segments, [...star.segments, ...app.segments]);
  assert.deepEqual(review.legRows.map(f => f.ident), ['A', 'B', 'C', 'D']);
  assert.deepEqual(review.constraints, app.constraints);
  assert.deepEqual(review.missedFixes, app.missedFixes);
  assert.equal(combineProcedureGeometry([star, null]).distanceNm, star.distanceNm);
  assert.equal(combineProcedureGeometry([null, null]).hasGeometry, false);
  assert.deepEqual(combineProcedureGeometry([]).legRows, []);
  const matching = collectProcedureGeometry({ legs: [leg('B', 0.4, 'IF'), leg('C', 0.2)] }, approach);
  assert.equal(combineProcedureGeometry([star, matching]).discontinuous, false);
});

test('REVIEW collapses only redundant STAR exit and VIA initials at the same position', () => {
  const star = collectProcedureGeometry({
    legs: [leg('ENTRY', 0.6, 'IF'), { ...leg('ROSEL', 0.4), altitude: ['+', 5000] }],
  }, arrival);
  const review = first => combineProcedureGeometry([star, collectProcedureGeometry({
    legs: [leg('FINAL', 0.2)], vias: { ROSEL: [first] },
  }, { ...approach, viaName: 'ROSEL' })]);
  const initial = leg('ROSEL', 0.4, 'IF');
  const merged = review(initial);
  assert.deepEqual(merged.legRows.map(row => row.ident), ['ENTRY', 'ROSEL', 'FINAL']);
  assert.equal(merged.legRows[1].altText, '5000A');
  assert.equal(merged.fixes.length, 3);
  assert.equal(review({ ...initial, altitude: ['+', 5000] }).legRows.length, 3);
  assert.equal(review({ ...initial, altitude: ['-', 8000] }).legRows[2].altText, '8000B');
  assert.equal(review({ ...initial, speed: ['-', 200] }).legRows[2].spdText, 'MAX 200 KT');
  assert.equal(review({ ...initial, flyover: true }).legRows[2].flyover, true);
  assert.equal(review(leg('ROSEL', 0.4005, 'IF')).legRows.length, 4);
  assert.equal(review(leg('OTHER', 0.4, 'IF')).legRows.length, 4);
});
