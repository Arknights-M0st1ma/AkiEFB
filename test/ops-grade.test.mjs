import test from 'node:test';
import assert from 'node:assert/strict';
import { landingGrade } from '../public/ops-charts.js';
import { summarizeOpsReport } from '../src/appdata-store.mjs';

test('OPS grades both signs at the exact cutoffs without rounding a contact first', () => {
  for (const [value, expected] of [
    [0, 'smooth'], [99.9, 'smooth'], [100, 'gold'], [199.9, 'gold'], [200, 'good'],
    [299.9, 'good'], [300, 'warn'], [399.9, 'warn'], [400, 'hard'], [700, 'hard'],
  ]) {
    assert.equal(landingGrade(value), expected);
    assert.equal(landingGrade(-value), expected);
  }
});

test('invalid or absent touchdown rates are neutral', () => {
  for (const value of [undefined, null, '', '90', false, NaN, Infinity, -Infinity]) assert.equal(landingGrade(value), '');
});

test('the history card uses the same raw contact as the detail near a threshold', () => {
  const summary = summarizeOpsReport({ id: 'test', flight: {}, actual: {}, completedUnix: 1234,
    landing: { contacts: [{ rateFpm: -99.8 }] } });
  assert.equal(landingGrade(summary.landingRateFpm), 'smooth');
});
