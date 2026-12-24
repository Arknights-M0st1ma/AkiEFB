import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRunwayIdent,
  parseAtisExpectedRunways,
  estimateWindRunways,
  runwayWindContext,
  runwayPillText,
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
  assert.deepEqual(parseAtisExpectedRunways(text, 'arrival', published).unavailable, ['25C']);
  assert.deepEqual(parseAtisExpectedRunways(text, 'departure', published).unavailable, []);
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
  assert.deepEqual(fromWind.runways, ['34R'], 'wind cannot reinstate an explicitly closed runway');
  assert.deepEqual(fromWind.unavailable, ['34L']);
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
  assert.equal(resolveExpectedRunways({ runwayDetails: null }).source, 'none');
});

// Synthetic geometry and reports. The airport codes describe runway layouts,
// not live restrictions or authoritative information for the named airport.
const haneda = {
  '34L': { headingTrue: 337, lengthFt: 9843 }, '34R': { headingTrue: 337, lengthFt: 11024 },
  '16L': { headingTrue: 157 }, '16R': { headingTrue: 157 }, '05': { headingTrue: 46 },
};
const now = 1_800_000_000;
const weather = {
  metar: { text: 'RJTT 141100Z 33012KT', data: { obsTime: now } },
  taf: { data: { fcsts: [
    { timeFrom: now, timeTo: now + 3600, wdir: 310, wspd: 10 },
    { timeFrom: now + 3600, timeTo: now + 7200, fcstChange: 'FM', wdir: 160, wspd: 10 },
    { timeFrom: now + 3600, timeTo: now + 7200, fcstChange: 'TEMPO', wdir: 330, wspd: 20, wgst: 30 },
  ] } },
};

test('RJTT both sides use METAR near operation, prevailing forecast later, flag temporary reversal', () => {
  for (const side of ['departure', 'arrival']) {
    const advice = seconds => resolveExpectedRunways({
      side, runwayDetails: haneda, ...runwayWindContext({
        side, liveWeather: weather, targetUnix: now + seconds, nowUnix: now,
      }),
    });
    assert.deepEqual(advice(1800).runways, ['34R', '34L']);
    const later = advice(5700);
    assert.deepEqual(later.runways, ['16L', '16R']);
    assert.equal(later.badge, side === 'departure' ? 'TAF ETD est.' : 'TAF ETA est.');
    assert.match(later.conflict, /METAR tailwind/u);
    assert.equal(advice(7200).badge, 'METAR est.', 'TAF end exclusive, no fabricated forecast');
    const noMetar = runwayWindContext({ side, liveWeather: { taf: weather.taf }, targetUnix: now + 5700, nowUnix: now });
    assert.match(resolveExpectedRunways({ side, runwayDetails: haneda, ...noMetar }).conflict, /possible TAF tailwind/u);
  }
});

test('ARR honors a manual source, including a missing TAF, and does not use stale cached METAR', () => {
  const args = { side: 'arrival', nowUnix: now, liveWeather: weather, targetUnix: now + 5700 };
  const pinned = runwayWindContext({ ...args, mode: 'metar' });
  assert.equal(pinned.windMode, 'metar');
  assert.equal(pinned.wind.direction, 330);
  assert.equal(runwayWindContext({ ...args, targetUnix: null, mode: 'eta' }).wind, null);
  const cached = { metar: { cached: true, text: 'RJTT 33015KT', data: { obsTime: now - 7201 } } };
  assert.equal(runwayWindContext({ ...args, liveWeather: cached }).wind, null);
  const ofp = runwayWindContext({ ...args, liveWeather: cached, ofpWeather: { metar: 'RJTT 22005MPS' } });
  assert.equal(ofp.wind.speed, 10);
  assert.equal(ofp.windLabel, 'OFP METAR');
});

test('EDDF restrictions are role specific, survive competing reports and never replace a pilot choice', () => {
  const inputs = {
    runwayDetails: { '07C': { headingTrue: 70 }, '07L': { headingTrue: 70 }, '07R': { headingTrue: 70 } },
    atisReports: [
      { kind: 'DEP', code: 'A', text: 'DEPG RWYS 07C/R' },
      { kind: 'ATIS', code: 'B', text: 'ARR RWYS 07L/C/R. RWY 07C CLSD FOR TKOF. RWY 07L FOR LANDING ONLY.' },
    ],
    selectedRunway: '7C', plannedRunway: 'RW07L', wind: { direction: 250, speed: 12 },
  };
  const dep = resolveExpectedRunways({ ...inputs, side: 'departure' });
  assert.deepEqual(dep.unavailable, ['07C', '07L']);
  assert.deepEqual(dep.runways, ['07R']);
  assert.equal(dep.atisCode, 'A');
  assert.equal(dep.selected, '07C');
  assert.match(runwayPillText(dep), /07C restricted · OFP 07L · 07R Wind tailwind/u);
  const arr = resolveExpectedRunways({ ...inputs, side: 'arrival' });
  assert.deepEqual(arr.runways, ['07L', '07C', '07R']);
  assert.deepEqual(arr.unavailable, []);
});

test('VHHH multiple reported closures suppress both active ATIS and wind fallback, not the ILS outage', () => {
  const input = {
    side: 'arrival', atisReports: 'ARR RWYS 07L/R. RWYS 07L/R CLSD. RWY 07C PAPI U/S. TWY A TO RWY 07C CLOSED.',
    runwayDetails: { '07C': { headingTrue: 71 }, '07L': { headingTrue: 71 }, '07R': { headingTrue: 71 } },
    wind: { direction: 70, speed: 12 },
  };
  assert.deepEqual(resolveExpectedRunways(input).runways, ['07C']);
  assert.deepEqual(resolveExpectedRunways({ ...input, publishedRunways: ['07L', '07R'] }).runways, []);
  assert.deepEqual(resolveExpectedRunways({ ...input, publishedRunways: [] }).runways, []);
  assert.deepEqual(parseAtisExpectedRunways('RWY 07C CLSD FROM 1600Z', 'arrival').unavailable, []);
});

test('KJFK true headings, explicit preference, OFP and available landing length distinguish parallel runways', () => {
  const inputs = {
    side: 'arrival', runwayDetails: {
      '04L': { headingTrue: 31, lengthFt: 10500, ldaFt: 9500 },
      '04R': { headingTrue: 31, lengthFt: 10000, ldaFt: 9800 },
      '22L': { headingTrue: 211 }, '13R': { courseMag: 130 },
    },
    wind: { direction: 31, speed: 10 },
  };
  assert.deepEqual(resolveExpectedRunways(inputs).runways, ['04R', '04L']);
  assert.deepEqual(resolveExpectedRunways({ ...inputs, plannedRunway: '4L' }).runways, ['04L', '04R']);
  const result = resolveExpectedRunways({ ...inputs, atisReports: 'PREFERRED ARR RWY 04L.', selectedRunway: '22L' });
  assert.deepEqual(result.runways, ['04L', '04R']);
  assert.equal(result.source, 'wind');
  assert.match(result.detail, /ATIS preference/u);
  assert.match(result.conflict, /Selected 22L/u);
  assert.deepEqual(resolveExpectedRunways({ ...inputs, publishedRunways: ['13R'] }).runways, []);
});

test('ATIS can use a role suffix and compact labels, unknown active runways do not silently revert to wind', () => {
  const text = 'RWY34L IN USE FOR ARRIVALS 05012KT. RWY34R IN USE FOR DEPARTURES.';
  assert.deepEqual(parseAtisExpectedRunways(text, 'departure').runways, ['34R']);
  assert.deepEqual(parseAtisExpectedRunways(text, 'arrival').runways, ['34L']);
  const result = resolveExpectedRunways({
    side: 'arrival', runwayDetails: haneda, atisReports: 'ARR RWY 34C.', wind: { direction: 330, speed: 15 },
  });
  assert.equal(result.source, 'none');
  assert.match(result.conflict, /ATIS runway missing/u);
});

test('a scheduled ATIS change or closure cannot replace the active runway', () => {
  const text = 'VHHH ARR ATIS K 1200Z. ARR RWY 07L, EXPECT ILS RWY 25R FROM 1300Z. ' +
    'RWY 07L CLSD 1300-1430Z. WHEN VIS IMPROVES EXPECT RWY 07R. ARR RWY 25L AT 1600Z.';
  const info = parseAtisExpectedRunways(text, 'arrival');
  assert.deepEqual(info.runways, ['07L']);
  assert.deepEqual(info.unavailable, []);
  assert.equal(info.ignoredClauses.length, 4);
});

test('auto wind accepts a covering TAF when the same-day METAR is old, manual METAR stays explicit', () => {
  const args = {
    side: 'arrival', nowUnix: now, targetUnix: now + 1200,
    liveWeather: { ...weather, metar: { data: { wspd: 10, wdir: 160, obsTime: now - 10800 } } },
  };
  const auto = runwayWindContext(args);
  assert.equal(auto.wind.direction, 310);
  assert.equal(auto.windMode, 'eta');
  assert.equal(runwayWindContext({ ...args, mode: 'metar' }).wind, null);
  assert.equal(runwayWindContext({ ...args, targetUnix: now + 86400 }).wind, null);
});
