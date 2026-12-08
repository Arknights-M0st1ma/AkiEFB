// Live VATSIM V3 pilot traffic feed with 15-second caching, spatial filtering, and self-filtering.
export const VATSIM_DATA_URL = 'https://data.vatsim.net/v3/vatsim-data.json';

const finite = Number.isFinite;

function normalizeAircraftType(plan) {
  if (!plan || typeof plan !== 'object') return '';
  const short = typeof plan.aircraft_short === 'string' ? plan.aircraft_short.trim().toUpperCase() : '';
  if (short && /^[A-Z0-9]{2,6}$/u.test(short)) return short;
  const raw = typeof plan.aircraft_faa === 'string' ? plan.aircraft_faa : typeof plan.aircraft === 'string' ? plan.aircraft : '';
  const cleaned = raw.trim().toUpperCase().replace(/^[HJLMS]\//u, '').split('/')[0].split('-')[0].trim();
  return /^[A-Z0-9]{2,6}$/u.test(cleaned) ? cleaned : '';
}

function normalizeCallsign(value) {
  return typeof value === 'string' ? value.trim().toUpperCase().replace(/[^A-Z0-9_-]/gu, '') : '';
}

function parseVatsimControllers(data, fallbackTimestamp = Date.now()) {
  const rawControllers = Array.isArray(data?.controllers) ? data.controllers : [];
  const controllers = [];
  for (const c of rawControllers) {
    if (!c || typeof c !== 'object') continue;
    const callsign = normalizeCallsign(c.callsign);
    if (!callsign) continue;
    const cid = Number.isSafeInteger(Number(c.cid)) ? Number(c.cid) : 0;
    const frequency = typeof c.frequency === 'string' ? c.frequency.trim() : String(c.frequency ?? '').trim();
    const facility = Number.isInteger(Number(c.facility)) ? Number(c.facility) : -1;
    const rating = Number.isInteger(Number(c.rating)) ? Number(c.rating) : 0;
    const visualRange = finite(Number(c.visual_range)) ? Number(c.visual_range) : 0;
    const textAtis = Array.isArray(c.text_atis)
      ? c.text_atis.map(line => String(line ?? '').trim()).filter(Boolean)
      : (typeof c.text_atis === 'string' && c.text_atis.trim() ? [c.text_atis.trim()] : []);
    const lastUpdated = Date.parse(c.last_updated);
    const logonTime = Date.parse(c.logon_time);
    controllers.push({
      cid,
      callsign,
      name: typeof c.name === 'string' ? c.name.trim() : '',
      frequency,
      facility,
      rating,
      visualRange,
      textAtis,
      lastUpdated: finite(lastUpdated) ? lastUpdated : fallbackTimestamp,
      logonTime: finite(logonTime) ? logonTime : null,
    });
  }
  return controllers;
}

export function parseVatsimPilots(data, fallbackTimestamp = Date.now()) {
  const feedUpdated = Date.parse(data?.general?.update_timestamp);
  const updatedAt = finite(feedUpdated) ? feedUpdated : fallbackTimestamp;
  const rawPilots = Array.isArray(data?.pilots) ? data.pilots : [];
  const pilots = [];
  for (const p of rawPilots) {
    if (!p || typeof p !== 'object') continue;
    const lat = Number(p.latitude);
    const lon = Number(p.longitude);
    const callsign = normalizeCallsign(p.callsign);
    if (!callsign || !finite(lat) || !finite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const cid = Number.isSafeInteger(Number(p.cid)) ? Number(p.cid) : 0;
    const altitude = finite(Number(p.altitude)) ? Math.round(Number(p.altitude)) : 0;
    const groundspeed = finite(Number(p.groundspeed)) ? Math.max(0, Math.round(Number(p.groundspeed))) : 0;
    const headingRaw = Number(p.heading);
    const heading = finite(headingRaw) ? ((Math.round(headingRaw) % 360) + 360) % 360 : 0;
    const transponder = typeof p.transponder === 'string' ? p.transponder.trim() : '';
    const fp = p.flight_plan && typeof p.flight_plan === 'object' ? p.flight_plan : null;
    const departure = typeof fp?.departure === 'string' ? fp.departure.trim().toUpperCase() : '';
    const arrival = typeof fp?.arrival === 'string' ? fp.arrival.trim().toUpperCase() : '';
    const alternate = typeof fp?.alternate === 'string' ? fp.alternate.trim().toUpperCase() : '';
    const flightRules = typeof fp?.flight_rules === 'string' ? fp.flight_rules.trim().toUpperCase() : '';
    const filedAltitude = typeof fp?.altitude === 'string' ? fp.altitude.trim().toUpperCase() : '';
    const route = typeof fp?.route === 'string' ? fp.route.trim().slice(0, 240) : '';
    const aircraft = normalizeAircraftType(fp);
    const pilotUpdated = Date.parse(p.last_updated);
    pilots.push({
      cid,
      callsign,
      name: typeof p.name === 'string' ? p.name.trim() : '',
      lat,
      lon,
      altitude,
      groundspeed,
      heading,
      transponder,
      aircraft,
      departure,
      arrival,
      alternate,
      flightRules,
      filedAltitude,
      route,
      lastUpdated: finite(pilotUpdated) ? pilotUpdated : updatedAt,
    });
  }
  const controllers = parseVatsimControllers(data, updatedAt);
  return { updatedAt, pilots, controllers };
}

function inLonBounds(lon, west, east) {
  return west <= east ? (lon >= west && lon <= east) : (lon >= west || lon <= east);
}

function centerLon(west, east) {
  if (west <= east) return (west + east) / 2;
  const span = (180 - west) + (east + 180);
  let mid = west + span / 2;
  if (mid > 180) mid -= 360;
  return mid;
}

export function createVatsimTraffic({
  fetcher = fetch,
  url = VATSIM_DATA_URL,
  ttlMs = 15_000,
  staleGraceMs = 90_000,
  now = Date.now,
} = {}) {
  let cache = null;
  let fetchedAt = 0;
  let inflight = null;

  async function loadSnapshot() {
    const t = now();
    if (cache && t - fetchedAt < ttlMs) return { ...cache, stale: false };
    inflight ??= (async () => {
      const response = await fetcher(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'AkiEFB' },
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) throw new Error(`VATSIM data feed returned HTTP ${response.status}`);
      const json = await response.json();
      const parsed = parseVatsimPilots(json, now());
      cache = parsed;
      fetchedAt = now();
      return { ...parsed, stale: false };
    })().finally(() => { inflight = null; });
    try {
      return await inflight;
    } catch (error) {
      if (cache && now() - fetchedAt < staleGraceMs) return { ...cache, stale: true };
      throw error;
    }
  }

  async function query({ west, south, east, north, excludeCid, excludeCallsign, limit = 400 } = {}) {
    const snapshot = await loadSnapshot();
    const hasBbox = [west, south, east, north].every(finite);
    const cidStr = typeof excludeCid === 'number' ? String(excludeCid) : String(excludeCid ?? '').trim();
    const cidNum = /^\d{1,10}$/u.test(cidStr) ? Number(cidStr) : null;
    const selfCallsign = cidNum == null ? normalizeCallsign(excludeCallsign) : '';
    const maxPilots = Math.max(1, Math.min(600, Number.isFinite(Number(limit)) ? Math.round(Number(limit)) : 400));

    const filtered = [];
    for (const p of snapshot.pilots) {
      if (cidNum != null && p.cid === cidNum) continue;
      if (selfCallsign && p.callsign === selfCallsign) continue;
      if (hasBbox) {
        if (p.lat < south || p.lat > north) continue;
        if (!inLonBounds(p.lon, west, east)) continue;
      }
      filtered.push(p);
    }

    let pilots = filtered;
    let truncated = false;
    if (filtered.length > maxPilots) {
      truncated = true;
      const cLat = hasBbox ? (south + north) / 2 : 0;
      const cLon = hasBbox ? centerLon(west, east) : 0;
      pilots = filtered.slice().sort((a, b) => {
        const aDist = Math.hypot(a.lat - cLat, a.lon - cLon);
        const bDist = Math.hypot(b.lat - cLat, b.lon - cLon);
        return aDist - bDist;
      }).slice(0, maxPilots);
    }

    return {
      updatedAt: snapshot.updatedAt,
      stale: Boolean(snapshot.stale),
      total: snapshot.pilots.length,
      count: pilots.length,
      truncated,
      selfFilter: cidNum != null ? 'cid' : (selfCallsign ? 'callsign' : 'none'),
      pilots,
    };
  }

  return { query, getSnapshot: loadSnapshot, clearCache: () => { cache = null; fetchedAt = 0; } };
}
