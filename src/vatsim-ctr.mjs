// VATSIM Enroute Control (CTR) sector boundary resolver and live controller matcher.
// Strictly scoped to enroute CTR (and oceanic/UIR FSS enroute) facilities — DEL, GND, TWR, APP are explicitly excluded.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { parseComFrequency } from './radio-tune.mjs';

export const VATSPY_BOUNDARIES_URL = 'https://raw.githubusercontent.com/vatsimnetwork/vatspy-data-project/master/Boundaries.geojson';
export const VATSPY_DAT_URL = 'https://raw.githubusercontent.com/vatsimnetwork/vatspy-data-project/master/VATSpy.dat';

const EXCLUDED_SUFFIX_RE = /(?:_DEL|_GND|_TWR|_APP|_DEP|_ATIS|_OBS|_SUP|_ADM|_RMP|_FMP|_TMU|_I)$/u;
const ENROUTE_SUFFIX_RE = /(?:_CTR|_FSS)$/u;

/**
 * Strict enroute CTR controller gate.
 * Explicitly excludes Delivery (2), Ground (3), Tower (4), Approach/Departure (5), Observer (0),
 * ATIS/SUP/ADM callsigns, and non-VHF/unicom frequencies (e.g. 199.998).
 */
export function isEnrouteCtrController(controller) {
  if (!controller || typeof controller !== 'object') return false;
  const callsign = String(controller.callsign ?? '').trim().toUpperCase();
  if (!callsign) return false;
  if (EXCLUDED_SUFFIX_RE.test(callsign) || callsign.includes('_ATIS')) return false;

  const facility = Number(controller.facility);
  // Explicitly reject OBS(0), DEL(2), GND(3), TWR(4), APP(5).
  if (Number.isInteger(facility) && [0, 2, 3, 4, 5].includes(facility)) return false;

  // Accept VATSIM facility 6 (CTR) or enroute FSS (facility 1 with _FSS), or explicit _CTR/_FSS when facility omitted.
  const isCtrFacility = facility === 6;
  const isFssEnroute = facility === 1 && callsign.endsWith('_FSS');
  const hasEnrouteSuffix = ENROUTE_SUFFIX_RE.test(callsign);
  if (!isCtrFacility && !isFssEnroute && !(Number.isNaN(facility) && hasEnrouteSuffix)) {
    return false;
  }
  if (!hasEnrouteSuffix) return false;

  // Reject unicom 199.998 and any non-VHF airband frequency.
  try {
    parseComFrequency(controller.frequency);
  } catch {
    return false;
  }
  return true;
}

/** Parse [FIRs] and [UIRs] sections of VATSpy.dat into callsign-prefix -> FIR boundary mappings. */
export function parseVatspyDat(text) {
  const firByPrefix = new Map(); // normalized prefix -> { firId, name, icao }
  const firByIcao = new Map();   // ICAO -> { firId, name }
  const uirByCode = new Map();   // UIR code -> { name, firIds: string[] }

  let section = '';
  for (const rawLine of String(text ?? '').split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      section = line.slice(1, -1).trim().toUpperCase();
      continue;
    }
    const parts = line.split('|').map(s => s.trim());
    if (section === 'FIRS' && parts.length >= 2) {
      const icao = parts[0].toUpperCase();
      const name = parts[1] || icao;
      const prefix = (parts[2] || '').toUpperCase();
      const boundary = (parts[3] || icao).toUpperCase();
      if (prefix && !firByPrefix.has(prefix)) {
        firByPrefix.set(prefix, { firId: boundary, name, icao });
      }
      if (icao && !firByIcao.has(icao)) {
        firByIcao.set(icao, { firId: boundary, name, icao });
      }
    } else if (section === 'UIRS' && parts.length >= 3) {
      const code = parts[0].toUpperCase();
      const name = parts[1] || code;
      const firIds = parts[2].split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
      if (code && firIds.length) {
        uirByCode.set(code, { name, firIds });
      }
    }
  }
  return { firByPrefix, firByIcao, uirByCode };
}

function roundCoord(value) {
  return Math.round(value * 1000) / 1000;
}

function ringBounds(ring) {
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const [lon, lat] of ring) {
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  return { west, south, east, north };
}

function extractPolygonsFromGeometry(geometry) {
  if (!geometry || !Array.isArray(geometry.coordinates)) return [];
  const rawPolygons = geometry.type === 'Polygon'
    ? [geometry.coordinates]
    : geometry.type === 'MultiPolygon'
      ? geometry.coordinates
      : [];
  const polygons = [];
  for (const poly of rawPolygons) {
    if (!Array.isArray(poly) || !poly.length) continue;
    // Keep outer ring (index 0) rounded to 0.001 deg (~110 m) for fast transfer & rendering.
    const outer = poly[0];
    if (!Array.isArray(outer) || outer.length < 3) continue;
    const cleaned = [];
    for (const pt of outer) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const lon = Number(pt[0]);
      const lat = Number(pt[1]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      const rLon = roundCoord(lon);
      const rLat = roundCoord(lat);
      const prev = cleaned.at(-1);
      if (prev && prev[0] === rLon && prev[1] === rLat) continue;
      cleaned.push([rLon, rLat]);
    }
    if (cleaned.length >= 3) polygons.push(cleaned);
  }
  return polygons;
}

/** Parse VATSpy Boundaries.geojson into an indexed Map<id, { id, oceanic, labelAt, polygons, bounds }>. */
export function parseVatspyBoundaries(geojson) {
  const byId = new Map();
  const features = Array.isArray(geojson?.features) ? geojson.features : [];
  for (const feature of features) {
    const props = feature?.properties ?? {};
    const id = String(props.id ?? '').trim().toUpperCase();
    if (!id) continue;
    const polygons = extractPolygonsFromGeometry(feature.geometry);
    if (!polygons.length) continue;
    let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
    for (const ring of polygons) {
      const b = ringBounds(ring);
      if (b.west < west) west = b.west;
      if (b.east > east) east = b.east;
      if (b.south < south) south = b.south;
      if (b.north > north) north = b.north;
    }
    const labelLon = Number(props.label_lon);
    const labelLat = Number(props.label_lat);
    const labelAt = Number.isFinite(labelLon) && Number.isFinite(labelLat)
      ? [roundCoord(labelLon), roundCoord(labelLat)]
      : [roundCoord((west + east) / 2), roundCoord((south + north) / 2)];
    byId.set(id, {
      id,
      oceanic: props.oceanic === '1' || props.oceanic === 1 || props.oceanic === true,
      labelAt,
      bounds: { west, south, east, north },
      polygons,
    });
  }
  return byId;
}

/**
 * Resolve a live CTR/FSS controller callsign to its VATSpy FIR/UIR boundary polygons.
 * Handles direct prefixes (ZBPE_CTR), subsectors (HAAA_1_CTR, ZBPE_N_CTR, LON_SC_CTR),
 * 3-letter North American ARTCC prefixes (BOS_CTR, SLC_44_CTR), and UIRs (EURM_FSS).
 */
export function resolveControllerBoundaries(callsign, dataset) {
  if (!callsign || !dataset) return null;
  const { boundaries, firByPrefix, firByIcao, uirByCode } = dataset;
  const upper = String(callsign).trim().toUpperCase();
  const base = upper.replace(ENROUTE_SUFFIX_RE, '');
  if (!base) return null;

  const parts = base.split('_').filter(Boolean);
  const candidates = [];
  // Try full base down to leading prefix (e.g. LON_SC -> LON, ZBPE_01 -> ZBPE, EGTT_N -> EGTT).
  for (let len = parts.length; len >= 1; len -= 1) {
    const joined = parts.slice(0, len).join('_');
    candidates.push(joined);
    if (len > 1) candidates.push(parts.slice(0, len).join('-'));
  }

  // 1. Exact FIR prefix match (most specific, handles sub-FIRs like LON_SC -> EGTT-SC or ZBPE_N -> ZBPE).
  for (const key of candidates) {
    const mapped = firByPrefix?.get(key);
    if (mapped) {
      const b = boundaries.get(mapped.firId) || boundaries.get(mapped.icao);
      if (b) return { firId: b.id, firName: mapped.name, oceanic: b.oceanic, labelAt: b.labelAt, bounds: b.bounds, polygons: b.polygons };
    }
  }

  // 2. Direct boundary ID or FIR ICAO match (e.g. ZBPE, EFHK->EFIN, LUUU, CZVR).
  for (const key of candidates) {
    const direct = boundaries.get(key);
    if (direct) {
      const info = firByIcao?.get(key);
      return { firId: direct.id, firName: info?.name || direct.id, oceanic: direct.oceanic, labelAt: direct.labelAt, bounds: direct.bounds, polygons: direct.polygons };
    }
    const icaoInfo = firByIcao?.get(key);
    if (icaoInfo) {
      const b = boundaries.get(icaoInfo.firId);
      if (b) return { firId: b.id, firName: icaoInfo.name, oceanic: b.oceanic, labelAt: b.labelAt, bounds: b.bounds, polygons: b.polygons };
    }
  }

  // 3. UIR match (e.g. EURM_FSS -> union of member FIR polygons).
  for (const key of candidates) {
    const uir = uirByCode?.get(key);
    if (!uir) continue;
    const polygons = [];
    let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
    let labelAt = null;
    for (const memberId of uir.firIds) {
      const b = boundaries.get(memberId);
      if (!b) continue;
      polygons.push(...b.polygons);
      if (b.bounds.west < west) west = b.bounds.west;
      if (b.bounds.east > east) east = b.bounds.east;
      if (b.bounds.south < south) south = b.bounds.south;
      if (b.bounds.north > north) north = b.bounds.north;
      if (!labelAt) labelAt = b.labelAt;
    }
    if (polygons.length) {
      return {
        firId: key,
        firName: uir.name,
        oceanic: false,
        labelAt: [roundCoord((west + east) / 2), roundCoord((south + north) / 2)],
        bounds: { west, south, east, north },
        polygons,
      };
    }
  }

  return null;
}

/** Match live VATSIM controllers against the FIR/UIR dataset, strictly returning online CTR sectors only. */
export function matchOnlineCtrSectors(controllers, dataset) {
  const sectors = [];
  for (const c of controllers ?? []) {
    if (!isEnrouteCtrController(c)) continue;
    const freq = parseComFrequency(c.frequency);
    const resolved = resolveControllerBoundaries(c.callsign, dataset);
    if (!resolved || !resolved.polygons.length) continue;
    sectors.push({
      id: `${c.callsign}:${freq.formatted}`,
      callsign: c.callsign,
      frequency: freq.formatted,
      freqHz: freq.hz,
      freqKhz: freq.khz,
      facility: c.facility,
      name: c.name || '',
      cid: c.cid || 0,
      firId: resolved.firId,
      firName: resolved.firName || resolved.firId,
      oceanic: Boolean(resolved.oceanic),
      textAtis: Array.isArray(c.textAtis) ? c.textAtis : [],
      labelAt: resolved.labelAt,
      bounds: resolved.bounds,
      polygons: resolved.polygons,
      lastUpdated: c.lastUpdated ?? null,
    });
  }
  return sectors;
}

export function createVatsimCtr({
  getSnapshot,
  fetcher = fetch,
  boundariesUrl = VATSPY_BOUNDARIES_URL,
  datUrl = VATSPY_DAT_URL,
  cacheDirectory = null,
  boundaryTtlMs = 24 * 3600_000,
  now = Date.now,
} = {}) {
  let dataset = null;
  let datasetLoadedAt = 0;
  let datasetInflight = null;

  async function readDiskCache() {
    if (!cacheDirectory) return null;
    try {
      const [rawGeo, rawDat] = await Promise.all([
        readFile(new URL('vatspy-boundaries.geojson', cacheDirectory), 'utf8'),
        readFile(new URL('vatspy.dat', cacheDirectory), 'utf8'),
      ]);
      const boundaries = parseVatspyBoundaries(JSON.parse(rawGeo));
      const { firByPrefix, firByIcao, uirByCode } = parseVatspyDat(rawDat);
      if (boundaries.size > 0) {
        return { boundaries, firByPrefix, firByIcao, uirByCode, source: 'cache' };
      }
    } catch { /* Cache missing or invalid; will fetch fresh. */ }
    return null;
  }

  async function writeDiskCache(rawGeo, rawDat) {
    if (!cacheDirectory) return;
    try {
      await mkdir(cacheDirectory, { recursive: true });
      const geoTmp = new URL(`vatspy-boundaries.${process.pid}.${Date.now()}.tmp`, cacheDirectory);
      const datTmp = new URL(`vatspy.${process.pid}.${Date.now()}.tmp`, cacheDirectory);
      await writeFile(geoTmp, rawGeo, 'utf8');
      await rename(geoTmp, new URL('vatspy-boundaries.geojson', cacheDirectory));
      await writeFile(datTmp, rawDat, 'utf8');
      await rename(datTmp, new URL('vatspy.dat', cacheDirectory));
    } catch { /* Non-fatal disk cache failure. */ }
  }

  async function loadDataset() {
    const t = now();
    if (dataset && t - datasetLoadedAt < boundaryTtlMs) return dataset;
    if (!dataset) {
      const disk = await readDiskCache();
      if (disk) {
        dataset = disk;
        datasetLoadedAt = t - boundaryTtlMs + 60_000; // Refresh asynchronously after first minute if stale.
      }
    }
    datasetInflight ??= (async () => {
      try {
        const [geoRes, datRes] = await Promise.all([
          fetcher(boundariesUrl, { headers: { Accept: 'application/json', 'User-Agent': 'AkiEFB' }, signal: AbortSignal.timeout(15_000) }),
          fetcher(datUrl, { headers: { Accept: 'text/plain', 'User-Agent': 'AkiEFB' }, signal: AbortSignal.timeout(15_000) }),
        ]);
        if (!geoRes.ok || !datRes.ok) {
          throw new Error(`VATSpy boundary fetch failed (${geoRes.status}/${datRes.status})`);
        }
        const [rawGeo, rawDat] = await Promise.all([geoRes.text(), datRes.text()]);
        const boundaries = parseVatspyBoundaries(JSON.parse(rawGeo));
        const { firByPrefix, firByIcao, uirByCode } = parseVatspyDat(rawDat);
        if (boundaries.size > 0) {
          dataset = { boundaries, firByPrefix, firByIcao, uirByCode, source: 'vatspy' };
          datasetLoadedAt = now();
          void writeDiskCache(rawGeo, rawDat);
        }
      } catch (error) {
        if (!dataset) throw error;
      }
      return dataset;
    })().finally(() => { datasetInflight = null; });

    // If we already have a disk/memory dataset, return it immediately while refresh completes.
    if (dataset) return dataset;
    return datasetInflight;
  }

  async function query() {
    const [snapshot, ds] = await Promise.all([getSnapshot(), loadDataset()]);
    const sectors = matchOnlineCtrSectors(snapshot.controllers ?? [], ds);
    return {
      updatedAt: snapshot.updatedAt,
      stale: Boolean(snapshot.stale),
      count: sectors.length,
      sectors,
    };
  }

  return {
    query,
    clearCache: () => { dataset = null; datasetLoadedAt = 0; },
  };
}
