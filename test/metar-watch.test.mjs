import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARRIVAL_RANGE_NM,
  DEFAULT_TRANSITION_ALT_FT,
  DEPARTURE_CLIMB_RANGE_NM,
  MetarWatch,
  metarSignature,
  metarTime,
} from '../public/metar-watch.js';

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

test('departure METAR alerts continue during initial climb below transition altitude and stop permanently once passing TA', () => {
  const watch = new MetarWatch();
  // Baseline on ground at VHHH (TA 9000 ft)
  assert.equal(observe(watch, {
    report: report('VHHH 010000Z 07010KT'),
    onGround: true,
    altitudeFt: 30,
    transitionAltitudeFt: 9000,
    originRangeNm: 0,
  }), null);

  // Airborne in initial climb below TA (4500 ft < 9000 ft, 18 NM from origin) -> alert still fires!
  const climbHit = observe(watch, {
    report: report('VHHH 010010Z 08014KT'),
    onGround: false,
    departed: true,
    altitudeFt: 4500,
    transitionAltitudeFt: 9000,
    originRangeNm: 18,
  });
  assert.equal(climbHit?.role, 'departure');
  assert.equal(climbHit?.icao, 'VHHH');
  assert.equal(climbHit?.onGround, false);
  assert.equal(climbHit?.transitionAltitudeFt, 9000);

  // Passing Transition Altitude (9000 ft) -> departure METAR stops!
  assert.equal(observe(watch, {
    report: report('VHHH 010020Z 09016KT'),
    onGround: false,
    departed: true,
    altitudeFt: 9000,
    transitionAltitudeFt: 9000,
    originRangeNm: 28,
  }), null);

  // Permanently latched off even if later descending below 9000 ft or landing.
  assert.equal(observe(watch, {
    report: report('VHHH 010030Z 10012KT'),
    onGround: false,
    departed: true,
    altitudeFt: 4000,
    transitionAltitudeFt: 9000,
    originRangeNm: 10,
  }), null);
  assert.equal(observe(watch, {
    report: report('VHHH 010040Z 11010KT'),
    onGround: true,
    departed: true,
    landed: true,
    altitudeFt: 30,
    transitionAltitudeFt: 9000,
    originRangeNm: 0,
  }), null);
});

test('departure METAR uses default 10,000 ft TA fallback and suppresses distant descents after reload', () => {
  const watch = new MetarWatch();
  assert.equal(DEFAULT_TRANSITION_ALT_FT, 10_000);
  observe(watch, { report: report('METAR 1'), onGround: true, altitudeFt: 100 });
  // Below default 10,000 ft TA -> fires
  assert.ok(observe(watch, { report: report('METAR 2'), onGround: false, departed: true, altitudeFt: 8500, originRangeNm: 20 }));
  // At default 10,000 ft TA -> stops
  assert.equal(observe(watch, { report: report('METAR 3'), onGround: false, departed: true, altitudeFt: 10_000, originRangeNm: 30 }), null);

  // Fresh watch after browser reload while descending below TA near destination (> DEPARTURE_CLIMB_RANGE_NM from origin)
  const reloaded = new MetarWatch();
  observe(reloaded, { report: report('METAR 1'), onGround: false, departed: true, altitudeFt: 4000, transitionAltitudeFt: 9000, originRangeNm: DEPARTURE_CLIMB_RANGE_NM + 20 });
  assert.equal(
    observe(reloaded, { report: report('METAR 2'), onGround: false, departed: true, altitudeFt: 3000, transitionAltitudeFt: 9000, originRangeNm: DEPARTURE_CLIMB_RANGE_NM + 25 }),
    null,
  );
});

test('arrival METAR alerts stop after landing (via OOOI ON/IN or touchdown) and resume on go-around', () => {
  const watch = new MetarWatch();
  const arr = overrides => watch.observe({
    role: 'arrival',
    icao: 'RJTT',
    report: report('RJTT 010100Z 34010KT'),
    onGround: false,
    departed: true,
    landed: false,
    rangeNm: 20,
    ...overrides,
  });

  // Baseline airborne approach inside 150 NM
  assert.equal(arr(), null);
  // Airborne change inside range -> announces
  assert.ok(arr({ report: report('RJTT 010110Z 34014KT'), rangeNm: 10 }));

  // After landing (OOOI ON set, onGround true, 0 NM from destination) -> silenced!
  assert.equal(arr({ report: report('RJTT 010120Z 35012KT'), onGround: true, landed: true, rangeNm: 0 }), null);
  assert.equal(watch.shouldWatchArrival({ onGround: true, departed: true, landed: true, rangeNm: 0 }), false);

  // Go-around (airborne again with landed=false) -> arrival alerts resume!
  assert.ok(arr({ report: report('RJTT 010125Z 36018KT'), onGround: false, landed: false, rangeNm: 4 }));

  // Touchdown without explicit OOOI ON flag (airborne -> onGround transition) -> silenced!
  assert.equal(arr({ report: report('RJTT 010130Z 36015KT'), onGround: true, landed: false, rangeNm: 0.5 }), null);
  assert.equal(watch.shouldWatchArrival({ onGround: true, departed: true, landed: false, rangeNm: 0.5 }), false);

  // Fresh watch after browser reload while parked at gate (events.on / events.in present -> landed=true)
  const parked = new MetarWatch();
  assert.equal(parked.shouldWatchArrival({ onGround: true, departed: true, landed: true, rangeNm: 0 }), false);
  parked.observe({ role: 'arrival', icao: 'RJTT', report: report('A'), onGround: true, landed: true, rangeNm: 0 });
  assert.equal(parked.observe({ role: 'arrival', icao: 'RJTT', report: report('B'), onGround: true, landed: true, rangeNm: 0 }), null);
});