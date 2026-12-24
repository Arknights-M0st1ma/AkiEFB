import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cabinRules, CabinRules } from './cabin-rules.mjs';
import { IN_CONFIRM_SECONDS, OutDetector, STOP_SPEED_MPS } from './flight-events.mjs';

export const cabinPackNames = {
  'jal-domestic': 'JAL Domestic · Inbound HND',
  'jal-domestic-haneda-departure': 'JAL Domestic · Outbound HND',
  'jal-international': 'JAL International',
  'ana-domestic': 'ANA Domestic', 'ana-international': 'ANA International',
  'hk-express': 'HK Express', 'china-eastern': 'China Eastern',
  'china-eastern-international': 'China Eastern · International',
  'china-eastern-classic': 'China Eastern · Intl Classic',
  'air-china': 'Air China',
  'china-southern': 'China Southern',
  'aeroflot': 'Aeroflot',
  'cathay-pacific': 'Cathay Pacific',
  'cathay-pacific-regional': 'Cathay Pacific (Regional)',
  'lufthansa': 'Lufthansa',
  'finnair': 'Finnair',
};
export const cabinMusic = ['music_boarding_iwill', 'music_soaring', 'music_deboarding_orchestral', 'music_deboarding_piano'];
const extraArrivalMusic = Array.from({ length: 8 }, (_, i) => i ? 'music_arrival_' + (i + 1) : 'music_arrival');
const easternInternational = ['china-eastern-international', 'china-eastern-classic'];
const easternPacks = ['china-eastern', ...easternInternational];
const easternMusic = ['music_yulanfu', ...extraArrivalMusic, 'music_yulanfu'];
const playlistPacks = new Set([...easternInternational, 'air-china', 'china-southern', 'aeroflot']);
const rotatingArrivals = new Set([...playlistPacks, 'china-eastern', 'ana-domestic', 'ana-international']);
const numberedTracks = phase => Array.from({ length: 15 }, (_, i) => `music_${phase}_${i + 2}`);
const boardingExtras = numberedTracks('boarding');
const arrivalTracks = ['music_arrival', ...numberedTracks('arrival')];
const playlistTracks = first => [first, ...boardingExtras, ...arrivalTracks];
const anaMusic = ['music_boarding_another_sky', 'music_deboarding_pokemon', 'music_boarding_another_sky', ...extraArrivalMusic];
export const finnairMusic = [
  'music_finnair_before_the_doors_open',
  'music_finnair_little_traveller',
  'music_finnair_clear_skies',
  'music_finnair_saunaan',
];
// Packs whose music array is a shared pool: each flight randomly selects 2 distinct tracks
// (one for boarding music, a different one for deplaning/arrival music).
export const cabinRandomPoolPacks = new Set(['finnair']);
export const cabinPackMusic = {
  'jal-domestic': cabinMusic,
  'jal-domestic-haneda-departure': cabinMusic,
  'jal-international': cabinMusic,
  'ana-domestic': anaMusic,
  'ana-international': anaMusic,
  'hk-express': [],
  'china-eastern': easternMusic,
  ...Object.fromEntries([...playlistPacks].map(id => [id,
    playlistTracks(easternInternational.includes(id) ? 'music_yulanfu' : 'music_boarding')])),
  'cathay-pacific': ['music_boarding_song_of_cathay'],
  'cathay-pacific-regional': ['music_boarding_song_of_cathay'],
  // Boarding and de-boarding music recorded from Lufthansa's own theme.
  'lufthansa': ['music_boarding_lufthansa', 'music_deboarding_lufthansa'],
  'finnair': finnairMusic,
};
const defaultRoot = fileURLToPath(new URL('../.local/cabin-packs/', import.meta.url));
export const validCabinVolume = value => Number.isInteger(value) && value >= 0 && value <= 100;
export const AUTO_START_DELAY_MS = 15_000;
const defaultCabinVolume = 40;
// The music bed is mixed below the announcements; the music volume slider scales it.
// JAL's boarding tracks are mastered louder and remain at musicGain (0.22); all other packs
// receive a balanced boarding-music boost without clipping (still well below 0.8 PA gain).
export const musicGain = 0.22;
export const boardingMusicBoostGain = 0.48;
export const jalMusicPacks = new Set(['jal-domestic', 'jal-domestic-haneda-departure', 'jal-international']);
export function musicGainFor(pack, phase) {
  if (phase === 'boarding' && !jalMusicPacks.has(pack)) return boardingMusicBoostGain;
  return musicGain;
}
const defaultMusicVolume = 100;

function cabinSample(state, now = Date.now()) {
  const sample = state?.latest;
  return state?.connection === 'connected' && sample && !sample.paused && !sample.replay &&
    now - sample.receivedAtMs <= 5000 ? sample : null;
}

export function validBridgeAudioConfig(config) {
  if (!config || typeof config !== 'object') return false;
  return typeof config.url === 'string' && /^http:\/\/127\.0\.0\.1:\d{1,5}$/u.test(config.url)
    && typeof config.token === 'string' && /^[a-f0-9]{64}$/u.test(config.token);
}

export function createBridgeAudioPlayer({ url, token, fetcher = fetch, waitTimeoutMs = 25000 } = {}) {
  const baseUrl = String(url || '').replace(/\/+$/u, '');
  const headers = (withBody = false) => ({
    'X-AkiEFB-Audio-Key': token,
    ...(withBody ? { 'Content-Type': 'application/json' } : {}),
  });

  async function requestJson(path, { method = 'GET', body, signal } = {}) {
    const response = await fetcher(baseUrl + path, {
      method,
      headers: headers(body !== undefined),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    });
    let payload = null;
    try { payload = await response.json(); } catch { /* Non-JSON response handled below. */ }
    if (!response.ok) {
      throw new Error(payload?.error || `Bridge audio error (${response.status})`);
    }
    return payload || {};
  }

  return async function bridgePlay(file, signal, {
    loop = false, playlist = false, volume = 0.8, masterVolume = defaultCabinVolume, ducked = false, setDuck, setVolume, setPause,
  } = {}) {
    if (signal?.aborted) return;
    const started = await requestJson('/audio/play', {
      method: 'POST',
      body: { file, volume, masterVolume, loop: Boolean(loop && !playlist), ducked: Boolean(ducked) },
    });
    const trackId = started?.id;
    if (!trackId) throw new Error(started?.error || 'Bridge audio engine did not return a track id');

    const sendControl = payload => {
      void requestJson('/audio/control', {
        method: 'POST',
        body: { id: trackId, ...payload },
      }).catch(() => {});
    };

    if (loop) setDuck?.(value => sendControl({ action: 'duck', ducked: Boolean(value) }));
    if (loop) setPause?.(paused => requestJson('/audio/control', {
      method: 'POST', body: { id: trackId, action: paused ? 'pause' : 'resume' }, signal: AbortSignal.timeout(2000),
    }));
    setVolume?.(percent => sendControl({ action: 'volume', masterVolume: percent }));

    const waitAbort = new AbortController();
    let fadeSafetyTimer = null;
    let stopSent = false;

    const onAbort = () => {
      if (stopSent) return;
      stopSent = true;
      sendControl({ action: 'stop', fade: Boolean(loop) });
      if (loop) {
        fadeSafetyTimer = setTimeout(() => waitAbort.abort(), 3000);
        fadeSafetyTimer.unref?.();
      } else {
        // Let the immediate stop wake /audio/wait quickly, with a short fallback abort.
        fadeSafetyTimer = setTimeout(() => waitAbort.abort(), 1000);
        fadeSafetyTimer.unref?.();
      }
    };

    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      while (true) {
        let status;
        try {
          status = await requestJson(
            `/audio/wait?id=${encodeURIComponent(trackId)}&timeoutMs=${waitTimeoutMs}`,
            { method: 'GET', signal: waitAbort.signal },
          );
        } catch (error) {
          if (signal?.aborted || waitAbort.signal.aborted) return;
          throw error;
        }
        const state = status?.state;
        if (state === 'ended' || state === 'stopped') return state;
        if (state === 'error') {
          if (signal?.aborted) return;
          throw new Error(status.error || 'Windows could not play this announcement');
        }
        if (waitAbort.signal.aborted) return;
      }
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (fadeSafetyTimer) clearTimeout(fadeSafetyTimer);
    }
  };
}

export function playOnPc(file, signal, options = {}) {
  if (signal?.aborted) return Promise.resolve();
  const envConfig = {
    url: process.env.AKIEFB_BRIDGE_AUDIO_URL,
    token: process.env.AKIEFB_BRIDGE_AUDIO_TOKEN,
  };
  if (validBridgeAudioConfig(envConfig)) {
    return createBridgeAudioPlayer(envConfig)(file, signal, options);
  }
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('Native cabin audio playback requires AkiEFBBridge.exe on Windows'));
  }
  return Promise.reject(new Error('Native cabin audio playback requires launching via AkiEFBBridge.exe'));
}

// Each group is interchangeable. Only fall back within the operating carrier.
const airlinePacks = {
  JAL: ['jal-domestic', 'jal-domestic-haneda-departure', 'jal-international'],
  ANA: ['ana-domestic', 'ana-international'],
  CPA: ['cathay-pacific', 'cathay-pacific-regional'],
  HKE: ['hk-express'], CES: easternPacks, DLH: ['lufthansa'], FIN: ['finnair'],
  AFL: ['aeroflot'], CCA: ['air-china'], CSN: ['china-southern'],
};

function packChoices({ airline, origin, destination }) {
  const icao = String(typeof airline === 'string' ? airline : airline?.icao ?? '').trim().toUpperCase();
  if (!Object.hasOwn(airlinePacks, icao)) return [];
  const all = airlinePacks[icao];
  const airports = [origin, destination].map(code => String(code ?? '').trim().toUpperCase());
  if (icao === 'CES') {
    // Mainland civil airport prefixes exclude Mongolia (ZM) and North Korea (ZK).
    const known = airports.every(code => /^[A-Z]{4}$/.test(code) && code !== 'ZZZZ');
    const mainland = airports.every(code => /^Z[BGHJLPSUWY]/.test(code));
    const original = ['china-eastern'];
    return known && !mainland ? [easternInternational, original] : [original, easternInternational];
  }
  if (icao !== 'JAL' && icao !== 'ANA') return [all];
  if (!airports.every(code => /^[A-Z0-9]{4}$/.test(code))) return [all];
  const domestic = all.filter(id => id.includes('-domestic'));
  const international = all.filter(id => id.endsWith('-international'));
  if (!airports.every(code => /^(?:RJ|RO)[A-Z]{2}$/.test(code))) return [international, domestic];
  if (icao === 'JAL' && airports.includes('RJTT')) {
    const preferred = airports[0] === 'RJTT' ? 'jal-domestic-haneda-departure' : 'jal-domestic';
    return [[preferred], domestic.filter(id => id !== preferred), international];
  }
  return [domestic, international];
}

export class Cabin {
  constructor({
    root = defaultRoot,
    play = playOnPc,
    random = Math.random,
    now = () => Date.now(),
    autoStartDelayMs = AUTO_START_DELAY_MS,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  } = {}) {
    this.root = root;
    this.play = play;
    this.random = random;
    this.now = now;
    this.autoStartDelayMs = autoStartDelayMs;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.autoStartPending = null;
    this.pack = 'jal-domestic';
    this.auto = true;
    this.efbConnected = false;
    this.volume = defaultCabinVolume;
    this.musicVolume = defaultMusicVolume;
    this.rules = new CabinRules(cabinRules[this.pack], this.random);
    this.queue = [];
    this.previous = null;
    this.fadingMusic = new Set();
    this.lastArrival = new Map();
    this.musicHistory = new Map();
  }
  file(id) { return join(this.root, this.pack, 'audio', id + '.mp3'); }
  events(pack = this.pack) {
    if (!pack) return [];
    return cabinRules[pack].map(([id]) => id).filter(id => existsSync(join(this.root, pack, 'audio', id + '.mp3')));
  }
  matchFlight(flight) {
    this.pendingPacks = packChoices(flight);
    this.checkPackAt = 0;
    this.matchInstalledPack();
  }
  matchInstalledPack() {
    if (!this.pendingPacks || this.now() < this.checkPackAt) return;
    for (const group of this.pendingPacks) {
      const installed = group.filter(id => this.events(id).length);
      if (!installed.length) continue;
      this.setPack(installed.length === 1 ? installed[0] : installed[Math.floor(this.random() * installed.length)], true);
      return;
    }
    // A matching package may be installed from the launcher after import.
    this.setPack(null, true);
    this.checkPackAt = this.now() + 5000;
  }
  setPack(pack, fromOfp) {
    this.packSelected = true;
    this.packFromOfp = fromOfp;
    if (pack || !this.pendingPacks?.length) this.pendingPacks = null;
    this.checkPackAt = 0;
    if (pack === this.pack) return;
    this.stop();
    this.stopMusic();
    this.pack = pack;
    this.previous = null;
    const history = this.rules.serialize();
    this.rules = new CabinRules(cabinRules[pack] ?? [], this.random);
    if (this.flight && pack) {
      this.rules.restore(history);
      if (this.flight.out || this.flight.airborne) this.rules.skipDeparture();
      this.updateMusic(this.snapshot, cabinSample(this.snapshot, this.now()));
    }
  }
  upcoming(available = this.events()) {
    if (this.queue.length) return { id: this.queue[0].id, trigger: 'Queued · plays next', queued: true };
    if (this.flight?.finished || !available.length) return null;
    return this.rules.nextUpcoming(new Set(available), {
      out: Boolean(this.flight?.out),
      doorsClosed: Boolean(this.flight?.doorsClosed),
      airborne: Boolean(this.flight?.airborne),
      currentId: this.current?.id ?? null,
    });
  }
  state() {
    this.matchInstalledPack();
    const events = this.events();
    const available = this.availableMusic();
    return {
      packFromOfp: Boolean(this.pack && this.packFromOfp),
      pack: this.pack, packs: Object.entries(cabinPackNames).map(([id, name]) => ({ id, name })),
      events, auto: this.auto,
      previous: this.previous ?? null,
      current: this.current?.id ?? null,
      next: this.upcoming(events),
      queued: this.queue.map(item => item.id), error: this.error ?? null,
      volume: this.volume, musicVolume: this.musicVolume,
      available,
      musicReady: Boolean(available && (this.flight || this.snapshot?.live?.events?.in)),
      flight: this.flight?.finished ? 'complete' : this.flight ? 'started' : this.flightKey ? 'ready' : 'unloaded',
      music: this.music?.phase ?? null,
      musicError: this.flight?.error ?? null,
    };
  }
  availableMusic(pack = this.pack) {
    return (cabinPackMusic[pack] ?? []).some(id => existsSync(join(this.root, pack, 'audio', id + '.mp3')));
  }
  command(body) {
    switch (body.action) {
      case 'pack':
        if (typeof body.pack !== 'string' || !Object.hasOwn(cabinPackNames, body.pack)) throw new Error('Unknown cabin pack');
        this.setPack(body.pack, false);
        break;
      case 'start':
        this.startFlight();
        break;
      case 'auto':
        if (typeof body.enabled !== 'boolean') throw new Error('Choose Manual or Auto');
        this.auto = body.enabled;
        this.autoStartHeld = false;
        this.cancelAutoStart();
        this.startSample = null;
        this.rules.gap();
        if (!this.auto) this.queue = this.queue.filter(item => !item.auto);
        else if (this.flight) this.update(this.snapshot);
        break;
      case 'play':
        if (!this.events().includes(body.id)) throw new Error('Announcement unavailable');
        if (!this.flight && this.autoStartPending) {
          this.cancelAutoStart();
          this.autoStartHeld = true;
        }
        this.enqueue(body.id, false);
        break;
      case 'volume':
        this.setVolume(body.volume);
        break;
      case 'musicVolume':
        this.setMusicVolume(body.volume);
        break;
      case 'music':
        this.toggleMusic(body.enabled);
        break;
      case 'stop':
        this.cancelAutoStart();
        if (!this.flight && this.flightKey) this.autoStartHeld = true;
        this.stop();
        if (this.flight) this.flight.manualMusicAfterIn = false;
        if (this.music) this.flight.mutedPhase = this.music.phase;
        if (this.flight?.arrivalWaiting) this.flight.mutedPhase = 'arrival';
        this.stopMusic();
        break;
      default: throw new Error('Unknown cabin command');
    }
    return this.state();
  }
  setVolume(value) {
    if (!validCabinVolume(value)) throw new Error('Volume must be a whole percentage from 0 to 100');
    this.volume = value;
    this.current?.setVolume?.(value);
    this.sendMusicVolume();
    for (const music of this.fadingMusic) music.setVolume?.(this.musicPercent());
  }
  setMusicVolume(value) {
    if (!validCabinVolume(value)) throw new Error('Music volume must be a whole percentage from 0 to 100');
    this.musicVolume = value;
    this.sendMusicVolume();
    for (const music of this.fadingMusic) music.setVolume?.(this.musicPercent());
  }
  // Music keeps its own level inside the master volume, so the bed sits under the
  // announcements at any master setting.
  musicPercent() { return Math.round(this.musicVolume * this.volume / 100); }
  sendMusicVolume() { this.music?.setVolume?.(this.musicPercent()); }
  toggleMusic(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('Choose whether the background music plays');
    const afterIn = Boolean(this.flight?.finished || this.snapshot?.live?.events?.in);
    if (!this.flight) {
      if (!afterIn) throw new Error('Start the flight first');
      if (!enabled) {
        this.stopMusic();
        return;
      }
      if (!this.pack || !this.availableMusic()) throw new Error('This voice pack has no music for the current phase');
      this.cancelAutoStart();
      this.rules.airborne = true;
      this.rules.skipDeparture();
      this.flight = {
        eventsAtStart: { ...(this.snapshot?.live?.events ?? {}) },
        out: true,
        airborne: true,
        boardingClosed: true,
        finished: true,
        manualMusicAfterIn: true,
      };
      this.updateMusic(this.snapshot, cabinSample(this.snapshot, this.now()), { force: true });
      if (!this.music) {
        this.flight.manualMusicAfterIn = false;
        throw new Error(this.flight.arrivalWaiting ? 'Wait for the announcement to finish' : 'This voice pack has no music for the current phase');
      }
      return;
    }
    if (enabled && this.flight.arrivalWaiting && this.current) throw new Error('Wait for the announcement to finish');
    if (!enabled) {
      this.flight.manualMusicAfterIn = false;
      if (this.music) this.flight.mutedPhase = this.music.phase;
      this.stopMusic();
      return;
    }
    // Dropping the mute lets the current phase choose the track the automation would
    // have picked, so a manual start never invents its own music. A track that is still
    // fading out must not hold the new one back, hence the forced start.
    // After OOOI IN, manual music remains usable without restarting automatic playback.
    this.flight.mutedPhase = null;
    if (this.flight.finished) this.flight.manualMusicAfterIn = true;
    this.updateMusic(this.snapshot, cabinSample(this.snapshot, this.now()), { force: true });
    if (!this.music) {
      if (this.flight.finished) this.flight.manualMusicAfterIn = false;
      throw new Error(this.flight.arrivalWaiting ? 'Wait for the announcement to finish' : 'This voice pack has no music for the current phase');
    }
  }
  stop() {
    this.queue = [];
    this.current?.controller.abort();
    this.error = null;
  }
  isPlayingPack(id) {
    return this.current?.pack === id || this.music?.pack === id
      || [...this.fadingMusic].some(music => music.pack === id);
  }
  cancelAutoStart() {
    if (this.autoStartPending?.timer != null) this.clearTimer(this.autoStartPending.timer);
    this.autoStartPending = null;
  }
  isAutoStartEligible(state, sample) {
    return Boolean(
      this.auto && !this.autoStartHeld && !this.flight && this.efbConnected
      && state?.flightId && this.flightKey && state.live?.flightKey === this.flightKey
      && state.simulator === this.simulator && !state.recovery && !state.live?.events?.in
      && !this.current && sample && typeof sample.onGround === 'boolean'
      && Number.isFinite(sample.simTimeSec) && sample.simTimeSec >= 0
      && Number.isFinite(sample.totalMassKg) && sample.totalMassKg > 0
      && Number.isFinite(sample.groundSpeedMps) && sample.groundSpeedMps >= 0
      && Number.isFinite(sample.latitude) && Number.isFinite(sample.longitude)
      && Math.abs(sample.latitude) <= 90 && Math.abs(sample.longitude) <= 180
      && (sample.latitude || sample.longitude)
      && this.events().length
    );
  }
  scheduleAutoStart() {
    if (this.autoStartDelayMs <= 0) {
      this.startFlight(true);
      return;
    }
    this.cancelAutoStart();
    const flightKey = this.flightKey;
    const simulator = this.simulator;
    const readyAt = this.now() + this.autoStartDelayMs;
    const pending = { flightKey, simulator, readyAt, timer: null };
    pending.timer = this.setTimer(() => {
      if (this.autoStartPending !== pending) return;
      this.autoStartPending = null;
      if (this.flightKey !== flightKey || this.simulator !== simulator) return;
      const latestSample = cabinSample(this.snapshot, this.now());
      if (!this.isAutoStartEligible(this.snapshot, latestSample)) return;
      this.startFlight(true);
    }, this.autoStartDelayMs);
    pending.timer?.unref?.();
    this.autoStartPending = pending;
  }
  setEfbConnected(connected) {
    this.efbConnected = connected;
    if (!connected) this.startSample = null;
  }
  canStart(state, sample) {
    // A connected simulator may still be loading or replaying a frozen menu frame.
    // Require two distinct advancing cockpit samples from the same active flight.
    const previous = this.startSample;
    this.startSample = null;
    if (!this.auto || this.autoStartHeld || !this.efbConnected || !state.flightId || !this.flightKey
      || state.recovery || state.live.events?.in || this.current || !sample || typeof sample.onGround !== 'boolean'
      || !Number.isFinite(sample.simTimeSec) || sample.simTimeSec < 0
      || !Number.isFinite(sample.totalMassKg) || sample.totalMassKg <= 0
      || !Number.isFinite(sample.groundSpeedMps) || sample.groundSpeedMps < 0
      || !Number.isFinite(sample.latitude) || !Number.isFinite(sample.longitude)
      || Math.abs(sample.latitude) > 90 || Math.abs(sample.longitude) > 180
      || !(sample.latitude || sample.longitude)) return false;
    this.startSample = sample;
    if (!previous || sample.simTimeSec <= previous.simTimeSec || sample.receivedAtMs <= previous.receivedAtMs
      || sample.receivedAtMs - previous.receivedAtMs > 5000) return false;
    if (this.now() < this.checkPackAt) return false;
    if (!this.events().length) {
      // Check for a first install occasionally, never replace an explicit selection.
      const fallback = !this.packSelected && Object.keys(cabinPackNames).find(id => this.events(id).length);
      if (!fallback) {
        this.checkPackAt = this.now() + 5000;
        return false;
      }
      this.command({ action: 'pack', pack: fallback });
    }
    return true;
  }
  startFlight(automatic = false) {
    if (!this.flightKey) throw new Error('Load a flight plan first');
    if (!this.pack) throw new Error('Choose an installed voice pack first');
    this.cancelAutoStart();
    if (this.flight) return;
    const events = this.snapshot.live.events ?? {};
    this.startSample = null;
    this.autoStartHeld = false;
    if (automatic) {
      // A late connection must not replay the gate or pushback sequence.
      const airborne = Boolean(events.off || events.on || !this.snapshot.latest.onGround);
      const out = Boolean(events.out || airborne);
      this.flight = { eventsAtStart: {}, out, airborne };
      this.rules.airborne = airborne;
      if (out) this.rules.skipDeparture();
      for (const id of this.rules.played) this.rules.fired.add(id);
    } else {
      this.rules = new CabinRules(cabinRules[this.pack], this.random);
      this.flight = { eventsAtStart: { ...events } };
    }
    this.update(this.snapshot);
  }
  resetFlight() {
    this.cancelAutoStart();
    this.stop();
    this.stopMusic();
    this.flight = null;
    this.startSample = null;
    this.autoStartHeld = false;
    this.previous = null;
    this.rules = new CabinRules(cabinRules[this.pack] ?? [], this.random);
  }
  serialize() {
    return {
      pack: this.pack,
      packFromOfp: Boolean(this.packFromOfp),
      auto: this.auto,
      autoStartHeld: Boolean(this.autoStartHeld),
      previous: this.previous ?? null,
      flightKey: this.flightKey ?? null,
      simulator: this.simulator ?? null,
      flight: this.flight ? {
        eventsAtStart: this.flight.eventsAtStart ? { ...this.flight.eventsAtStart } : {},
        out: Boolean(this.flight.out),
        doorsClosed: Boolean(this.flight.doorsClosed),
        boardingClosed: Boolean(this.flight.boardingClosed),
        airborne: Boolean(this.flight.airborne),
        finished: Boolean(this.flight.finished),
        manualMusicAfterIn: Boolean(this.flight.manualMusicAfterIn),
        mutedPhase: typeof this.flight.mutedPhase === 'string' ? this.flight.mutedPhase : null,
        boardingTrack: typeof this.flight.boardingTrack === 'string' ? this.flight.boardingTrack : null,
        arrivalTrack: typeof this.flight.arrivalTrack === 'string' ? this.flight.arrivalTrack : null,
        lastSimTime: Number.isFinite(this.flight.lastSimTime) ? this.flight.lastSimTime : null,
      } : null,
      rules: this.rules.serialize(),
    };
  }
  restore(saved, snapshot = null) {
    this.cancelAutoStart();
    this.stop();
    this.stopMusic();
    if (!saved || typeof saved !== 'object') return;
    if (typeof saved.pack === 'string' && Object.hasOwn(cabinPackNames, saved.pack)) {
      this.pack = saved.pack;
      this.packSelected = true;
      this.packFromOfp = Boolean(saved.packFromOfp);
      this.pendingPacks = null;
    }
    this.flightKey = typeof saved.flightKey === 'string' ? saved.flightKey : (snapshot?.live?.flightKey ?? null);
    this.simulator = typeof saved.simulator === 'string' ? saved.simulator : (snapshot?.simulator ?? null);
    this.previous = typeof saved.previous === 'string' ? saved.previous : null;
    this.rules = new CabinRules(cabinRules[this.pack] ?? [], this.random);
    if (saved.rules) this.rules.restore(saved.rules);
    if (saved.flight && typeof saved.flight === 'object') {
      this.flight = {
        eventsAtStart: saved.flight.eventsAtStart && typeof saved.flight.eventsAtStart === 'object' ? { ...saved.flight.eventsAtStart } : {},
        out: Boolean(saved.flight.out),
        doorsClosed: Boolean(saved.flight.doorsClosed),
        boardingClosed: Boolean(saved.flight.boardingClosed),
        airborne: Boolean(saved.flight.airborne),
        finished: Boolean(saved.flight.finished),
        manualMusicAfterIn: Boolean(saved.flight.manualMusicAfterIn),
        mutedPhase: typeof saved.flight.mutedPhase === 'string' ? saved.flight.mutedPhase : null,
        boardingTrack: typeof saved.flight.boardingTrack === 'string' ? saved.flight.boardingTrack : null,
        arrivalTrack: typeof saved.flight.arrivalTrack === 'string' ? saved.flight.arrivalTrack : null,
        lastSimTime: null,
      };
    } else {
      this.flight = null;
    }
    if (typeof saved.auto === 'boolean') this.auto = saved.auto;
    this.autoStartHeld = Boolean(saved.autoStartHeld);
    this.startSample = null;
    this.rules.gap();
    if (snapshot) this.snapshot = snapshot;
  }
  stopMusic() {
    if (!this.music) return;
    this.fadingMusic.add(this.music);
    this.music.controller.abort();
    this.music = null;
  }
  pauseArrival(music, paused) {
    if (Boolean(music.paused) === paused) return music.control;
    music.paused = paused;
    // Serialize rapid pause/resume requests. Wait for the Bridge before starting PA.
    music.control = Promise.resolve(music.control).then(async () => {
      if (this.music !== music) return;
      try {
        if (music.pause) return await music.pause(paused);
      } catch { /* An older player may not support pause. Stop the bed first. */ }
      if (this.music === music) this.stopMusic();
      await music.ended;
    });
    return music.control;
  }
  playlistTrack(phase, first, saved) {
    const ids = phase === 'boarding' ? [first, ...boardingExtras] : arrivalTracks;
    const available = ids.filter(id => existsSync(this.file(id)));
    if (phase === 'arrival' && !available.length && existsSync(this.file(first))) available.push(first);
    if (!available.length) return {};
    const key = this.pack + '/' + phase;
    const history = this.musicHistory.get(key) ?? [];
    let choices = available.filter(id => !history.includes(id));
    if (!choices.length) {
      const last = history.at(-1);
      history.length = 0;
      choices = available.length > 1 ? available.filter(id => id !== last) : available;
    }
    const track = available.includes(saved) ? saved : choices[Math.floor(this.random() * choices.length)];
    if (!history.includes(track)) history.push(track);
    this.musicHistory.set(key, history);
    return { track, playlist: available.length > 1 };
  }
  updateMusic(state, sample, { force = false } = {}) {
    const flight = this.flight;
    const manualAfterIn = Boolean(flight.finished && flight.manualMusicAfterIn);
    if (!sample && !manualAfterIn) {
      flight.outDetector?.reset();
      if (this.music?.exclusive) {
        flight.shutdownAt = null;
        this.pauseArrival(this.music, true);
        return;
      }
      flight.touchdownAt = flight.shutdownAt = null;
      this.stopMusic();
      return;
    }
    let landed = false;
    if (sample) {
      const events = state?.live?.events;
      const observed = name => events?.[name] && events[name] !== flight.eventsAtStart[name];
      const time = sample.simTimeSec;
      flight.lastSimTime = time;
      // Use the same departure decision as PA and OPS. Older snapshots lack a live detector.
      const outRolled = !state.live?.detection && !flight.boardingClosed &&
        Boolean((flight.outDetector ??= new OutDetector()).update(sample));
      // ON is conclusive even if a telemetry gap covered the entire airborne segment.
      flight.airborne ||= Boolean(observed('off') || observed('on') || !sample.onGround);
      flight.boardingClosed ||= flight.out || flight.airborne || outRolled;
      if (sample.onGround && flight.airborne) flight.touchdownAt ??= time;
      else flight.touchdownAt = null;
      const confirmedTouchdown = flight.touchdownAt != null && time - flight.touchdownAt >= 3;
      landed = sample.onGround && flight.airborne && (observed('on') || confirmedTouchdown);
      const enginesOff = sample.engineN1?.length && sample.engineN1.every(n1 => Number.isFinite(n1) && n1 < 3);
      if (landed && enginesOff && sample.groundSpeedMps <= STOP_SPEED_MPS) flight.shutdownAt ??= time;
      else flight.shutdownAt = null;
      const confirmedShutdown = flight.shutdownAt != null && time - flight.shutdownAt >= IN_CONFIRM_SECONDS;
      flight.finished ||= flight.airborne && Boolean(observed('in') || confirmedShutdown);
    }
    const packTracks = cabinPackMusic[this.pack] ?? [];
    const sharedPool = cabinRandomPoolPacks.has(this.pack);
    const [boardingMusic, ...arrivalMusic] = packTracks;
    const hasBoardingMusic = sharedPool
      ? packTracks.some(id => existsSync(this.file(id)))
      : (playlistPacks.has(this.pack)
        ? [boardingMusic, ...boardingExtras].some(id => Boolean(id) && existsSync(this.file(id)))
        : Boolean(boardingMusic));
    const hasArrivalMusic = sharedPool
      ? packTracks.some(id => existsSync(this.file(id)))
      : (playlistPacks.has(this.pack)
        ? (arrivalTracks.some(id => existsSync(this.file(id))) || (Boolean(boardingMusic) && existsSync(this.file(boardingMusic))))
        : arrivalMusic.length > 0);
    const phase = flight.finished
      ? (flight.manualMusicAfterIn ? (hasArrivalMusic ? 'arrival' : hasBoardingMusic ? 'boarding' : null) : null)
      : landed ? 'arrival' : flight.boardingClosed ? null : 'boarding';
    const exclusive = phase === 'arrival' && rotatingArrivals.has(this.pack);
    flight.arrivalWaiting = false;
    const hasMusic = sharedPool
      ? packTracks.length > 0
      : (phase === 'boarding' ? hasBoardingMusic : hasArrivalMusic);
    if (!phase || !hasMusic || flight.mutedPhase === phase) {
      flight.error = null;
      this.stopMusic();
      return;
    }
    if (exclusive) {
      if (this.music?.exclusive) {
        if (!this.current) this.pauseArrival(this.music, false);
        return;
      }
      this.stopMusic();
      // Let the actual landing announcement finish. An absent clip never blocks music.
      if (this.current || this.queue.length || (!force && this.auto && !this.rules.fired.has('landed')
        && existsSync(this.file('landed')))) {
        flight.arrivalWaiting = true;
        return;
      }
    }
    let track, playlist = false;
    if (playlistPacks.has(this.pack)) {
      if (this.music?.phase === phase && this.music.pack === this.pack) return;
      const field = phase === 'boarding' ? 'boardingTrack' : 'arrivalTrack';
      ({ track, playlist } = this.playlistTrack(phase, boardingMusic, flight[field]));
      flight[field] = track;
    } else if (sharedPool) {
      const available = packTracks.filter(id => existsSync(this.file(id)));
      const pickDistinct = exclude => {
        const candidates = available.length > 1 && exclude ? available.filter(id => id !== exclude) : available;
        return candidates[Math.floor(this.random() * candidates.length)];
      };
      if (phase === 'boarding') {
        if (!flight.boardingTrack || !packTracks.includes(flight.boardingTrack) || !existsSync(this.file(flight.boardingTrack))) {
          flight.boardingTrack = pickDistinct(flight.arrivalTrack);
        }
        track = flight.boardingTrack;
      } else {
        if (!flight.arrivalTrack || !packTracks.includes(flight.arrivalTrack) || !existsSync(this.file(flight.arrivalTrack))) {
          flight.arrivalTrack = pickDistinct(flight.boardingTrack);
        }
        track = flight.arrivalTrack;
      }
    } else {
      if (phase === 'arrival' && (!flight.arrivalTrack || !arrivalMusic.includes(flight.arrivalTrack) || !existsSync(this.file(flight.arrivalTrack)))) {
        let available = arrivalMusic.filter(id => existsSync(this.file(id)));
        if (exclusive && available.length > 1) {
          // Prefer dedicated deboarding recordings. Legacy ANA packs only have
          // one, so allow the boarding version as their second selection.
          if (this.pack === 'china-eastern' || available.length > 2) {
            available = available.filter(id => id !== boardingMusic);
          }
          if (available.length > 1) available = available.filter(id => id !== this.lastArrival.get(this.pack));
        }
        flight.arrivalTrack = available[Math.floor(this.random() * available.length)];
      }
      track = phase === 'boarding' ? boardingMusic : flight.arrivalTrack;
    }
    if (!track || !existsSync(this.file(track))) {
      flight.error = exclusive ? null : phase === 'boarding' ? 'Boarding music is missing from this voice pack.' : 'Arrival music is missing from this voice pack.';
      this.stopMusic();
      return;
    }
    if (this.music?.phase === phase && this.music.pack === this.pack) return;
    this.stopMusic();
    if (flight.failed?.pack === this.pack && flight.failed.track === track && flight.failed.phase === phase) {
      flight.error = 'Windows could not play the background music.';
      return;
    }
    flight.error = null;
    if (this.fadingMusic.size && !force) return;
    const controller = new AbortController();
    if (exclusive) this.lastArrival.set(this.pack, track);
    const music = this.music = { phase, pack: this.pack, controller, exclusive };
    let advance = false;
    music.ended = this.play(this.file(track), controller.signal, {
      loop: true, playlist, volume: musicGainFor(this.pack, phase), masterVolume: this.musicPercent(), ducked: !!this.current,
      setDuck: duck => { music.duck = duck; },
      setPause: pause => { music.pause = pause; },
      setVolume: update => { music.setVolume = update; },
    }).then(state => {
      advance = playlist && state === 'ended';
    }).finally(() => {
      this.fadingMusic.delete(music);
      if (this.music !== music) return;
      this.music = null;
      if (advance) {
        flight[phase === 'boarding' ? 'boardingTrack' : 'arrivalTrack'] = null;
        if (flight.musicRetries) flight.musicRetries[phase] = 0;
        this.updateMusic(this.snapshot, cabinSample(this.snapshot, this.now()));
        return;
      }
      // A looping track that ended on its own stopped for a reason the cabin can recover
      // from (the player finished the file early, or lost it). Restart it while the phase
      // still wants music, and only report an error once the retries are spent.
      const tries = flight.musicRetries ??= {};
      tries[music.phase] = (tries[music.phase] ?? 0) + 1;
      if (tries[music.phase] <= 3) {
        flight.error = null;
        this.updateMusic(this.snapshot, cabinSample(this.snapshot, this.now()));
        return;
      }
      flight.failed = { pack: music.pack, track, phase };
      flight.error = 'Windows could not play the background music.';
    }).catch(error => console.warn('Cabin background music:', error.message));
  }
  update(state) {
    this.snapshot = state;
    const flightKey = state.live?.flightKey;
    if (flightKey !== this.flightKey || state.simulator !== this.simulator) {
      if (this.flightKey != null || this.simulator != null && state.simulator !== this.simulator) this.resetFlight();
      this.flightKey = flightKey;
      this.simulator = state.simulator;
    }
    const sample = cabinSample(state, this.now());
    // Keep boarding intact while OOOI rejects a transient airborne sensor frame.
    if (sample && state.live?.detection?.state === 'liftoff') {
      this.startSample = null;
      return;
    }
    if (!this.flight) {
      this.matchInstalledPack();
      if (this.autoStartPending) {
        if (this.autoStartPending.flightKey !== this.flightKey
            || this.autoStartPending.simulator !== this.simulator
            || !this.isAutoStartEligible(state, sample)) {
          this.cancelAutoStart();
          this.startSample = null;
        } else if (this.now() >= this.autoStartPending.readyAt) {
          this.cancelAutoStart();
          this.startFlight(true);
        }
        return;
      }
      if (this.canStart(state, sample)) this.scheduleAutoStart();
      return;
    }
    if (sample && Number.isFinite(this.flight.lastSimTime) && sample.simTimeSec < this.flight.lastSimTime) {
      this.resetFlight();
      this.autoStartHeld = true;
      return;
    }
    const out = state.live?.events?.out;
    this.flight.out ||= Boolean(out && out !== this.flight.eventsAtStart.out);
    this.updateMusic(state, sample);
    if (!this.auto || !sample) {
      this.rules.gap();
      return;
    }
    if ((this.flight.out || this.flight.airborne) && !this.rules.out) this.skipBoarding();
    // A missed OUT must not queue pushback if its timestamp is edited during flight.
    if (this.flight.airborne && !this.rules.airborne && (sample.onGround || !this.flight.out)) {
      this.rules.airborne = true;
      this.rules.skipDeparture();
    }
    const boardingClosed = this.flight.doorsClosed || this.flight.airborne;
    for (const id of this.rules.update(sample, { out: this.flight.out, boardingClosed })) {
      // A pack without this track, or a player that refuses it, must not wedge the
      // announcements that are chained behind it.
      if (existsSync(this.file(id))) this.enqueue(id, true);
      else this.rules.complete(id, { played: false });
    }
  }
  skipBoarding() {
    const boarding = new Set(cabinRules[this.pack].filter(([, rule]) => rule.beforeOut).map(([id]) => id));
    this.queue = this.queue.filter(item => !boarding.has(item.id));
    if (boarding.has(this.current?.id)) this.current.controller.abort();
  }
  enqueue(id, auto) {
    if ((this.current?.id === id && !this.current.controller.signal.aborted) || this.queue.some(item => item.id === id)) return;
    this.queue.push({ id, auto });
    this.error = null;
    this.next();
  }
  async next() {
    if (this.current || !this.queue.length) return;
    const { id, auto } = this.queue.shift();
    if (auto && this.flight?.airborne && cabinRules[this.pack].some(([cue, rule]) => cue === id && rule.beforeTakeoff)) {
      return this.next();
    }
    const controller = new AbortController(), rules = this.rules;
    const current = this.current = { id, controller, pack: this.pack };
    if (!auto && id === 'landed' && this.flight?.airborne && this.snapshot?.latest?.onGround) {
      rules.fired.add(id);
    }
    const arrival = this.music?.exclusive ? this.music : null;
    if (!arrival) this.music?.duck?.(true);
    if (id === 'doors_closed' && this.flight) {
      this.flight.doorsClosed = true;
      // The boarding music keeps playing until the aircraft moves. Real cabins fade the
      // music out during pushback, not when the doors close, so this only records that
      // the boarding cues are done.
    }
    try {
      if (arrival) await this.pauseArrival(arrival, true);
      if (controller.signal.aborted) return;
      await this.play(this.file(id), controller.signal, {
        masterVolume: this.volume, setVolume: update => { current.setVolume = update; },
      });
      if (!controller.signal.aborted && rules === this.rules) {
        this.previous = id;
        rules.complete(id);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        this.error = error.message;
        // Playback failed rather than being stopped: let the chain continue.
        if (rules === this.rules) rules.complete(id, { played: false });
      }
    } finally {
      this.current = null;
      this.next();
      if (!this.current && (this.music?.exclusive || this.flight?.arrivalWaiting)) {
        this.updateMusic(this.snapshot, cabinSample(this.snapshot, this.now()));
      } else if (!this.current) this.music?.duck?.(false);
    }
  }
}

