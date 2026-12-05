// Shared VATSIM V3 traffic preferences, label formatting, smooth interpolation, and viewport poller.

export const VATSIM_PREFS_EVENT = 'akiefb:vatsim-prefs';

const STORAGE_ENABLED = 'akiefb-vatsim-traffic';
const STORAGE_DETAILED = 'akiefb-vatsim-detailed';
const DEG_TO_RAD = Math.PI / 180;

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
  const gs = Number(pilot?.groundspeed);
  const alt = Number(pilot?.altitude);
  if (!Number.isFinite(gs)) return false;
  if (Number.isFinite(groundElevationFt) && Number.isFinite(alt)) {
    return gs <= 45 && alt <= groundElevationFt + 500;
  }
  // Fixed-wing airborne traffic flies well above 40 kt; capping at 14,500 ft covers
  // high-elevation airports (e.g. KDEN, MMMX, SLLP) without hiding paused cruise aircraft.
  return gs <= 40 && (!Number.isFinite(alt) || alt <= 14500);
}

export function formatTrafficAltitude(altitudeFt) {
  const alt = Number(altitudeFt);
  if (!Number.isFinite(alt)) return '—';
  if (alt >= 18000) return `FL${String(Math.round(alt / 100)).padStart(3, '0')}`;
  if (alt >= 1000) return `${Math.round(alt / 100) * 100}ft`;
  return `${Math.max(0, Math.round(alt))}ft`;
}

export function formatTrafficLabel(pilot, detailed = false, { surface = false } = {}) {
  const alt = formatTrafficAltitude(pilot.altitude);
  const primary = pilot.callsign;
  if (!detailed) return { primary, details: surface ? [] : [alt] };
  const details = [];
  const line2 = [
    alt,
    pilot.aircraft || '',
    Number.isFinite(pilot.groundspeed) ? `${pilot.groundspeed}kt` : '',
    Number.isFinite(pilot.heading) ? `${String(pilot.heading).padStart(3, '0')}°` : '',
  ].filter(Boolean).join(' · ');
  if (line2) details.push(line2);
  const routePart = pilot.departure || pilot.arrival ? `${pilot.departure || '—'} → ${pilot.arrival || '—'}` : '';
  const line3 = [routePart, pilot.transponder ? `SQ ${pilot.transponder}` : ''].filter(Boolean).join(' · ');
  if (line3) details.push(line3);
  return { primary, details };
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
    for (const pilot of pilots ?? []) {
      const key = `${pilot.cid}:${pilot.callsign}`;
      nextKeys.add(key);
      const prev = entries.get(key);
      if (prev) {
        const cur = positionOf(prev, nowMs);
        // Only blend if the displacement is reasonable (< 0.5 deg); teleports snap cleanly.
        const jump = Math.hypot(pilot.lat - cur.lat, pilot.lon - cur.lon);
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
  }

  function sample(nowMs = Date.now()) {
    const out = [];
    for (const entry of entries.values()) {
      const pos = positionOf(entry, nowMs);
      out.push({
        ...entry.pilot,
        lat: pos.lat,
        lon: pos.lon,
        heading: pos.heading,
      });
    }
    return out;
  }

  function hasMotion() {
    for (const entry of entries.values()) {
      if (entry.pilot.groundspeed >= 3) return true;
    }
    return false;
  }

  return {
    ingest,
    sample,
    hasMotion,
    clear: () => entries.clear(),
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
  let controller = null;
  let lastMeta = { count: 0, total: 0, updatedAt: null, error: null };

  async function fetchNow() {
    if (!active || !getTrafficPrefs().enabled) return;
    const bounds = getBounds?.();
    if (!bounds) return;
    controller?.abort();
    controller = new AbortController();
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
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!active || !getTrafficPrefs().enabled) return;
      tracker.ingest(data.pilots ?? [], Date.now());
      lastMeta = { count: data.count ?? 0, total: data.total ?? 0, updatedAt: data.updatedAt ?? null, error: null };
      onUpdate?.(tracker, lastMeta);
    } catch (error) {
      if (error?.name === 'AbortError') return;
      lastMeta = { ...lastMeta, error: error.message || 'Unavailable' };
      onUpdate?.(tracker, lastMeta);
    }
  }

  function startTimer() {
    clearInterval(timer);
    timer = setInterval(() => { void fetchNow(); }, pollMs);
  }

  function stop() {
    active = false;
    clearInterval(timer);
    timer = null;
    clearTimeout(debounceTimer);
    debounceTimer = null;
    controller?.abort();
    controller = null;
  }

  function setActive(next) {
    const want = Boolean(next) && getTrafficPrefs().enabled;
    if (!want) {
      stop();
      if (!getTrafficPrefs().enabled) {
        tracker.clear();
        lastMeta = { count: 0, total: 0, updatedAt: null, error: null };
        onUpdate?.(tracker, lastMeta);
      }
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
