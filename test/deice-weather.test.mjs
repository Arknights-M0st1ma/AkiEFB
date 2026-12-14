import test from 'node:test';
import assert from 'node:assert/strict';
import { assessWeather, weatherSignature } from '../public/deice-weather.js';

const obs = Date.UTC(2026, 11, 16, 2);
const base = {
  station: 'CYVO', nowMs: obs + 600000, daylight: true, source: 'msfs2024',
  sample: { oatC: -6, precipState: 8 },
};

function assess(groups, options = {}) {
  const text = `CYVO 160200Z 15011G17KT ${groups} OVC009 M06/M08 A2948`;
  return assessWeather({ ...base, metar: { text }, ...options });
}

test('missing METAR does not mask changes in simulator snow intensity after a manual observation', () => {
  const current = assessWeather(base);
  const signature = visibilityM => weatherSignature(current, { ...base.sample, visibilityM }, true);
  assert.equal(signature(5000), signature(5020));
  assert.notEqual(signature(5000), signature(300));
});

test('FAA table 57 example uses nighttime visibility instead of the reported -SN intensity', () => {
  const text = 'CYVO 160200Z 15011G17KT 1SM -SN DRSN OVC009 M06/M08 A2948';
  const metar = { text, issued: new Date(obs).toISOString(), data: {
    rawOb: text, obsTime: obs / 1000, temp: -6, icaoId: 'CYVO', visib: 1,
  } };
  const result = assessWeather({ ...base, metar, daylight: false });
  assert.equal(result.code, 'snowModerate');
  assert.equal(result.reported, '-SN DRSN');
  assert.equal(result.visibilityM, 1600);
  assert.equal(result.observedAt, obs);
  assert.equal(result.raw, text);
  assert.equal(result.needsReview, false);
  assert.equal(result.manual, false);
});

test('all four table 57 columns include their upper visibility boundaries', () => {
  for (const [daylight, oatC, limits] of [
    [true, -1, [600, 1400, 2600]], [true, -0.9, [1000, 1400, 3000]],
    [false, -1, [1000, 2600, 4400]], [false, -0.9, [1400, 2600, 5200]],
  ]) {
    const names = ['snowHeavy', 'snowModerate', 'snowLight', 'snowVeryLight'];
    for (const [i, limit] of limits.entries()) {
      for (const delta of [0, 1]) {
        const vis = String(limit + delta).padStart(4, '0');
        const text = `SPECI CYVO 160200Z AUTO 31005KT ${vis}NDV -SN M01/M02 Q1010=`;
        const result = assessWeather({ ...base, daylight, sample: { oatC, precipState: 8 }, metar: { data: { rawOb: text } } });
        assert.equal(result.code, names[i + delta], `${oatC} C, day=${daylight}, ${vis} m`);
        assert.equal(result.needsReview, result.code === 'snowHeavy');
      }
    }
  }
});

test('uses surface visibility before tower visibility, never RVR, directional minima or trends', () => {
  assert.equal(assess('1 5/8SM -SHSN').code, 'snowLight');
  assert.equal(assess('M1/4SM SN').code, 'snowHeavy');
  assert.equal(assess('P6SM SG').code, 'snowVeryLight');
  assert.equal(assess('4000 0900NE R12/0400 -SN HZ').code, 'snowVeryLight');
  assert.equal(assess('R12/0400 -SN').code, 'unknown');
  const text = 'METAR CYVO 160200Z 12004KT 1/4SM SN M06/M07 A2930 TEMPO +FZRA RMK AO2 SFC VIS 1 1/2';
  const result = assessWeather({ ...base, metar: { text } });
  assert.equal(result.code, 'snowLight');
  assert.equal(result.reported, 'SN');
  assert.equal(result.visibilityM, 2400);
  assert.equal(assessWeather({ ...base, metar: { text: text.replace('1 1/2', '1V2') } }).code, 'unknown');
});

test('rejects stale, cached, future, mismatched and incomplete airport data across UTC month changes', () => {
  const nowMs = Date.UTC(2027, 0, 1, 0, 5);
  const text = 'CYVO 312355Z 00000KT 3000 -SN M06/M08 Q1013';
  const issued = new Date(nowMs).toISOString();
  const check = metar => assessWeather({ ...base, metar, nowMs });
  assert.equal(check({ text }).observedAt, Date.UTC(2026, 11, 31, 23, 55));
  assert.equal(check({ text, issued }).code, 'snowVeryLight');
  for (const metar of [
    null, { text, cached: true }, { text: text.replace('CYVO', 'ZBAA') }, { text, data: { icaoId: 'ZBAA' } },
    { text: text.replace('312355', '312249'), issued }, { text: text.replace('312355', '010011') },
    { text: text.replace('312355', '319999'), issued }, { text, issued: '2026-02-01T00:00:00Z' },
    { text, data: { obsTime: nowMs / 1000 - 7200 } },
    { text: 'CYVO 312355Z NIL' }, { text: text.replace('3000', '////') }, { text: text.replace('3000', 'CAVOK') },
  ]) {
    assert.equal(check(metar).code, 'unknown');
    assert.equal(check(metar).needsReview, true);
  }
});

test('freezing and mixed phenomena need an unambiguous supported column', () => {
  const rain = { sample: { oatC: -6, precipState: 4 } };
  const dry = { sample: { oatC: -6, precipState: 2 } };
  assert.equal(assess('3000 -FZRA', rain).code, 'fzraLight');
  assert.equal(assess('3000 FZDZ', rain).code, 'fzdz');
  assert.equal(assess('0800 FZFG', dry).code, 'fog');
  assert.equal(assess('0800 FZFG', { sample: { ...dry.sample, visibilityM: 8000 } }).code, 'unknown');
  assert.equal(assess('9999', { sample: { ...dry.sample, visibilityM: 800 } }).code, 'unknown');
  assert.equal(assess('9999', dry).code, 'none');
  assert.equal(assess('9999', { sample: { ...dry.sample, inCloud: true } }).code, 'unknown');
  for (const wx of ['FZRA', '+FZRA', 'RASN', 'PL', 'GS', 'GR', 'UP', 'SN FZFG', 'SN -FZRA', 'TSRA']) {
    assert.equal(assess('3000 ' + wx).code, 'unsupported', wx);
  }
  for (const wx of ['BR', 'FG', 'SN BR', 'DRSN', 'BLSN', '+SN']) {
    assert.equal(assess('3000 ' + wx).code, 'unknown', wx);
  }
});

test('simulator conflicts require review, X-Plane precipitation type alone cannot override a METAR', () => {
  for (const sample of [
    { oatC: null }, { oatC: -2 }, { oatC: -6, precipState: 4 }, { oatC: -6, precipState: 2 },
    { oatC: -6, precipState: 8, visibilityM: 900 },
  ]) assert.equal(assess('3000 SN', { sample }).code, 'unknown');
  assert.equal(assess('3000 -SN', { daylight: null }).code, 'unknown');
  assert.equal(assess('3000 -FZRA', { source: 'xplane' }).code, 'fzraLight');
  assert.equal(assess('3000', { source: 'xplane' }).code, 'unknown');
  assert.equal(assessWeather({ ...base, source: 'xplane' }).code, 'unknown');
});

test('only explicit supported manual choices override unavailable or custom weather', () => {
  const frost = assessWeather({ ...base, override: 'frost' });
  assert.equal(frost.code, 'frost');
  assert.equal(frost.manual, true);
  assert.equal(frost.observedAt, null);
  assert.equal(assess('9999', { override: 'snowLight' }).code, 'snowLight');
  assert.equal(assess('9999', { override: 'snowHeavy' }).needsReview, true);
  assert.equal(assessWeather({ override: 'bogus' }).code, 'unknown');
});

test('preflight mode assesses departure METAR temperature and snow intensity without simulator telemetry', () => {
  const pre = assess('2000 -SN', { sample: null, preflight: true });
  assert.equal(pre.code, 'snowLight');
  assert.equal(pre.metarTempC, -6);
  const noTemp = assessWeather({
    station: 'EGLL', daylight: true, nowMs: base.nowMs, preflight: true,
    metar: { text: 'EGLL 131220Z 06004KT 2000 -SN OVC004 Q1002' },
  });
  assert.equal(noTemp.code, 'unknown');
  assert.equal(noTemp.metarTempC, null);
});
