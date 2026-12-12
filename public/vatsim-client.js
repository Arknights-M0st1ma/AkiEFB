// Shared VATSIM V3 traffic preferences, label formatting, smooth interpolation, and viewport poller.

export const VATSIM_PREFS_EVENT = 'akiefb:vatsim-prefs';

const STORAGE_ENABLED = 'akiefb-vatsim-traffic';
const STORAGE_DETAILED = 'akiefb-vatsim-detailed';
const DEG_TO_RAD = Math.PI / 180;
const TRAFFIC_MAX_AGE_MS = 90_000;

function readBool(key, fallback) {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch { /* Storage unavailable. */ }
  return fallback;
}

function writeBool(key, value) {
  try { globalThis.localStorage?.setItem(key, String(Boolean(value))); } catch { /* Session-only. */ }
}

let enabledPref = readBool(STORAGE_ENABLED, true);
let detailedPref = readBool(STORAGE_DETAILED, false);

export function getTrafficPrefs() {
  return { enabled: enabledPref, detailed: detailedPref };
}

export function setTrafficPrefs(partial) {
  let changed = false;
  if (typeof partial?.enabled === 'boolean' && partial.enabled !== enabledPref) {
    enabledPref = partial.enabled;
    writeBool(STORAGE_ENABLED, enabledPref);
    changed = true;
  }
  if (typeof partial?.detailed === 'boolean' && partial.detailed !== detailedPref) {
    detailedPref = partial.detailed;
    writeBool(STORAGE_DETAILED, detailedPref);
    changed = true;
  }
  if (changed && typeof document !== 'undefined') {
    document.dispatchEvent(new CustomEvent(VATSIM_PREFS_EVENT, { detail: getTrafficPrefs() }));
  }
  return getTrafficPrefs();
}

export function isTrafficOnGround(pilot, { groundElevationFt = null } = {}) {
  if (typeof pilot?.onGround === 'boolean') return pilot.onGround;
  const gs = Number(pilot?.groundspeed);
  const alt = Number(pilot?.altitude);
  if (!Number.isFinite(gs)) return false;
  if (Number.isFinite(groundElevationFt) && Number.isFinite(alt)) {
    return gs <= 45 && alt <= groundElevationFt + 500;
  }
  // VATSIM V3 normally only supplies MSL altitude and speed. The altitude cutoff covers
  // high-elevation airports (e.g. KDEN, MMMX, SLLP) without hiding paused cruise aircraft.
  return gs <= 45 && (!Number.isFinite(alt) || alt <= 14500);
}

export function formatTrafficAltitude(altitudeFt) {
  const alt = Number(altitudeFt);
  if (!Number.isFinite(alt)) return '—';
  if (alt >= 18000) return `FL${String(Math.round(alt / 100)).padStart(3, '0')}`;
  if (alt >= 1000) return `${Math.round(alt / 100) * 100}ft`;
  return `${Math.max(0, Math.round(alt))}ft`;
}

export function trafficHeading(heading) {
  if (!Number.isFinite(heading)) return '';
  return String((Math.round(heading) % 360 + 360) % 360).padStart(3, '0') + '°';
}

export function formatTrafficLabel(pilot, detailed = false, { groundElevationFt } = {}) {
  const grounded = isTrafficOnGround(pilot, { groundElevationFt });
  const label = {
    primary: pilot.callsign,
    aircraft: pilot.aircraft || '—',
    altitude: grounded ? null : formatTrafficAltitude(pilot.altitude),
    details: [],
  };
  if (detailed) {
    const route = pilot.departure || pilot.arrival ? `${pilot.departure || '—'} → ${pilot.arrival || '—'}` : '';
    const squawk = pilot.transponder ? `SQ ${pilot.transponder}` : '';
    const motion = [Number.isFinite(pilot.groundspeed) ? `${pilot.groundspeed}kt` : '',
      trafficHeading(pilot.heading)].filter(Boolean).join(' · ');
    label.details = grounded ? [route, [motion, squawk].filter(Boolean).join(' · ')] : [route, squawk, motion];
  }
  return label;
}

function advancePosition(lat, lon, headingDeg, groundspeedKt, dtSec) {
  if (!Number.isFinite(dtSec) || dtSec <= 0 || groundspeedKt < 3) return [lat, lon];
  const distNm = (groundspeedKt * dtSec) / 3600;
  const hdgRad = headingDeg * DEG_TO_RAD;
  const dLat = (distNm / 60) * Math.cos(hdgRad);
  const cosLat = Math.max(0.05, Math.cos(lat * DEG_TO_RAD));
  const dLon = ((distNm / 60) * Math.sin(hdgRad)) / cosLat;
  let nextLon = lon + dLon;
  if (nextLon > 180) nextLon -= 360;
  else if (nextLon < -180) nextLon += 360;
  const nextLat = Math.max(-89.9, Math.min(89.9, lat + dLat));
  return [nextLat, nextLon];
}

function lerpAngle(fromDeg, toDeg, t) {
  let diff = ((toDeg - fromDeg + 540) % 360) - 180;
  return ((fromDeg + diff * t) % 360 + 360) % 360;
}

function lerpLon(fromLon, toLon, t) {
  let diff = toLon - fromLon;
  if (diff > 180) diff -= 360;
  else if (diff < -180) diff += 360;
  let lon = fromLon + diff * t;
  if (lon > 180) lon -= 360;
  else if (lon < -180) lon += 360;
  return lon;
}

/**
 * Tracks VATSIM aircraft across 15s snapshots and smoothly interpolates + dead-reckons
 * positions between updates so targets glide cleanly across the canvas.
 */
export function createTrafficTracker({ blendMs = 1200, maxExtrapolateSec = 18 } = {}) {
  const entries = new Map();
  let motionUntil = 0;
  let frozenAt = null;

  function positionOf(entry, nowMs) {
    const elapsedSec = Math.max(0, Math.min(maxExtrapolateSec, (nowMs - entry.receivedAt) / 1000));
    const [predLat, predLon] = advancePosition(
      entry.pilot.lat,
      entry.pilot.lon,
      entry.pilot.heading,
      entry.pilot.groundspeed,
      elapsedSec,
    );
    const blendT = entry.hasFrom && blendMs > 0 ? Math.max(0, Math.min(1, (nowMs - entry.receivedAt) / blendMs)) : 1;
    if (blendT >= 1) {
      return { lat: predLat, lon: predLon, heading: entry.pilot.heading };
    }
    const ease = 1 - (1 - blendT) * (1 - blendT);
    return {
      lat: entry.fromLat + (predLat - entry.fromLat) * ease,
      lon: lerpLon(entry.fromLon, predLon, ease),
      heading: lerpAngle(entry.fromHeading, entry.pilot.heading, ease),
    };
  }

  function ingest(pilots, nowMs = Date.now()) {
    const nextKeys = new Set();
    motionUntil = 0;
    for (const pilot of pilots ?? []) {
      const key = `${pilot.cid}:${pilot.callsign}`;
      nextKeys.add(key);
      if (pilot.groundspeed >= 3) motionUntil = Math.max(motionUntil, nowMs + maxExtrapolateSec * 1000);
      const prev = entries.get(key);
      if (prev) {
        const cur = positionOf(prev, frozenAt ?? nowMs);
        // Only blend if the displacement is reasonable (< 0.5 deg); teleports snap cleanly.
        const jump = Math.hypot(pilot.lat - cur.lat, pilot.lon - cur.lon);
        if (jump < 0.5 && (jump > 0 || pilot.heading !== cur.heading)) {
          motionUntil = Math.max(motionUntil, nowMs + blendMs);
        }
        entries.set(key, {
          pilot,
          receivedAt: nowMs,
          hasFrom: jump < 0.5,
          fromLat: cur.lat,
          fromLon: cur.lon,
          fromHeading: cur.heading,
        });
      } else {
        entries.set(key, {
          pilot,
          receivedAt: nowMs,
          hasFrom: false,
          fromLat: pilot.lat,
          fromLon: pilot.lon,
          fromHeading: pilot.heading,
        });
      }
    }
    for (const key of entries.keys()) {
      if (!nextKeys.has(key)) entries.delete(key);
    }
    frozenAt = null;
  }

  function sample(nowMs = Date.now()) {
    const out = [];
    for (const entry of entries.values()) {
      const pos = positionOf(entry, frozenAt ?? nowMs);
      out.push({
        ...entry.pilot,
        lat: pos.lat,
        lon: pos.lon,
        heading: pos.heading,
      });
    }
    return out;
  }

  return {
    ingest,
    sample,
    hasMotion: (nowMs = Date.now()) => nowMs < motionUntil,
    get motionUntil() { return motionUntil; },
    freeze(nowMs = Date.now()) { frozenAt ??= nowMs; motionUntil = 0; },
    clear() { entries.clear(); frozenAt = null; motionUntil = 0; },
    get size() { return entries.size; },
  };
}

export function createTrafficPoller({
  getBounds,
  getCallsign,
  onUpdate,
  limit = 350,
  pollMs = 15_000,
} = {}) {
  const tracker = createTrafficTracker();
  let active = false;
  let timer = null;
  let debounceTimer = null;
  let stateTimer = null;
  let controller = null;
  let lastMeta = { count: 0, total: 0, updatedAt: null, stale: false, error: null };

  function clearTraffic(error = null) {
    clearTimeout(stateTimer);
    stateTimer = null;
    tracker.clear();
    lastMeta = { count: 0, total: 0, updatedAt: null, stale: false, error };
    onUpdate?.(tracker, lastMeta);
  }

  // Both maps start/stop their animation loops on updates, including while a fetch is stalled.
  function publish() {
    clearTimeout(stateTimer);
    const now = Date.now();
    const expires = lastMeta.updatedAt + TRAFFIC_MAX_AGE_MS;
    if (lastMeta.updatedAt == null || now >= expires) return clearTraffic('Traffic expired');
    const next = tracker.hasMotion(now) ? Math.min(tracker.motionUntil, expires) : expires;
    stateTimer = setTimeout(publish, next - now);
    onUpdate?.(tracker, lastMeta);
  }

  async function fetchNow() {
    if (!active || !getTrafficPrefs().enabled) return;
    const bounds = getBounds?.();
    if (!bounds) return;
    controller?.abort();
    const request = controller = new AbortController();
    const params = new URLSearchParams({
      west: bounds.west.toFixed(4),
      south: bounds.south.toFixed(4),
      east: bounds.east.toFixed(4),
      north: bounds.north.toFixed(4),
      limit: String(limit),
    });
    const callsign = getCallsign?.();
    if (callsign) params.set('callsign', callsign);
    try {
      const response = await fetch(`/api/vatsim/traffic?${params}`, {
        cache: 'no-store',
        signal: request.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (request.signal.aborted || !active || !getTrafficPrefs().enabled) return;
      if (!Number.isFinite(data.updatedAt) || !Array.isArray(data.pilots)) throw new Error('Invalid traffic feed');
      const now = Date.now();
      const updatedAt = Math.min(now, data.updatedAt);
      if (now - updatedAt >= TRAFFIC_MAX_AGE_MS) return clearTraffic('Traffic expired');
      if (data.stale || (lastMeta.stale && updatedAt <= lastMeta.updatedAt)) {
        // A cached response can only freeze existing targets, never revive or extend them.
        tracker.freeze(now);
        lastMeta = { ...lastMeta, stale: true };
      } else {
        tracker.ingest(data.pilots, updatedAt);
        lastMeta = { count: data.pilots.length, total: data.total ?? 0, updatedAt, stale: false, error: null };
      }
      publish();
    } catch (error) {
      if (request.signal.aborted || !active || !getTrafficPrefs().enabled) return;
      clearTraffic(error.message || 'Unavailable');
    }
  }

  function startTimer() {
    clearInterval(timer);
    timer = setInterval(() => { void fetchNow(); }, pollMs);
  }

  function stop() {
    const wasActive = active;
    active = false;
    clearInterval(timer);
    timer = null;
    clearTimeout(debounceTimer);
    debounceTimer = null;
    controller?.abort();
    controller = null;
    if (wasActive) clearTraffic();
  }

  function setActive(next) {
    const want = Boolean(next) && getTrafficPrefs().enabled;
    if (!want) {
      stop();
      return;
    }
    const wasActive = active;
    active = true;
    if (!wasActive) {
      startTimer();
      void fetchNow();
    }
  }

  function scheduleViewportRefresh() {
    if (!active || !getTrafficPrefs().enabled) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => { void fetchNow(); }, 350);
  }

  return {
    tracker,
    setActive,
    refreshNow: fetchNow,
    scheduleViewportRefresh,
    stop,
    get meta() { return lastMeta; },
  };
}
