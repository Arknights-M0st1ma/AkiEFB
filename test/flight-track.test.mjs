import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FlightTrack, MAX_TRACK_POINTS } from '../src/flight-track.mjs';
import { SESSION_SCHEMA_VERSION } from '../src/flight-session.mjs';

const serverScript = fileURLToPath(new URL('../scripts/server.mjs', import.meta.url));

function sample(lat, lon, overrides = {}) {
  return {
    latitude: lat,
    longitude: lon,
    trueHeadingDeg: 90,
    onGround: false,
    aglM: 5000,
    paused: false,
    replay: false,
    ...overrides,
  };
}

test('FlightTrack downsamples by distance and heading changes across ground and enroute phases', () => {
  const track = new FlightTrack('JAL26:1733270400');

  // First point always records.
  assert.ok(track.record(sample(22.3000, 113.9000, { onGround: true, aglM: 0, trueHeadingDeg: 70 })));
  assert.equal(track.pointCount, 1);

  // Stationary / tiny jitter on ground (< 0.015 NM) with steady heading is skipped.
  assert.equal(track.record(sample(22.30005, 113.90005, { onGround: true, aglM: 0, trueHeadingDeg: 71 })), null);

  // Ground taxi corner (>= 8 deg turn with >= 0.005 NM movement) records immediately.
  assert.ok(track.record(sample(22.30012, 113.90015, { onGround: true, aglM: 0, trueHeadingDeg: 85 })));
  assert.equal(track.pointCount, 2);

  // Straight ground taxi >= 0.015 NM (~28 m) records smoothly for taxiway trails.
  assert.ok(track.record(sample(22.30040, 113.90045, { onGround: true, aglM: 0, trueHeadingDeg: 85 })));
  assert.equal(track.pointCount, 3);

  // Enroute small movement (< 1 NM) with steady heading is skipped.
  assert.equal(track.record(sample(22.3050, 113.9050, { onGround: false, aglM: 6000, trueHeadingDeg: 86 })), null);

  // Enroute movement >= 1 NM records.
  assert.ok(track.record(sample(22.3300, 113.9200, { onGround: false, aglM: 6000, trueHeadingDeg: 86 })));
  assert.equal(track.pointCount, 4);
  assert.equal(track.segments.length, 1);
});

test('FlightTrack splits segments on pause, replay, telemetry gaps, and large position jumps', () => {
  const track = new FlightTrack('CPA888:1733270400');
  track.record(sample(22.30, 113.90));
  track.record(sample(22.33, 113.92));
  assert.equal(track.segments.length, 1);

  // Pause causes a segment break before the next active point.
  assert.equal(track.record(sample(22.36, 113.94, { paused: true })), null);
  const afterPause = track.record(sample(22.36, 113.94));
  assert.equal(afterPause.segmentBreak, true);
  assert.equal(track.segments.length, 2);

  // Replay also breaks segment and ignores replay samples.
  assert.equal(track.record(sample(22.40, 113.96, { replay: true })), null);
  assert.equal(track.record(sample(22.40, 113.96)).segmentBreak, true);
  assert.equal(track.segments.length, 3);

  // Teleport / slew jump > 10 NM starts a new segment instead of drawing a stray line.
  const jumped = track.record(sample(35.55, 139.78));
  assert.equal(jumped.segmentBreak, true);
  assert.equal(track.segments.length, 4);

  // Clear resets segments and increments version.
  const prevVersion = track.version;
  track.clear();
  assert.equal(track.pointCount, 0);
  assert.deepEqual(track.segments, []);
  assert.ok(track.version > prevVersion);
});

test('FlightTrack caps total stored points and round-trips through serialize/restore', () => {
  const track = new FlightTrack('ANA10:1733270400');
  for (let i = 0; i < MAX_TRACK_POINTS + 50; i++) {
    // Move ~1.5 NM per step east, wrapping cleanly.
    const lat = 20 + (i % 40) * 0.03;
    const lon = 110 + Math.floor(i / 40) * 0.03;
    track.record(sample(lat, lon));
  }
  assert.ok(track.pointCount <= MAX_TRACK_POINTS);

  const saved = track.serialize();
  const restored = new FlightTrack();
  restored.restore(saved);
  assert.equal(restored.flightKey, 'ANA10:1733270400');
  assert.equal(restored.pointCount, track.pointCount);
  assert.deepEqual(restored.segments, track.segments);
});

test('HTTP /api/flight-track restores recovered track segments and supports POST /api/flight-track/clear', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'akiefb-track-http-'));
  const sessionFile = path.join(dir, 'flight-session.json');
  const settingsFile = path.join(dir, 'settings.json');
  await fs.writeFile(settingsFile, JSON.stringify({ simulator: 'xplane' }));

  const segments = [
    [[113.9185, 22.3089], [114.2, 22.45], [115.0, 23.1]],
    [[118.5, 25.0], [120.0, 26.2]],
  ];
  await fs.writeFile(sessionFile, JSON.stringify({
    version: SESSION_SCHEMA_VERSION,
    savedAt: Date.now() - 120_000,
    simulator: 'xplane',
    timeSource: 'simulator',
    activeFlight: {
      id: 'track-flight-1',
      pilotId: '12345',
      plan: {
        flight: {
          number: 'JAL26',
          airline: { icao: 'JAL', callsign: 'JAL26' },
          origin: 'VHHH',
          destination: 'RJTT',
          aircraft: 'B789',
        },
        planned: {
          weightUnit: 'kg',
          fuel: { trip: 20000 },
          times: { offBlockUnix: 1733270400, onBlockUnix: 1733285700 },
          navlog: [],
        },
      },
    },
    live: { events: { out: { unix: 1733270500 }, off: { unix: 1733271200 }, on: null, in: null }, armed: true },
    tracker: { phase: 'AIRBORNE', initialized: true },
    track: { flightKey: 'JAL26:1733270400', segments },
    ops: { id: 'track-flight-1', report: null },
    cabin: null,
  }));

  const child = spawn(process.execPath, [serverScript], {
    env: {
      ...process.env,
      PORT: '0',
      XPLANE_HOST: '127.0.0.1',
      XPLANE_PORT: '1',
      AKIEFB_SESSION_FILE: sessionFile,
      AKIEFB_SETTINGS_FILE: settingsFile,
    },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  t.after(async () => {
    try { child.kill(); } catch {}
    await closed.catch(() => {});
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  const port = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('Server timeout: ' + out)), 8000);
    child.stdout.setEncoding('utf8').on('data', chunk => {
      out += chunk;
      const m = /http:\/\/localhost:(\d+)/.exec(out);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
  });
  const base = `http://127.0.0.1:${port}`;

  // Restore flight session -> historical track must hydrate!
  const restoreRes = await (await fetch(`${base}/api/flight-recovery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'restore' }),
  })).json();
  assert.equal(restoreRes.restored, true);

  const trackBefore = await (await fetch(`${base}/api/flight-track`)).json();
  assert.equal(trackBefore.count, 5);
  assert.deepEqual(trackBefore.segments, segments);

  // Clear track via POST /api/flight-track/clear -> count becomes 0 and version increments.
  const cleared = await (await fetch(`${base}/api/flight-track/clear`, { method: 'POST' })).json();
  assert.equal(cleared.cleared, true);
  assert.equal(cleared.count, 0);
  assert.deepEqual(cleared.segments, []);
  assert.ok(cleared.version > trackBefore.version);

  const trackAfter = await (await fetch(`${base}/api/flight-track`)).json();
  assert.equal(trackAfter.count, 0);
  assert.deepEqual(trackAfter.segments, []);
});
