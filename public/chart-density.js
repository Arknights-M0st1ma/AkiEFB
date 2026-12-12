import { project, TILE, wrapNear } from './map-projection.js';
import { aircraftRunwayProfile, airportVisibleForFilter, chartLod } from './chart-symbology.js';

const fullDetailZoom = 8;

// Prefer civil fields with more ILS-equipped runway ends, then longer runways.
// Stable tie-breaks prevent the query's row order from changing the selection.
function compareAirports([idA, , a], [idB, , b]) {
  return Number(a?.mil ?? false) - Number(b?.mil ?? false)
    || (b?.ilsEnds ?? Number(b?.ils ?? false)) - (a?.ilsEnds ?? Number(a?.ils ?? false))
    || (b?.rwyLenFt ?? 0) - (a?.rwyLenFt ?? 0)
    || idA.localeCompare(idB);
}

function compareBeacons([idA, [lonA, latA]], [idB, [lonB, latB]]) {
  return idA.localeCompare(idB) || lonA - lonB || latA - latB;
}

// Work in projected CSS pixels, independent of the viewport origin and DPR.
// Wrap neighboring columns so airports across the date line compete too.
function spacingGrid(zoom, distance) {
  const world = TILE * 2 ** zoom;
  const columns = Math.floor(world / distance);
  const size = world / columns;
  const cells = new Map();
  return ([lon, lat], pinned = false) => {
    const { x, y } = project(lat, wrapNear(lon, 0), zoom);
    const col = Math.floor(x / size), row = Math.floor(y / size);
    if (!pinned) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nearby = cells.get((row + dy) * columns + (col + dx + columns) % columns);
          if (!nearby) continue;
          for (const point of nearby) {
            const horizontal = Math.abs(point.x - x);
            if (Math.min(horizontal, world - horizontal) ** 2 + (point.y - y) ** 2 < distance ** 2) return false;
          }
        }
      }
    }
    const key = row * columns + (col + columns) % columns;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push({ x, y });
    return true;
  };
}

export function createChartPointIndex({ airports = [], vor = [], ndb = [] } = {}) {
  const byIdent = new Map(airports.map(row => [row[0], row]));
  const ranked = airports.slice().sort(compareAirports);
  const beacons = { vor: vor.slice().sort(compareBeacons), ndb: ndb.slice().sort(compareBeacons) };
  let cache;

  function visible({ zoom, preset, filter, flight, inspected, enabled }) {
    // Reuse the result across telemetry redraws, pans and small follow-zoom
    // steps. All existing runway/LOD thresholds fall on tenths of a level.
    const level = Math.min(fullDetailZoom, Math.floor(zoom * 10) / 10);
    if (cache?.level === level && cache.preset === preset && cache.filter === filter
        && cache.flight === flight && cache.inspected === inspected && cache.enabled === enabled) return cache.result;

    const result = { airports: [], vor: [], ndb: [] };
    const lod = chartLod(level, preset);
    const showAirports = enabled.has('airports');
    const showVor = enabled.has('vor') && lod.showVor;
    const showNdb = enabled.has('ndb') && lod.showNdb;
    // Taper the separation as the pilot zooms in. Navaids can fill smaller
    // gaps, but must leave room for airport symbols and each other.
    const distance = 25 * (fullDetailZoom - level);
    const reserveAirport = distance && showAirports && lod.showMajorAirports ? spacingGrid(level, distance) : null;
    const reserveBeacon = distance && (showVor || showNdb) ? spacingGrid(level, distance * .65) : null;
    const protectedFields = new Map(flight);
    if (inspected?.kind === 'airport' && !protectedFields.has(inspected.ident)) protectedFields.set(inspected.ident, inspected);
    for (const [ident, point] of protectedFields) {
      if (!point.overlay && !showAirports) continue;
      const row = byIdent.get(ident);
      const at = Number.isFinite(point.lon) && Number.isFinite(point.lat) ? [point.lon, point.lat] : row?.[1];
      if (!at) continue;
      reserveAirport?.(at, true);
      reserveBeacon?.(at, true);
      // Route and alternate overlays already render their own symbols.
      if (!point.overlay) result.airports.push([ident, at, row?.[2] ?? point.meta]);
    }
    if (showAirports && lod.showMajorAirports) {
      const options = {
        zoom: level, preset, filterEnabled: filter.enabled,
        profile: filter.enabled ? aircraftRunwayProfile(filter.aircraft, filter.mode) : null,
      };
      for (const row of reserveAirport ? ranked : airports) {
        const [ident, at, meta] = row;
        if (protectedFields.has(ident) || !airportVisibleForFilter(ident, meta, options)) continue;
        if (reserveAirport && !reserveAirport(at)) continue;
        result.airports.push(row);
        reserveBeacon?.(at, true);
      }
    }
    if (distance && (inspected?.kind === 'vor' || inspected?.kind === 'ndb') && enabled.has(inspected.kind)) {
      const at = [inspected.lon, inspected.lat];
      reserveBeacon?.(at, true);
      result[inspected.kind].push([inspected.ident, at, inspected.meta]);
    }
    function addBeacons(kind, rows) {
      if (!reserveBeacon) {
        result[kind] = rows;
        return;
      }
      for (const row of beacons[kind]) if (reserveBeacon(row[1])) result[kind].push(row);
    }
    if (showVor) addBeacons('vor', vor);
    if (showNdb) addBeacons('ndb', ndb);
    cache = { level, preset, filter, flight, inspected, enabled, result };
    return result;
  }

  return { airportsByIdent: byIdent, visible };
}
