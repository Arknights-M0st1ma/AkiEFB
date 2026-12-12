// Shared VATSIM Enroute CTR sector client: preferences, 5-minute entry predictor, deduplication, poller, and COM1 tuning.

export const VATSIM_CTR_PREFS_EVENT = 'akiefb:vatsim-ctr-prefs';
export const VATSIM_CTR_DATA_EVENT = 'akiefb:vatsim-ctr-data';

const STORAGE_CTR_ENABLED = 'akiefb-vatsim-ctr';
const DEG_TO_RAD = Math.PI / 180;
const MPS_TO_KT = 1.9438444924406048;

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

let ctrEnabledPref = readBool(STORAGE_CTR_ENABLED, false);

export function getCtrPrefs() {
  return { enabled: ctrEnabledPref };
}

export function setCtrPrefs(partial) {
  if (typeof partial?.enabled === 'boolean' && partial.enabled !== ctrEnabledPref) {
    ctrEnabledPref = partial.enabled;
    writeBool(STORAGE_CTR_ENABLED, ctrEnabledPref);
    if (typeof document !== 'undefined') {
      document.dispatchEvent(new CustomEvent(VATSIM_CTR_PREFS_EVENT, { detail: getCtrPrefs() }));
    }
  }
  return getCtrPrefs();
}

function wrapNear(lon, refLon) {
  let d = lon - refLon;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return refLon + d;
}

/** Ray-casting point-in-polygon test in lon/lat space, handling antimeridian wrapping around test lon. */
export function pointInRing(lon, lat, ring) {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = wrapNear(ring[i][0], lon);
    const yi = ring[i][1];
    const xj = wrapNear(ring[j][0], lon);
    const yj = ring[j][1];
    const crossesY = (yi > lat) !== (yj > lat);
    if (!crossesY) continue;
    const xIntersect = ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (lon < xIntersect) inside = !inside;
  }
  return inside;
}

function inSectorBounds(lon, lat, bounds) {
  if (!bounds) return true;
  if (lat < bounds.south - 0.5 || lat > bounds.north + 0.5) return false;
  if (bounds.west <= bounds.east) {
    // Handle standard and wide/antimeridian polygons safely.
    if (bounds.east - bounds.west > 180) return true;
    return lon >= bounds.west - 0.5 && lon <= bounds.east + 0.5;
  }
  return lon >= bounds.west - 0.5 || lon <= bounds.east + 0.5;
}

export function pointInSector(lon, lat, sector) {
  if (!sector || !Array.isArray(sector.polygons) || !sector.polygons.length) return false;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return false;
  if (!inSectorBounds(lon, lat, sector.bounds)) return false;
  return sector.polygons.some(ring => pointInRing(lon, lat, ring));
}

/** Project (lat, lon) forward along true track (deg) by distNm nautical miles. */
export function projectTrackPoint(lat, lon, trackDeg, distNm) {
  const rad = trackDeg * DEG_TO_RAD;
  const dLat = (distNm / 60) * Math.cos(rad);
  const cosLat = Math.max(0.05, Math.cos(lat * DEG_TO_RAD));
  const dLon = ((distNm / 60) * Math.sin(rad)) / cosLat;
  let nextLon = lon + dLon;
  if (nextLon > 180) nextLon -= 360;
  else if (nextLon < -180) nextLon += 360;
  const nextLat = Math.max(-89.9, Math.min(89.9, lat + dLat));
  return [nextLon, nextLat];
}

function approxDistNm(lat1, lon1, lat2, lon2) {
  const cosLat = Math.max(0.05, Math.cos(((lat1 + lat2) / 2) * DEG_TO_RAD));
  const dLat = (lat2 - lat1) * 60;
  const dLon = (wrapNear(lon2, lon1) - lon1) * 60 * cosLat;
  return Math.hypot(dLat, dLon);
}

/**
 * Sample a point at `advanceNm` forward along the active flight plan route starting from
 * the closest segment to the aircraft (if aircraft is within 25 NM of the active route).
 */
function samplePointAlongRoute(lat, lon, route, advanceNm) {
  if (!Array.isArray(route) || route.length < 2 || advanceNm <= 0) return null;
  const pts = route.filter(p => Number.isFinite(p?.lat) && Number.isFinite(p?.lon));
  if (pts.length < 2) return null;

  let bestSeg = -1;
  let bestT = 0;
  let bestDist = 25; // Only follow route if aircraft is reasonably on-course (< 25 NM cross-track).

  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i];
    const b = pts[i + 1];
    const cosLat = Math.max(0.05, Math.cos(lat * DEG_TO_RAD));
    const ax = (wrapNear(a.lon, lon) - lon) * 60 * cosLat;
    const ay = (a.lat - lat) * 60;
    const bx = (wrapNear(b.lon, lon) - lon) * 60 * cosLat;
    const by = (b.lat - lat) * 60;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, (-ax * dx - ay * dy) / lenSq)) : 0;
    const dist = Math.hypot(ax + dx * t, ay + dy * t);
    if (dist < bestDist) {
      bestDist = dist;
      bestSeg = i;
      bestT = t;
    }
  }
  if (bestSeg < 0) return null;

  let remaining = advanceNm;
  let segIdx = bestSeg;
  let curLat = pts[segIdx].lat + (pts[segIdx + 1].lat - pts[segIdx].lat) * bestT;
  let curLon = wrapNear(pts[segIdx].lon, lon)
    + (wrapNear(pts[segIdx + 1].lon, pts[segIdx].lon) - pts[segIdx].lon) * bestT;

  while (segIdx < pts.length - 1) {
    const next = pts[segIdx + 1];
    const segRemain = approxDistNm(curLat, curLon, next.lat, next.lon);
    if (remaining <= segRemain && segRemain > 1e-4) {
      const f = remaining / segRemain;
      const outLat = curLat + (next.lat - curLat) * f;
      let outLon = curLon + (wrapNear(next.lon, curLon) - curLon) * f;
      if (outLon > 180) outLon -= 360;
      else if (outLon < -180) outLon += 360;
      return [outLon, outLat];
    }
    remaining -= segRemain;
    curLat = next.lat;
    curLon = next.lon;
    segIdx += 1;
  }
  return null;
}

/**
 * Predict whether an airborne aircraft will enter an active online VATSIM CTR sector within `lookAheadSec` (default 5 minutes).
 * Excludes sectors the aircraft is already inside.
 */
export function predictCtrEntry(aircraft, sectors, route = [], {
  lookAheadSec = 300,
  minGroundSpeedKt = 60,
  steps = 5,
} = {}) {
  if (!aircraft || !Array.isArray(sectors) || !sectors.length) return null;
  if (aircraft.onGround || aircraft.paused || aircraft.replay) return null;
  const lat = Number(aircraft.lat ?? aircraft.latitude);
  const lon = Number(aircraft.lon ?? aircraft.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const gsKt = Number.isFinite(aircraft.groundSpeedKt)
    ? aircraft.groundSpeedKt
    : (Number.isFinite(aircraft.groundSpeedMps) ? aircraft.groundSpeedMps * MPS_TO_KT : NaN);
  if (!Number.isFinite(gsKt) || gsKt < minGroundSpeedKt) return null;

  const trackDeg = Number.isFinite(aircraft.trackDeg)
    ? aircraft.trackDeg
    : Number(aircraft.trueHeadingDeg ?? aircraft.heading);
  if (!Number.isFinite(trackDeg)) return null;

  // Identify sectors the aircraft is ALREADY inside so we never alert for the current sector.
  const currentKeys = new Set();
  for (const sector of sectors) {
    if (pointInSector(lon, lat, sector)) {
      currentKeys.add(sector.id || `${sector.callsign}:${sector.frequency}`);
    }
  }

  const candidates = sectors.filter(s => !currentKeys.has(s.id || `${s.callsign}:${s.frequency}`));
  if (!candidates.length) return null;

  // Sample forward from 1..steps minutes along both current ground track and active route leg.
  const stepCount = Math.max(1, Math.round(steps));
  for (let i = 1; i <= stepCount; i += 1) {
    const etaSec = (lookAheadSec * i) / stepCount;
    const distNm = (gsKt * etaSec) / 3600;
    const probes = [projectTrackPoint(lat, lon, trackDeg, distNm)];
    const routeProbe = samplePointAlongRoute(lat, lon, route, distNm);
    if (routeProbe) probes.push(routeProbe);

    for (const [probeLon, probeLat] of probes) {
      for (const sector of candidates) {
        if (pointInSector(probeLon, probeLat, sector)) {
          return {
            sector,
            etaSec: Math.round(etaSec),
            etaMinutes: Math.max(1, Math.round(etaSec / 60)),
            probePoint: [probeLon, probeLat],
          };
        }
      }
    }
  }
  return null;
}

/**
 * Stateful deduplicator ensuring the 5-minute CTR entry popup fires at most once per sector entry.
 */
export class CtrEntryAlertTracker {
  constructor({ lookAheadSec = 300, cooldownMs = 15 * 60_000 } = {}) {
    this.lookAheadSec = lookAheadSec;
    this.cooldownMs = cooldownMs;
    this.alertedAt = new Map(); // sectorKey -> timestamp ms
    this.activeKeys = new Set();
  }

  reset() {
    this.alertedAt.clear();
    this.activeKeys.clear();
  }

  observe(aircraft, sectors, route = [], nowMs = Date.now()) {
    if (!aircraft || aircraft.onGround || aircraft.paused || aircraft.replay) {
      if (aircraft?.onGround) {
        this.alertedAt.clear();
        this.activeKeys.clear();
      }
      return null;
    }
    if (!Array.isArray(sectors) || !sectors.length) return null;

    // Expire stale cooldowns once outside both current sector and look-ahead.
    for (const [key, ts] of this.alertedAt.entries()) {
      if (nowMs - ts >= this.cooldownMs) this.alertedAt.delete(key);
    }

    const prediction = predictCtrEntry(aircraft, sectors, route, { lookAheadSec: this.lookAheadSec });
    if (!prediction) return null;

    const key = prediction.sector.id || `${prediction.sector.callsign}:${prediction.sector.frequency}`;
    const lastAlert = this.alertedAt.get(key);
    if (lastAlert != null && nowMs - lastAlert < this.cooldownMs) {
      return null;
    }
    this.alertedAt.set(key, nowMs);
    this.activeKeys.add(key);
    return {
      ...prediction,
      key,
      triggeredAtMs: nowMs,
    };
  }
}

/** Format centered English entry prompt: "Entering XXX_CTR Airspace (132.450)". */
export function formatCtrEntryTitle(sector) {
  if (!sector) return '';
  return `Entering ${sector.callsign} Airspace (${sector.frequency})`;
}

/**
 * 5-minute CTR boundary entry alerts run independently of the MAP polygon layer toggle
 * whenever the aircraft is actively airborne.
 */
export function shouldRunCtrEntryAlerts(sample) {
  return Boolean(sample && !sample.onGround && !sample.paused && !sample.replay);
}

/** Request the AkiEFB backend to tune simulator COM1 Standby frequency. */
export async function tuneCom1Standby(frequency, fetcher = fetch) {
  const response = await fetcher('/api/radio/com1-standby', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify({ frequency }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.ok !== true) {
    throw new Error(data?.error || (response.ok ? 'COM1 tuning was not confirmed' : `COM1 tune failed (HTTP ${response.status})`));
  }
  return data;
}

// Singleton shared CTR poller so MAP overlay and global 5-min alert share one network feed.
let sharedSectors = [];
let sharedUpdatedAt = null;
let sharedTimer = null;
let sharedInflight = null;
let sharedSubscribers = 0;

export function getCachedCtrSectors() {
  return { sectors: sharedSectors, updatedAt: sharedUpdatedAt };
}

export async function refreshCtrSectors() {
  if (sharedInflight) return sharedInflight;
  sharedInflight = (async () => {
    try {
      const response = await fetch('/api/vatsim/ctr', { cache: 'no-store' });
      if (!response.ok) return sharedSectors;
      const data = await response.json();
      sharedSectors = Array.isArray(data.sectors) ? data.sectors : [];
      sharedUpdatedAt = data.updatedAt ?? Date.now();
      if (typeof document !== 'undefined') {
        document.dispatchEvent(new CustomEvent(VATSIM_CTR_DATA_EVENT, {
          detail: { sectors: sharedSectors, updatedAt: sharedUpdatedAt },
        }));
      }
      return sharedSectors;
    } catch {
      return sharedSectors;
    } finally {
      sharedInflight = null;
    }
  })();
  return sharedInflight;
}

export function subscribeCtrFeed(pollMs = 30_000) {
  sharedSubscribers += 1;
  if (sharedSubscribers === 1) {
    void refreshCtrSectors();
    sharedTimer = setInterval(() => { void refreshCtrSectors(); }, pollMs);
  }
  return () => {
    sharedSubscribers = Math.max(0, sharedSubscribers - 1);
    if (sharedSubscribers === 0 && sharedTimer) {
      clearInterval(sharedTimer);
      sharedTimer = null;
    }
  };
}
