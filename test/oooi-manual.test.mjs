import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LiveFlight, oooiProvenance, parseOooiTimeInput } from '../src/live-flight.mjs';
import { OpsRecorder, syncReportOooi } from '../src/ops.mjs';
import { createAppDataStore, summarizeOpsReport } from '../src/appdata-store.mjs';

const serverScript = fileURLToPath(new URL('../scripts/server.mjs', import.meta.url));

function makePlan({
  offBlockUnix = Date.UTC(2026, 11, 8, 8, 0, 0) / 1000,
  takeoffUnix = Date.UTC(2026, 11, 8, 8, 15, 0) / 1000,
  landingUnix = Date.UTC(2026, 11, 8, 10, 15, 0) / 1000,
  onBlockUnix = Date.UTC(2026, 11, 8, 10, 25, 0) / 1000,
} = {}) {
  return {
    flight: {
      number: 'FIN1571',
      origin: 'EFHK',
      destination: 'LFPG',
      originLatitude: 60.3172,
      originLongitude: 24.9633,
      destinationLatitude: 49.0097,
      destinationLongitude: 2.5479,
      aircraft: 'A359',
      registration: 'OH-LWB',
      airline: { icao: 'FIN', name: 'Finnair', callsign: 'FIN1571' },
    },
    planned: {
      times: {
        offBlockUnix,
        takeoffUnix,
        landingUnix,
        onBlockUnix,
        estimatedOffBlockUnix: offBlockUnix,
        estimatedTakeoffUnix: takeoffUnix,
        estimatedLandingUnix: landingUnix,
        estimatedOnBlockUnix: onBlockUnix,
        enrouteSeconds: landingUnix - takeoffUnix,
        taxiInSeconds: onBlockUnix - landingUnix,
        airTimeSec: landingUnix - takeoffUnix,
        blockTimeSec: onBlockUnix - offBlockUnix,
      },
      fuel: { blockKg: 28000, takeoffKg: 27400, tripKg: 14500, landingKg: 12900 },
    },
    navlog: [
      { ident: 'EFHK', lat: 60.3172, lon: 24.9633, stage: 'CLB', timeTotalSec: 0 },
      { ident: 'LFPG', lat: 49.0097, lon: 2.5479, stage: 'DSC', timeTotalSec: landingUnix - takeoffUnix },
    ],
    source: { generatedAt: String(offBlockUnix) },
  };
}

function sample(overrides = {}) {
  return {
    latitude: 60.3172,
    longitude: 24.9633,
    elevationM: 55,
    aglM: 0,
    groundSpeedMps: 0,
    indicatedAirspeedKt: 0,
    trueHeadingDeg: 220,
    verticalSpeedFpm: 0,
    pitchDeg: 0,
    bankDeg: 0,
    normalG: 1,
    onGround: true,
    beaconLightsOn: false,
    parkingBrake: 1,
    engineRunning: [false, false],
    engineN1: [0, 0],
    fuelKg: 28000,
    totalMassKg: 195000,
    zuluTimeSec: 8 * 3600,
    simTimeSec: 100,
    receivedAtMs: Date.now(),
    paused: false,
    replay: false,
    ...overrides,
  };
}

test('parseOooiTimeInput accepts HH:MM, HHMM, HH:MMZ, wraps UTC midnight cleanly, and rejects invalid input', () => {
  const anchor = Date.UTC(2026, 11, 8, 23, 55, 0) / 1000;
  assert.equal(parseOooiTimeInput('00:10', anchor), Date.UTC(2026, 11, 9, 0, 10, 0) / 1000);

  const earlyAnchor = Date.UTC(2026, 11, 9, 0, 5, 0) / 1000;
  assert.equal(parseOooiTimeInput('2350Z', earlyAnchor), Date.UTC(2026, 11, 8, 23, 50, 0) / 1000);

  const sameAnchor = Date.UTC(2026, 11, 8, 8, 0, 0) / 1000;
  assert.equal(parseOooiTimeInput(' 08:15z ', sameAnchor), Date.UTC(2026, 11, 8, 8, 15, 0) / 1000);

  for (const bad of ['24:00', '12:60', '99:99', 'abcd', '']) {
    assert.throws(() => parseOooiTimeInput(bad, anchor), /HH:MM/u);
  }
});

test('LiveFlight manual OOOI edits mark provenance, block auto-overwrite, support restore/clear, and survive serialize/restore', () => {
  const plan = makePlan();
  const live = new LiveFlight(plan, 'simulator', 'xplane');
  const expectedOutUnix = Date.UTC(2026, 11, 8, 8, 4, 0) / 1000;
  const expectedOnUnix = Date.UTC(2026, 11, 8, 10, 12, 0) / 1000;

  // 1. Manual OUT before any simulator movement.
  const outSet = live.setManualEvent('out', { time: '08:04' });
  assert.equal(outSet.source, 'manual');
  assert.equal(outSet.unix, expectedOutUnix);
  assert.equal(oooiProvenance(live.events.out), 'manual');

  // 2. Simulate full auto OUT trigger (beacon + brake release + sustained roll): must NOT overwrite manual OUT,
  //    but must preserve the auto-detected OUT so pilot can restore it later.
  const t0 = 100;
  live.update(sample({ simTimeSec: t0, zuluTimeSec: 8 * 3600 + 6 * 60, beaconLightsOn: true, parkingBrake: 1, groundSpeedMps: 0 }));
  for (let s = 1; s <= 4; s++) {
    live.update(sample({ simTimeSec: t0 + s, zuluTimeSec: 8 * 3600 + 6 * 60 + s, beaconLightsOn: true, parkingBrake: 0, groundSpeedMps: 2.0 }));
  }

  assert.equal(live.events.out.source, 'manual', 'auto OUT must not overwrite manual OUT');
  assert.equal(live.events.out.unix, expectedOutUnix);
  assert.equal(live.result().autoAvailable.out, true, 'auto OUT should be cached for restore');

  // 3. Simulate auto OFF (liftoff): since OFF was not manually edited, auto-detection fills it as sensed ('auto').
  for (const dt of [0, 1]) live.update(sample({
    simTimeSec: t0 + 60 + dt,
    zuluTimeSec: 8 * 3600 + 16 * 60 + dt,
    onGround: false,
    aglM: 60,
    groundSpeedMps: 75,
    indicatedAirspeedKt: 145,
    beaconOn: true,
    parkingBrakeRatio: 0,
    engineRunning: [true, true],
    engineN1: [92, 92],
  }));
  assert.equal(oooiProvenance(live.events.off), 'auto');

  // 4. Manually enter ON while airborne: subsequent airborne telemetry updates must NOT clear manual ON.
  live.setManualEvent('on', { time: '10:12' });
  live.update(sample({
    simTimeSec: t0 + 90,
    zuluTimeSec: 8 * 3600 + 17 * 60,
    onGround: false,
    aglM: 3500,
    groundSpeedMps: 180,
    indicatedAirspeedKt: 250,
    beaconOn: true,
    parkingBrakeRatio: 0,
    engineRunning: [true, true],
    engineN1: [85, 85],
  }));
  assert.equal(live.events.on?.source, 'manual');
  assert.equal(live.events.on?.unix, expectedOnUnix);

  // 5. Serialize and restore into a brand-new LiveFlight instance.
  const saved = live.serialize();
  const restored = new LiveFlight(plan, 'simulator', 'xplane');
  restored.restore(saved);
  assert.equal(restored.events.out.source, 'manual');
  assert.equal(restored.events.out.unix, expectedOutUnix);
  assert.equal(oooiProvenance(restored.events.off), 'auto');
  assert.equal(restored.events.on.source, 'manual');
  assert.equal(restored.events.on.unix, expectedOnUnix);
  assert.equal(restored.result().autoAvailable.out, true);

  // 6. Reset OUT back to auto restores the cached auto-detected timestamp.
  const reverted = restored.resetEvent('out', { toAuto: true });
  assert.equal(oooiProvenance(reverted), 'auto');
  assert.equal(oooiProvenance(restored.events.out), 'auto');
  assert.notEqual(restored.events.out.unix, expectedOutUnix);

  // 7. Clear ON removes the timestamp cleanly.
  restored.resetEvent('on', { toAuto: false });
  assert.equal(restored.events.on, null);
});

test('OpsRecorder, syncReportOooi, and AppData store persist actualSources and default legacy reports to auto', async () => {
  const plan = makePlan();
  const recorder = new OpsRecorder({ plan, id: 'ops-prov-1' });
  const live = new LiveFlight(plan, 'simulator', 'xplane');
  live.setManualEvent('out', { time: '08:02' });
  live.recordAutoEvent('off', { unix: plan.planned.times.takeoffUnix + 60, source: 'sensed', fuelKg: 27300 });
  live.recordAutoEvent('on', { unix: plan.planned.times.landingUnix - 120, source: 'sensed', fuelKg: 13000 });
  live.recordAutoEvent('in', { unix: plan.planned.times.onBlockUnix - 60, source: 'sensed', fuelKg: 12800 });

  // Feed stopped + engines-off samples spanning >= IN_CONFIRM_SECONDS (60s) so OpsRecorder finalizes.
  for (let sec = 0; sec <= 66; sec += 2) {
    recorder.update(sample({
      latitude: 49.0097,
      longitude: 2.5479,
      onGround: true,
      groundSpeedMps: 0,
      engineRunning: [false, false],
      engineN1: [0, 0],
      simTimeSec: 9000 + sec,
      zuluTimeSec: 10 * 3600 + 24 * 60 + sec,
      fuelKg: 12800,
    }), live.result());
  }
  assert.ok(recorder.report, 'OpsRecorder should produce conclusion report after confirmed shutdown');
  assert.deepEqual(recorder.report.actualSources, {
    out: 'manual',
    off: 'auto',
    on: 'auto',
    in: 'auto',
  });

  // Post-IN manual edit on IN syncs directly into the report via syncReportOooi.
  live.setManualEvent('in', { time: '10:30' });
  const changed = syncReportOooi(recorder.report, live.result());
  assert.equal(changed, true);
  assert.equal(recorder.report.actualSources.in, 'manual');
  assert.equal(recorder.report.actual.in, live.events.in.unix);

  // Persist to AppData store and reload.
  const dir = await mkdtemp(join(tmpdir(), 'aki-oooi-appdata-'));
  try {
    const store = createAppDataStore({ dir });
    await store.saveOpsReport(recorder.report);
    const loaded = await store.getOpsReport('ops-prov-1');
    assert.deepEqual(loaded.actualSources, {
      out: 'manual',
      off: 'auto',
      on: 'auto',
      in: 'manual',
    });
    const list = await store.listOpsReports();
    assert.deepEqual(list[0].actualSources, {
      out: 'manual',
      off: 'auto',
      on: 'auto',
      in: 'manual',
    });

    // Legacy report without actualSources defaults populated timestamps to 'auto'.
    const legacy = { ...recorder.report, id: 'legacy-ops' };
    delete legacy.actualSources;
    const summary = summarizeOpsReport(legacy);
    assert.deepEqual(summary.actualSources, {
      out: 'auto',
      off: 'auto',
      on: 'auto',
      in: 'auto',
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('POST /api/xplane/oooi sets, clears, and validates manual OOOI times on the server', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aki-oooi-server-'));
  const appDataDir = join(dir, 'appdata');
  const store = createAppDataStore({ dir: appDataDir });
  const plan = makePlan();
  const savedOfp = await store.saveOfp({ pilotId: '123456', plan });

  const child = spawn(process.execPath, [serverScript], {
    env: {
      ...process.env,
      PORT: '0',
      AKIEFB_SETTINGS_FILE: join(dir, 'settings.json'),
      AKIEFB_APPDATA_DIR: appDataDir,
      AKIEFB_SESSION_FILE: join(dir, 'session.json'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const baseUrl = await new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => reject(new Error(`Server timed out: ${stderr}`)), 10000);
      child.stdout.setEncoding('utf8').on('data', chunk => {
        stdout += chunk;
        const m = stdout.match(/http:\/\/localhost:(\d+)/u);
        if (m) {
          clearTimeout(timer);
          resolve(`http://127.0.0.1:${m[1]}`);
        }
      });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.once('exit', code => {
        clearTimeout(timer);
        reject(new Error(`Server exited early (${code}): ${stderr}`));
      });
    });

    // Activate flight plan via load-saved -> confirm.
    const loadRes = await fetch(`${baseUrl}/api/simbrief`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'load-saved', key: savedOfp.summary.key }),
    });
    assert.equal(loadRes.status, 200);
    const preview = await loadRes.json();

    const confirmRes = await fetch(`${baseUrl}/api/simbrief`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'confirm', id: preview.id }),
    });
    assert.equal(confirmRes.status, 200);

    // 1. Set manual OUT.
    const setRes = await fetch(`${baseUrl}/api/xplane/oooi`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leg: 'out', action: 'set', time: '08:12' }),
    });
    assert.equal(setRes.status, 200);
    const setData = await setRes.json();
    assert.equal(setData.live.events.out.source, 'manual');
    assert.equal(setData.live.events.out.unix, Date.UTC(2026, 11, 8, 8, 12, 0) / 1000);

    // 2. Reject invalid time string cleanly with 400.
    const badRes = await fetch(`${baseUrl}/api/xplane/oooi`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leg: 'out', action: 'set', time: '29:99' }),
    });
    assert.equal(badRes.status, 400);

    // 3. Clear manual OUT.
    const clearRes = await fetch(`${baseUrl}/api/xplane/oooi`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leg: 'out', action: 'clear' }),
    });
    assert.equal(clearRes.status, 200);
    const clearData = await clearRes.json();
    assert.equal(clearData.live.events.out, null);
  } finally {
    child.kill();
    await new Promise(resolve => child.once('exit', resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
