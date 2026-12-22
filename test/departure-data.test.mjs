import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDepartureData } from '../src/departure-data.mjs';
import { pastedAtis } from '../public/airport-atis.js';
import { parseAtisExpectedRunways } from '../public/runway-context.js';

test('live departure weather selects the newest exact airport report and tolerates missing TAF', async () => {
  const data = createDepartureData({ fetcher: async url => url.includes('/taf?') ? new Response(null, { status: 204 })
    : Response.json([
      { icaoId: 'VHHH', rawOb: 'old', reportTime: '2026-11-04T01:00:00Z' },
      { icaoId: 'VMMC', rawOb: 'wrong airport', reportTime: '2026-11-04T03:00:00Z' },
      { icaoId: 'VHHH', rawOb: 'new', reportTime: '2026-11-04T02:00:00Z' },
    ]) });
  const weather = await data.weather('VHHH');
  assert.equal(weather.metar.text, 'new');
  assert.equal(weather.metar.issued, '2026-11-04T02:00:00Z');
  assert.equal(weather.metar.data.icaoId, 'VHHH');
  assert.equal(weather.taf, null);
});

test('a provider failure can reuse the most recent airport report after restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'aki-airport-wx-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const weatherDirectory = pathToFileURL(dir + sep);
  const initial = createDepartureData({ weatherDirectory, fetcher: async url => url.includes('/taf?')
    ? new Response(null, { status: 204 })
    : Response.json([{ icaoId: 'VHHH', rawOb: 'saved', reportTime: '2026-11-07T02:00:00Z' }]) });
  const fresh = await initial.weather('VHHH');
  const offline = createDepartureData({ weatherDirectory, fetcher: async () => { throw new Error('offline'); } });
  const saved = await offline.weather('VHHH');
  assert.deepEqual(saved.metar, { ...fresh.metar, cached: true });
  assert.equal(saved.taf, null);
});

test('official Hong Kong ATIS takes precedence and shows departure first', async () => {
  const data = createDepartureData({ hongKongAtis: true, usAtis: false, fetcher: async url => {
    assert.match(url, /cad\.gov\.hk/u);
    return new Response('<div class="data_name_arr">VHHH ARR ATIS B 1504Z.<br>ARR RWY 07C.</div><div class="data_name_dep">VHHH DEP ATIS O 1506Z.<br>DEP RWY 07R.</div>');
  } });
  const result = await data.atis('VHHH');
  assert.equal(result.source, 'Hong Kong CAD');
  assert.deepEqual(result.reports.map(report => report.kind), ['DEP', 'ARR']);
  assert.match(result.reports[0].text, /1506Z\.\nDEP RWY 07R/u);
});

test('VATSIM fallback uses matching live stations only', async () => {
  for (const age of [0, 600_000]) {
    const data = createDepartureData({ hongKongAtis: false, usAtis: true, fetcher: async url => url.includes('atis.info') ? new Response('', { status: 404 }) :
      Response.json({
        general: { update_timestamp: new Date(Date.now() - age).toISOString() },
        atis: [
          { callsign: 'KLAX_ATIS', text_atis: ['Other airport'] },
          { callsign: 'KJFK_D_ATIS', atis_code: 'K', text_atis: ['Departure text', 'Second line'] },
          { callsign: 'KJFK_A_ATIS', text_atis: [] },
        ],
      }),
    });
    const result = await data.atis('KJFK');
    assert.equal(result.source, age ? null : 'VATSIM');
    assert.deepEqual(result.reports, age ? [] : [{ kind: 'DEP', code: 'K', text: 'Departure text\nSecond line' }]);
  }
});


test('unapproved real-world ATIS feeds are not contacted', async () => {
  const requests = [];
  const data = createDepartureData({ hongKongAtis: false, usAtis: false, fetcher: async url => {
    requests.push(url);
    return Response.json({ general: { update_timestamp: new Date().toISOString() }, atis: [
      { callsign: 'VHHH_ATIS', atis_code: 'A', text_atis: ['Simulation report'] },
    ] });
  } });
  assert.equal((await data.atis('VHHH')).source, 'VATSIM');
  assert.equal((await data.atis('KJFK')).source, null);
  assert.deepEqual(requests, ['https://data.vatsim.net/v3/vatsim-data.json']);
});

test('authorized US ATIS can be enabled independently', async () => {
  const data = createDepartureData({ hongKongAtis: false, usAtis: true, fetcher: async url => {
    assert.equal(url, 'https://atis.info/api/KJFK');
    return Response.json([{ airport: 'KJFK', type: 'combined', code: 'A', time: '1200', datis: 'Test report' }]);
  } });
  assert.equal((await data.atis('KJFK')).source, 'ATIS.info · Real D-ATIS');
});

test('switching ATIS sources isolates reports and shares in-flight provider requests with Auto', async () => {
  const requests = [];
  const data = createDepartureData({ usAtis: true, fetcher: async url => {
    requests.push(url);
    if (url.includes('atis.info')) return Response.json([
      { airport: 'KJFK', type: 'arrival', code: 'A', time: '1130', datis: 'ARR RWY 04R' },
      { airport: 'KJFK', type: 'departure', code: 'C', time: '1145', datis: 'DEP RWY 04L' },
      { airport: 'KORD', type: 'combined', code: 'X', datis: 'Wrong airport' },
    ]);
    return Response.json({ general: { update_timestamp: new Date().toISOString() },
      atis: [{ callsign: 'KJFK_ATIS', text_atis: ['DEP RWY 22L'] }] });
  } });
  assert.equal((await data.atis('KJFK', 'vatsim')).source, 'VATSIM');
  assert.equal(requests.length, 1);
  const [real, auto] = await Promise.all([data.atis('KJFK', 'real'), data.atis('KJFK')]);
  assert.deepEqual(real.reports.map(r => [r.kind, r.code, r.time]), [['DEP', 'C', '1145Z'], ['ARR', 'A', '1130Z']]);
  assert.deepEqual(auto.reports, real.reports);
  assert.equal((await data.atis('KJFK', 'vatsim')).reports[0].text, 'DEP RWY 22L');
  assert.equal(requests.length, 2);
});

test('real mode explains provider availability without ever requesting simulation data', async () => {
  const requests = [];
  const data = createDepartureData({ usAtis: true, hongKongAtis: false, fetcher: async url => {
    requests.push(url);
    return url.endsWith('KJFK') ? Response.json([]) : new Response('', { status: 503 });
  } });
  const disabled = await data.atis('VHHH', 'real');
  assert.equal(disabled.reason, 'disabled');
  assert.equal(disabled.setting, 'AKIEFB_HK_ATIS');
  for (const [icao, reason] of [['EGLL', 'unsupported'], ['KJFK', 'empty'], ['KSFO', 'offline']]) {
    const result = await data.atis(icao, 'real');
    assert.equal(result.source, null);
    assert.equal(result.reason, reason);
    assert.deepEqual(result.reports, []);
  }
  assert.deepEqual(requests, ['https://atis.info/api/KJFK', 'https://atis.info/api/KSFO']);
});

test('pasted real-world reports preserve the text and supply the correct runway and information code', () => {
  const dep = pastedAtis('  VHHH DEP ATIS H 1301Z.\nDEPARTURES, RWY 07R.  ', 'DEP');
  assert.deepEqual(dep, { kind: 'DEP', time: '1301Z', code: 'H', text: 'VHHH DEP ATIS H 1301Z.\nDEPARTURES, RWY 07R.' });
  assert.deepEqual(parseAtisExpectedRunways([dep], 'departure').runways, ['07R']);
  const arr = pastedAtis('JFK ATIS INFO M 1115Z. ARR RWY 22L. DEP RWY 22R.', 'ARR');
  assert.equal(arr.code, 'M');
  assert.deepEqual(parseAtisExpectedRunways([arr], 'arrival').runways, ['22L']);
});
