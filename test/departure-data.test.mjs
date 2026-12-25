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

function card(title, body) {
  return '<div class="card-body"><h5 class="card-title" data-toggle="tooltip">\n  ' + title + '\n</h5>' +
    '<h6 class="card-subtitle mb-2 text-muted" title="Requested by example">2026-12-24 23:55 UTC</h6>' +
    '<div class="atis">' + body + '</div></div>';
}

test('ATIS.guru reads the streamed airport cards and keeps the ATIS code, issue time and request date distinct', async () => {
  const page = '<html><p>No ATIS available...</p></html><blazor-ssr><template>' +
    card('Arrival ATIS', 'EHAM ARR ATIS A&#xA;2320Z&#xD;&#xA;&#x9;MAIN LANDING RWY 18 R.&#10;SECONDARY LANDING RWY 18 C.') +
    card('Departure ATIS', 'EHAM DEP ATIS B&#xA;2330Z<br>MAIN DEPARTURE RWY 24.&#13;&#10;MAIN LANDING RWY 18 R.&#xA;A &amp; B.') +
    card('METAR', 'METAR EHAM 242325Z') + card('TAF', 'TAF EHAM 242300Z') +
    card('Departure ATIS', 'EBBR DEP ATIS Z 2320Z. Wrong airport.') + '</template></blazor-ssr>';
  const requests = [];
  const data = createDepartureData({ fetcher: async url => { requests.push(url); return new Response(page); } });
  const result = await data.atis('EHAM', 'real');
  assert.deepEqual(requests, ['https://atis.guru/atis/EHAM']);
  assert.equal(result.source, 'ATIS.guru');
  assert.deepEqual(result.reports, [
    { kind: 'DEP', code: 'B', time: '2330Z', requestedAt: '2026-12-24 23:55 UTC',
      text: 'EHAM DEP ATIS B\n2330Z\nMAIN DEPARTURE RWY 24.\nMAIN LANDING RWY 18 R.\nA & B.' },
    { kind: 'ARR', code: 'A', time: '2320Z', requestedAt: '2026-12-24 23:55 UTC',
      text: 'EHAM ARR ATIS A\n2320Z\nMAIN LANDING RWY 18 R.\nSECONDARY LANDING RWY 18 C.' },
  ]);
  assert.deepEqual(parseAtisExpectedRunways(result.reports, 'departure').runways, ['24']);
  assert.deepEqual(parseAtisExpectedRunways(result.reports, 'arrival').runways, ['18R', '18C']);
});

test('one ATIS.guru broadcast stays available with its original heading and is cached per airport', async () => {
  const requests = [];
  const data = createDepartureData({ fetcher: async url => {
    requests.push(url);
    return new Response(url.endsWith('EICK')
      ? card('Arrival ATIS', 'EICK ARR ATIS P&#xA;1500Z LDG RWY16. TKOF RWY16.') + card('METAR', 'METAR EICK 241500Z')
      : card('ATIS', 'KJFK ATIS INFO M 1115Z. ARR RWY 22L. DEP RWY 22R.'));
  } });
  const cork = await data.atis('EICK', 'real');
  const jfk = await data.atis('KJFK', 'real');
  assert.deepEqual(cork.reports.map(r => [r.kind, r.code]), [['ARR', 'P']]);
  assert.deepEqual(jfk.reports.map(r => [r.kind, r.code]), [['ATIS', 'M']]);
  assert.deepEqual((await data.atis('EICK')).reports, cork.reports);
  assert.deepEqual(requests, ['https://atis.guru/atis/EICK', 'https://atis.guru/atis/KJFK']);
});

test('VATSIM fallback uses matching live stations only', async () => {
  for (const age of [0, 600_000]) {
    const data = createDepartureData({ fetcher: async url => url.includes('atis.guru') ? new Response('', { status: 404 }) :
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

test('Auto and Real-world share one request while VATSIM stays independent', async () => {
  const requests = [];
  const data = createDepartureData({ fetcher: async url => {
    requests.push(url);
    if (url.includes('atis.guru')) return new Response(card('Departure ATIS', 'VHHH DEP ATIS D 1130Z. DEP RWY 07R.'));
    return Response.json({ general: { update_timestamp: new Date().toISOString() },
      atis: [{ callsign: 'VHHH_ATIS', text_atis: ['DEP RWY 25L'] }] });
  } });
  assert.equal((await data.atis('VHHH', 'vatsim')).source, 'VATSIM');
  assert.deepEqual(requests, ['https://data.vatsim.net/v3/vatsim-data.json']);
  const [real, auto] = await Promise.all([data.atis('VHHH', 'real'), data.atis('VHHH')]);
  assert.equal(real.source, 'ATIS.guru');
  assert.equal(auto.source, real.source);
  assert.deepEqual(auto.reports, real.reports);
  assert.equal((await data.atis('VHHH', 'vatsim')).reports[0].text, 'DEP RWY 25L');
  assert.deepEqual(requests, ['https://data.vatsim.net/v3/vatsim-data.json', 'https://atis.guru/atis/VHHH']);
});

test('Real-world rejects invalid airports, missing reports and provider errors without requesting simulation data', async () => {
  const requests = [];
  const data = createDepartureData({ fetcher: async url => {
    requests.push(url);
    if (url.endsWith('ZZZZ')) return new Response('<p>No ATIS available...</p>' + card('TAF', 'TAF ZZZZ 241300Z'));
    if (url.endsWith('KLAX')) return new Response(null, { status: 204 });
    if (url.endsWith('EGLL')) return new Response(card('Arrival ATIS', ' ') + card('ATIS', 'No ATIS available...') +
      card('Departure ATIS', 'EGLL DEP ATIS B') + card('Arrival ATIS', 'EGLL DEP ATIS B 1200Z. DEP RWY 27L.'));
    return new Response('', { status: 503 });
  } });
  for (const [icao, reason] of [['../?', 'unsupported'], ['ZZZZ', 'empty'], ['KLAX', 'empty'], ['EGLL', 'empty'], ['KSFO', 'offline']]) {
    const result = await data.atis(icao, 'real');
    assert.equal(result.source, null);
    assert.equal(result.reason, reason);
    assert.deepEqual(result.reports, []);
  }
  assert.deepEqual(requests, ['ZZZZ', 'KLAX', 'EGLL', 'KSFO'].map(icao => 'https://atis.guru/atis/' + icao));
});

test('a VATSIM fallback in Auto never leaks into Real-world when the airport has no ATIS', async () => {
  const requests = [];
  const data = createDepartureData({ fetcher: async url => {
    requests.push(url);
    if (url.includes('atis.guru')) return new Response('<em>No ATIS available...</em>');
    return Response.json({ general: { update_timestamp: new Date().toISOString() },
      atis: [{ callsign: 'EHAM_ATIS', text_atis: ['Simulation report'] }] });
  } });
  assert.equal((await data.atis('EHAM')).source, 'VATSIM');
  const real = await data.atis('EHAM', 'real');
  assert.equal(real.reason, 'empty');
  assert.deepEqual(real.reports, []);
  assert.deepEqual(requests, ['https://atis.guru/atis/EHAM', 'https://data.vatsim.net/v3/vatsim-data.json']);
});

test('pasted real-world reports preserve the text and supply the correct runway and information code', () => {
  const dep = pastedAtis('  VHHH DEP ATIS H 1301Z.\nDEPARTURES, RWY 07R.  ', 'DEP');
  assert.deepEqual(dep, { kind: 'DEP', time: '1301Z', code: 'H', text: 'VHHH DEP ATIS H 1301Z.\nDEPARTURES, RWY 07R.' });
  assert.deepEqual(parseAtisExpectedRunways([dep], 'departure').runways, ['07R']);
  const arr = pastedAtis('JFK ATIS INFO M 1115Z. ARR RWY 22L. DEP RWY 22R.', 'ARR');
  assert.equal(arr.code, 'M');
  assert.deepEqual(parseAtisExpectedRunways([arr], 'arrival').runways, ['22L']);
});
