import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAirlineIcao } from './simbrief.mjs';

export const SESSION_SCHEMA_VERSION = 1;
export const SESSION_EXPIRY_MS = 60 * 60 * 1000; // 1 hour (60 minutes)
const MAX_CLOCK_SKEW_MS = 60 * 1000;

const finite = Number.isFinite;

export function isValidSnapshot(session) {
  if (!session || typeof session !== 'object' || session.version !== SESSION_SCHEMA_VERSION) return false;
  if (!finite(session.savedAt)) return false;
  const af = session.activeFlight;
  if (!af || typeof af !== 'object' || typeof af.id !== 'string' || !af.id) return false;
  if (typeof af.pilotId !== 'string' || !af.pilotId) return false;
  if (!af.plan || typeof af.plan !== 'object' || !af.plan.flight || !af.plan.planned) return false;
  return true;
}

export function isSessionComplete(session) {
  if (!session || typeof session !== 'object') return false;
  // IN can precede the recorder's stop confirmation by up to a minute.
  return Boolean(session.ops?.report);
}

export function isSessionRecoverable(session, now = Date.now(), expiryMs = SESSION_EXPIRY_MS) {
  if (!isValidSnapshot(session)) return false;
  if (isSessionComplete(session)) return false;
  const age = now - session.savedAt;
  if (age < -MAX_CLOCK_SKEW_MS || age > expiryMs) return false;
  return true;
}

export function sessionPhase(session) {
  const events = session?.live?.events;
  if (session?.ops?.report) return 'COMPLETE';
  if (events?.in || events?.on || session?.tracker?.landing || session?.ops?.landing) return 'LANDED';
  if (events?.off || session?.tracker?.takeoff) return 'AIRBORNE';
  if (events?.out || session?.tracker?.out) return 'TAXI';
  return 'PREFLIGHT';
}

export function recoverySummary(session, now = Date.now(), expiryMs = SESSION_EXPIRY_MS) {
  if (!isSessionRecoverable(session, now, expiryMs)) return null;
  const plan = session.activeFlight.plan;
  const flight = plan.flight;
  const events = session.live?.events ?? {};
  return {
    id: session.activeFlight.id,
    savedAt: session.savedAt,
    expiresAt: session.savedAt + expiryMs,
    ageSeconds: Math.max(0, Math.round((now - session.savedAt) / 1000)),
    simulator: typeof session.simulator === 'string' ? session.simulator : 'xplane',
    phase: sessionPhase(session),
    flight: {
      callsign: flight.airline?.callsign || flight.number || '',
      airline: resolveAirlineIcao({
        icao: flight.airline?.icao,
        callsign: flight.airline?.callsign,
        flightNumber: flight.number,
        registration: flight.registration,
      }) || '',
      origin: flight.origin || '',
      originIata: flight.originIata || '',
      originName: flight.originName || '',
      destination: flight.destination || '',
      destinationIata: flight.destinationIata || '',
      destinationName: flight.destinationName || '',
      aircraft: flight.aircraft || '',
      registration: flight.registration || '',
    },
    events: {
      out: finite(events.out?.unix) ? events.out.unix : null,
      off: finite(events.off?.unix) ? events.off.unix : null,
      on: finite(events.on?.unix) ? events.on.unix : null,
      in: finite(events.in?.unix) ? events.in.unix : null,
    },
    cabinPack: typeof session.cabin?.pack === 'string' ? session.cabin.pack : null,
    cabinActive: Boolean(session.cabin?.flight),
  };
}

export function buildSessionSnapshot({ activeFlight, simulator, ops, cabin, now = Date.now() }) {
  if (!activeFlight?.id || !activeFlight?.plan) return null;
  const live = simulator?.live?.serialize?.() ?? null;
  const opsData = ops?.serialize?.() ?? null;
  if (opsData?.report) return null;
  return {
    version: SESSION_SCHEMA_VERSION,
    savedAt: now,
    simulator: simulator?.simulator ?? 'xplane',
    timeSource: simulator?.timeSource ?? 'simulator',
    activeFlight: {
      id: activeFlight.id,
      pilotId: activeFlight.pilotId,
      plan: activeFlight.plan,
    },
    live,
    tracker: simulator?.tracker?.serialize?.() ?? null,
    track: simulator?.track?.serialize?.() ?? null,
    ops: opsData,
    cabin: cabin?.serialize?.() ?? null,
  };
}

export function createFlightSessionStore({ file, expiryMs = SESSION_EXPIRY_MS, now = Date.now } = {}) {
  const filePath = file instanceof URL ? fileURLToPath(file) : file;
  let queue = Promise.resolve();

  function enqueue(operation) {
    queue = queue.catch(() => {}).then(operation);
    return queue;
  }

  async function removeQuietly() {
    try {
      await unlink(filePath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  async function loadRecoverable() {
    let raw;
    try {
      raw = await readFile(filePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      console.warn('Flight session could not be read:', error.message);
      return null;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      console.warn('Flight session file is corrupted; ignoring:', error.message);
      await removeQuietly().catch(() => {});
      return null;
    }
    if (!isSessionRecoverable(parsed, now(), expiryMs)) {
      await removeQuietly().catch(() => {});
      return null;
    }
    return parsed;
  }

  function save(snapshot) {
    if (!snapshot) return clear();
    const json = JSON.stringify(snapshot);
    return enqueue(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      const tempPath = `${filePath}.${process.pid}.tmp`;
      await writeFile(tempPath, json, 'utf8');
      await rename(tempPath, filePath);
    });
  }

  function clear() {
    return enqueue(async () => {
      await removeQuietly();
    });
  }

  function flush() {
    return queue.catch(() => {});
  }

  return { filePath, loadRecoverable, save, clear, flush };
}
