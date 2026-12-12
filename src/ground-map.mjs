// Airport map data: Little Navmap runways and stands plus an optional airport layout.
import { readFile } from 'node:fs/promises';
import { readGroundNavdata } from './navdata.mjs';

export async function readProjectLayout(icao) {
  try {
    return JSON.parse(await readFile(new URL(`../public/airport-layouts/${icao}.json`, import.meta.url), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/** AMDB layers drawn on the map, with the feature properties the iPad needs. Everything else is dropped. */
export const LAYOUT_LAYERS = {
  water: [],
  runwayshoulder: [], taxiwayshoulder: [],
  apronelement: ['idapron'],
  serviceroad: [], constructionarea: [], deicingarea: ['ident'],
  parkingstandarea: ['idstd', 'termref'],
  taxiwayelement: [],
  blastpad: [], stopway: [], runwaydisplacedarea: [],
  runwayelement: [], runwayintersection: [], runwaymarking: [],
  finalapproachandtakeoffarea: ['idrwy'],
  verticalpolygonalstructure: ['plysttyp', 'ident'],
  standguidanceline: [],
  runwayexitline: [],
  taxiwayguidanceline: ['idlin', 'color', 'style'],
  taxiwayintersectionmarking: ['idlin'],
  taxiwayholdingposition: ['idlin', 'catstop'],
  hotspot: ['idhot'],
  runwaythreshold: ['idthr', 'brngtrue', 'thrtype'],
  parkingstandlocation: ['idstd', 'termref'],
  aerodromereferencepoint: ['idarpt', 'name'],
};

// AMDB encodes missing values as these integers (Null, Unknown, Not applicable, Not entered).
const SENTINELS = new Set([-32768, -32767, -32765, -32764]);
const round = value => Math.round(value * 1e7) / 1e7;

function roundCoordinates(value) {
  if (typeof value === 'number') return round(value);
  return Array.isArray(value) ? value.map(roundCoordinates) : value;
}

function cleanValue(value) {
  if (typeof value === 'number') return SENTINELS.has(value) || !Number.isFinite(value) ? null : value;
  if (typeof value === 'string') return value.trim() || null;
  return null;
}

const GEOMETRIES = new Set(['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']);
const pointOf = value => value?.type === 'Point' && Array.isArray(value.coordinates)
  && value.coordinates.length >= 2 && value.coordinates.every(Number.isFinite) ? value.coordinates.slice(0, 2).map(round) : null;

/** Keeps geometry and the listed properties only; label anchors come from AMDB centroid/midpoint when present. */
export function simplifyLayout(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const layout = {};
  let count = 0;
  for (const [layer, keep] of Object.entries(LAYOUT_LAYERS)) {
    const features = raw[layer]?.features;
    if (!Array.isArray(features)) continue;
    const items = [];
    for (const feature of features) {
      const geometry = feature?.geometry;
      if (!GEOMETRIES.has(geometry?.type) || !Array.isArray(geometry.coordinates)) continue;
      const source = feature.properties && typeof feature.properties === 'object' ? feature.properties : {};
      const item = { g: { type: geometry.type, coordinates: roundCoordinates(geometry.coordinates) } };
      const properties = {};
      for (const key of keep) {
        const value = cleanValue(source[key]);
        if (value !== null) properties[key] = value;
      }
      if (Object.keys(properties).length) item.p = properties;
      const anchor = pointOf(source.midpoint) ?? pointOf(source.centroid);
      if (anchor) item.a = anchor;
      items.push(item);
    }
    if (items.length) { layout[layer] = items; count += items.length; }
  }
  return count ? layout : null;
}

const pointCoordinates = item => item.g.type === 'Point' ? item.g.coordinates : null;

/** One labelled stand per ident: the average of its stop positions, else the stand area centre. */
export function layoutStands(layout) {
  const locations = (layout?.parkingstandlocation ?? []).map(item => ({
    idents: String(item.p?.idstd ?? '').split('_').filter(Boolean), termref: item.p?.termref ?? null, at: pointCoordinates(item),
  })).filter(location => location.idents.length && location.at);
  const stands = [];
  const seen = new Set();
  const add = (name, termref, at) => {
    const key = `${name}|${termref ?? ''}`;
    if (!at || seen.has(key)) return;
    seen.add(key);
    stands.push({ name, lat: at[1], lon: at[0] });
  };
  for (const area of layout?.parkingstandarea ?? []) {
    const termref = area.p?.termref ?? null;
    for (const name of String(area.p?.idstd ?? '').split('_').filter(Boolean)) {
      const matches = locations.filter(location => location.termref === termref && location.idents.includes(name));
      const at = matches.length
        ? [0, 1].map(axis => round(matches.reduce((sum, match) => sum + match.at[axis], 0) / matches.length))
        : area.a;
      add(name, termref, at);
    }
  }
  for (const location of locations) {
    for (const name of location.idents) add(name, location.termref, location.at);
  }
  return stands.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
}

function referencePoint(layout) {
  const point = layout?.aerodromereferencepoint?.find(item => item.g.type === 'Point');
  return point ? { lat: point.g.coordinates[1], lon: point.g.coordinates[0], name: point.p?.name ?? null } : null;
}

const NAVIGRAPH_STATES = { 'not-configured': 'not-configured', 'signed-out': 'signed-out', 'no-access': 'no-access' };

export function createGroundMap({ navigraph, readLayout, readDetail, readBase = readGroundNavdata, now = Date.now, ttlMs = 6 * 3600_000, cacheSize = 6 }) {
  const layouts = new Map();
  const bundled = new Map();
  const inflight = new Map();
  navigraph?.onChange?.(() => layouts.clear());

  async function layoutFor(icao) {
    const cached = layouts.get(icao);
    if (cached && now() - cached.at < ttlMs) {
      layouts.delete(icao);
      layouts.set(icao, cached);
      return cached.value;
    }
    if (inflight.has(icao)) return inflight.get(icao);
    const request = navigraph.amdb(icao, Object.keys(LAYOUT_LAYERS)).then(raw => {
      const value = simplifyLayout(raw);
      layouts.set(icao, { at: now(), value });
      while (layouts.size > cacheSize) layouts.delete(layouts.keys().next().value);
      return value;
    }).finally(() => inflight.delete(icao));
    inflight.set(icao, request);
    return request;
  }

  // The shipped JSON files do not change during a service session. Keep only a few
  // parsed layouts and never cache the user's runway/stand data across AIRAC swaps.
  async function projectLayout(icao) {
    if (!readLayout) return null;
    const value = bundled.has(icao) ? bundled.get(icao) : await readLayout(icao);
    bundled.delete(icao);
    bundled.set(icao, value);
    if (bundled.size > cacheSize) bundled.delete(bundled.keys().next().value);
    return value;
  }

  async function get(icao, { runwaysOnly = false, detail = false } = {}) {
    let base;
    try {
      base = readBase(icao);
    } catch (error) {
      base = { status: 'error', airac: null, airport: null, runways: [], stands: [], error: error.message };
    }
    const local = await projectLayout(icao);
    if (runwaysOnly) {
      const holding = local?.layout?.taxiwayholdingposition;
      return { icao, status: base.status, airport: base.airport, runways: base.runways ?? [],
        layout: holding ? { taxiwayholdingposition: holding } : null };
    }
    if (detail) {
      const layout = !local?.layout && base.airport && readDetail
        ? await readDetail({ icao, airport: base.airport, runways: base.runways }) : null;
      return { icao, airac: base.airac ?? null, layout };
    }
    let layout = local?.layout ?? null;
    let navigraphState = { state: 'unavailable', message: null };
    if (!navigraph) {
      navigraphState = { state: 'not-configured', message: null };
    } else if (!layout) {
      try {
        layout = await layoutFor(icao);
        navigraphState = layout ? { state: 'ready', message: null }
          : { state: 'no-layout', message: `Navigraph has no airport layout for ${icao}.` };
      } catch (error) {
        navigraphState = { state: NAVIGRAPH_STATES[error.code] ?? 'unavailable', message: error.message };
      }
    }
    const reference = referencePoint(layout);
    const airport = base.airport ?? (reference ? { icao, name: reference.name, lat: reference.lat, lon: reference.lon, elevationFt: null } : null);
    const layoutSource = local?.source ?? (layout ? 'navigraph' : null);
    const baseStands = base.stands ?? [];
    const stands = layoutSource === 'osm' && baseStands.length ? [] : layoutStands(layout);
    return {
      icao,
      status: airport ? 'ready' : base.status === 'missing' ? 'navdata-missing' : 'airport-missing',
      airport,
      airac: base.airac ?? null,
      runways: base.runways ?? [],
      stands: stands.length ? stands : baseStands,
      standSource: stands.length ? layoutSource : 'littlenavmap',
      layout,
      layoutSource,
      detailAvailable: Boolean(readDetail && !layout && base.airport),
      navigraph: navigraphState,
      navdataError: base.error ?? null,
    };
  }

  return { get, clear() { layouts.clear(); bundled.clear(); } };
}
