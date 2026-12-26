import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSimBrief } from '../src/simbrief.mjs';
import { stepBelow, signedImpact } from '../public/step-below.js';

function dispatch(overrides = {}) {
  return parseSimBrief({
    params: { units: 'KGS' }, general: { initial_altitude: '35000' },
    origin: { icao_code: 'EHAM' }, destination: { icao_code: 'EICK' },
    times: { est_time_enroute: '6000' }, fuel: { enroute_burn: '5100' },
    impacts: {
      minus_2000ft: { initial_fl: '330', time_difference: '-161', burn_difference: '397' },
      minus_4000ft: { initial_fl: 310, time_enroute: 6120, enroute_burn: '5088' },
      minus_6000ft: {}, plus_2000ft: { burn_difference: 123 },
      higher_ci: { time_difference: -8, burn_difference: 120 },
    },
    navlog: { fix: [['CLB', 300], ['TOC', 900], ['FIX', 2700], ['TOD', 4500], ['DSC', 5100]]
      .map(([ident, time_total]) => ({ ident, time_total, altitude_feet: ident === 'FIX' ? 37000 : 35000 })) },
    ...overrides,
  });
}

test('Step Below reads signed SimBrief seconds and trip burn, using totals if necessary', () => {
  const plan = dispatch();
  const original = structuredClone(plan);
  assert.deepEqual(stepBelow(plan), { level: 350, unit: 'kg', rows: [
    { level: 340, estimated: true, seconds: -81, burn: 199 },
    { level: 330, estimated: false, seconds: -161, burn: 397 },
    { level: 310, estimated: false, seconds: 120, burn: -12 },
  ] });
  assert.deepEqual(plan, original);
});

test('direct 1,000 ft values, zero and pounds survive without interpolation or conversion', () => {
  const plan = dispatch({ params: { units: 'LBS' }, impacts: {
    minus_1000ft: { initial_fl: 340, time_difference: '0', burn_difference: '-20' },
    minus_2000ft: { initial_fl: 330, time_difference: '9', burn_difference: 0 },
  } });
  assert.equal(stepBelow(plan).unit, 'lb');
  assert.deepEqual(stepBelow(plan).rows[0], { level: 340, estimated: false, seconds: 0, burn: -20 });
  assert.equal(stepBelow(plan).rows[1].burn, 0);
});

test('empty, mismatched and partial scenarios do not become false zeroes or interpolations', () => {
  for (const invalid of [{}, null, { initial_fl: 350, time_difference: '100' }, { burn_difference: '' }]) {
    const plan = dispatch({ params: {}, impacts: {
      minus_1000ft: invalid, minus_2000ft: { time_difference: '40', burn_difference: 20 },
    } });
    assert.deepEqual(stepBelow(plan).rows, [
      { level: 340, estimated: false, seconds: null, burn: null },
      { level: 330, estimated: false, seconds: 40, burn: null },
    ]);
  }
  assert.match(stepBelow(dispatch({ impacts: { minus_2000ft: {} } })).message, /No lower/);
  assert.match(stepBelow(dispatch({ general: { initial_altitude: '1000' } })).message, /No lower/);
  assert.match(stepBelow({ planned: {} }).message, /Reimport/);
  assert.match(stepBelow(null).message, /Load/);
});

test('From fix prorates only the planned cruise interval, accounts for steps and rounds once', () => {
  const plan = dispatch();
  const [climb, toc, mid, tod, descent] = plan.planned.navlog;
  for (const fix of [null, climb, tod, descent, { ...mid, revisedLeg: true }, { ...mid, timeTotalSeconds: null }]) {
    assert.match(stepBelow(plan, fix, true).message, /TOC and TOD/);
  }
  assert.equal(stepBelow(plan, toc, true).rows[1].burn, 397);
  const view = stepBelow(plan, mid, true);
  assert.equal(view.level, 370);
  assert.deepEqual(view.rows[0], { level: 360, estimated: true, seconds: -40, burn: 99 });
  assert.deepEqual(view.rows[1], { level: 350, estimated: true, seconds: -81, burn: 199 });
  assert.equal(stepBelow(plan, mid).level, 350);
  plan.planned.navlog = [toc, mid];
  assert.match(stepBelow(plan, mid, true).message, /TOC and TOD/);
});

test('signed display distinguishes zero, missing, faster and higher burn', () => {
  assert.equal(signedImpact(-161, true), '−2:41');
  assert.equal(signedImpact(3672, true), '+61:12');
  assert.equal(signedImpact(-0, true), '0:00');
  assert.equal(signedImpact(1000), '+1,000');
  assert.equal(signedImpact(-415), '−415');
  assert.equal(signedImpact(null), '—');
  assert.equal(signedImpact(NaN, true), '—');
});
