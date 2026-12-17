import test from 'node:test';
import assert from 'node:assert/strict';
import { assessTreatment, daylightAt, groundState, startUnix, trackTreatment, validRecord } from '../public/deice-model.js';
import { SEASON } from '../public/deice-fluids.js';
import { LiveFlight } from '../src/live-flight.mjs';

const nowMs = Date.UTC(2026, 11, 13, 12);
const start = nowMs / 1000;
const plan = { flight: { airline: { callsign: 'TEST' }, originLatitude: 50, originLongitude: 0 },
  planned: { times: { offBlockUnix: start } } };
const sample = { latitude: 50, longitude: 0, oatC: -5, onGround: true, zuluTimeSec: 43200, simTimeSec: 1, receivedAtMs: nowMs };
const base = { wing: 'snow', code: 'snowModerate', product: 'launch', confirmed: true, oatC: -5, minutes: 20, nowMs };
const record = { key: 'flight', season: SEASON, start, checked: start, savedAt: nowMs, code: 'snowModerate', oatC: -5,
  coldest: -5, source: 'simulator', simulator: 'xplane', product: 'launch', mix: '75/25', low: 50, high: 90 };
const ground = { sample, source: 'simulator', simulator: 'xplane', clock: start };
const assess = (changes = {}) => assessTreatment({ ...base, ...changes });
const track = (minutes, changes = {}, code = 'snowModerate', applied = record) =>
  trackTreatment(applied, { ...ground, clock: start + minutes * 60, ...changes }, { code }, nowMs);

test('solar classification uses the aircraft clock and location, leaving twilight or unknowns unclassified', () => {
  assert.equal(daylightAt(start, 50, 0), true);
  assert.equal(daylightAt(start, 50, 179), false);
  assert.equal(daylightAt(start, 0, 90), null);
  assert.equal(daylightAt(start, 85, 0), false);
  assert.equal(daylightAt(null, 0, 0), null);
  assert.equal(daylightAt(start, null, null), null);
});

test('the live flight must match this departure and be fresh, on the ground and near the airport', () => {
  const live = new LiveFlight(plan);
  live.update(sample);
  const state = (latest = sample, fresh = true) => groundState(plan, { fresh, snapshot: { latest, live: live.result() } });
  assert.equal(state().clock, start);
  assert.ok(state(sample, false).error);
  for (const changes of [{ paused: true }, { replay: true }, { oatC: null }, { longitude: -10 }, { latitude: null }])
    assert.ok(state({ ...sample, ...changes }).error);
  assert.equal(state({ ...sample, onGround: false }).airborne, true);
  assert.ok(groundState(plan, { fresh: true, snapshot: { latest: sample, live: { flightKey: 'other' } } }).error);
  live.gap();
  live.update({ ...sample, zuluTimeSec: 43215, simTimeSec: 16 });
  assert.equal(state().clock, start + 15);
  assert.ok(state().warning);
  live.update({ ...sample, onGround: false, zuluTimeSec: 43220, simTimeSec: 21 });
  live.update({ ...sample, onGround: false, zuluTimeSec: 43221, simTimeSec: 22 });
  assert.equal(state().ended, true);
});

test('a wet ramp alone does not justify spraying, surface contamination and active icing lead to different steps', () => {
  assert.match(assess({ wing: '' }).title, /Check the wing/);
  assert.match(assess({ wing: 'clean', oatC: 8, code: 'none' }).title, /Monitor/);
  const removal = assess({ wing: 'frost', code: 'none' });
  assert.match(removal.title, /De-ice only/);
  assert.match(removal.detail, /freezing point/);
  assert.deepEqual(removal.options, []);
  assert.match(assess({ wing: 'clean' }).title, /Anti-ice/);
  assert.match(assess().title, /Type I → Type IV/);
});

test('mix ranking uses the lower HOT bound strictly, actual options stay available even if the wait is too long', () => {
  assert.equal(assess().preferred, '75/25');
  assert.equal(assess({ minutes: 50 }).preferred, '100/0');
  assert.equal(assess({ minutes: 40, elapsed: 10.5 }).preferred, '100/0');
  assert.ok(assess({ minutes: 40, elapsed: 30 }).warning);
  const long = assess({ minutes: 55 });
  assert.equal(long.preferred, undefined);
  assert.ok(long.warning);
  assert.equal(long.options.length, 2);
  assert.equal(assess({ minutes: NaN }).preferred, null);
  assert.equal(assess({ product: 'joba' }).preferred, '100/0');
});

test('no candidate without the required inputs, aircraft checks, product or table coverage', () => {
  for (const changes of [{ confirmed: false }, { product: '' }, { code: 'unknown' }, { code: 'snowHeavy' },
    { code: 'unsupported' }, { oatC: 0.5 }, { oatC: null }, { oatC: -32 }, { nowMs: Date.UTC(2027, 8) }])
    assert.deepEqual(assess(changes).options, []);
});

test('the start is the final spray start, including across midnight, with exact seconds for current minute', () => {
  const midnight = Date.UTC(2026, 11, 14, 0, 3) / 1000;
  assert.equal(startUnix('23:58', midnight), midnight - 300);
  assert.equal(startUnix('00:03', midnight + 45), midnight);
  assert.equal(startUnix('00:03', midnight + 45, { exactNow: true }), midnight + 45);
  assert.equal(startUnix('00:02', midnight + 45, { exactNow: true }), midnight - 60);
  for (const value of ['', '00:04', '24:00', '12:03', '00:60', 'garbage']) assert.equal(startUnix(value, midnight), null);
});

test('stored treatments are bound to the flight and cannot restore an invented mix or longer estimates', () => {
  assert.equal(validRecord(record, 'flight'), true);
  assert.equal(validRecord(record, 'another'), false);
  for (const changes of [{ high: 95 }, { low: 52 }, { mix: '50/50' }, { savedAt: null }, { coldest: null },
    { season: 'old' }, { checked: start - 1 }, { source: 'changed' }])
    assert.equal(validRecord({ ...record, ...changes }, 'flight'), false);
});

test('HOT thresholds use the selected flight clock, no grace period or extension on improvement', () => {
  assert.equal(track(0).label, '50–90 min');
  assert.equal(track(44).state, 'active');
  assert.equal(track(45).state, 'near');
  assert.equal(track(50).state, 'limit');
  assert.equal(track(89.99).state, 'limit');
  assert.equal(track(90).state, 'expired');
  assert.equal(track(90, {}, 'unknown').state, 'expired');
  assert.equal(track(2, {}, 'frost', { ...record, low: 60, high: 60 }).label, '58 min');
  const worse = track(5, {}, 'fzraLight');
  assert.equal(worse.label, '20–40 min');
  assert.equal(track(10, {}, 'none', worse.record).label, '15–35 min');
  assert.equal(track(12, {}, 'snowLight', worse.record).label, '13–33 min');
});

test('pauses and uncertainty withhold HOT; minor clock jitter and gap warnings do not permanently invalidate', () => {
  assert.equal(track(5, { error: 'Paused' }).state, 'review');
  assert.equal(track(5, {}, 'unknown').state, 'review');

  // Minor backward clock jitter (<= 5s) does not rewind checked or invalidate the record.
  const progressed = track(2).record;
  const jitter = trackTreatment(progressed, { ...ground, clock: progressed.checked - 4 }, { code: 'snowModerate' }, nowMs);
  assert.equal(jitter.state, 'active');
  assert.equal(jitter.record.invalid, undefined);
  assert.equal(jitter.record.checked, progressed.checked);

  // Larger backward clock jump (> 5s), source change, or simulator change permanently invalidates.
  for (const changes of [{ source: 'real' }, { simulator: 'msfs2024' }, { clock: start - 6 }]) {
    const res = track(5, changes);
    assert.equal(res.state, 'invalid');
    assert.equal(res.label, 'Invalid');
    assert.ok(res.record.invalid);
  }

  // Transient telemetry gap warning triggers temporary review without setting invalid.
  const gapRes = track(5, { warning: 'gap' });
  assert.equal(gapRes.state, 'review');
  assert.equal(gapRes.label, 'Review');
  assert.equal(gapRes.record.invalid, undefined);

  // Mild warming slightly above 0°C during taxi preserves active HOT without adding time.
  const nearFreeze = { ...record, oatC: -0.3, coldest: -0.3, code: 'snowLight', low: 105, high: 180 };
  const warmed = track(5, { sample: { oatC: 0.2 } }, 'snowLight', nearFreeze);
  assert.equal(warmed.state, 'active');
  assert.equal(warmed.record.invalid, undefined);
  assert.equal(warmed.record.low, 105);
  assert.equal(warmed.record.high, 180);

  for (const code of ['snowHeavy', 'unsupported']) {
    const invalid = track(10, {}, code).record;
    assert.equal(track(20, {}, 'snowLight', invalid).state, 'invalid');
    assert.equal(track(20, {}, 'snowLight', invalid).label, 'Invalid');
  }
  assert.ok(track(3, { sample: { oatC: -20 } }, 'none').record.invalid);
  const cold = track(4, { sample: { oatC: -12 } }, 'unknown').record;
  assert.equal(cold.coldest, -12);
  const frostDrop = track(5, {}, 'frost', cold);
  assert.equal(frostDrop.record.high, 60);
  assert.equal(frostDrop.record.shortenedBy?.code, 'frost');
  assert.equal(frostDrop.record.shortenedBy?.minOatC, -12);
  const frost = { ...record, code: 'frost', low: 300, high: 300 };
  assert.equal(track(5, { sample: { oatC: -12 } }, 'none', frost).record.high, 60);
});
