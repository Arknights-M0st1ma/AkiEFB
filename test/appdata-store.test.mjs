import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import {
  MAX_SAVED_OFPS,
  resolveAppDataDir,
  downsampleTrackSegments,
  compactPlannedRoute,
  summarizeOpsReport,
  ofpCacheKey,
  createAppDataStore,
} from '../src/appdata-store.mjs';
import { buildOpsTrackGeometry } from '../public/ops-track.js';
import { createOfpOriginals } from '../src/ofp-original.mjs';

function makePlan({ callsign = 'JAL26', airline = 'JAL', origin = 'VHHH', destination = 'RJTT', generatedUnix = 1765100000, aircraft = 'B789' } = {}) {
  return {
    generatedUnix,
    flight: {
      number: callsign,
      airline: { icao: airline, callsign },
      origin,
      originIata: origin === 'VHHH' ? 'HKG' : null,
      originName: `${origin} Intl`,
      originLatitude: 22.3089,
      originLongitude: 113.9146,
      destination,
      destinationIata: destination === 'RJTT' ? 'HND' : null,
      destinationName: `${destination} Intl`,
      destinationLatitude: 35.5494,
      destinationLongitude: 139.7798,
      aircraft,
      registration: 'JA871J',
    },
    planned: {
      times: {
        offBlockUnix: generatedUnix + 3600,
        takeoffUnix: generatedUnix + 4500,
        landingUnix: generatedUnix + 16500,
        onBlockUnix: generatedUnix + 17400,
        estimatedOffBlockUnix: generatedUnix + 3600,
        estimatedTakeoffUnix: generatedUnix + 4500,
        estimatedLandingUnix: generatedUnix + 16800,
        estimatedOnBlockUnix: generatedUnix + 17700,
        enrouteSeconds: 12300,
        blockSeconds: 14100,
      },
      navlog: [
        { ident: 'OCEAN', latitude: 22.8, longitude: 115.2 },
        { ident: 'ENKIP', latitude: 27.1, longitude: 126.4 },
        { ident: 'SPENS', latitude: 34.8, longitude: 138.9 },
      ],
    },
  };
}

function makeOpsReport({ id = 'ops-1', callsign = 'JAL26', origin = 'VHHH', destination = 'RJTT', completedUnix = 1765120000, rateFpm = -142 } = {}) {
  return {
    id,
    completedUnix,
    simulator: 'xplane',
    flight: {
      number: callsign,
      airline: { icao: 'JAL', callsign },
      origin,
      destination,
      originName: 'Hong Kong Intl',
      destinationName: 'Tokyo Haneda',
      originLatitude: 22.3089,
      originLongitude: 113.9146,
      destinationLatitude: 35.5494,
      destinationLongitude: 139.7798,
      aircraft: 'B789',
      registration: 'JA871J',
    },
    planned: { out: completedUnix - 14400, off: completedUnix - 13500, on: completedUnix - 900, in: completedUnix },
    actual: { out: completedUnix - 14300, off: completedUnix - 13400, on: completedUnix - 800, in: completedUnix - 100 },
    plannedDurations: { airborneSec: 12600, blockSec: 14400 },
    landing: {
      contacts: [{ rateFpm, peakG: 1.14, pitchDeg: 4.1, bankDeg: -0.4, speedKt: 138 }],
      location: { runway: '34L', pastThresholdM: 420, centerlineM: 1.2 },
    },
    track: {
      segments: [[[113.9146, 22.3089], [120.5, 25.4], [130.2, 31.1], [139.7798, 35.5494]]],
      plannedRoute: [[113.9146, 22.3089], [126.4, 27.1], [139.7798, 35.5494]],
    },
  };
}

describe('resolveAppDataDir', () => {
  it('honors AKIEFB_APPDATA_DIR override on any platform', () => {
    const dir = resolveAppDataDir({ env: { AKIEFB_APPDATA_DIR: '/custom/akiefb-data' }, platform: 'win32' });
    assert.equal(dir, path.resolve('/custom/akiefb-data'));
  });

  it('resolves OS-standard AppData paths for win32, darwin, and linux', () => {
    const winDir = resolveAppDataDir({ env: { LOCALAPPDATA: 'C:\\Users\\Pilot\\AppData\\Local' }, platform: 'win32', homeDir: 'C:\\Users\\Pilot' });
    assert.equal(winDir, path.join('C:\\Users\\Pilot\\AppData\\Local', 'AkiEFB'));

    const macDir = resolveAppDataDir({ env: {}, platform: 'darwin', homeDir: '/Users/pilot' });
    assert.equal(macDir, path.join('/Users/pilot', 'Library', 'Application Support', 'AkiEFB'));

    const linuxXdg = resolveAppDataDir({ env: { XDG_DATA_HOME: '/srv/xdg' }, platform: 'linux', homeDir: '/home/pilot' });
    assert.equal(linuxXdg, path.join('/srv/xdg', 'AkiEFB'));

    const linuxDefault = resolveAppDataDir({ env: {}, platform: 'linux', homeDir: '/home/pilot' });
    assert.equal(linuxDefault, path.join('/home/pilot', '.local', 'share', 'AkiEFB'));
  });
});

describe('track downsampling & route compaction', () => {
  it('downsamples dense flight tracks while preserving segment endpoints', () => {
    const dense = Array.from({ length: 1200 }, (_, i) => [113 + i * 0.02, 22 + i * 0.01]);
    const out = downsampleTrackSegments([dense], 120);
    assert.equal(out.length, 1);
    assert.ok(out[0].length <= 125 && out[0].length >= 100);
    assert.deepEqual(out[0][0], [113, 22]);
    assert.deepEqual(out[0].at(-1), [Math.round((113 + 1199 * 0.02) * 1e5) / 1e5, Math.round((22 + 1199 * 0.01) * 1e5) / 1e5]);
  });

  it('compacts planned route from origin, navlog, and destination', () => {
    const route = compactPlannedRoute(makePlan());
    assert.equal(route.length, 5);
    assert.deepEqual(route[0], [113.9146, 22.3089]);
    assert.deepEqual(route.at(-1), [139.7798, 35.5494]);
  });
});

describe('createAppDataStore persistence', () => {
  const tempDirs = [];
  after(async () => {
    for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  });

  it('saves, lists, retrieves, survives restart, and deletes OPS Conclusion reports', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'akiefb-appdata-ops-'));
    tempDirs.push(root);

    const storeA = createAppDataStore({ dir: root });
    const r1 = makeOpsReport({ id: 'flight-1', callsign: 'JAL26', completedUnix: 1765110000, rateFpm: -135 });
    const r2 = makeOpsReport({ id: 'flight-2', callsign: 'DKH1123', origin: 'ZSPD', destination: 'RJAA', completedUnix: 1765150000, rateFpm: -210 });
    await storeA.saveOpsReport(r1);
    await storeA.saveOpsReport(r2);

    // Re-open with a fresh store instance (simulating app restart / update).
    const storeB = createAppDataStore({ dir: root });
    const list = await storeB.listOpsReports();
    assert.equal(list.length, 2);
    assert.equal(list[0].id, 'flight-2'); // newest first
    assert.equal(list[0].landingRateFpm, -210);
    assert.equal(list[0].runway, '34L');
    assert.equal(list[0].hasTrack, true);
    assert.equal(list[1].id, 'flight-1');

    const full = await storeB.getOpsReport('flight-1');
    assert.equal(full.flight.number, 'JAL26');
    assert.equal(full.track.segments[0].length, 4);

    const del = await storeB.deleteOpsReport('flight-2');
    assert.equal(del.deleted, true);
    const afterDel = await storeB.listOpsReports();
    assert.equal(afterDel.length, 1);
    assert.equal(afterDel[0].id, 'flight-1');
    assert.equal(await storeB.getOpsReport('flight-2'), null);
  });

  it('caches SimBrief OFPs with deduplication and rolling 5-item eviction', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'akiefb-appdata-ofp-'));
    tempDirs.push(root);
    const store = createAppDataStore({ dir: root });

    const keys = [];
    const baseMs = 1765100000000;
    for (let i = 1; i <= 7; i++) {
      const plan = makePlan({
        callsign: `JAL${100 + i}`,
        origin: 'VHHH',
        destination: 'RJTT',
        generatedUnix: 1765100000 + i * 600,
      });
      const entry = await store.saveOfp({ pilotId: '123456', plan, savedAt: baseMs + i * 1000 });
      keys.push(entry.summary.key);
    }

    // Saving an existing OFP again deduplicates and bumps it to top without exceeding 5.
    const dupPlan = makePlan({ callsign: 'JAL103', generatedUnix: 1765100000 + 3 * 600 });
    const dupEntry = await store.saveOfp({ pilotId: '123456', plan: dupPlan, savedAt: baseMs + 99000 });
    assert.equal(dupEntry.summary.key, ofpCacheKey(dupPlan));

    const freshStore = createAppDataStore({ dir: root });
    const recent = await freshStore.listSavedOfps();
    assert.equal(recent.length, MAX_SAVED_OFPS);
    assert.equal(recent[0].flight.callsign, 'JAL103');
    assert.deepEqual(recent.map(r => r.flight.callsign), ['JAL103', 'JAL107', 'JAL106', 'JAL105', 'JAL104']);

    // Evicted keys (JAL101, JAL102) are removed from disk.
    assert.equal(await freshStore.getSavedOfp(keys[0]), null);
    assert.equal(await freshStore.getSavedOfp(keys[1]), null);

    const loaded = await freshStore.getSavedOfp(recent[1].key);
    assert.equal(loaded.plan.flight.airline.callsign, 'JAL107');
    assert.equal(loaded.pilotId, '123456');
  });

  it('summarizes OPS reports safely when optional landing or track fields are absent', () => {
    const summary = summarizeOpsReport({
      id: 'minimal-1',
      flight: { number: 'BAW6', origin: 'RJTT', destination: 'EGLL' },
      actual: { out: 1000, in: 50000 },
    });
    assert.equal(summary.id, 'minimal-1');
    assert.equal(summary.blockSec, 49000);
    assert.equal(summary.landingRateFpm, null);
    assert.equal(summary.hasTrack, false);
  });
});

describe('buildOpsTrackGeometry', () => {
  it('fits standard and antimeridian-crossing Pacific tracks cleanly into the SVG view', () => {
    const pacificReport = {
      flight: {
        origin: 'RJTT',
        originLatitude: 35.5494,
        originLongitude: 139.7798,
        destination: 'KSFO',
        destinationLatitude: 37.6213,
        destinationLongitude: -122.379,
      },
      track: {
        segments: [[[139.7798, 35.5494], [165.0, 42.0], [-175.0, 45.0], [-145.0, 42.0], [-122.379, 37.6213]]],
        plannedRoute: [[139.7798, 35.5494], [175.0, 43.0], [-160.0, 44.0], [-122.379, 37.6213]],
      },
    };
    const geom = buildOpsTrackGeometry(pacificReport);
    assert.ok(geom);
    assert.equal(geom.hasFlownTrack, true);
    assert.equal(geom.segments[0].length, 5);
    // Screen X should advance monotonically eastbound across the dateline (no backward jump across the world).
    for (let i = 1; i < geom.segments[0].length; i++) {
      assert.ok(geom.segments[0][i][0] > geom.segments[0][i - 1][0], 'Pacific track should progress smoothly eastbound');
    }
    assert.equal(geom.dep.icao, 'RJTT');
    assert.equal(geom.arr.icao, 'KSFO');
    assert.ok(geom.dep.at[0] < geom.arr.at[0]);
  });

  it('returns null when no coordinates are present', () => {
    assert.equal(buildOpsTrackGeometry({ flight: { origin: 'VHHH', destination: 'RJTT' } }), null);
  });
});

describe('AppData REST API endpoints (server integration)', () => {
  let child = null;
  let tempRoot = null;
  let port = null;

  after(async () => {
    if (child && !child.killed) {
      child.kill();
      await new Promise(resolve => child.once('exit', resolve));
    }
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
  });

  it('serves OPS history, delete, recent OFPs, and load-saved preview+confirm flow', async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'akiefb-server-appdata-'));
    const appDataDir = path.join(tempRoot, 'appdata');
    const settingsFile = path.join(tempRoot, 'settings.json');
    const sessionFile = path.join(tempRoot, 'session.json');

    // Seed AppData before starting the server.
    const seedStore = createAppDataStore({ dir: appDataDir });
    await seedStore.saveOpsReport(makeOpsReport({ id: 'hist-1', callsign: 'BAW6', origin: 'RJTT', destination: 'EGLL', completedUnix: 1765160000, rateFpm: -118 }));
    const html = ' <pre> TEST   FLIGHT\r\n</pre>\n';
    const pdf = '%PDF-1.7\nTEST\n%%EOF';
    const docs = createOfpOriginals({ dir: appDataDir, fetcher: async () => new Response(pdf) });
    const plan = makePlan({ callsign: 'DKH1123', airline: 'DKH', origin: 'ZSPD', destination: 'RJTT', aircraft: 'B789' });
    plan.release = '2';
    plan.originalOfp = await docs.capture({
      text: { plan_html: html },
      files: { directory: 'https://www.simbrief.com/ofp/flightplans/', pdf: { link: 'ZSPDRJTT_PDF_1765100000.pdf' } },
    }, '999999');
    assert.equal((await docs.read(plan.originalOfp)).format, 'pdf');
    const savedOfp = await seedStore.saveOfp({ pilotId: '999999', plan });

    port = 4300 + Math.floor(Math.random() * 500);
    child = spawn(process.execPath, ['scripts/server.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(port),
        AKIEFB_APPDATA_DIR: appDataDir,
        AKIEFB_SETTINGS_FILE: settingsFile,
        AKIEFB_SESSION_FILE: sessionFile,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 10000);
      let stderr = '';
      child.stdout.on('data', chunk => {
        if (String(chunk).includes(`:${port}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      child.stderr.on('data', chunk => { stderr += String(chunk); });
      child.once('exit', code => {
        clearTimeout(timeout);
        reject(new Error(`Server exited early (${code}): ${stderr}`));
      });
    });

    const base = `http://127.0.0.1:${port}`;

    // 1. GET /api/ops/history
    const histRes = await fetch(`${base}/api/ops/history`);
    assert.equal(histRes.status, 200);
    const histData = await histRes.json();
    assert.equal(histData.reports.length, 1);
    assert.equal(histData.reports[0].id, 'hist-1');
    assert.equal(histData.reports[0].landingRateFpm, -118);

    // 2. GET /api/ops/history/:id
    const detailRes = await fetch(`${base}/api/ops/history/hist-1`);
    assert.equal(detailRes.status, 200);
    const detailData = await detailRes.json();
    assert.equal(detailData.report.flight.number, 'BAW6');
    assert.equal(detailData.report.track.segments[0].length, 4);

    // 3. GET /api/ofp/recent
    const recentRes = await fetch(`${base}/api/ofp/recent`);
    assert.equal(recentRes.status, 200);
    const recentData = await recentRes.json();
    assert.equal(recentData.ofps.length, 1);
    assert.equal(recentData.ofps[0].key, savedOfp.summary.key);
    assert.equal(recentData.ofps[0].flight.callsign, 'DKH1123');

    // 4. POST /api/simbrief action=load-saved -> preview -> confirm
    const loadRes = await fetch(`${base}/api/simbrief`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'load-saved', key: savedOfp.summary.key }),
    });
    assert.equal(loadRes.status, 200);
    const preview = await loadRes.json();
    assert.ok(preview.id);
    assert.equal(preview.flight.airline.callsign, 'DKH1123');
    const original = `${base}/api/ofp/original?id=${preview.id}`;
    // The history key alone cannot authorize reading a document.
    assert.equal((await fetch(`${base}/api/ofp/original?id=${savedOfp.summary.key}`)).status, 404);
    assert.deepEqual(await (await fetch(original + '&info=1')).json(), {
      format: 'pdf', key: plan.originalOfp.key, hasHtml: true, release: '2', generatedUnix: plan.generatedUnix,
    });
    const range = await fetch(original, { headers: { Range: 'bytes=0-4' } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('content-type'), 'application/pdf');
    assert.equal(range.headers.get('cache-control'), 'no-store');
    assert.equal(await range.text(), '%PDF-');

    const confirmRes = await fetch(`${base}/api/simbrief`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'confirm', id: preview.id }),
    });
    assert.equal(confirmRes.status, 200);
    const session = await confirmRes.json();
    assert.equal(session.flight.plan.flight.airline.callsign, 'DKH1123');
    assert.equal((await fetch(original, { method: 'HEAD' })).headers.get('content-length'), String(pdf.length));
    assert.equal(await (await fetch(original)).text(), pdf);
    const fallback = await fetch(original + '&format=html');
    assert.match(fallback.headers.get('content-type'), /^application\/json/u);
    assert.deepEqual(await fallback.json(), { html });

    // 5. DELETE /api/ops/history/:id
    const delRes = await fetch(`${base}/api/ops/history/hist-1`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const delData = await delRes.json();
    assert.equal(delData.deleted, true);

    const histAfter = await (await fetch(`${base}/api/ops/history`)).json();
    assert.equal(histAfter.reports.length, 0);
  });
});
