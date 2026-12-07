import test from 'node:test';
import assert from 'node:assert/strict';
import { ARRIVAL_RANGE_NM, MetarWatch, metarSignature, metarTime } from '../public/metar-watch.js';

const report = text => ({ text });
const observe = (watch, overrides = {}) => watch.observe({
  role: 'departure', icao: 'VHHH', report: report('METAR A'), onGround: true, ...overrides,
});

test('the first report for an airport is remembered, not announced', () => {
  const watch = new MetarWatch();
  assert.equal(observe(watch), null);
  assert.equal(observe(watch), null, 'the same text is not an update');
});

test('a changed departure report is announced while the aircraft is on the ground', () => {
  const watch = new MetarWatch();
  observe(watch);
  const hit = observe(watch, { report: report('METAR B') });
  assert.equal(hit?.icao, 'VHHH');
  assert.equal(hit?.role, 'departure');
});

test('a departure change after take-off stays silent, including after landing', () => {
  const watch = new MetarWatch();
  observe(watch);
  assert.equal(observe(watch, { report: report('METAR B'), onGround: false }), null);
  // Once airborne, departure METAR updates remain permanently suppressed even after landing.
  assert.equal(observe(watch, { report: report('METAR C'), onGround: true }), null);
});

test('departure METAR alerts are suppressed when departed or far from origin after reload', () => {
  const afterLanding = new MetarWatch();
  observe(afterLanding, { departed: true });
  assert.equal(observe(afterLanding, { report: report('METAR B'), onGround: true, departed: true }), null);

  const atDestination = new MetarWatch();
  observe(atDestination, { originRangeNm: 450 });
  assert.equal(observe(atDestination, { report: report('METAR B'), onGround: true, originRangeNm: 450 }), null);
});

test('arrival reports speak only inside the watch range', () => {
  const watch = new MetarWatch();
  const arrival = overrides => watch.observe({ role: 'arrival', icao: 'RJTT', report: report('A'), rangeNm: 400, ...overrides });
  arrival();
  assert.equal(arrival({ report: report('B'), rangeNm: 400 }), null, 'far away stays silent');
  const hit = arrival({ report: report('C'), rangeNm: ARRIVAL_RANGE_NM - 1 });
  assert.equal(hit?.role, 'arrival');
  assert.equal(hit?.rangeNm, ARRIVAL_RANGE_NM - 1);
});

test('the range boundary counts as inside', () => {
  const watch = new MetarWatch();
  const arrival = overrides => watch.observe({ role: 'arrival', icao: 'RJTT', report: report('A'), ...overrides });
  arrival({ rangeNm: 500 });
  assert.ok(arrival({ report: report('B'), rangeNm: ARRIVAL_RANGE_NM }));
});

test('a report without text is ignored rather than announced', () => {
  const watch = new MetarWatch();
  assert.equal(metarSignature(null), null);
  assert.equal(metarSignature({}), null);
  assert.equal(metarSignature('   '), null);
  assert.equal(observe(watch, { report: report('A') }), null);
  assert.equal(observe(watch, { report: null }), null, 'nothing to compare');
  assert.ok(observe(watch, { report: report('B') }), 'the empty sample must not swallow the next change');
});

test('plain strings are accepted as reports', () => {
  const watch = new MetarWatch();
  assert.equal(metarSignature('VHHH 011200Z 09008KT'), 'VHHH 011200Z 09008KT');
  watch.observe({ role: 'departure', icao: 'VHHH', report: 'A', onGround: true });
  assert.ok(watch.observe({ role: 'departure', icao: 'VHHH', report: 'B', onGround: true }));
});

test('reset forgets what it has seen', () => {
  const watch = new MetarWatch();
  observe(watch);
  watch.reset();
  assert.equal(observe(watch, { report: report('B') }), null, 'after a reset the next report is a first sighting');
});

test('the change carries the report it replaced', () => {
  const watch = new MetarWatch();
  observe(watch);
  const hit = observe(watch, { report: report('METAR B') });
  assert.equal(hit.previous.text, 'METAR A');
  assert.equal(hit.report.text, 'METAR B');
});

test('the observation time prefers the server report time over the text group', () => {
  assert.equal(metarTime({ text: 'VHHH 011200Z 09008KT', issued: '2026-12-01T03:20:00Z' }), Math.round(Date.parse('2026-12-01T03:20:00Z') / 1000));
  const fromText = metarTime('VHHH 011200Z 09008KT 9999');
  assert.ok(Number.isFinite(fromText), 'falls back to the DDHHMMZ group');
  const parsed = new Date(fromText * 1000);
  assert.equal(parsed.getUTCDate(), 1);
  assert.equal(parsed.getUTCHours(), 12);
  assert.equal(parsed.getUTCMinutes(), 0);
});

test('a report without any time yields null instead of a wrong stamp', () => {
  assert.equal(metarTime(null), null);
  assert.equal(metarTime({ text: 'NO TIME GROUP HERE' }), null);
  assert.equal(metarTime({ text: 'VHHH 999999Z' }), null);
});