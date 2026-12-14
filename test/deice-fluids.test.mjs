import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FLUIDS, SEASON, fluidOptions, mixInRange, seasonCurrent } from '../public/deice-fluids.js';

const winter = Date.UTC(2026, 11, 13);
const base = { nowMs: winter, product: 'launch', code: 'snowModerate', oatC: -5, coldSoaked: false };
const options = changes => fluidOptions({ ...base, ...changes });
const mixes = changes => options(changes).map(option => option.mix);

test('the 2026–27 edition is gated by issue and local review dates', () => {
  assert.equal(SEASON, '2026–27');
  const issue = Date.UTC(2026, 7, 11);
  const review = Date.UTC(2027, 7, 1);
  for (const nowMs of [null, NaN, Infinity, String(winter), issue - 1, review, review + 1]) {
    assert.equal(seasonCurrent(nowMs), false);
    assert.deepEqual(options({ nowMs }), []);
  }
  for (const nowMs of [issue, winter, review - 1]) {
    assert.equal(seasonCurrent(nowMs), true);
    assert.ok(options({ nowMs }).length > 0);
  }
});

test('no interpolation for missing inputs, unsupported precipitation, or unknown aircraft skin state', () => {
  assert.deepEqual(fluidOptions(), []);
  for (const product of [null, 'type I', 'Type IV', 'launch plus', '__proto__', 'joba ']) {
    assert.deepEqual(options({ product }), []);
  }
  for (const oatC of [null, undefined, NaN, Infinity, '0', 0.01, 8]) assert.deepEqual(options({ oatC }), []);
  for (const coldSoaked of [true, null, undefined, 0, 'false']) assert.deepEqual(options({ coldSoaked }), []);
  for (const code of ['none', 'snowHeavy', 'unsupported', 'unknown', 'fzra', 'fzfgSnow', 'icePellets', null]) {
    assert.deepEqual(options({ code }), []);
  }
});

test('Tables 32 and 33 distinguish the exact product and do not assume more concentrate lasts longer', () => {
  assert.deepEqual(options({}), [
    { mix: '75/25', low: 50, high: 90 },
    { mix: '100/0', low: 55, high: 90 },
  ]);
  assert.deepEqual(options({ product: 'joba' }), [{ mix: '100/0', low: 40, high: 85 }]);
  assert.deepEqual(options({ code: 'snowLight' }), [
    { mix: '75/25', low: 90, high: 160 },
    { mix: '100/0', low: 90, high: 145 },
  ]);
});

test('application and product limits apply even when a mix has nominal LOUT below its last published band', () => {
  assert.deepEqual(mixes({ oatC: 0 }), ['50/50', '75/25', '100/0']);
  assert.deepEqual(mixes({ oatC: -3 }), ['50/50', '75/25', '100/0']);
  assert.deepEqual(mixes({ oatC: -3.01 }), ['75/25', '100/0']);
  assert.deepEqual(mixes({ oatC: -14 }), ['75/25', '100/0']);
  assert.deepEqual(mixes({ oatC: -14.01 }), ['100/0']);
  assert.deepEqual(options({ oatC: -28.5 }), [{ mix: '100/0', low: 1, high: 6 }]);
  assert.deepEqual(options({ oatC: -28.51 }), []);
  assert.deepEqual(mixes({ oatC: 0, product: 'joba' }), ['100/0']);
  assert.deepEqual(options({ oatC: -29, product: 'joba' }), [{ mix: '100/0', low: 15, high: 30 }]);
  assert.deepEqual(options({ oatC: -29.01, product: 'joba' }), []);
});

test('temperature bands use exact OAT without rounding at snow category boundaries', () => {
  const low = oatC => options({ oatC, code: 'snowVeryLight' }).at(-1).low;
  for (const [oatC, warmer, colder] of [[-3, 170, 145], [-8, 145, 130], [-14, 130, 75], [-18, 75, 30], [-25, 30, 20]]) {
    assert.equal(low(oatC), warmer);
    assert.equal(low(oatC - 0.01), colder);
  }
});

test('note 10 cuts off drizzle and light freezing rain inside the −14°C band', () => {
  for (const { id: product } of FLUIDS) {
    for (const code of ['fzdz', 'fzraLight']) {
      assert.ok(options({ code, oatC: -10, product }).length > 0);
      assert.deepEqual(options({ code, oatC: -10.01, product }), []);
    }
  }
  assert.deepEqual(options({ code: 'fog', oatC: -3 })[0], { mix: '50/50', low: 85, high: 165 });
  assert.deepEqual(options({ code: 'fzdz', oatC: -3 })[0], { mix: '50/50', low: 30, high: 50 });
  assert.deepEqual(options({ code: 'fzraLight', oatC: -3 })[0], { mix: '50/50', low: 20, high: 25 });
});

test('active frost has fixed times, the product qualification still applies, no HOT below −25°C', () => {
  const frost = (oatC, product = 'launch') => options({ code: 'frost', oatC, product }).map(({ low, high }) => {
    assert.equal(low, high);
    return low;
  });
  assert.deepEqual(frost(-3), [180, 300, 720]);
  assert.deepEqual(frost(-3, 'joba'), [720]);
  assert.deepEqual(frost(-10), [300, 600]);
  assert.deepEqual(frost(-10.1), [60, 360]);
  assert.deepEqual(frost(-14.1), [360]);
  assert.deepEqual(frost(-21), [360]);
  assert.deepEqual(frost(-25), [240]);
  assert.deepEqual(frost(-25.01), []);
});

test('FAA Generic Type IV (Table 20) provides conservative worldwide coverage and cold cutoffs', () => {
  assert.equal(FLUIDS[0].id, 'generic');
  assert.deepEqual(options({ product: 'generic', oatC: -3, code: 'snowLight' }), [
    { mix: '50/50', low: 25, high: 60 },
    { mix: '75/25', low: 75, high: 125 },
    { mix: '100/0', low: 55, high: 110 },
  ]);
  assert.deepEqual(options({ product: 'generic', oatC: -5, code: 'snowModerate' }), [
    { mix: '75/25', low: 30, high: 65 },
    { mix: '100/0', low: 25, high: 45 },
  ]);
  assert.deepEqual(options({ product: 'generic', oatC: -25, code: 'snowModerate' }), [
    { mix: '100/0', low: 1, high: 3 },
  ]);
  assert.deepEqual(options({ product: 'generic', oatC: -25.01, code: 'snowModerate' }), []);
  assert.deepEqual(options({ product: 'generic', oatC: -10, code: 'fzraLight' }), [
    { mix: '75/25', low: 15, high: 25 },
    { mix: '100/0', low: 15, high: 25 },
  ]);
  assert.deepEqual(options({ product: 'generic', oatC: -10.01, code: 'fzraLight' }), []);
});

test('active-tracking allowAboveZero clamps mild warming above 0°C without relaxing initial planning', () => {
  assert.equal(mixInRange('launch', '75/25', 0.2), false);
  assert.equal(mixInRange('launch', '75/25', 0.2, { allowAboveZero: true }), true);
  assert.equal(mixInRange('launch', '75/25', -15, { allowAboveZero: true }), false);
  assert.deepEqual(options({ oatC: 0.2 }), []);
  assert.deepEqual(options({ oatC: 0.2, allowAboveZero: true }), options({ oatC: 0 }));
});
