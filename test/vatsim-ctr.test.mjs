import { strict as assert } from 'node:assert';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { parseComFrequency, isValidComFrequency } from '../src/radio-tune.mjs';
import {
  isEnrouteCtrController,
  matchOnlineCtrSectors,
  parseVatspyBoundaries,
  parseVatspyDat,
  resolveControllerBoundaries,
} from '../src/vatsim-ctr.mjs';
import {
  CtrEntryAlertTracker,
  formatCtrEntryTitle,
  getCtrPrefs,
  pointInSector,
  predictCtrEntry,
  setCtrPrefs,
  shouldRunCtrEntryAlerts,
  tuneCom1Standby,
} from '../public/vatsim-ctr-client.js';
import { hideCtrEntryPopup, showCtrEntryPopup } from '../public/live-ui.js';
import { XPlaneService } from '../src/xplane.mjs';
import { MsfsService } from '../src/msfs.mjs';

const KT_TO_MPS = 1 / 1.9438444924406048;

const SAMPLE_VATSPY_DAT = `
[FIRs]
ZBPE|Beijing Control||ZBPE
ZSHA|Shanghai Control||ZSHA
EGTT|London Control|LON|EGTT
EGTT|London South Central|LON_SC|EGTT-SC
KZBW|Boston Center|BOS|KZBW
[UIRs]
EURM|Eurocontrol Middle|EDGG,EDMM
`;

const SAMPLE_GEOJSON = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { id: 'ZBPE', oceanic: '0', label_lon: '116.0', label_lat: '40.0' },
      geometry: {
        type: 'MultiPolygon',
        coordinates: [[[[114, 38], [118, 38], [118, 42], [114, 42], [114, 38]]]],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'ZSHA', oceanic: '0', label_lon: '121.0', label_lat: '31.0' },
      geometry: {
        type: 'Polygon',
        coordinates: [[[118, 28], [123, 28], [123, 34], [118, 34], [118, 28]]],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'EGTT-SC', oceanic: '0', label_lon: '-0.5', label_lat: '51.2' },
      geometry: {
        type: 'Polygon',
        coordinates: [[[-2, 50], [1, 50], [1, 52], [-2, 52], [-2, 50]]],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'KZBW', oceanic: '0', label_lon: '-71.0', label_lat: '42.3' },
      geometry: {
        type: 'Polygon',
        coordinates: [[[-74, 41], [-69, 41], [-69, 45], [-74, 45], [-74, 41]]],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'EDGG', oceanic: '0', label_lon: '8.5', label_lat: '50.0' },
      geometry: {
        type: 'Polygon',
        coordinates: [[[6, 49], [10, 49], [10, 51], [6, 51], [6, 49]]],
      },
    },
    {
      type: 'Feature',
      properties: { id: 'EDMM', oceanic: '0', label_lon: '11.5', label_lat: '48.2' },
      geometry: {
        type: 'Polygon',
        coordinates: [[[10, 47], [13, 47], [13, 49], [10, 49], [10, 47]]],
      },
    },
  ],
};

function buildDataset() {
  const { firByPrefix, firByIcao, uirByCode } = parseVatspyDat(SAMPLE_VATSPY_DAT);
  const boundaries = parseVatspyBoundaries(SAMPLE_GEOJSON);
  return { boundaries, firByPrefix, firByIcao, uirByCode };
}

test('isEnrouteCtrController strictly accepts CTR/enroute FSS and explicitly excludes DEL/GND/TWR/APP/OBS/ATIS', () => {
  // Accepted enroute controllers
  assert.equal(isEnrouteCtrController({ callsign: 'ZBPE_CTR', facility: 6, frequency: '132.450' }), true);
  assert.equal(isEnrouteCtrController({ callsign: 'ZBPE_N_CTR', facility: 6, frequency: '124.200' }), true);
  assert.equal(isEnrouteCtrController({ callsign: 'EURM_FSS', facility: 1, frequency: '135.725' }), true);

  // Explicitly rejected local/terminal/observer/ATIS facilities
  assert.equal(isEnrouteCtrController({ callsign: 'ZBAA_DEL', facility: 2, frequency: '121.600' }), false);
  assert.equal(isEnrouteCtrController({ callsign: 'ZBAA_GND', facility: 3, frequency: '121.700' }), false);
  assert.equal(isEnrouteCtrController({ callsign: 'ZBAA_TWR', facility: 4, frequency: '118.500' }), false);
  assert.equal(isEnrouteCtrController({ callsign: 'ZBAA_APP', facility: 5, frequency: '119.000' }), false);
  assert.equal(isEnrouteCtrController({ callsign: 'ZBAA_DEP', facility: 5, frequency: '124.400' }), false);
  assert.equal(isEnrouteCtrController({ callsign: 'ZBAA_ATIS', facility: 4, frequency: '127.600' }), false);
  assert.equal(isEnrouteCtrController({ callsign: 'Aki_OBS', facility: 0, frequency: '199.998' }), false);
  // Even if facility were mislabeled 6, _APP / _TWR / unicom frequency must be rejected
  assert.equal(isEnrouteCtrController({ callsign: 'ZBAA_APP', facility: 6, frequency: '119.000' }), false);
  assert.equal(isEnrouteCtrController({ callsign: 'ZBPE_CTR', facility: 6, frequency: '199.998' }), false);
});

test('matchOnlineCtrSectors resolves direct FIRs, sub-sectors, 3-letter ARTCCs, and UIRs while filtering out non-CTR', () => {
  const ds = buildDataset();
  const controllers = [
    { callsign: 'ZBPE_CTR', facility: 6, frequency: '132.450', name: 'Ctrl A', cid: 1001, textAtis: ['Beijing Control'] },
    { callsign: 'LON_SC_CTR', facility: 6, frequency: '132.600', name: 'Ctrl B', cid: 1002, textAtis: ['London SC'] },
    { callsign: 'BOS_44_CTR', facility: 6, frequency: '134.700', name: 'Ctrl C', cid: 1003, textAtis: [] },
    { callsign: 'EURM_FSS', facility: 1, frequency: '135.725', name: 'Ctrl D', cid: 1004, textAtis: ['FL245+'] },
    { callsign: 'ZBAA_TWR', facility: 4, frequency: '118.500', name: 'Tower', cid: 1005, textAtis: [] },
    { callsign: 'ZBAA_APP', facility: 5, frequency: '119.000', name: 'Approach', cid: 1006, textAtis: [] },
    { callsign: 'ZBAA_GND', facility: 3, frequency: '121.700', name: 'Ground', cid: 1007, textAtis: [] },
    { callsign: 'ZBAA_DEL', facility: 2, frequency: '121.600', name: 'Delivery', cid: 1008, textAtis: [] },
  ];

  const sectors = matchOnlineCtrSectors(controllers, ds);
  assert.deepEqual(sectors.map(s => s.callsign), ['ZBPE_CTR', 'LON_SC_CTR', 'BOS_44_CTR', 'EURM_FSS']);
  assert.equal(sectors[0].firId, 'ZBPE');
  assert.equal(sectors[1].firId, 'EGTT-SC');
  assert.equal(sectors[2].firId, 'KZBW');
  assert.equal(sectors[3].polygons.length, 2, 'UIR EURM combines EDGG + EDMM polygons');
  assert.equal(resolveControllerBoundaries('UNKNOWN_CTR', ds), null);
});

test('predictCtrEntry detects 5-minute airborne sector entry, excludes already-inside sectors and ground aircraft', () => {
  const ds = buildDataset();
  const sectors = matchOnlineCtrSectors([
    { callsign: 'ZBPE_CTR', facility: 6, frequency: '132.450', name: 'Beijing', cid: 1, textAtis: ['CPDLC ZBPE'] },
  ], ds);
  const zbpe = sectors[0];
  assert.equal(pointInSector(116, 40, zbpe), true);
  assert.equal(pointInSector(113.5, 40, zbpe), false);

  // Aircraft at lon 113.6, lat 40.0 (approx 18.4 NM west of ZBPE western boundary at lon 114.0),
  // flying east (090°) at 450 kt -> 37.5 NM in 5 min -> enters ZBPE within ~2.5-3 min!
  const approaching = {
    onGround: false,
    latitude: 40.0,
    longitude: 113.6,
    groundSpeedMps: 450 * KT_TO_MPS,
    trueHeadingDeg: 90,
  };
  const pred = predictCtrEntry(approaching, sectors);
  assert.ok(pred, 'Expected 5-minute CTR entry prediction');
  assert.equal(pred.sector.callsign, 'ZBPE_CTR');
  assert.ok(pred.etaSec > 0 && pred.etaSec <= 300);
  assert.equal(formatCtrEntryTitle(pred.sector), 'Entering ZBPE_CTR Airspace (132.450)');

  // Flying west away from boundary -> no entry
  assert.equal(predictCtrEntry({ ...approaching, trueHeadingDeg: 270 }, sectors), null);

  // Already inside ZBPE -> must NOT fire entry alert
  assert.equal(predictCtrEntry({ ...approaching, longitude: 115.0 }, sectors), null);

  // On ground -> must NOT fire entry alert
  assert.equal(predictCtrEntry({ ...approaching, onGround: true }, sectors), null);

  // Too far away (lon 110.0 is ~184 NM west -> > 24 min away at 450 kt) -> no alert yet
  assert.equal(predictCtrEntry({ ...approaching, longitude: 110.0 }, sectors), null);
});

test('CtrEntryAlertTracker deduplicates per-sector alerts so the popup fires once per entry', () => {
  const ds = buildDataset();
  const sectors = matchOnlineCtrSectors([
    { callsign: 'ZBPE_CTR', facility: 6, frequency: '132.450', name: 'Beijing', cid: 1, textAtis: [] },
  ], ds);
  const tracker = new CtrEntryAlertTracker({ lookAheadSec: 300, cooldownMs: 15 * 60_000 });
  const aircraft = { onGround: false, latitude: 40.0, longitude: 113.6, groundSpeedMps: 450 * KT_TO_MPS, trueHeadingDeg: 90 };

  const first = tracker.observe(aircraft, sectors, [], 1_000_000);
  assert.ok(first);
  assert.equal(first.sector.callsign, 'ZBPE_CTR');

  // Subsequent ticks 10s and 60s later must be deduplicated
  assert.equal(tracker.observe({ ...aircraft, longitude: 113.65 }, sectors, [], 1_010_000), null);
  assert.equal(tracker.observe({ ...aircraft, longitude: 113.8 }, sectors, [], 1_060_000), null);

  // After cooldown expires, a fresh approach can fire again
  const afterCooldown = tracker.observe(aircraft, sectors, [], 1_000_000 + 16 * 60_000);
  assert.ok(afterCooldown);
});

test('VATSIM CTR map overlay defaults to OFF while 5-minute airborne entry alerts remain independently active', () => {
  assert.equal(getCtrPrefs().enabled, false, 'VATSIM CTR map overlay must default to OFF');
  setCtrPrefs({ enabled: false });
  assert.equal(getCtrPrefs().enabled, false);

  const airborneSample = { onGround: false, paused: false, replay: false, latitude: 40.0, longitude: 113.6, groundSpeedMps: 450 * KT_TO_MPS, trueHeadingDeg: 90 };
  assert.equal(shouldRunCtrEntryAlerts(airborneSample), true, 'Airborne entry alerts stay active when map overlay is OFF');
  assert.equal(shouldRunCtrEntryAlerts({ ...airborneSample, onGround: true }), false);
  assert.equal(shouldRunCtrEntryAlerts({ ...airborneSample, paused: true }), false);

  const ds = buildDataset();
  const sectors = matchOnlineCtrSectors([
    { callsign: 'ZBPE_CTR', facility: 6, frequency: '132.450', name: 'Beijing', cid: 1, textAtis: [] },
  ], ds);
  const tracker = new CtrEntryAlertTracker({ lookAheadSec: 300 });
  const alert = tracker.observe(airborneSample, sectors, [], 2_000_000);
  assert.ok(alert, 'CTR entry popup still triggers when VATSIM CTR map layer is toggled OFF');
  assert.equal(formatCtrEntryTitle(alert.sector), 'Entering ZBPE_CTR Airspace (132.450)');
});

test('parseComFrequency validates VHF range, 8.33 kHz spacing, and encodes Hz / X-Plane kHz / BCD16', () => {
  const f1 = parseComFrequency('132.450');
  assert.equal(f1.formatted, '132.450');
  assert.equal(f1.khz, 132_450);
  assert.equal(f1.hz, 132_450_000);
  assert.equal(f1.xp10khz, 13245);
  assert.equal(f1.bcd16, 0x3245);

  const f833 = parseComFrequency('118.005');
  assert.equal(f833.formatted, '118.005');
  assert.equal(f833.khz, 118_005);
  assert.equal(f833.hz, 118_005_000);

  assert.equal(isValidComFrequency('199.998'), false);
  assert.equal(isValidComFrequency('117.975'), false);
  assert.equal(isValidComFrequency('137.000'), false);
  assert.equal(isValidComFrequency('122.801'), false);
  assert.throws(() => parseComFrequency('abc'));
});

test('COM1 tuning needs both an HTTP success and an explicit positive acknowledgement', async () => {
  const tune = response => tuneCom1Standby('132.450', async () => response);
  await assert.rejects(tune(Response.json({ ok: false, error: 'Write failed' })), /Write failed/);
  await assert.rejects(tune(Response.json({ ok: true }, { status: 503 })), /HTTP 503/);
  for (const reply of [null, {}, { ok: 'true' }, { ok: false }]) {
    await assert.rejects(tune(Response.json(reply)), /not confirmed/);
  }
  await assert.rejects(tune(new Response(null, { status: 204 })), /not confirmed/);
  const ack = { ok: true, frequency: '132.450' };
  assert.deepEqual(await tune(Response.json(ack)), ack);
});

test('CTR tuning keeps the popup visible, retries after errors and ignores obsolete responses', async t => {
  const original = globalThis.document;
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, { dataset: {}, addEventListener(type, fn) { this[type] = fn; } });
    return elements.get(id);
  };
  globalThis.document = { getElementById: get };
  t.after(() => {
    hideCtrEntryPopup();
    if (original) globalThis.document = original;
    else delete globalThis.document;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = [];
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => pending.push(resolve)));
  const popup = get('ctr-entry-popup'), button = get('ctr-entry-tune'), status = get('ctr-entry-status');
  const first = { sector: { callsign: 'FIRST_CTR', frequency: '132.450' } };
  const second = { sector: { callsign: 'SECOND_CTR', frequency: '133.450' } };
  showCtrEntryPopup(first);
  const attempt = button.click();
  t.mock.timers.tick(11_000);
  assert.equal(popup.hidden, false);
  assert.equal(button.disabled, true);
  pending.shift()(Response.json({ ok: false, error: 'Write failed' }));
  await attempt;
  assert.equal(status.hidden, false);
  assert.equal(status.textContent, 'Write failed');
  assert.equal(button.disabled, false);
  t.mock.timers.tick(9999);
  assert.equal(popup.hidden, false);
  t.mock.timers.tick(1);
  assert.equal(popup.hidden, true);

  showCtrEntryPopup(first);
  const stale = button.click();
  showCtrEntryPopup(second);
  const current = button.click();
  pending.shift()(Response.json({ ok: true }));
  await stale;
  assert.match(button.textContent, /Tuning 133\.450/);
  assert.equal(button.disabled, true);
  t.mock.timers.tick(4000);
  assert.equal(popup.hidden, false);
  pending.shift()(Response.json({ ok: true }));
  await current;
  assert.match(button.textContent, /Tuned 133\.450/);
  t.mock.timers.tick(3500);
  assert.equal(popup.hidden, true);
});

test('XPlaneService.tuneCom1Standby resolves 8.33 kHz dataref and PATCHes kHz integer value', async () => {
  const requests = [];
  const fetcher = async (url, init = {}) => {
    const href = String(url);
    requests.push({ href, method: init.method || 'GET', body: init.body });
    if (href.includes('/datarefs?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: 4242, name: 'sim/cockpit2/radios/actuators/com1_standby_frequency_hz_833' }],
        }),
      };
    }
    if (href.endsWith('/datarefs/4242/value') && init.method === 'PATCH') {
      return { ok: true, status: 200, json: async () => ({}) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const xp = new XPlaneService({ fetcher });
  xp.base = 'http://127.0.0.1:8086/api/v1/';
  xp.connection = 'connected';

  const result = await xp.tuneCom1Standby('132.450');
  assert.equal(result.ok, true);
  assert.equal(result.frequency, '132.450');
  assert.equal(result.khz, 132_450);
  const patchReq = requests.find(r => r.method === 'PATCH');
  assert.ok(patchReq, 'Expected PATCH request to X-Plane dataref value endpoint');
  assert.deepEqual(JSON.parse(patchReq.body), { data: 132_450 });
});

test('MsfsService.tuneCom1Standby sends TUNE_COM1_STBY <hz> over stdin and resolves on worker ack', async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const written = [];
  stdin.setEncoding('utf8');
  stdin.on('data', chunk => {
    written.push(chunk);
    const match = chunk.trim().match(/^TUNE_COM1_STBY (\d+)$/u);
    if (match) {
      stdout.write(`${JSON.stringify({ ack: 'com1_stby', hz: Number(match[1]), ok: true })}\n`);
    }
  });

  const fakeChild = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    kill() { this.emit('close', 0); },
  });

  const msfs = new MsfsService({ spawnWorker: () => fakeChild });
  msfs.connect();
  // Simulate connected state with one valid telemetry sample
  stdout.write(`${JSON.stringify({
    simTimeSec: 10, zuluTimeSec: 36000, latitude: 40, longitude: 116, trueHeadingDeg: 90,
    groundSpeedMps: 200, trueAirspeedKt: 420, parkingBrake: 0, fuelKg: 10000, totalMassKg: 70000,
    paused: false, replay: false, onGround: false,
  })}\n`);
  await new Promise(r => setTimeout(r, 25));
  assert.equal(msfs.connection, 'connected');

  const res = await msfs.tuneCom1Standby('132.450');
  assert.equal(res.ok, true);
  assert.equal(res.hz, 132_450_000);
  assert.ok(written.some(line => line.includes('TUNE_COM1_STBY 132450000')));
  msfs.disconnect();
});
