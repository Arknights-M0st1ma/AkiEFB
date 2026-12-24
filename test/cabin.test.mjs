import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate as settle } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { AUTO_START_DELAY_MS, Cabin, boardingMusicBoostGain, cabinMusic, createBridgeAudioPlayer, finnairMusic, jalMusicPacks, musicGain, musicGainFor, playOnPc, validBridgeAudioConfig } from '../src/cabin.mjs';
import { CabinRules, cabinRules } from '../src/cabin-rules.mjs';
import { cabinSettings } from '../public/cabin-status.js';

const sample = (t, overrides={}) => ({
  simTimeSec:t, receivedAtMs:t*1000, onGround:true, groundSpeedMps:0, aglM:0, elevationM:100, engineN1:[0,0], ...overrides,
});
const ktToMps = knots => knots * 1852 / 3600;

test('Settings follows Cabin.state mode, flight status and playback', t => {
  const cabin = new Cabin();
  t.mock.method(cabin, 'events', () => ['boarding_started']);
  const initial = cabin.command({ action: 'pack', pack: 'jal-international' });
  assert.deepEqual(cabinSettings(initial), { pack: 'jal-international', mode: 'Automatic', status: 'Idle' });
  cabin.update({ live: { flightKey: 'TEST', events: {} } });
  assert.equal(cabinSettings(cabin.state()).status, 'Ready');
  const started = cabin.command({ action: 'start' });
  assert.equal(cabinSettings(started).status, 'Flight started');
  assert.equal(cabinSettings(cabin.command({ action: 'auto', enabled: true })).mode, 'Automatic');
  assert.equal(cabinSettings(cabin.command({ action: 'auto', enabled: false })).mode, 'Manual');
  assert.equal(cabinSettings({ ...started, current: 'cabin_check' }).status, 'Playing · cabin_check');
  assert.equal(cabinSettings({ ...started, flight: 'complete' }).status, 'Flight complete');
});

async function autoFixture(t, pack = 'jal-domestic') {
  const root = await mkdtemp(join(tmpdir(), 'aki-cabin-auto-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const audio = join(root, pack, 'audio');
  await mkdir(audio, { recursive: true });
  for (const [id] of cabinRules[pack]) await writeFile(join(audio, id + '.mp3'), '');
  const plays = [];
  let clock = 1_000_000;
  let nextTimerId = 1;
  const timers = new Map();
  const setTimer = (fn, delay) => {
    const id = nextTimerId++;
    timers.set(id, { fn, due: clock + delay });
    return id;
  };
  const clearTimer = id => timers.delete(id);
  const advance = ms => {
    clock += ms;
    for (const [id, entry] of [...timers]) {
      if (entry.due <= clock) {
        timers.delete(id);
        entry.fn();
      }
    }
  };
  const makeCabin = () => new Cabin({
    root,
    now: () => clock,
    setTimer,
    clearTimer,
    async play(file) { plays.push(basename(file, '.mp3')); },
  });
  const cabin = makeCabin();
  let time = 0;
  const tick = (override = {}, state = {}) => {
    clock += 1000;
    return {
      simulator: 'msfs2024', connection: 'connected', flightId: 'active-ofp',
      live: { flightKey: 'MU123:1', events: {} },
      latest: sample(++time, {
        receivedAtMs: clock, latitude: 35, longitude: 139, totalMassKg: 75000, ...override,
      }),
      ...state,
    };
  };
  const tickFor = (seconds, override = {}, state = {}) => {
    for (let i = 0; i < seconds; i++) {
      cabin.update(tick(override, state));
      advance(0);
    }
  };
  return { cabin, makeCabin, tick, tickFor, plays, advance, getClock: () => clock };
}

test('AUTO needs a live EFB, active OFP and advancing valid cockpit samples in either connection order', async t => {
  const { cabin, tick, tickFor, plays, advance, getClock } = await autoFixture(t, 'china-eastern');
  assert.equal(cabin.state().auto, true);
  cabin.update(tick());
  cabin.update(tick()); // Bridge monitor only
  assert.deepEqual(plays, []);
  cabin.setEfbConnected(true);
  for (const [invalid, state] of [
    [{}, { flightId: null }], [{}, { recovery: {} }], [{}, { connection: 'connecting' }],
    [{}, { live: { flightKey: 'MU123:1', events: { in: {} } } }],
    [{ paused: true }], [{ replay: true }], [{ receivedAtMs: getClock() - 6000 }],
    [{ latitude: 0, longitude: 0 }], [{ longitude: 200 }], [{ totalMassKg: 0 }],
    [{ simTimeSec: NaN }], [{ groundSpeedMps: NaN }], [{ onGround: undefined }],
  ]) {
    cabin.update(tick());
    cabin.update(tick(invalid, state));
    assert.equal(cabin.state().flight, 'ready');
  }
  cabin.update(tick({ simTimeSec: 1 }));
  cabin.update(tick({ simTimeSec: 1 }));
  cabin.setEfbConnected(false);
  cabin.setEfbConnected(true);
  const fresh = tick();
  cabin.update(fresh);
  cabin.update(fresh);
  assert.deepEqual(plays, []);
  cabin.update(tick());
  assert.equal(cabin.state().pack, 'china-eastern', 'first available pack on a fresh install');
  assert.equal(cabin.state().flight, 'ready', 'must wait 15s before AUTO starts');
  assert.deepEqual(plays, []);
  tickFor(14);
  assert.equal(cabin.state().flight, 'ready', 'must not auto-start at 14s');
  assert.deepEqual(plays, []);
  advance(999);
  assert.equal(cabin.state().flight, 'ready', 'must not auto-start at 14.999s');
  assert.deepEqual(plays, []);
  advance(1);
  assert.equal(cabin.state().flight, 'started', 'auto-starts once at 15.000s');
  assert.deepEqual(plays, ['boarding_started']);
  await settle();
  cabin.command({ action: 'start' });
  cabin.setEfbConnected(false);
  cabin.update(tick({}, { connection: 'error', latest: null }));
  cabin.setEfbConnected(true);
  tickFor(16);
  assert.deepEqual(plays, ['boarding_started']);
  cabin.update(tick({}, { flightId: null, live: null }));
  cabin.update(tick({}, { flightId: null, live: null }));
  const newPlan = { flightId: 'next', live: { flightKey: 'MU456:2', events: {} } };
  cabin.update(tick({}, newPlan));
  cabin.update(tick({}, newPlan));
  assert.equal(cabin.state().flight, 'ready');
  tickFor(15, {}, newPlan);
  assert.deepEqual(plays, ['boarding_started', 'boarding_started']);
});

test('MAN and explicit pack selection survive new flights and restore, and manual start suppresses a second start', async t => {
  const { cabin, makeCabin, tick, plays } = await autoFixture(t);
  cabin.setEfbConnected(true);
  cabin.command({ action: 'auto', enabled: false });
  cabin.command({ action: 'pack', pack: 'ana-domestic' });
  cabin.update(tick());
  cabin.update(tick());
  const restored = makeCabin();
  restored.restore(cabin.serialize());
  restored.setEfbConnected(true);
  assert.equal(restored.state().auto, false);
  assert.equal(restored.state().pack, 'ana-domestic');
  restored.command({ action: 'pack', pack: 'jal-domestic' });
  const newPlan = { live: { flightKey: 'JL123:2', events: {} } };
  restored.update(tick({}, newPlan));
  restored.update(tick({}, newPlan));
  assert.equal(restored.state().flight, 'ready');
  assert.equal(restored.state().auto, false);
  restored.command({ action: 'start' });
  assert.deepEqual(plays, []);
  restored.command({ action: 'auto', enabled: true });
  await settle();
  restored.update(tick({}, newPlan));
  restored.update(tick({}, newPlan));
  restored.command({ action: 'stop' });
  restored.update(tick({}, newPlan));
  assert.equal(restored.state().auto, true);
  assert.deepEqual(plays, ['boarding_started']);
});

test('joining after pushback or in the air skips prior cues and does not reset AUTO on pack change', async t => {
  const { cabin, tick, tickFor, plays } = await autoFixture(t);
  cabin.setEfbConnected(true);
  const taxi = { live: { flightKey: 'JL123:2', events: { out: {} } } };
  cabin.update(tick({}, taxi));
  cabin.update(tick({}, taxi));
  assert.equal(cabin.state().flight, 'ready');
  tickFor(15, {}, taxi);
  assert.equal(cabin.state().flight, 'started');
  assert.deepEqual(plays, []);
  const cruise = { live: { flightKey: 'JL123:3', events: { out: {}, off: {} } } };
  const airborne = { onGround: false, aglM: 9000, elevationM: 9000 };
  cabin.update(tick(airborne, cruise));
  cabin.update(tick(airborne, cruise));
  tickFor(15, airborne, cruise);
  cabin.command({ action: 'pack', pack: 'ana-domestic' });
  cabin.command({ action: 'pack', pack: 'jal-domestic' });
  cabin.update(tick(airborne, cruise));
  assert.equal(cabin.state().auto, true);
  assert.deepEqual(plays, []);
  cabin.update(tick({ ...airborne, elevationM: 5000 }, cruise));
  assert.deepEqual(plays, ['arrival_30min']);
});

test('AUTO start 15s countdown cancels cleanly on flight change, manual mode, or manual playback during the delay', async t => {
  // 1. Switching to MAN during the 15s wait cancels the countdown.
  {
    const { cabin, tick, tickFor, plays } = await autoFixture(t);
    cabin.setEfbConnected(true);
    cabin.update(tick());
    cabin.update(tick());
    tickFor(10);
    assert.deepEqual(plays, []);
    cabin.command({ action: 'auto', enabled: false });
    tickFor(10);
    assert.equal(cabin.state().flight, 'ready');
    assert.deepEqual(plays, []);
  }
  // 2. Changing flights during the 15s wait drops the stale countdown; the new flight gets its own full 15s wait.
  {
    const { cabin, tick, tickFor, plays, advance } = await autoFixture(t);
    cabin.setEfbConnected(true);
    const flightA = { flightId: 'a', live: { flightKey: 'JL100:1', events: {} } };
    const flightB = { flightId: 'b', live: { flightKey: 'JL200:2', events: {} } };
    cabin.update(tick({}, flightA));
    cabin.update(tick({}, flightA));
    tickFor(10, {}, flightA);
    cabin.update(tick({}, flightB)); // Switches flight & resets stale countdown.
    cabin.update(tick({}, flightB)); // 2nd valid sample for flight B arms its fresh 15s countdown.
    tickFor(6, {}, flightB); // Past flight A's original 15s deadline — must not fire early.
    assert.equal(cabin.state().flight, 'ready');
    assert.deepEqual(plays, []);
    tickFor(8, {}, flightB); // 14s total on flight B — still waiting.
    assert.equal(cabin.state().flight, 'ready');
    assert.deepEqual(plays, []);
    advance(1000); // 15s total on flight B with fresh sample (< 5s old) -> starts once.
    assert.equal(cabin.state().flight, 'started');
    assert.deepEqual(plays, ['boarding_started']);
  }
  // 3. Starting manually with Start flight during the 15s delay starts immediately and never restarts at 15s or after EFB refresh.
  {
    const { cabin, tick, tickFor, plays } = await autoFixture(t);
    cabin.setEfbConnected(true);
    cabin.update(tick());
    cabin.update(tick());
    tickFor(5);
    cabin.command({ action: 'start' }); // Immediate, no 15s delay.
    assert.equal(cabin.state().flight, 'started');
    assert.deepEqual(plays, ['boarding_started']);
    await settle();
    tickFor(15);
    cabin.setEfbConnected(false);
    cabin.setEfbConnected(true);
    tickFor(16);
    assert.deepEqual(plays, ['boarding_started']);
  }
  // 4. Playing a manual announcement during the 15s delay suppresses a second AUTO start even after EFB refresh/reconnect.
  {
    const { cabin, tick, tickFor, plays } = await autoFixture(t);
    cabin.setEfbConnected(true);
    cabin.update(tick());
    cabin.update(tick());
    tickFor(4);
    cabin.command({ action: 'play', id: 'boarding_started' });
    assert.deepEqual(plays, ['boarding_started']);
    await settle();
    tickFor(15);
    cabin.setEfbConnected(false);
    cabin.update(tick({}, { connection: 'error', latest: null }));
    cabin.setEfbConnected(true);
    tickFor(17);
    assert.deepEqual(plays, ['boarding_started']);
  }
});

test('after OOOI IN, manual voice and music controls remain usable without restarting AUTO', async t => {
  const root = await mkdtemp(join(tmpdir(), 'aki-cabin-after-in-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [pack, files] of [
    ['china-eastern', ['music_yulanfu', 'music_arrival', 'landed', 'gate_arrival']],
    ['cathay-pacific', ['music_boarding_song_of_cathay', 'cabin_check', 'gate_arrival']],
  ]) {
    const audio = join(root, pack, 'audio');
    await mkdir(audio, { recursive: true });
    for (const id of files) await writeFile(join(audio, id + '.mp3'), '');
  }
  const plays = [];
  const pauseCalls = [];
  const makeCabin = () => new Cabin({
    root,
    random: () => 0,
    play: (file, signal, options) => new Promise(resolve => {
      const entry = { id: basename(file, '.mp3'), signal, resolve, duck: [] };
      options.setDuck?.(d => entry.duck.push(d));
      options.setPause?.(async paused => { pauseCalls.push(paused); });
      plays.push(entry);
      signal.addEventListener('abort', resolve, { once: true });
    }),
  });
  const now = Date.now();
  const snap = (sec, events, onGround = true, key = 'MU100:1', connected = true) => ({
    simulator: 'msfs2024',
    connection: connected ? 'connected' : 'idle',
    flightId: 'active-ofp',
    live: { flightKey: key, events },
    latest: connected ? sample(sec, { receivedAtMs: now + sec * 1000, onGround, groundSpeedMps: 0, engineN1: [0, 0] }) : null,
  });

  // Case 1: Started flight -> airborne -> ON -> IN stops auto arrival music, then manual music + voice (with pause/resume) + stop all work.
  const cabin = makeCabin();
  cabin.command({ action: 'pack', pack: 'china-eastern' });
  cabin.update(snap(0, {}, true));
  cabin.command({ action: 'start' });
  cabin.update(snap(10, { out: { unix: 10 }, off: { unix: 20 } }, false));
  await settle();
  const onEvents = { out: { unix: 10 }, off: { unix: 20 }, on: { unix: 30 } };
  cabin.update(snap(30, onEvents, true));
  // Record IN: flight becomes complete and auto arrival music stops.
  const inEvents = { ...onEvents, in: { unix: 40 } };
  cabin.update(snap(40, inEvents, true));
  assert.equal(cabin.state().flight, 'complete');
  assert.equal(cabin.state().music, null);
  assert.equal(cabin.state().musicReady, true);

  // Even after telemetry disconnects at the gate, manual music and voice controls stay usable.
  cabin.update(snap(41, inEvents, true, 'MU100:1', false));
  cabin.command({ action: 'music', enabled: true });
  assert.equal(cabin.state().music, 'arrival');
  const postInMusic = plays.at(-1);
  assert.equal(postInMusic.id, 'music_arrival');

  // Playing a manual voice announcement pauses exclusive arrival music and resumes it once finished.
  cabin.command({ action: 'play', id: 'gate_arrival' });
  await settle();
  assert.equal(pauseCalls.at(-1), true);
  const voice = plays.at(-1);
  assert.equal(voice.id, 'gate_arrival');
  voice.resolve();
  await settle();
  assert.equal(pauseCalls.at(-1), false);
  assert.equal(postInMusic.signal.aborted, false);

  // Stopping and restarting manual music works after IN.
  cabin.command({ action: 'music', enabled: false });
  assert.equal(postInMusic.signal.aborted, true);
  assert.equal(cabin.state().music, null);
  cabin.command({ action: 'music', enabled: true });
  assert.equal(cabin.state().music, 'arrival');
  cabin.command({ action: 'stop' });
  assert.equal(cabin.state().music, null);

  // Case 2: Boarding-only pack (Cathay Pacific) still allows manual music after IN, and IN never restarts AUTO.
  const cx = makeCabin();
  cx.command({ action: 'pack', pack: 'cathay-pacific' });
  cx.command({ action: 'auto', enabled: false });
  cx.setEfbConnected(true);
  // Pilot never clicked Start flight; IN is recorded directly.
  cx.update(snap(50, { in: { unix: 50 } }, true, 'CX100:2'));
  assert.equal(cx.state().flight, 'ready');
  assert.equal(cx.state().musicReady, true);
  assert.equal(cx.state().auto, false);
  cx.command({ action: 'music', enabled: true });
  assert.equal(cx.state().music, 'boarding');
  assert.equal(plays.at(-1).id, 'music_boarding_song_of_cathay');
  cx.command({ action: 'play', id: 'gate_arrival' });
  assert.equal(cx.state().current, 'gate_arrival');
  cx.command({ action: 'stop' });
  await settle();
  assert.equal(cx.state().current, null);
  assert.equal(cx.state().music, null);
  assert.equal(cx.state().auto, false, 'IN must not restart AUTO');
});

test('cabin rules wait for completed audio and use observed telemetry, once per flight',()=>{
  const rules=new CabinRules(cabinRules['jal-domestic']);
  const advance=(from,to,data)=>Array.from({length:to-from+1},(_,i)=>rules.update(sample(from+i,data))).flat();
  assert.deepEqual(rules.update(sample(0)),['boarding_started']);
  assert.deepEqual(advance(1,15),[]);
  rules.complete('boarding_started');
  assert.deepEqual(advance(16,134),[]);
  assert.deepEqual(advance(135,135),['cabin_check']);
  const moving = sample(136, { groundSpeedMps: ktToMps(2) });
  assert.deepEqual(rules.update(moving), []);
  assert.deepEqual(rules.update(moving, { out: true }), ['pushback_started']);
  rules.complete('pushback_started');
  assert.deepEqual(advance(137,140,{groundSpeedMps:ktToMps(2)}),[]);
  assert.deepEqual(advance(141,142,{groundSpeedMps:ktToMps(2)}),['safety_demo']);
});

test('all recorded pre-takeoff cues use the first ground landing-light transition after OUT', () => {
  const expected = {
    'jal-domestic': 'takeoff_announce',
    'jal-domestic-haneda-departure': 'takeoff_announce',
    'jal-international': 'pre_takeoff',
    'ana-domestic': 'takeoff_announce',
    'ana-international': 'pre_takeoff',
    'cathay-pacific': 'pre_takeoff',
    'cathay-pacific-regional': 'pre_takeoff',
    'lufthansa': 'takeoff_announce',
    'finnair': 'pre_takeoff',
    'aeroflot': 'pre_takeoff',
    'china-eastern-classic': 'pre_takeoff',
    'china-southern': 'pre_takeoff',
  };
  for (const [pack, preset] of Object.entries(cabinRules)) {
    const [cue] = preset.find(([id]) => id === 'takeoff_announce' || id === 'pre_takeoff') ?? [];
    assert.equal(cue, expected[pack], pack);
    if (!cue) continue;
    const rules = new CabinRules(preset);
    rules.complete('safety_demo');
    const fires = (t, landingLightsOn, out = true) => rules.update(sample(t, { landingLightsOn }), { out }).includes(cue);
    assert.equal(fires(0, false, false), false, pack);
    assert.equal(fires(1, true, false), false, pack);
    assert.equal(fires(2, true), false, pack);
    assert.equal(fires(3, undefined), false, pack);
    assert.equal(fires(4, true), false, pack);
    assert.equal(fires(5, false), false, pack);
    assert.equal(fires(6, true), true, pack);
    assert.equal(fires(7, false), false, pack);
    assert.equal(fires(8, true), false, pack);
  }
});

test('the pre-takeoff cue remembers the light transition while safety plays and expires at liftoff', () => {
  const cases = [
    { safetyEnds: 8, played: true, airborneAt: 15, expected: [9] },
    { safetyEnds: 8, played: true, airborneAt: 9, expected: [] },
    { safetyEnds: 8, played: false, airborneAt: 15, expected: [] },
  ];
  for (const { safetyEnds, played, airborneAt, expected } of cases) {
    const rules = new CabinRules(cabinRules['jal-domestic-haneda-departure']);
    assert.deepEqual(rules.update(sample(0)), ['cabin_check']);
    const takeoff = [];
    for (let t = 1; t <= 18; t++) {
      const cues = rules.update(sample(t, {
        onGround: t < airborneAt, landingLightsOn: t === 7 || t === airborneAt + 1,
      }), { out: true });
      if (t === 1) {
        assert.deepEqual(cues, ['pushback_started']);
        rules.complete('pushback_started');
      }
      if (t === 6) assert.deepEqual(cues, ['safety_demo']);
      if (t === safetyEnds) rules.complete('safety_demo', { played });
      if (cues.includes('takeoff_announce')) takeoff.push(t);
    }
    assert.deepEqual(takeoff, expected, `Safety ended at ${safetyEnds} (played: ${played}), liftoff at ${airborneAt}`);
  }
});

test('liftoff expires only automatic pre-takeoff audio waiting in the PA queue', async t => {
  const root = await mkdtemp(join(tmpdir(), 'aki-cabin-takeoff-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pack = 'ana-international';
  const audio = join(root, pack, 'audio');
  await mkdir(audio, { recursive: true });
  for (const id of ['safety_demo', 'taxi_hold', 'pre_takeoff']) await writeFile(join(audio, id + '.mp3'), '');
  const played = [];
  let endHold;
  const cabin = new Cabin({ root, play(file) {
    const id = basename(file, '.mp3');
    played.push(id);
    return id === 'taxi_hold' ? new Promise(resolve => { endHold = resolve; }) : Promise.resolve();
  } });
  const clock = Date.now();
  const out = { source: 'manual' };
  const update = (t, landingLightsOn, onGround = true) => cabin.update({
    simulator: 'msfs2024', connection: 'connected', live: { flightKey: 'flight-1', events: t ? { out } : {} },
    latest: sample(t, { receivedAtMs: clock + t * 1000, landingLightsOn, onGround }),
  });
  cabin.command({ action: 'pack', pack });
  update(0, false);
  cabin.command({ action: 'start' });
  cabin.command({ action: 'auto', enabled: true });
  cabin.command({ action: 'play', id: 'safety_demo' });
  await settle();
  cabin.command({ action: 'play', id: 'taxi_hold' });
  update(1, false);
  update(2, true);
  assert.deepEqual(cabin.state().queued, ['pre_takeoff']);
  update(3, true, false);
  endHold();
  await settle();
  assert.deepEqual(played, ['safety_demo', 'taxi_hold']);
  assert.deepEqual(cabin.state().queued, []);
  cabin.command({ action: 'play', id: 'pre_takeoff' });
  await settle();
  assert.equal(played.at(-1), 'pre_takeoff');
});

test('the Haneda descent announcement uses 20,000 ft above sea level', () => {
  const rules = new CabinRules(cabinRules['jal-domestic-haneda-departure']);
  const atAltitude = (t, feet) => sample(t, { onGround: false, elevationM: feet * .3048, aglM: 16000 * .3048 });
  assert.deepEqual(rules.update(atAltitude(0, 19999)), []);
  assert.deepEqual(rules.update(atAltitude(1, 20100)), []);
  assert.deepEqual(rules.update(atAltitude(2, 19999)), ['arrival_30min']);
  assert.deepEqual(rules.update(atAltitude(3, 20100)), []);
  assert.deepEqual(rules.update(atAltitude(4, 19999)), []);
});

test('OOOI OUT interrupts boarding and runs the departure sequence for every pack', async t => {
  const root = await mkdtemp(join(tmpdir(), 'aki-cabin-out-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sequences = {
    'jal-domestic': ['pushback_started', 'safety_demo'],
    'jal-domestic-haneda-departure': ['pushback_started', 'safety_demo'],
    'jal-international': ['pushback_started', 'safety_demo'],
    'ana-domestic': ['departure_welcome', 'safety_demo'],
    'ana-international': ['departure_welcome', 'safety_demo', 'turbulence_safety', 'business_class_reminder'],
    'hk-express': ['departure_welcome', 'safety_demo'],
    'china-eastern': ['departure_welcome', 'safety_demo'],
    'china-eastern-international': ['departure_welcome', 'safety_demo'],
    'china-eastern-classic': ['departure_welcome', 'safety_demo'],
    'aeroflot': ['departure_welcome', 'safety_demo'],
    'air-china': ['departure_welcome', 'safety_demo'],
    'china-southern': ['departure_welcome', 'safety_demo'],
    'cathay-pacific': ['departure_welcome', 'safety_demo'],
    'cathay-pacific-regional': ['departure_welcome', 'safety_demo'],
    'finnair': ['safety_demo'],
  };
  for (const [pack, departure] of Object.entries(sequences)) {
    const startsWithCabinCheck = pack === 'cathay-pacific' || pack === 'jal-domestic-haneda-departure';
    const boarding = startsWithCabinCheck ? 'cabin_check' : 'boarding_started';
    const audio = join(root, pack, 'audio');
    await mkdir(audio, { recursive: true });
    for (const [id] of cabinRules[pack]) await writeFile(join(audio, id + '.mp3'), '');
    const played = [];
    let boardingSignal;
    const cabin = new Cabin({ root, play(file, signal) {
      const id = basename(file, '.mp3');
      played.push(id);
      if (id !== boarding) return Promise.resolve();
      boardingSignal = signal;
      return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    } });
    const clock = Date.now();
    const state = (seconds, knots, events = {}) => ({
      simulator: 'xplane', connection: 'connected', live: { flightKey: 'flight-1', events },
      latest: sample(seconds, { receivedAtMs: clock + seconds * 1000, groundSpeedMps: ktToMps(knots), engineN1: [22, 22] }),
    });
    cabin.command({ action: 'pack', pack });
    cabin.update(state(0, 0));
    cabin.command({ action: 'auto', enabled: false });
    cabin.command({ action: 'start' });
    assert.deepEqual(played, [], pack);
    cabin.command({ action: 'auto', enabled: true });
    assert.deepEqual(played, [boarding], pack);
    cabin.command({ action: 'play', id: 'doors_closed' });
    cabin.update(state(1, 4));
    assert.equal(boardingSignal.aborted, false, pack);
    assert.deepEqual(cabin.state().queued, ['doors_closed'], pack);

    // The OOOI update can have the same telemetry sample as the previous snapshot.
    const events = { out: { source: 'manual' } };
    cabin.update(state(1, 4, events));
    assert.equal(boardingSignal.aborted, true, pack);
    assert.deepEqual(cabin.state().queued, [departure[0]], pack);
    await settle();
    for (let seconds = 2; seconds <= 90; seconds++) {
      cabin.update(state(seconds, 4, events));
      await settle();
    }
    assert.deepEqual(played, [boarding, ...departure], pack);
  }
});

test('landing after a telemetry gap and gate arrival at confirmed shutdown',()=>{
  const rules=new CabinRules(cabinRules['jal-domestic']);
  assert.deepEqual(rules.update(sample(0,{onGround:false,aglM:1200})),[]);
  rules.gap();
  assert.deepEqual(rules.update(sample(30,{onGround:false,aglM:1800})),[]);
  assert.deepEqual(rules.update(sample(31,{groundSpeedMps:45})),[]);
  const taxi={groundSpeedMps:12,engineN1:[25,25]};
  for(let t=32;t<42;t++)assert.deepEqual(rules.update(sample(t,taxi)),[]);
  assert.deepEqual(rules.update(sample(42,taxi)),['landed']);
  assert.deepEqual(rules.update(sample(43, { engineRunning: [0, 1] })), []);
  assert.deepEqual(rules.update(sample(44, { engineRunning: [0, 0], groundSpeedMps: ktToMps(2) })), []);
  assert.deepEqual(rules.update(sample(45, { engineRunning: [0, false], engineN1: [12, 12] })), ['gate_arrival']);
  assert.deepEqual(rules.update(sample(46, { engineRunning: [0, 0] })), []);
});

test('JAL International deboarding uses N1 when engine-running flags are unavailable', () => {
  const rules = new CabinRules(cabinRules['jal-international']);
  rules.update(sample(0, { onGround: false }));
  const running = { engineN1: [2, 3] };
  for (let t = 1; t < 11; t++) assert.deepEqual(rules.update(sample(t, running)), []);
  assert.deepEqual(rules.update(sample(11, running)), ['landed']);
  assert.deepEqual(rules.update(sample(12, { engineN1: [] })), []);
  assert.deepEqual(rules.update(sample(13, { engineN1: [0, 2.9] })), ['deboarding']);
});

test('seat-belt release uses one randomly selected climb altitude per flight', () => {
  const atAltitude = (t, feet) => sample(t, { onGround: false, elevationM: feet * .3048, verticalSpeedFpm: 1500 });
  for (const pack of ['ana-domestic', 'ana-international', 'hk-express']) {
    const choices = [0.6, 0.2];
    const random = () => choices.shift();
    const first = new CabinRules(cabinRules[pack], random);
    assert.deepEqual(first.update(atAltitude(0, 14999)), []);
    assert.deepEqual(first.update(atAltitude(1, 17999)), []);
    assert.deepEqual(first.update(atAltitude(2, 18000)), ['seatbelt_off']);
    assert.deepEqual(first.update(atAltitude(3, 16000)), []);
    assert.deepEqual(first.update(atAltitude(4, 19000)), []);

    const next = new CabinRules(cabinRules[pack], random);
    assert.deepEqual(next.update(atAltitude(0, 15999)), []);
    assert.deepEqual(next.update(atAltitude(1, 16000)), ['seatbelt_off']);
    assert.deepEqual(choices, []);
  }
});

test('descent cues cross 10,000 and 8,000 ft AGL on packs with those recordings', () => {
  const descending = (t, feet) => sample(t, { onGround: false, aglM: feet * .3048, elevationM: 3700 });
  for (const pack of ['jal-international', 'ana-international', 'cathay-pacific', 'cathay-pacific-regional']) {
    const rules = new CabinRules(cabinRules[pack]);
    assert.deepEqual(rules.update(descending(0, 11000)), []);
    assert.deepEqual(rules.update(descending(1, 10000)), []);
    assert.deepEqual(rules.update(descending(2, 9999)), pack === 'ana-international' ? ['landing_seatbelt'] : []);
    assert.deepEqual(rules.update(descending(3, 8000)), []);
    assert.deepEqual(rules.update(descending(4, 7999)), ['cabin_prepare_landing']);
  }
  const ana = new CabinRules(cabinRules['ana-international']);
  ana.update(descending(0, 11000));
  assert.deepEqual(ana.update(descending(1, 7500)), ['landing_seatbelt', 'cabin_prepare_landing']);
});

test('PC controller serializes manual announcements and can stop playback without XP',async t=>{
  const root=await mkdtemp(join(tmpdir(),'aki-cabin-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const audio=join(root,'jal-domestic','audio');
  await mkdir(audio,{recursive:true});
  for(const id of ['boarding_started','cabin_check'])await writeFile(join(audio,id+'.mp3'),'');
  const playbacks=[];
  const cabin=new Cabin({root,play:(file,signal)=>new Promise(resolve=>{
    playbacks.push({file,signal,resolve});
    signal.addEventListener('abort',resolve,{once:true});
  })});
  assert.deepEqual(cabin.state().events,['boarding_started','cabin_check']);
  assert.throws(()=>cabin.command({action:'play',id:'../elsewhere'}),/unavailable/);
  cabin.command({action:'play',id:'boarding_started'});
  cabin.command({action:'play',id:'cabin_check'});
  assert.equal(playbacks.length,1);
  assert.deepEqual(cabin.state().queued,['cabin_check']);
  playbacks[0].resolve();
  await Promise.resolve();
  assert.equal(cabin.state().current,'cabin_check');
  cabin.command({action:'stop'});
  assert.equal(playbacks[1].signal.aborted,true);
  await Promise.resolve();
  assert.equal(cabin.state().current,null);
  assert.equal(cabin.rules.completed.has('cabin_check'),false);
});

test('one background track loops per flight phase and gives announcements priority', async t => {
  const root = await mkdtemp(join(tmpdir(), 'aki-cabin-music-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const audio = join(root, 'jal-domestic', 'audio');
  await mkdir(audio, { recursive: true });
  for (const id of [...cabinMusic, 'boarding_started', 'doors_closed', 'landed', 'pushback_started']) {
    await writeFile(join(audio, id + '.mp3'), '');
  }
  const plays = [];
  let selections = 0;
  const cabin = new Cabin({ root, random: () => { selections++; return 0.5; }, play: (file, signal, options) =>
    new Promise(resolve => {
      const duck = [];
      const volumes = [];
      options.setDuck?.(value => duck.push(value));
      options.setVolume(value => volumes.push(value));
      plays.push({ name: basename(file, '.mp3'), signal, options, duck, volumes, resolve });
      signal.addEventListener('abort', resolve, { once: true });
    }),
  });
  const state = (events = {}, sampleOverride = {}) => ({
    simulator: 'xplane', connection: 'connected',
    live: { flightKey: 'flight-1', events },
    latest: sample(0, { receivedAtMs: Date.now(), ...sampleOverride }),
  });

  cabin.command({ action: 'auto', enabled: true });
  cabin.update(state({ out: {} }, { groundSpeedMps: 2 * 1852 / 3600 }));
  assert.equal(cabin.state().flight, 'ready');
  assert.equal(plays.length, 0);
  cabin.update(state({ out: {} }));
  cabin.command({ action: 'start' });
  const boarding = plays[0];
  assert.equal(boarding.name, 'music_boarding_iwill');
  assert.equal(boarding.options.loop, true);
  assert.equal(cabin.state().music, 'boarding');
  cabin.command({ action: 'start' });
  assert.equal(plays.length, 2);
  cabin.command({ action: 'play', id: 'boarding_started' });
  assert.equal(plays.length, 2);
  assert.deepEqual(boarding.duck, [true]);
  assert.equal(plays[1].name, 'boarding_started');
  assert.equal(boarding.options.masterVolume, 40);
  assert.equal(plays[1].options.masterVolume, 40);
  assert.equal(cabin.command({ action: 'volume', volume: 28 }).volume, 28);
  assert.deepEqual(boarding.volumes, [28]);
  assert.deepEqual(plays[1].volumes, [28]);
  assert.throws(() => cabin.command({ action: 'volume', volume: 101 }), /0 to 100/);
  plays[1].resolve();
  await settle();
  assert.deepEqual(boarding.duck, [true, false]);

  // The boarding music survives the doors-closed announcement: a real cabin fades it out
  // when the aircraft moves, not while the doors close.
  cabin.command({ action: 'play', id: 'doors_closed' });
  assert.equal(boarding.signal.aborted, false);
  assert.equal(cabin.isPlayingPack('jal-domestic'), true);
  assert.equal(plays[2].name, 'doors_closed');
  assert.equal(plays[2].options.masterVolume, 28);
  plays[2].resolve();
  await settle();
  cabin.update(state());
  assert.equal(plays.length, 3);
  assert.equal(cabin.state().music, 'boarding');

  // Music keeps a level of its own inside the master setting.
  assert.equal(cabin.command({ action: 'musicVolume', volume: 60 }).musicVolume, 60);
  assert.deepEqual(boarding.volumes, [28, 17]);
  assert.throws(() => cabin.command({ action: 'musicVolume', volume: 101 }), /0 to 100/);
  assert.equal(cabin.command({ action: 'musicVolume', volume: 100 }).musicVolume, 100);

  // The manual key stops and restarts the track the phase would have chosen.
  cabin.command({ action: 'music', enabled: false });
  assert.equal(boarding.signal.aborted, true);
  assert.equal(cabin.state().music, null);
  cabin.command({ action: 'music', enabled: true });
  assert.equal(plays.length, 4);
  assert.equal(plays[3].name, 'music_boarding_iwill');
  assert.equal(plays[3].options.loop, true);
  assert.equal(plays[3].options.masterVolume, 28);

  // Pushback ends the boarding phase, and with it the boarding music.
  cabin.command({ action: 'auto', enabled: false });
  cabin.update(state({ out: { at: 1 } }, { groundSpeedMps: 2 * 1852 / 3600 }));
  assert.equal(plays[3].signal.aborted, true);
  assert.equal(cabin.state().music, null);
  assert.equal(cabin.state().flight, 'started');
  // The fade of the track that just stopped has to finish before the next phase starts.
  await settle();

  const enroute = { out: { at: 1 }, off: { at: 2 } };
  cabin.update(state(enroute, { onGround: false }));
  const landed = { ...enroute, on: { at: 3 } };
  cabin.update(state(landed));
  const arrival = plays[4];
  assert.equal(arrival.name, 'music_deboarding_orchestral');
  assert.equal(arrival.options.loop, true);
  cabin.update(state(landed));
  assert.equal(plays.length, 5);
  cabin.command({ action: 'play', id: 'landed' });
  assert.deepEqual(arrival.duck, [true]);
  cabin.update(state({ ...landed, in: { at: 4 } }));
  assert.equal(cabin.state().flight, 'complete');
  assert.equal(arrival.signal.aborted, true);
  assert.equal(plays[5].signal.aborted, false);
  assert.equal(cabin.command({ action: 'volume', volume: 0 }).volume, 0);
  assert.deepEqual(arrival.volumes, [0]);
  assert.deepEqual(plays[5].volumes, [0]);
  plays[5].resolve();
  await settle();
  assert.equal(cabin.isPlayingPack('jal-domestic'), false);
  assert.equal(selections, 1);
});

test('Cathay boarding music loops before departure and leaves arrival quiet', async t => {
  const root = await mkdtemp(join(tmpdir(), 'aki-cabin-cathay-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const audio = join(root, 'cathay-pacific', 'audio');
  await mkdir(audio, { recursive: true });
  const track = 'music_boarding_song_of_cathay';
  await Promise.all([track, 'refuelling', 'cabin_check', 'doors_closed'].map(id => writeFile(join(audio, id + '.mp3'), '')));
  const played = [];
  const cabin = new Cabin({ root, play: (file, signal, { loop } = {}) => {
    played.push({ name: basename(file, '.mp3'), signal, loop });
    return loop ? new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })) : Promise.resolve();
  } });
  const state = (time, onGround, events = {}, speed = 0, extra = {}) => ({
    simulator: 'xplane', connection: 'connected', live: { flightKey: 'flight-1', events },
    latest: sample(time, { receivedAtMs: Date.now(), onGround, groundSpeedMps: speed, ...extra }),
  });

  cabin.command({ action: 'pack', pack: 'cathay-pacific' });
  cabin.command({ action: 'auto', enabled: false });
  cabin.update(state(0, true, {}, 0, { parkingBrake: 1, beaconLightsOn: false }));
  cabin.command({ action: 'start' });
  assert.equal(cabin.state().music, 'boarding');
  assert.equal(played[0].name, track);
  assert.equal(played[0].loop, true);
  // Doors closed leaves the music running; tug movement with beacon OFF does not stop it,
  // while Beacon ON + dynamic brake 1 -> 0 + 2-frame roll gate does.
  cabin.command({ action: 'play', id: 'doors_closed' });
  assert.equal(played[0].signal.aborted, false);
  await settle();
  cabin.command({ action: 'auto', enabled: true });
  cabin.update(state(7, true, {}, 0, { parkingBrake: 1, beaconLightsOn: false }));
  cabin.update(state(8, true, {}, 2 * 1852 / 3600, { parkingBrake: 0, beaconLightsOn: false }));
  assert.equal(played[0].signal.aborted, false);
  cabin.update(state(9, true, {}, 1 * 1852 / 3600, { parkingBrake: 0, beaconLightsOn: true }));
  assert.equal(played[0].signal.aborted, false);
  cabin.update(state(10, true, {}, 1.2 * 1852 / 3600, { parkingBrake: 0, beaconLightsOn: true }));
  assert.equal(played[0].signal.aborted, true);
  cabin.command({ action: 'auto', enabled: false });
  assert.deepEqual(played.map(play => play.name), [track, 'doors_closed']);
  cabin.update(state(20, false, { off: {} }));
  cabin.update(state(100, true, { on: {} }));
  assert.equal(cabin.state().music, null);
  assert.equal(cabin.state().musicError, null);
  assert.deepEqual(played.map(play => play.name), [track, 'doors_closed']);
});

test('a music track that stops on its own is restarted, then reported once the retries run out', async t => {
  const root = await mkdtemp(join(tmpdir(), 'aki-cabin-music-retry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const audio = join(root, 'ana-domestic', 'audio');
  await mkdir(audio, { recursive: true });
  for (const id of ['music_boarding_another_sky', 'music_deboarding_pokemon']) {
    await writeFile(join(audio, id + '.mp3'), '');
  }
  const plays = [];
  const cabin = new Cabin({ root, play: (file, signal) => new Promise(resolve => {
    const entry = { name: basename(file, '.mp3'), signal, resolve };
    plays.push(entry);
    signal.addEventListener('abort', resolve, { once: true });
  }) });
  const state = () => ({
    simulator: 'xplane', connection: 'connected', live: { flightKey: 'flight-1', events: {} },
    latest: sample(0, { receivedAtMs: Date.now() }),
  });

  cabin.command({ action: 'pack', pack: 'ana-domestic' });
  cabin.update(state());
  assert.throws(() => cabin.command({ action: 'music', enabled: true }), /Start the flight first/);
  cabin.command({ action: 'start' });
  assert.equal(plays.length, 1);
  assert.equal(plays[0].name, 'music_boarding_another_sky');

  // The player ended the file by itself: no stop was requested, so the cabin restarts it.
  plays[0].resolve();
  await settle();
  assert.equal(plays.length, 2);
  assert.equal(plays[1].name, 'music_boarding_another_sky');
  assert.equal(cabin.state().musicError, null);

  // Two more restarts are allowed; the fourth end is reported instead of looping forever.
  plays.at(-1).resolve();
  await settle();
  assert.equal(plays.length, 3);
  plays.at(-1).resolve();
  await settle();
  assert.equal(plays.length, 4);
  assert.equal(cabin.state().musicError, null);
  plays.at(-1).resolve();
  await settle();
  assert.equal(plays.length, 4);
  assert.match(cabin.state().musicError, /background music/);
});

test('a loaded flight keeps its music phase through telemetry loss and can finish without an IN event', async t => {
  const root = await mkdtemp(join(tmpdir(), 'aki-cabin-reconnect-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const audio = join(root, 'jal-domestic', 'audio');
  await mkdir(audio, { recursive: true });
  for (const id of cabinMusic) await writeFile(join(audio, id + '.mp3'), '');
  const plays = [];
  const cabin = new Cabin({ root, random: () => 0, play: (file, signal) => new Promise(resolve => {
    plays.push({ name: basename(file, '.mp3'), signal });
    signal.addEventListener('abort', resolve, { once: true });
  }) });
  const state = (t, sampleOverride = {}, override = {}) => ({
    simulator: 'msfs2024', connection: 'connected',
    live: { flightKey: 'flight-1', warning: 'Events during the connection gap cannot be recovered', events: {} },
    latest: sample(t, { receivedAtMs: Date.now(), engineN1: [26, 26], ...sampleOverride }),
    ...override,
  });

  cabin.update(state(0, {}, { connection: 'connecting', latest: null }));
  cabin.command({ action: 'start' });
  assert.equal(plays.length, 0);
  cabin.update(state(1));
  assert.equal(plays[0].name, 'music_boarding_iwill');
  cabin.update(state(2, { onGround: false }));
  assert.equal(plays[0].signal.aborted, true);
  await settle();
  cabin.update(state(3, {}, { connection: 'error', latest: null }));
  cabin.update(state(12, { groundSpeedMps: 22 }));
  assert.equal(plays.length, 1);
  cabin.update(state(15, { groundSpeedMps: 19 }));
  assert.equal(plays[1].name, 'music_soaring');
  cabin.update(state(75, { groundSpeedMps: 0, engineN1: [0, 0] }));
  cabin.update(state(134, { groundSpeedMps: 0, engineN1: [0, 0] }));
  assert.equal(plays[1].signal.aborted, false);
  cabin.update(state(135, { groundSpeedMps: 0, engineN1: [0, 0] }));
  assert.equal(plays[1].signal.aborted, true);
  await settle();
  cabin.update(state(136, { groundSpeedMps: 0, engineN1: [0, 0] }));
  assert.equal(plays.length, 2);
});

test('a missing safety demonstration still allows the next departure announcement', async t => {
  const root = await mkdtemp(join(tmpdir(), 'aki-cabin-gap-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const audio = join(root, 'ana-international', 'audio');
  await mkdir(audio, { recursive: true });
  const ids = ['boarding_started', 'departure_welcome', 'turbulence_safety'];
  for (const id of ids) await writeFile(join(audio, id + '.mp3'), '');
  const played = [];
  const clock = Date.now();
  const cabin = new Cabin({ root, play: file => { played.push(basename(file, '.mp3')); return Promise.resolve(); } });
  cabin.command({ action: 'pack', pack: 'ana-international' });
  assert.deepEqual(cabin.state().events, ids);
  const events = {};
  const state = now => ({
    simulator: 'xplane', connection: 'connected', live: { flightKey: 'flight-1', events },
    latest: sample(now, { receivedAtMs: clock + now * 1000, engineN1: [22, 22] }),
  });
  cabin.update(state(0));
  cabin.command({ action: 'auto', enabled: true });
  cabin.command({ action: 'start' });
  for (let now = 1; now <= 89; now += 1) { cabin.update(state(now)); await settle(); }
  assert.deepEqual(played, ['boarding_started']);
  events.out = {};
  for (let now = 90; now <= 100; now += 1) { cabin.update(state(now)); await settle(); }
  assert.deepEqual(played, ids);
});

test('a playback failure does not wedge the announcements chained behind it', async t => {
  const root = await mkdtemp(join(tmpdir(), 'aki-cabin-fail-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const audio = join(root, 'ana-international', 'audio');
  await mkdir(audio, { recursive: true });
  const ids = ['boarding_started', 'cabin_conduct', 'cabin_check', 'doors_closed', 'departure_welcome'];
  for (const id of ids) await writeFile(join(audio, id + '.mp3'), '');
  const played = [];
  const clock = Date.now();
  const cabin = new Cabin({ root, play: file => {
    const name = basename(file, '.mp3');
    played.push(name);
    return name === 'cabin_conduct' ? Promise.reject(new Error('Windows could not play this announcement')) : Promise.resolve();
  } });
  cabin.command({ action: 'pack', pack: 'ana-international' });
  const state = (now, events = {}) => ({
    simulator: 'xplane', connection: 'connected', live: { flightKey: 'flight-1', events },
    latest: sample(now, { receivedAtMs: clock + now * 1000, engineN1: [22, 22] }),
  });
  cabin.update(state(0));
  cabin.command({ action: 'auto', enabled: true });
  cabin.command({ action: 'start' });
  for (let now = 1; now <= 95; now += 1) { cabin.update(state(now)); await settle(); }
  assert.deepEqual(played, ['boarding_started', 'cabin_conduct', 'cabin_check']);
  cabin.update(state(95, { out: {} }));
  await settle();
  assert.deepEqual(played, ['boarding_started', 'cabin_conduct', 'cabin_check', 'departure_welcome']);
});

test('doors_closed is manual across all cabin packs and still plays on manual trigger', async t => {
  const packs = Object.keys(cabinRules);
  assert.equal(packs.length, 16);
  for (const pack of packs) {
    const entry = cabinRules[pack].find(([id]) => id === 'doors_closed');
    assert.ok(entry, `${pack} must define doors_closed`);
    const [, rule] = entry;
    assert.equal(rule.after, undefined, `${pack} doors_closed must not auto-chain`);

    const rules = new CabinRules(cabinRules[pack]);
    const autoTriggered = [];
    for (let sec = 0; sec <= 400; sec += 1) {
      const fired = rules.update(sample(sec), { out: false });
      for (const id of fired) {
        autoTriggered.push(id);
        rules.complete(id);
      }
    }
    const afterOut = rules.update(sample(401), { out: true });
    autoTriggered.push(...afterOut);
    assert.equal(autoTriggered.includes('doors_closed'), false, `${pack} must never auto-trigger doors_closed`);
  }

  // Verify manual playback still works cleanly and marks boarding closed without aborting boarding music.
  const root = await mkdtemp(join(tmpdir(), 'aki-cabin-doors-manual-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const audio = join(root, 'cathay-pacific', 'audio');
  await mkdir(audio, { recursive: true });
  for (const id of ['cabin_check', 'captain_welcome', 'doors_closed']) await writeFile(join(audio, id + '.mp3'), '');
  const played = [];
  const clock = Date.now();
  const cabin = new Cabin({ root, play: file => { played.push(basename(file, '.mp3')); return Promise.resolve(); } });
  cabin.command({ action: 'pack', pack: 'cathay-pacific' });
  const state = now => ({
    simulator: 'xplane', connection: 'connected', live: { flightKey: 'flight-1', events: {} },
    latest: sample(now, { receivedAtMs: clock + now * 1000 }),
  });
  cabin.update(state(0));
  cabin.command({ action: 'auto', enabled: true });
  cabin.command({ action: 'start' });
  for (let now = 1; now <= 120; now += 1) { cabin.update(state(now)); await settle(); }
  assert.deepEqual(played, ['cabin_check', 'captain_welcome']);
  cabin.command({ action: 'play', id: 'doors_closed' });
  await settle();
  assert.deepEqual(played, ['cabin_check', 'captain_welcome', 'doors_closed']);
});

test('Cabin state tracks previous announcement and previews up-next cue with trigger condition', async t => {
  const root = await mkdtemp(join(tmpdir(), 'aki-cabin-preview-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const audio = join(root, 'jal-domestic', 'audio');
  await mkdir(audio, { recursive: true });
  for (const id of ['boarding_started', 'cabin_check', 'pushback_started', 'safety_demo', 'after_takeoff']) {
    await writeFile(join(audio, id + '.mp3'), '');
  }
  const pending = [];
  const cabin = new Cabin({
    root,
    play: file => new Promise(resolve => { pending.push({ name: basename(file, '.mp3'), resolve }); }),
  });
  const now = Date.now();
  const snap = (sec, events = {}) => ({
    simulator: 'xplane', connection: 'connected', live: { flightKey: 'jal-prev-next', events },
    latest: sample(sec, { receivedAtMs: now + sec * 1000 }),
  });

  cabin.update(snap(0));
  assert.equal(cabin.state().previous, null);
  assert.equal(cabin.state().next.id, 'boarding_started');
  assert.match(cabin.state().next.trigger, /gate/i);

  // Manual queue overrides up-next preview while another announcement is on air.
  cabin.command({ action: 'play', id: 'boarding_started' });
  cabin.command({ action: 'play', id: 'cabin_check' });
  assert.equal(cabin.state().current, 'boarding_started');
  assert.deepEqual(cabin.state().next, { id: 'cabin_check', trigger: 'Queued · plays next', queued: true });

  pending.shift().resolve();
  await settle();
  assert.equal(cabin.state().previous, 'boarding_started');
  assert.equal(cabin.state().current, 'cabin_check');

  pending.shift().resolve();
  await settle();
  assert.equal(cabin.state().previous, 'cabin_check');
  assert.equal(cabin.state().current, null);
  assert.equal(cabin.state().next.id, 'pushback_started');
  assert.match(cabin.state().next.trigger, /pushback|OUT/i);
});

test('Finnair randomly selects two distinct tracks from its 4-track music pool for boarding and deplaning', async t => {
  const root = await mkdtemp(join(tmpdir(), 'aki-cabin-finnair-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const audio = join(root, 'finnair', 'audio');
  await mkdir(audio, { recursive: true });
  for (const id of [...cabinRules.finnair.map(([cue]) => cue), ...finnairMusic]) {
    await writeFile(join(audio, id + '.mp3'), '');
  }

  // Deterministic RNG picks index 1 for boarding ("little_traveller") and index 2 of remaining 3 for deplaning ("saunaan").
  const picks = [0.3, 0.7, 0.8, 0.05];
  let idx = 0;
  const plays = [];
  const cabin = new Cabin({
    root,
    random: () => picks[idx++] ?? 0,
    play: (file, signal, { loop } = {}) => {
      plays.push({ name: basename(file, '.mp3'), signal, loop });
      return loop ? new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })) : Promise.resolve();
    },
  });
  const now = Date.now();
  const state = (sec, onGround, events = {}, extra = {}) => ({
    simulator: 'xplane', connection: 'connected', live: { flightKey: extra.flightKey ?? 'fin-1', events },
    latest: sample(sec, { receivedAtMs: now + sec * 1000, onGround, ...extra }),
  });

  cabin.command({ action: 'pack', pack: 'finnair' });
  cabin.command({ action: 'auto', enabled: false });
  cabin.update(state(0, true));
  cabin.command({ action: 'start' });
  assert.equal(cabin.state().music, 'boarding');
  const boarding1 = plays[0].name;
  assert.ok(finnairMusic.includes(boarding1));
  assert.equal(boarding1, finnairMusic[1]);

  // Move through pushback -> airborne -> landed to trigger deplaning music.
  cabin.update(state(10, true, { out: { at: 10 } }));
  await settle();
  cabin.update(state(20, false, { out: { at: 10 }, off: { at: 20 } }));
  cabin.update(state(100, true, { out: { at: 10 }, off: { at: 20 }, on: { at: 100 } }));
  assert.equal(cabin.state().music, 'arrival');
  const arrival1 = plays[1].name;
  assert.ok(finnairMusic.includes(arrival1));
  assert.notEqual(arrival1, boarding1, 'deplaning music must be distinct from boarding music');
  assert.equal(arrival1, finnairMusic[3]);

  // Serialize / restore preserves both selected tracks for the current flight.
  const serialized = cabin.serialize();
  assert.equal(serialized.flight.boardingTrack, boarding1);
  assert.equal(serialized.flight.arrivalTrack, arrival1);

  // Starting a fresh flight picks a new distinct random pair from the 4-track pool.
  cabin.update(state(200, true, {}, { flightKey: 'fin-2' }));
  await settle();
  cabin.command({ action: 'start' });
  const boarding2 = plays[2].name;
  assert.equal(boarding2, finnairMusic[3]);
  cabin.update(state(210, true, { out: { at: 210 } }, { flightKey: 'fin-2' }));
  await settle();
  cabin.update(state(220, false, { out: { at: 210 }, off: { at: 220 } }, { flightKey: 'fin-2' }));
  cabin.update(state(300, true, { out: { at: 210 }, off: { at: 220 }, on: { at: 300 } }, { flightKey: 'fin-2' }));
  const arrival2 = plays[3].name;
  assert.notEqual(arrival2, boarding2);
  assert.equal(arrival2, finnairMusic[0]);
});

test('Cathay Pacific (Regional) reassigns former cruise clip to arrival_briefing at start of descent with VVI fallbacks', () => {
  const cpaIds = cabinRules['cathay-pacific-regional'].map(([id]) => id);
  assert.equal(cpaIds.includes('cruise_cabin'), false, 'cruise_cabin must be removed from cathay-pacific-regional');
  assert.equal(cpaIds.includes('arrival_briefing'), true, 'arrival_briefing plays at start of descent');

  // 1. Direct verticalSpeedFpm descent triggers arrival_briefing after 60s sustained descent > 1000 fpm.
  const direct = new CabinRules(cabinRules['cathay-pacific-regional']);
  const directFired = [];
  for (let t = 0; t <= 65; t++) {
    const cues = direct.update(sample(t, {
      onGround: false,
      elevationM: (35000 - t * 30) * 0.3048,
      aglM: (34000 - t * 30) * 0.3048,
      verticalSpeedFpm: -1800,
    }));
    directFired.push(...cues);
  }
  assert.deepEqual(directFired, ['arrival_briefing']);

  // 2. Missing verticalSpeedFpm falls back to verticalVelocityMps (m/s -> fpm) so descent still triggers.
  const mpsFallback = new CabinRules(cabinRules['cathay-pacific-regional']);
  const mpsFired = [];
  for (let t = 0; t <= 65; t++) {
    const cues = mpsFallback.update(sample(t, {
      onGround: false,
      elevationM: (33000 - t * 25) * 0.3048,
      aglM: (32000 - t * 25) * 0.3048,
      verticalVelocityMps: -8.5, // ~ -1673 fpm
    }));
    mpsFired.push(...cues);
  }
  assert.deepEqual(mpsFired, ['arrival_briefing']);

  // 3. Missing both VVI fields falls back to elevationM altitude-rate so level cruise & descent still trigger.
  const cruiseFallback = new CabinRules(cabinRules['china-eastern']);
  const cruiseFired = [];
  for (let t = 0; t <= 65; t++) {
    const cues = cruiseFallback.update(sample(t, {
      onGround: false,
      elevationM: 35000 * 0.3048,
      aglM: 34000 * 0.3048,
    }));
    cruiseFired.push(...cues);
  }
  assert.ok(cruiseFired.includes('cruise_cabin'), 'level cruise triggers using altitude-rate fallback when VVI is absent');
});

test('boarding music volume boost applies to all non-JAL packs while leaving JAL packs at default gain', async t => {
  assert.equal(musicGain, 0.22);
  assert.ok(boardingMusicBoostGain > musicGain && boardingMusicBoostGain <= 0.6);

  for (const jalPack of ['jal-domestic', 'jal-domestic-haneda-departure', 'jal-international']) {
    assert.equal(jalMusicPacks.has(jalPack), true, `${jalPack} must be in jalMusicPacks`);
    assert.equal(musicGainFor(jalPack, 'boarding'), musicGain, `${jalPack} boarding gain must stay untouched`);
    assert.equal(musicGainFor(jalPack, 'arrival'), musicGain, `${jalPack} arrival gain must stay untouched`);
  }

  for (const otherPack of ['ana-domestic', 'ana-international', 'hk-express', 'china-eastern', 'cathay-pacific', 'cathay-pacific-regional', 'lufthansa', 'finnair']) {
    assert.equal(jalMusicPacks.has(otherPack), false, `${otherPack} must not be excluded from boost`);
    assert.equal(musicGainFor(otherPack, 'boarding'), boardingMusicBoostGain, `${otherPack} boarding gain must be boosted`);
    assert.equal(musicGainFor(otherPack, 'arrival'), musicGain, `${otherPack} arrival gain must stay at base level`);
  }

  const root = await mkdtemp(join(tmpdir(), 'aki-cabin-boost-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const packsToCheck = [
    { pack: 'jal-domestic', track: 'music_boarding_iwill', expectedVolume: musicGain },
    { pack: 'jal-international', track: 'music_boarding_iwill', expectedVolume: musicGain },
    { pack: 'cathay-pacific', track: 'music_boarding_song_of_cathay', expectedVolume: boardingMusicBoostGain },
    { pack: 'finnair', track: finnairMusic[0], expectedVolume: boardingMusicBoostGain },
  ];
  for (const { pack, track, expectedVolume } of packsToCheck) {
    const audio = join(root, pack, 'audio');
    await mkdir(audio, { recursive: true });
    await writeFile(join(audio, `${track}.mp3`), '');
    const plays = [];
    const cabin = new Cabin({
      root,
      random: () => 0,
      play: (file, signal, options) => {
        plays.push({ name: basename(file, '.mp3'), options });
        return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      },
    });
    cabin.command({ action: 'pack', pack });
    cabin.update({
      simulator: 'xplane',
      connection: 'connected',
      live: { flightKey: `boost-${pack}`, events: {} },
      latest: sample(0, { receivedAtMs: Date.now() }),
    });
    cabin.command({ action: 'start' });
    assert.equal(plays.length, 1, `${pack} should start boarding music`);
    assert.equal(plays[0].options.volume, expectedVolume, `${pack} boarding playback volume mismatch`);
    cabin.command({ action: 'stop' });
  }
});

test('src/cabin.mjs uses zero PowerShell child processes and validates bridge audio config strictly', async () => {
  const cabinSource = await readFile(fileURLToPath(new URL('../src/cabin.mjs', import.meta.url)), 'utf8');
  assert.doesNotMatch(cabinSource, /powershell/iu, 'src/cabin.mjs must never spawn powershell.exe');
  assert.doesNotMatch(cabinSource, /child_process/iu, 'src/cabin.mjs must not import child_process');
  assert.equal(existsSync(fileURLToPath(new URL('../scripts/play-cabin.ps1', import.meta.url))), false, 'obsolete play-cabin.ps1 must be removed');

  const validToken = 'a'.repeat(64);
  assert.equal(validBridgeAudioConfig({ url: 'http://127.0.0.1:51234', token: validToken }), true);
  assert.equal(validBridgeAudioConfig({ url: 'http://192.168.1.5:51234', token: validToken }), false);
  assert.equal(validBridgeAudioConfig({ url: 'http://127.0.0.1:51234', token: 'short' }), false);
  assert.equal(validBridgeAudioConfig(null), false);

  const prevUrl = process.env.AKIEFB_BRIDGE_AUDIO_URL;
  const prevTok = process.env.AKIEFB_BRIDGE_AUDIO_TOKEN;
  delete process.env.AKIEFB_BRIDGE_AUDIO_URL;
  delete process.env.AKIEFB_BRIDGE_AUDIO_TOKEN;
  try {
    await assert.rejects(() => playOnPc('C:\\fake\\clip.mp3', new AbortController().signal), /AkiEFBBridge\.exe/u);
  } finally {
    if (prevUrl !== undefined) process.env.AKIEFB_BRIDGE_AUDIO_URL = prevUrl;
    if (prevTok !== undefined) process.env.AKIEFB_BRIDGE_AUDIO_TOKEN = prevTok;
  }
});

test('createBridgeAudioPlayer routes play, volume, ducking, fade-stop, wait, and errors over Bridge HTTP', async () => {
  const token = 'b'.repeat(64);
  const requests = [];
  let waitCalls = 0;
  let releaseFadeWait;
  const fadeWaitGate = new Promise(resolve => { releaseFadeWait = resolve; });

  const fetcher = async (url, init = {}) => {
    const parsedUrl = new URL(url);
    assert.equal(init.headers['X-AkiEFB-Audio-Key'], token, 'every request must send the bridge audio token');
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ method: init.method || 'GET', path: parsedUrl.pathname + parsedUrl.search, body });

    if (parsedUrl.pathname === '/audio/play') {
      return { ok: true, status: 200, json: async () => ({ ok: true, id: 't1', state: 'opening' }) };
    }
    if (parsedUrl.pathname === '/audio/control') {
      if (body.action === 'stop') releaseFadeWait?.();
      return { ok: true, status: 200, json: async () => ({ ok: true, id: 't1', state: body.fade ? 'fading' : 'stopped' }) };
    }
    if (parsedUrl.pathname === '/audio/wait') {
      waitCalls++;
      if (waitCalls === 1) {
        return { ok: true, status: 200, json: async () => ({ ok: true, id: 't1', state: 'playing' }) };
      }
      await fadeWaitGate;
      return { ok: true, status: 200, json: async () => ({ ok: true, id: 't1', state: 'stopped' }) };
    }
    return { ok: false, status: 404, json: async () => ({ ok: false, error: 'Not found' }) };
  };

  const bridgePlay = createBridgeAudioPlayer({ url: 'http://127.0.0.1:54321', token, fetcher, waitTimeoutMs: 500 });
  const ac = new AbortController();
  let setDuckFn;
  let setVolFn;
  let setPauseFn;
  const playPromise = bridgePlay('C:\\packs\\music.mp3', ac.signal, {
    loop: true,
    volume: 0.48,
    masterVolume: 75,
    ducked: false,
    setDuck: fn => { setDuckFn = fn; },
    setVolume: fn => { setVolFn = fn; },
    setPause: fn => { setPauseFn = fn; },
  });

  // Allow play + first wait to register hooks.
  await settle();
  await settle();
  assert.equal(typeof setDuckFn, 'function');
  assert.equal(typeof setVolFn, 'function');

  setVolFn(60);
  setDuckFn(true);
  await setPauseFn(true);
  await setPauseFn(false);
  assert.deepEqual(requests.filter(r => r.path === '/audio/control').map(r => r.body.action),
    ['volume', 'duck', 'pause', 'resume']);
  ac.abort();
  await playPromise;

  const playReq = requests.find(r => r.path === '/audio/play');
  assert.deepEqual(playReq.body, {
    file: 'C:\\packs\\music.mp3',
    volume: 0.48,
    masterVolume: 75,
    loop: true,
    ducked: false,
  });
  assert.ok(requests.some(r => r.path === '/audio/control' && r.body.action === 'volume' && r.body.masterVolume === 60));
  assert.ok(requests.some(r => r.path === '/audio/control' && r.body.action === 'duck' && r.body.ducked === true));
  assert.ok(requests.some(r => r.path === '/audio/control' && r.body.action === 'stop' && r.body.fade === true));

  // Playlists keep music controls but need a real end-of-track signal from Windows.
  const playlistPlayer = createBridgeAudioPlayer({
    url: 'http://127.0.0.1:54321', token,
    fetcher: async (url, init) => {
      if (url.endsWith('/audio/play')) assert.equal(JSON.parse(init.body).loop, false);
      return { ok: true, json: async () => ({ ok: true, id: 'p1', state: 'ended' }) };
    },
  });
  let controls = 0;
  assert.equal(await playlistPlayer('music.mp3', new AbortController().signal, {
    loop: true, playlist: true,
    setDuck: fn => { if (typeof fn === 'function') controls++; },
    setPause: fn => { if (typeof fn === 'function') controls++; },
  }), 'ended');
  assert.equal(controls, 2);

  // Verify error state rejects cleanly when not aborted.
  const errorPlayer = createBridgeAudioPlayer({
    url: 'http://127.0.0.1:54321',
    token,
    fetcher: async (url) => {
      if (url.endsWith('/audio/play')) return { ok: true, status: 200, json: async () => ({ ok: true, id: 't2', state: 'opening' }) };
      return { ok: true, status: 200, json: async () => ({ ok: false, id: 't2', state: 'error', error: 'Decoder failure' }) };
    },
  });
  await assert.rejects(() => errorPlayer('C:\\packs\\bad.mp3', new AbortController().signal), /Decoder failure/u);
});

test('NativeAudioServer compiles and serves authenticated health, play, pause/resume, volume, and stop natively in-process', async t => {
  const framework = process.env.SystemRoot ?? 'C:\\Windows';
  const csc = [
    join(framework, 'Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'),
    join(framework, 'Microsoft.NET\\Framework\\v4.0.30319\\csc.exe'),
  ].find(existsSync);
  if (!csc) return t.skip('csc.exe is not available');

  const dir = await mkdtemp(join(tmpdir(), 'aki-native-audio-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // Generate a valid 0.35s silent PCM WAV file (16-bit mono 22050 Hz).
  const sampleRate = 22050;
  const numSamples = Math.floor(sampleRate * 0.35);
  const dataBytes = numSamples * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write('WAVE', 8);
  wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataBytes, 40);
  const wavPath = join(dir, 'silent.wav');
  await writeFile(wavPath, wav);

  const probeCs = join(dir, 'AudioProbe.cs');
  const probeExe = join(dir, 'AudioProbe.exe');
  await writeFile(probeCs, `using System;
using System.IO;
using System.Net;
using System.Text;
using AkiEFB;

static class AudioProbe
{
    static int Main(string[] args)
    {
        string wavFile = args[0];
        using (var server = new NativeAudioServer())
        {
            server.Start();
            if (!server.IsRunning || String.IsNullOrEmpty(server.BaseUrl) || String.IsNullOrEmpty(server.Token)) return 2;

            // 1. Unauthorized request must fail with 401.
            try
            {
                var unauth = (HttpWebRequest)WebRequest.Create(server.BaseUrl + "/audio/health");
                unauth.Proxy = null;
                using (unauth.GetResponse()) return 3;
            }
            catch (WebException ex)
            {
                var resp = ex.Response as HttpWebResponse;
                if (resp == null || (int)resp.StatusCode != 401) return 4;
            }

            // 2. Authorized health check.
            string health = Req("GET", server.BaseUrl + "/audio/health", server.Token, null);
            if (!health.Contains("wpf-mediaplayer")) return 5;

            // 3. Play silent wav, adjust volume, pause, resume, then stop cleanly.
            string escaped = wavFile.Replace("\\\\", "\\\\\\\\");
            string played = Req("POST", server.BaseUrl + "/audio/play", server.Token,
                "{\\"file\\":\\"" + escaped + "\\",\\"volume\\":0.5,\\"masterVolume\\":80,\\"loop\\":true}");
            if (!played.Contains("\\"id\\":\\"t1\\"")) return 6;

            Req("POST", server.BaseUrl + "/audio/control", server.Token, "{\\"id\\":\\"t1\\",\\"action\\":\\"volume\\",\\"masterVolume\\":40}");
            Req("POST", server.BaseUrl + "/audio/control", server.Token, "{\\"id\\":\\"t1\\",\\"action\\":\\"pause\\"}");
            Req("POST", server.BaseUrl + "/audio/control", server.Token, "{\\"id\\":\\"t1\\",\\"action\\":\\"resume\\"}");
            Req("POST", server.BaseUrl + "/audio/control", server.Token, "{\\"id\\":\\"t1\\",\\"action\\":\\"stop\\",\\"fade\\":false}");
            string waited = Req("GET", server.BaseUrl + "/audio/wait?id=t1&timeoutMs=3000", server.Token, null);
            if (!waited.Contains("\\"state\\":\\"stopped\\"")) return 7;
        }
        return 0;
    }

    static string Req(string method, string url, string token, string body)
    {
        var req = (HttpWebRequest)WebRequest.Create(url);
        req.Method = method;
        req.Proxy = null;
        req.Headers["X-AkiEFB-Audio-Key"] = token;
        if (body != null)
        {
            byte[] data = Encoding.UTF8.GetBytes(body);
            req.ContentType = "application/json";
            req.ContentLength = data.Length;
            using (Stream s = req.GetRequestStream()) s.Write(data, 0, data.Length);
        }
        using (WebResponse res = req.GetResponse())
        using (var sr = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
            return sr.ReadToEnd();
    }
}
`, 'utf8');

  const wpfDir = join(dirname(csc), 'WPF');
  try {
    execFileSync(csc, [
      '/nologo', '/target:exe', '/platform:anycpu', '/codepage:65001',
      '/main:AudioProbe', '/out:' + probeExe,
      '/r:System.dll', '/r:System.Web.Extensions.dll',
      '/r:' + join(wpfDir, 'PresentationCore.dll'),
      '/r:' + join(wpfDir, 'WindowsBase.dll'),
      fileURLToPath(new URL('../tools/bridge/NativeAudio.cs', import.meta.url)),
      probeCs,
    ], { stdio: 'pipe' });
    execFileSync(probeExe, [wavPath], { stdio: 'pipe', timeout: 15000 });
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('this sandbox cannot spawn the compiler');
    throw error;
  }
});


