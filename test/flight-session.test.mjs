import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LiveFlight } from '../src/live-flight.mjs';
import { EfficiencyTracker } from '../src/efficiency.mjs';
import { OpsRecorder } from '../src/ops.mjs';
import { Cabin } from '../src/cabin.mjs';
import { cabinRules } from '../src/cabin-rules.mjs';
import {
  SESSION_EXPIRY_MS,
  SESSION_SCHEMA_VERSION,
  buildSessionSnapshot,
  createFlightSessionStore,
  isSessionRecoverable,
  recoverySummary,
} from '../src/flight-session.mjs';

const serverScript = fileURLToPath(new URL('../scripts/server.mjs', import.meta.url));

function makePlan() {
  return {
    flight: {
      number: 'CPA888',
      airline: { icao: 'CPA', callsign: 'CPA888' },
      origin: 'VHHH',
      originIata: 'HKG',
      originName: 'Hong Kong Intl',
      originLatitude: 22.3089,
      originLongitude: 113.9185,
      destination: 'RJTT',
      destinationIata: 'HND',
      destinationName: 'Tokyo Haneda',
      destinationLatitude: 35.5523,
      destinationLongitude: 139.7797,
      aircraft: 'B77W',
      registration: 'B-KQX',
      departureRunway: '07R',
      arrivalRunway: '34L',
    },
    planned: {
      weightUnit: 'kg',
      fuel: { trip: 25000, taxi: 800 },
      times: {
        offBlockUnix: 1733270400,
        takeoffUnix: 1733271300,
        landingUnix: 1733284800,
        onBlockUnix: 1733285700,
        taxiSeconds: 900,
        taxiInSeconds: 600,
        enrouteSeconds: 13500,
      },
      navlog: [],
    },
  };
}

function makeSample(t, overrides = {}) {
  return {
    simTimeSec: t,
    zuluTimeSec: (36000 + t) % 86400,
    receivedAtMs: 1733270400000 + t * 1000,
    paused: false,
    replay: false,
    onGround: true,
    latitude: 22.3089,
    longitude: 113.9185,
    elevationM: 10,
    aglM: 0,
    trueHeadingDeg: 70,
    groundSpeedMps: 0,
    trueAirspeedKt: 0,
    verticalSpeedFpm: 0,
    parkingBrake: 1,
    fuelKg: 32000,
    totalMassKg: 260000,
    engineN1: [22, 22],
    engineRunning: [1, 1],
    gearHandle: 1,
    landingLightsOn: false,
    ...overrides,
  };
}

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'akiefb-session-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('session store saves atomically, enforces 1-hour expiry, rejects completed flights, and tolerates corruption', async t => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'flight-session.json');
  let clock = 1_733_280_000_000;
  const store = createFlightSessionStore({ file, now: () => clock });
  const plan = makePlan();

  const snapshot = {
    version: SESSION_SCHEMA_VERSION,
    savedAt: clock,
    simulator: 'xplane',
    timeSource: 'simulator',
    activeFlight: { id: 'flight-1', pilotId: '12345', plan },
    live: { events: { out: { unix: 1733270460 }, off: { unix: 1733271360 }, on: null, in: null }, armed: true },
    tracker: { phase: 'AIRBORNE', out: { time: 10, fuelKg: 31900 }, takeoff: { time: 600, fuelKg: 31200 } },
    ops: { id: 'flight-1', report: null },
    cabin: null,
  };

  await store.save(snapshot);
  const entries = await fs.readdir(dir);
  assert.deepEqual(entries, ['flight-session.json']);

  // 59 minutes later: still recoverable.
  clock += 59 * 60 * 1000;
  const loaded = await store.loadRecoverable();
  assert.ok(loaded);
  assert.equal(loaded.activeFlight.id, 'flight-1');
  const summary = recoverySummary(loaded, clock);
  assert.equal(summary.phase, 'AIRBORNE');
  assert.equal(summary.flight.callsign, 'CPA888');
  assert.equal(summary.events.out, 1733270460);
  assert.equal(summary.events.off, 1733271360);

  // 61 minutes after save: expired and automatically cleaned up.
  clock = snapshot.savedAt + SESSION_EXPIRY_MS + 60_000;
  assert.equal(isSessionRecoverable(snapshot, clock), false);
  assert.equal(await store.loadRecoverable(), null);
  assert.deepEqual(await fs.readdir(dir), []);

  // Completed flight (has IN event) must not be saved or recovered.
  clock = snapshot.savedAt + 1000;
  const completed = { ...snapshot, live: { ...snapshot.live, events: { ...snapshot.live.events, in: { unix: 1733285700 } } } };
  await fs.writeFile(file, JSON.stringify(completed));
  assert.equal(await store.loadRecoverable(), null);

  // Corrupt JSON must not crash and gets cleaned up cleanly.
  await fs.writeFile(file, '{broken json');
  assert.equal(await store.loadRecoverable(), null);
  assert.deepEqual(await fs.readdir(dir), []);
});

test('LiveFlight and EfficiencyTracker preserve OOOI and airborne tracking seamlessly across restore', () => {
  const plan = makePlan();
  const live1 = new LiveFlight(plan, 'simulator', 'xplane');
  const eff1 = new EfficiencyTracker(plan, { taxiMinutes: 12, source: 'Eurocontrol' });

  // Ground -> OUT (Beacon ON + dynamic brake 1 -> 0 + 2-frame roll) -> Takeoff (OFF) -> Climb
  const s0 = makeSample(0, { onGround: true, parkingBrake: 1, beaconLightsOn: false, groundSpeedMps: 0, fuelKg: 32000 });
  const s1 = makeSample(20, { onGround: true, parkingBrake: 0, beaconLightsOn: true, groundSpeedMps: 1.0, fuelKg: 31900 });
  const s1b = makeSample(21, { onGround: true, parkingBrake: 0, beaconLightsOn: true, groundSpeedMps: 1.4, fuelKg: 31895 });
  const s2 = makeSample(120, { onGround: false, parkingBrake: 0, groundSpeedMps: 80, aglM: 100, elevationM: 110, fuelKg: 31500 });
  const s3 = makeSample(600, { onGround: false, latitude: 26.0, longitude: 122.0, aglM: 10000, elevationM: 10000, fuelKg: 28000 });

  for (const s of [s0, s1, s1b, s2, s3]) {
    live1.update(s);
    eff1.update(s);
  }
  assert.ok(live1.events.out);
  assert.ok(live1.events.off);
  assert.equal(eff1.phase, 'AIRBORNE');

  // Serialize and restore into fresh instances (simulating bridge restart mid-flight).
  const live2 = new LiveFlight(plan, 'simulator', 'xplane');
  live2.restore(live1.serialize());
  const eff2 = new EfficiencyTracker(plan, eff1.serialize().references);
  eff2.restore(eff1.serialize());

  assert.equal(live2.events.out.unix, live1.events.out.unix);
  assert.equal(live2.events.off.unix, live1.events.off.unix);
  assert.equal(live2.armed, true);
  assert.equal(eff2.phase, 'AIRBORNE');
  assert.equal(eff2.invalidReason, null);

  // Resume mid-flight telemetry 5 minutes later -> approach -> touchdown (ON) -> gate shutdown (IN).
  const s4 = makeSample(900, { onGround: false, latitude: 35.4, longitude: 139.6, aglM: 3000, elevationM: 3000, fuelKg: 24000 });
  const s5 = makeSample(1200, { onGround: true, latitude: 35.5523, longitude: 139.7797, aglM: 0, elevationM: 10, groundSpeedMps: 40, fuelKg: 20000 });
  const s6 = makeSample(1204, { onGround: true, latitude: 35.5523, longitude: 139.7797, aglM: 0, elevationM: 10, groundSpeedMps: 10, fuelKg: 19950 });
  const s7 = makeSample(1300, { onGround: true, latitude: 35.5523, longitude: 139.7797, aglM: 0, elevationM: 10, groundSpeedMps: 0, engineN1: [0, 0], engineRunning: [0, 0], fuelKg: 19800 });

  for (const s of [s4, s5, s6, s7]) {
    live2.update(s);
    eff2.update(s);
  }

  assert.equal(eff2.invalidReason, null, 'restored airborne tracker must not invalidate on first airborne sample');
  assert.equal(eff2.phase, 'LANDED');
  assert.ok(eff2.result().actualTripKg > 11000);
  assert.ok(live2.events.on, 'restored LiveFlight must still detect ON');
  assert.ok(live2.events.in, 'restored LiveFlight must still detect IN');
});

test('Cabin and CabinRules restore fired cues without replaying boarding or departure announcements', async t => {
  const root = await tempDir(t);
  const pack = 'jal-domestic';
  const audio = path.join(root, pack, 'audio');
  await fs.mkdir(audio, { recursive: true });
  for (const [id] of cabinRules[pack]) await fs.writeFile(path.join(audio, `${id}.mp3`), '');

  const played1 = [];
  const cabin1 = new Cabin({ root, play: file => { played1.push(path.basename(file, '.mp3')); return Promise.resolve(); } });
  const now = Date.now();
  const snap = (sec, overrides = {}, events = {}) => ({
    simulator: 'xplane',
    connection: 'connected',
    live: { flightKey: 'CPA888:1733270400', events },
    latest: makeSample(sec, { receivedAtMs: now + sec * 1000, ...overrides }),
  });

  cabin1.command({ action: 'pack', pack });
  cabin1.update(snap(0));
  cabin1.command({ action: 'start' });
  cabin1.command({ action: 'auto', enabled: true });
  cabin1.update(snap(1, { groundSpeedMps: 4 }, { out: { unix: 1733270401 } }));
  await new Promise(r => setImmediate(r));
  for (let sec = 2; sec <= 10; sec++) {
    cabin1.update(snap(sec, { groundSpeedMps: 4 }, { out: { unix: 1733270401 } }));
    await new Promise(r => setImmediate(r));
  }
  assert.deepEqual(played1, ['boarding_started', 'pushback_started', 'safety_demo']);

  // Serialize cabin and restore into a brand-new Cabin instance.
  const savedCabin = cabin1.serialize();
  const played2 = [];
  const cabin2 = new Cabin({ root, play: file => { played2.push(path.basename(file, '.mp3')); return Promise.resolve(); } });
  cabin2.restore(savedCabin, snap(15, { onGround: false, aglM: 2000, elevationM: 7000 }, { out: { unix: 1733270401 }, off: { unix: 1733270500 } }));

  // Feed airborne telemetry: already-fired boarding/departure cues must NOT replay, while descent cue still fires!
  cabin2.update(snap(16, { onGround: false, aglM: 6500, elevationM: 21000 * 0.3048 }, { out: { unix: 1733270401 }, off: { unix: 1733270500 } }));
  cabin2.update(snap(17, { onGround: false, aglM: 5800, elevationM: 19500 * 0.3048 }, { out: { unix: 1733270401 }, off: { unix: 1733270500 } }));
  await new Promise(r => setImmediate(r));

  assert.equal(played2.includes('boarding_started'), false);
  assert.equal(played2.includes('pushback_started'), false);
  assert.equal(played2.includes('safety_demo'), false);
  assert.ok(played2.includes('arrival_30min'), 'upcoming descent cue must still fire after restore');
});

test('OpsRecorder preserves sawTurbineSpeed and interrupted landing state on restore', () => {
  const plan = makePlan();
  const ops1 = new OpsRecorder({ id: 'flight-1', plan, simulator: 'xplane' });
  ops1.sawTurbineSpeed = true;
  ops1.landing = { time: 1000, contacts: [{ time: 1000, rateFpm: -180 }], series: [], interrupted: false };
  const ops2 = new OpsRecorder({ id: 'flight-1', plan, simulator: 'xplane' });
  ops2.restore(ops1.serialize());
  assert.equal(ops2.sawTurbineSpeed, true);
  assert.equal(ops2.landing.interrupted, true);
  assert.equal(ops2.landing.contacts.length, 1);
  assert.equal(buildSessionSnapshot({ activeFlight: { id: 'flight-1', pilotId: '1', plan }, ops: { serialize: () => ({ report: { id: 'done' } }) } }), null);
});

async function startTestServer(t, { sessionFile, settingsFile }) {
  const child = spawn(process.execPath, [serverScript], {
    env: {
      ...process.env,
      PORT: '0',
      XPLANE_HOST: '127.0.0.1',
      XPLANE_PORT: '1',
      AKIEFB_SESSION_FILE: sessionFile,
      AKIEFB_SETTINGS_FILE: settingsFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { try { child.kill(); } catch {} });

  const port = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('Server startup timed out: ' + out)), 8000);
    child.stdout.setEncoding('utf8').on('data', chunk => {
      out += chunk;
      const match = /http:\/\/localhost:(\d+)/.exec(out);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code}): ${out}`));
    });
  });
  return `http://127.0.0.1:${port}`;
}

test('HTTP /api/flight-recovery restores and discards saved sessions and ignores expired ones', async t => {
  const dir = await tempDir(t);
  const plan = makePlan();
  const settingsFile = path.join(dir, 'settings.json');
  await fs.writeFile(settingsFile, JSON.stringify({ simulator: 'xplane' }));

  const validSnapshot = {
    version: SESSION_SCHEMA_VERSION,
    savedAt: Date.now() - 5 * 60 * 1000,
    simulator: 'xplane',
    timeSource: 'simulator',
    activeFlight: { id: 'rec-flight-1', pilotId: '12345', plan },
    live: {
      timeSource: 'simulator',
      events: {
        out: { unix: 1733270460, simulatorUnix: 1733270460, realUnix: 1733270460, simTimeSec: 60, fuelKg: 31900, massKg: 259900, source: 'inferred' },
        off: { unix: 1733271360, simulatorUnix: 1733271360, realUnix: 1733271360, simTimeSec: 960, fuelKg: 31200, massKg: 259200, source: 'sensed' },
        on: null,
        in: null,
      },
      armed: true,
      warning: null,
      unix: 1733272000,
      simulatorUnix: 1733272000,
      realUnix: 1733272000,
      clockPrevious: null,
    },
    tracker: {
      references: { taxiMinutes: null, asmaMinutes: null, source: '' },
      elapsed: 1200,
      out: { time: 60, fuelKg: 31900, source: 'movement' },
      takeoff: { time: 960, fuelKg: 31200 },
      landing: null,
      asmaEntry: null,
      invalidReason: null,
      fuelInvalid: false,
      seenOutsideAsma: true,
      phase: 'AIRBORNE',
      initialized: true,
      lastSimTimeSec: 1200,
    },
    ops: { id: 'rec-flight-1', simulator: 'xplane', report: null, sawTurbineSpeed: true, landing: null },
    cabin: {
      pack: 'cathay-pacific',
      auto: false,
      flightKey: 'CPA888:1733270400',
      simulator: 'xplane',
      flight: { eventsAtStart: {}, out: true, doorsClosed: true, boardingClosed: true, airborne: true, finished: false },
      rules: { fired: ['cabin_check', 'captain_welcome', 'departure_welcome', 'safety_demo'], completed: [], played: ['safety_demo'], elapsed: 1200, airborne: true, out: true },
    },
  };

  // 1. Restore flow
  const sessionFile1 = path.join(dir, 'session-restore.json');
  await fs.writeFile(sessionFile1, JSON.stringify(validSnapshot));
  const base1 = await startTestServer(t, { sessionFile: sessionFile1, settingsFile });

  const getRes = await (await fetch(`${base1}/api/flight-recovery`)).json();
  assert.equal(getRes.available, true);
  assert.equal(getRes.id, 'rec-flight-1');
  assert.equal(getRes.phase, 'AIRBORNE');
  assert.equal(getRes.flight.callsign, 'CPA888');
  assert.equal(getRes.events.out, 1733270460);
  assert.equal(getRes.events.off, 1733271360);

  const simbriefBefore = await (await fetch(`${base1}/api/simbrief`)).json();
  assert.equal(simbriefBefore.flight, null);
  assert.equal(simbriefBefore.recovery.id, 'rec-flight-1');

  const restoreRes = await (await fetch(`${base1}/api/flight-recovery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'restore' }),
  })).json();
  assert.equal(restoreRes.restored, true);
  assert.equal(restoreRes.available, false);
  assert.equal(restoreRes.flight.id, 'rec-flight-1');
  assert.equal(restoreRes.seenEvents.out.unix, 1733270460);
  assert.equal(restoreRes.seenEvents.off.unix, 1733271360);

  const afterRestore = await (await fetch(`${base1}/api/flight-recovery`)).json();
  assert.equal(afterRestore.available, false);

  const cabinState = await (await fetch(`${base1}/api/cabin`)).json();
  assert.equal(cabinState.pack, 'cathay-pacific');
  assert.equal(cabinState.flight, 'started');

  // 2. Discard flow
  const sessionFile2 = path.join(dir, 'session-discard.json');
  await fs.writeFile(sessionFile2, JSON.stringify(validSnapshot));
  const base2 = await startTestServer(t, { sessionFile: sessionFile2, settingsFile });

  const discardRes = await (await fetch(`${base2}/api/flight-recovery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'discard' }),
  })).json();
  assert.equal(discardRes.restored, false);
  assert.equal(discardRes.available, false);
  await assert.rejects(fs.stat(sessionFile2), { code: 'ENOENT' });

  // 3. Expired (> 1 hour) session is automatically ignored
  const sessionFile3 = path.join(dir, 'session-expired.json');
  await fs.writeFile(sessionFile3, JSON.stringify({ ...validSnapshot, savedAt: Date.now() - 65 * 60 * 1000 }));
  const base3 = await startTestServer(t, { sessionFile: sessionFile3, settingsFile });
  const expiredRes = await (await fetch(`${base3}/api/flight-recovery`)).json();
  assert.equal(expiredRes.available, false);
});
