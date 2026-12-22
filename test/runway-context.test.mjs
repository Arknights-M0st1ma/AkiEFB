import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRunwayIdent,
  parseAtisExpectedRunways,
  estimateWindRunways,
  resolveExpectedRunways,
} from '../public/runway-context.js';

test('normalizeRunwayIdent normalizes leading RWY prefix and pads single digits', () => {
  assert.equal(normalizeRunwayIdent('RW5'), '05');
  assert.equal(normalizeRunwayIdent('RWY 34R'), '34R');
  assert.equal(normalizeRunwayIdent('RY 4L'), '04L');
  assert.equal(normalizeRunwayIdent('07l'), '07L');
  assert.equal(normalizeRunwayIdent('37L'), '');
  assert.equal(normalizeRunwayIdent('00'), '');
});

test('parseAtisExpectedRunways isolates ARR vs DEP runways and ignores CLSD/RVR/braking/NOTAM clauses', () => {
  const reports = [{
    kind: 'ATIS',
    code: 'K',
    text: 'RJTT INFO K 0430Z. WIND 33012KT. ARR RWY 34L 34R DEP RWY 34R 05. RWY 22 CLSD DUE WIP. RWY 16R RVR 600M. RWY 23 BRAKING ACTION MEDIUM. NOTAM RWY 16L PAPI U/S.',
  }];
  const published = ['05', '16L', '16R', '22', '23', '34L', '34R'];
  const dep = parseAtisExpectedRunways(reports, 'departure', published);
  assert.deepEqual(dep.runways, ['34R', '05']);
  assert.equal(dep.sourceReport?.code, 'K');
  assert.ok(dep.ignoredClauses.some(c => /CLSD/u.test(c)));
  assert.ok(dep.ignoredClauses.some(c => /RVR/u.test(c)));
  assert.ok(dep.ignoredClauses.some(c => /BRAKING/u.test(c)));
  assert.ok(dep.ignoredClauses.some(c => /NOTAM/u.test(c)));

  const arr = parseAtisExpectedRunways(reports, 'arrival', published);
  assert.deepEqual(arr.runways, ['34L', '34R']);
});

test('D-ATIS abbreviated parallel runways stay on their side and respect published runways', () => {
  const text = 'ARRVG RWYS 25L/R DEPG RWY 07L/C/R. LNDG RWY 25C CLSD.';
  const published = ['07L', '07C', '25L', '25R', '25C'];
  assert.deepEqual(parseAtisExpectedRunways(text, 'departure', published).runways, ['07L', '07C']);
  assert.deepEqual(parseAtisExpectedRunways(text, 'arrival', published).runways, ['25L', '25R']);
  assert.deepEqual(parseAtisExpectedRunways('DEPARTURES, RWY 07C/R.', 'departure').runways, ['07C', '07R']);
});

test('US D-ATIS RY entries override opposing wind estimates without borrowing other runways', () => {
  const report = { kind: 'ATIS', code: 'F',
    text: 'ILS RY 9R, ILS RY 9L. DEPG RY 9L. RY 27L CLSD. RY 27R RVR 1200.' };
  const runwayDetails = {
    '09L': { headingTrue: 90 }, '09R': { headingTrue: 90 },
    '27L': { headingTrue: 270 }, '27R': { headingTrue: 270 },
  };
  for (const [side, expected] of [['departure', ['09L']], ['arrival', ['09R', '09L']]]) {
    const result = resolveExpectedRunways({ side, atisReports: [report], runwayDetails,
      wind: { direction: 270, speed: 15 } });
    assert.equal(result.source, 'atis');
    assert.deepEqual(result.runways, expected);
    assert.deepEqual(result.ignoredClauses, ['RY 27L CLSD', 'RY 27R RVR 1200']);
    assert.equal(result.atisText, report.text);
  }
  assert.deepEqual(parseAtisExpectedRunways('LNDG RYS 9L/R', 'arrival', ['09L']).runways, ['09L']);
});

test('parseAtisExpectedRunways never treats closed or RVR-only ATIS clauses as active runways', () => {
  const noisy = [{
    kind: 'ATIS',
    code: 'M',
    text: 'EDDF INFO M. RWY 25C CLOSED FOR MAINTENANCE. RWY 25R RVR 550M. CAUTION BIRDS VICINITY RWY 18.',
  }];
  const published = ['07L', '07C', '07R', '18', '25L', '25C', '25R'];
  const dep = parseAtisExpectedRunways(noisy, 'departure', published);
  assert.deepEqual(dep.runways, []);
  assert.equal(dep.ignoredClauses.length, 3);

  const arr = parseAtisExpectedRunways(noisy, 'arrival', published);
  assert.deepEqual(arr.runways, []);
});

test('parseAtisExpectedRunways never borrows DEP-only ATIS for arrival or vice versa', () => {
  const depOnly = [{ kind: 'DEP', code: 'A', text: 'DEP RWY 07R IN USE' }];
  assert.deepEqual(parseAtisExpectedRunways(depOnly, 'departure', ['07L', '07R']).runways, ['07R']);
  assert.deepEqual(parseAtisExpectedRunways(depOnly, 'arrival', ['07L', '07R']).runways, []);
});

test('estimateWindRunways returns parallel aligned runways and stays empty on calm/variable/light wind', () => {
  const details = {
    '34L': { headingTrue: 337, lengthFt: 9843 },
    '34R': { headingTrue: 337, lengthFt: 11024 },
    '16L': { headingTrue: 157, lengthFt: 11024 },
    '16R': { headingTrue: 157, lengthFt: 9843 },
    '05': { headingTrue: 46, lengthFt: 8202 },
  };
  assert.deepEqual(estimateWindRunways({ direction: 330, speed: 12 }, details), ['34R', '34L']);
  assert.deepEqual(estimateWindRunways({ direction: 0, speed: 0 }, details), []);
  assert.deepEqual(estimateWindRunways({ direction: 'VRB', speed: 6 }, details), []);
  assert.deepEqual(estimateWindRunways({ direction: 330, speed: 2 }, details), []);
});

test('resolveExpectedRunways prioritizes ATIS over wind estimate and reports Unavailable honestly', () => {
  const details = {
    '34L': { headingTrue: 337, lengthFt: 9843 },
    '34R': { headingTrue: 337, lengthFt: 11024 },
  };
  const fromAtis = resolveExpectedRunways({
    side: 'departure',
    atisReports: [{ kind: 'DEP', code: 'D', text: 'EXPECT DEP RWY 34R' }],
    wind: { direction: 160, speed: 10 },
    runwayDetails: details,
    publishedRunways: ['34L', '34R'],
  });
  assert.equal(fromAtis.source, 'atis');
  assert.equal(fromAtis.badge, 'ATIS');
  assert.deepEqual(fromAtis.runways, ['34R']);

  const fromWind = resolveExpectedRunways({
    side: 'arrival',
    atisReports: [{ kind: 'ARR', code: 'E', text: 'RWY 34L CLSD. RWY 34R RVR 700M.' }],
    wind: { direction: 340, speed: 14 },
    windSourceLabel: 'TAF ETA est.',
    runwayDetails: details,
    publishedRunways: ['34L', '34R'],
  });
  assert.equal(fromWind.source, 'wind');
  assert.equal(fromWind.badge, 'TAF ETA est.');
  assert.deepEqual(fromWind.runways, ['34R', '34L']);
  assert.equal(fromWind.ignoredClauses.length, 2);

  const unavailable = resolveExpectedRunways({
    side: 'departure',
    atisReports: [],
    wind: { direction: 'VRB', speed: 3 },
    runwayDetails: details,
    publishedRunways: ['34L', '34R'],
  });
  assert.equal(unavailable.source, 'none');
  assert.equal(unavailable.badge, 'Unavailable');
  assert.deepEqual(unavailable.runways, []);
});
