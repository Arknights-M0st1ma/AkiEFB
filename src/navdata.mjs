import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const source = 'Navigraph · Little Navmap';
const filename = 'little_navmap_navigraph.sqlite';
const projectPath = fileURLToPath(new URL(`../navdata/little_navmap_db/${filename}`, import.meta.url));
const localPath = fileURLToPath(new URL(`../.local/${filename}`, import.meta.url));

function runwayName(value) {
  return value?.trim().toUpperCase().replace(/^RW/u, '').replace(/^(\d)([LCRB]?)$/u, '0$1$2') ?? '';
}

export function navdataPath(path = process.env.AKIEFB_NAVDATA_PATH) {
  const defaultPath = process.env.APPDATA && join(process.env.APPDATA, 'ABarthel', 'little_navmap_db', filename);
  return path || [projectPath, localPath, defaultPath].find(file => file && existsSync(file));
}

// Opens the database per query so FMS Data Manager can replace the file between AIRAC cycles.
function withNavdata(path, empty, read) {
  const databasePath = navdataPath(path);
  if (!databasePath || !existsSync(databasePath)) return { ...empty, status: 'missing' };
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const meta = db.prepare('SELECT airac_cycle, data_source FROM metadata').get();
    const airac = String(meta?.airac_cycle ?? '');
    if (!/^\d{4}$/u.test(airac) || !/^(?:NAVIGRAPH|NG|JEPPESEN)$/iu.test(meta?.data_source?.trim() ?? '')) {
      throw new Error('Expected a Little Navmap Navigraph database with AIRAC metadata');
    }
    return read(db, airac);
  } finally {
    db.close();
  }
}

function withAirport(icao, path, empty, read) {
  return withNavdata(path, empty, (db, airac) => {
    const airport = db.prepare(`
      SELECT airport_id, ident, altitude, transition_altitude, transition_level, mag_var
      FROM airport WHERE ident = ? OR icao = ?
      ORDER BY CASE WHEN ident = ? THEN 0 ELSE 1 END, airport_id LIMIT 1
    `).get(icao, icao, icao);
    if (!airport) return { ...empty, airac, status: 'airport-missing' };
    return read(db, airport, airac);
  });
}

const airportBrief = airport => ({
  elevationFt: airport.altitude, transitionAltitudeFt: airport.transition_altitude,
  transitionLevelFt: airport.transition_level, magneticVariation: airport.mag_var,
});

// A vector or an unlocated leg at the boundary is not a published connection.
// Never search inward for a more convenient fix.
function boundaryFix(leg) {
  const ident = leg.fix_ident?.trim().toUpperCase();
  if (!ident || !fixedTerminator(leg.type) || !chartPoint(leg.fix_lonx, leg.fix_laty)) return null;
  return { ident, lat: leg.fix_laty, lon: leg.fix_lonx };
}

// Read each airport's legs in bulk. Older databases may only provide the names.
function procedureEndpoints(db, airportId, suffix) {
  const main = new Map(), branches = new Map();
  const columns = tableColumns(db, 'approach_leg');
  const hasGeometry = (cols, key) => [key + '_id', key + '_leg_id', 'type', 'fix_ident', 'fix_lonx', 'fix_laty']
    .every(field => cols.has(field));
  if (hasGeometry(columns, 'approach')) {
    for (const leg of db.prepare(`
      SELECT a.approach_id, l.type, l.fix_ident, l.fix_lonx, l.fix_laty
      FROM approach a JOIN approach_leg l USING (approach_id)
      WHERE a.airport_id = ? AND a.type = 'GPS' AND a.suffix = ?
        ${columns.has('is_missed') ? 'AND COALESCE(l.is_missed, 0) = 0' : ''}
      ORDER BY a.approach_id, l.approach_leg_id
    `).iterate(airportId, suffix)) {
      const fix = boundaryFix(leg);
      const ends = main.get(leg.approach_id);
      if (ends) ends.exit = fix;
      else main.set(leg.approach_id, { entry: fix, exit: fix });
    }
  }
  if (hasGeometry(tableColumns(db, 'transition_leg'), 'transition') && tableColumns(db, 'transition').has('transition_id')) {
    // The outer end is last on a SID and first on a STAR.
    for (const leg of db.prepare(`
      SELECT t.approach_id, t.transition_id, t.fix_ident AS name, l.type, l.fix_ident, l.fix_lonx, l.fix_laty
      FROM approach a JOIN transition t USING (approach_id) LEFT JOIN transition_leg l USING (transition_id)
      WHERE a.airport_id = ? AND a.type = 'GPS' AND a.suffix = ? AND t.fix_ident <> ''
      ORDER BY t.transition_id, l.transition_leg_id ${suffix === 'D' ? 'DESC' : 'ASC'}
    `).iterate(airportId, suffix)) {
      if (!branches.has(leg.approach_id)) branches.set(leg.approach_id, new Map());
      const fixes = branches.get(leg.approach_id);
      const previous = fixes.get(leg.name);
      if (previous?.id === leg.transition_id) continue;
      const fix = boundaryFix(leg);
      // A single name with conflicting published endpoints cannot be recommended.
      const conflict = previous && (previous.fix?.ident !== fix?.ident ||
        previous.fix?.lat !== fix?.lat || previous.fix?.lon !== fix?.lon);
      fixes.set(leg.name, { id: leg.transition_id, fix: conflict ? null : fix });
    }
  }
  return (id, transitions) => ({
    transitions,
    ...(main.get(id) ?? { entry: null, exit: null }),
    ...(transitions.length ? {
      transitionFixes: Object.fromEntries(transitions.map(name => [name, branches.get(id)?.get(name)?.fix ?? null])),
    } : {}),
  });
}

export function readAirportNavdata(icao, path) {
  const empty = { source, airac: null, runways: [], sids: {}, allSids: [] };
  return withAirport(icao, path, empty, (db, airport, airac) => {

    const ends = db.prepare(`
      SELECT e.name, r.length, r.width, e.heading FROM runway AS r
      JOIN runway_end AS e ON e.runway_end_id IN (r.primary_end_id, r.secondary_end_id)
      WHERE r.airport_id = ? AND e.has_closed_markings = 0 AND e.is_takeoff = 1
    `).all(airport.airport_id);
    const runwayDetails = Object.fromEntries(ends.filter(end => runwayName(end.name)).map(end => [
      runwayName(end.name), { lengthFt: end.length, widthFt: end.width, headingTrue: end.heading },
    ]));
    const runways = Object.keys(runwayDetails).sort();
    const departures = db.prepare(`
      SELECT a.approach_id, a.fix_ident AS sid, a.arinc_name AS applicability, COALESCE(e.name, a.runway_name) AS runway
      FROM approach AS a LEFT JOIN runway_end AS e USING (runway_end_id)
      WHERE a.airport_id = ? AND a.type = 'GPS' AND a.suffix = 'D' AND a.fix_ident <> ''
      ORDER BY a.fix_ident
    `).all(airport.airport_id);
    const transitionsByProcedure = new Map();
    for (const row of db.prepare(`
      SELECT t.approach_id, t.fix_ident FROM transition AS t JOIN approach AS a USING (approach_id)
      WHERE a.airport_id = ? AND a.type = 'GPS' AND a.suffix = 'D' AND t.fix_ident <> ''
    `).all(airport.airport_id)) {
      if (!transitionsByProcedure.has(row.approach_id)) transitionsByProcedure.set(row.approach_id, []);
      transitionsByProcedure.get(row.approach_id).push(row.fix_ident);
    }
    const endpoints = procedureEndpoints(db, airport.airport_id, 'D');
    const procedures = departures.map(row => {
      const match = runwayName(row.runway || row.applicability);
      return {
        sid: row.sid,
        runways: runways.filter(runway => match === 'ALL' || match === runway ||
          (/^\d{2}B$/u.test(match) && runway.slice(0, 2) === match.slice(0, 2) && /[LR]$/u.test(runway))),
        ...endpoints(row.approach_id, [...new Set(transitionsByProcedure.get(row.approach_id))].sort()),
      };
    });
    const sids = Object.fromEntries(runways.map(runway => [runway, [...new Set(
      procedures.filter(row => row.runways.includes(runway)).map(row => row.sid),
    )]]));
    return {
      source, airac, status: 'ready', runways, runwayDetails, sids,
      allSids: [...new Set(procedures.map(row => row.sid))], procedures,
      brief: airportBrief(airport),
    };
  });
}

// ARINC 424 codes a procedure's runway as RW07R, RW07B (all parallels numbered 07) or ALL.
function appliesTo(code, runways) {
  const match = runwayName(code);
  return runways.filter(runway => match === 'ALL' || match === runway ||
    (/^\d{2}B$/u.test(match) && runway.slice(0, 2) === match.slice(0, 2) && /[LCR]$/u.test(runway)));
}

const APPROACH_TYPES = {
  ILS: 'ILS', GLS: 'GLS', IGS: 'IGS', LOC: 'LOC', LOCB: 'LOC BC', LDA: 'LDA', SDF: 'SDF',
  RNAV: 'RNAV', GPS: 'RNAV', GNSS: 'GNSS', FMS: 'FMS', VOR: 'VOR', VORDME: 'VOR DME',
  TCN: 'TACAN', NDB: 'NDB', NDBDME: 'NDB DME',
};
const APPROACH_ORDER = ['ILS', 'GLS', 'IGS', 'RNAV', 'GNSS', 'FMS', 'LOC', 'LDA', 'SDF', 'LOC BC', 'VOR DME', 'VOR', 'TACAN', 'NDB DME', 'NDB'];
const LOCALIZER_TYPES = new Set(['ILS', 'IGS', 'LOC', 'LOC BC', 'LDA', 'SDF']);
const FREQUENCY_TYPES = [['ATIS', 'ATIS'], ['A', 'APP'], ['DIR', 'DIR'], ['T', 'TWR'], ['G', 'GND']];
const heading = value => ((Math.round(value) % 360) + 360) % 360 || 360;
const approachType = type => APPROACH_TYPES[type] ?? type;
function approachLabel(type, suffix, runway) {
  const name = approachType(type);
  const variant = suffix?.trim() || '';
  return runway ? [name, variant, runway].filter(Boolean).join(' ') : `${name}-${variant || 'A'}`;
}

/** Landing runways, STARs and approaches for the ARR page. */
export function readArrivalNavdata(icao, path) {
  const empty = { source, airac: null, runways: [], runwayDetails: {}, stars: {}, allStars: [], starProcedures: [], approaches: [], frequencies: [] };
  return withAirport(icao, path, empty, (db, airport, airac) => {
    const ils = new Map();
    for (const row of db.prepare(`
      SELECT ident, frequency, loc_heading, mag_var, gs_pitch, loc_runway_name FROM ils
      WHERE loc_airport_ident = ? AND loc_runway_name IS NOT NULL
    `).all(airport.ident)) {
      const runway = runwayName(row.loc_runway_name);
      if (!runway || ils.has(runway)) continue;
      ils.set(runway, {
        ident: row.ident,
        frequencyMHz: Number.isFinite(row.frequency) ? (row.frequency / 1000).toFixed(2) : null,
        // Localizer heading is true; the published course is magnetic (variation east positive).
        courseMag: Number.isFinite(row.loc_heading) ? heading(row.loc_heading - (row.mag_var ?? airport.mag_var ?? 0)) : null,
        glideslopeDeg: Number.isFinite(row.gs_pitch) && row.gs_pitch > 0 ? row.gs_pitch : null,
      });
    }
    const ends = db.prepare(`
      SELECT e.name, r.length, r.width, e.heading, e.offset_threshold, e.altitude, e.ils_ident FROM runway AS r
      JOIN runway_end AS e ON e.runway_end_id IN (r.primary_end_id, r.secondary_end_id)
      WHERE r.airport_id = ? AND e.has_closed_markings = 0 AND e.is_landing = 1
    `).all(airport.airport_id);
    const runwayDetails = Object.fromEntries(ends.filter(end => runwayName(end.name)).map(end => {
      const name = runwayName(end.name), offset = Math.max(0, end.offset_threshold ?? 0);
      const localizer = ils.get(name);
      return [name, {
        lengthFt: end.length, widthFt: end.width, headingTrue: end.heading,
        thresholdOffsetFt: offset, ldaFt: Number.isFinite(end.length) ? end.length - offset : null,
        thresholdElevationFt: end.altitude ?? null,
        ils: localizer && (!end.ils_ident || end.ils_ident === localizer.ident) ? localizer : null,
      }];
    }));
    const runways = Object.keys(runwayDetails).sort();

    const transitions = new Map();
    for (const row of db.prepare(`
      SELECT t.approach_id, t.fix_ident FROM transition AS t JOIN approach AS a USING (approach_id)
      WHERE a.airport_id = ? AND t.fix_ident <> ''
    `).all(airport.airport_id)) {
      if (!transitions.has(row.approach_id)) transitions.set(row.approach_id, new Set());
      transitions.get(row.approach_id).add(row.fix_ident);
    }
    const via = id => [...(transitions.get(id) ?? [])].sort();

    const endpoints = procedureEndpoints(db, airport.airport_id, 'A');
    const starProcedures = db.prepare(`
      SELECT a.approach_id, a.fix_ident AS star, a.arinc_name AS applicability, COALESCE(e.name, a.runway_name) AS runway
      FROM approach AS a LEFT JOIN runway_end AS e USING (runway_end_id)
      WHERE a.airport_id = ? AND a.type = 'GPS' AND a.suffix = 'A' AND a.fix_ident <> ''
      ORDER BY a.fix_ident
    `).all(airport.airport_id).map(row => ({
      star: row.star, runways: appliesTo(row.runway || row.applicability, runways),
      ...endpoints(row.approach_id, via(row.approach_id)),
    }));
    const stars = Object.fromEntries(runways.map(runway => [runway, [...new Set(
      starProcedures.filter(row => row.runways.includes(runway)).map(row => row.star),
    )]]));

    // One entry per published approach; coded variants (aircraft categories) share their transitions.
    const approachesByLabel = new Map();
    for (const row of db.prepare(`
      SELECT a.approach_id, a.type, a.suffix, COALESCE(e.name, a.runway_name) AS runway
      FROM approach AS a LEFT JOIN runway_end AS e USING (runway_end_id)
      WHERE a.airport_id = ? AND NOT (a.type = 'GPS' AND a.suffix IN ('A', 'D'))
    `).all(airport.airport_id)) {
      const type = approachType(row.type);
      const runway = runwayName(row.runway) || null;
      const suffix = row.suffix?.trim() || '';
      const label = approachLabel(row.type, row.suffix, runway);
      const existing = approachesByLabel.get(label);
      if (existing) {
        existing.transitions = [...new Set([...existing.transitions, ...via(row.approach_id)])].sort();
        continue;
      }
      approachesByLabel.set(label, {
        label, type, suffix, runway, transitions: via(row.approach_id),
        ils: runway && LOCALIZER_TYPES.has(type) ? runwayDetails[runway]?.ils ?? ils.get(runway) ?? null : null,
      });
    }
    const approaches = [...approachesByLabel.values()].sort((a, b) =>
      // Circling approaches without a runway go last.
      (a.runway === null) - (b.runway === null) || (a.runway ?? '').localeCompare(b.runway ?? '') ||
      (APPROACH_ORDER.indexOf(a.type) + 1 || 99) - (APPROACH_ORDER.indexOf(b.type) + 1 || 99) ||
      b.suffix.localeCompare(a.suffix));

    const coms = db.prepare('SELECT type, frequency FROM com WHERE airport_id = ? ORDER BY frequency').all(airport.airport_id);
    const frequencies = FREQUENCY_TYPES.map(([type, label]) => ({
      label, mhz: [...new Set(coms.filter(row => row.type === type && Number.isFinite(row.frequency))
        .map(row => (row.frequency / 1000).toFixed(3)))],
    })).filter(row => row.mhz.length);

    return {
      source, airac, status: 'ready', runways, runwayDetails, stars,
      allStars: [...new Set(starProcedures.map(row => row.star))], starProcedures, approaches, frequencies,
      brief: airportBrief(airport),
    };
  });
}

const FEET = 0.3048;
const finiteOr = (value, fallback = null) => Number.isFinite(value) ? value : fallback;

/** Runway outlines and stand positions for the airport map when no Navigraph layout is loaded. */
export function readGroundNavdata(icao, path) {
  const empty = { source, airac: null, airport: null, runways: [], stands: [] };
  return withAirport(icao, path, empty, (db, airport, airac) => {
    const place = db.prepare('SELECT ident, name, lonx, laty FROM airport WHERE airport_id = ?').get(airport.airport_id);
    const runways = db.prepare(`
      SELECT r.length, r.width, r.primary_lonx, r.primary_laty, r.secondary_lonx, r.secondary_laty,
        p.name AS primary_name, p.offset_threshold AS primary_offset, s.name AS secondary_name, s.offset_threshold AS secondary_offset
      FROM runway AS r
      JOIN runway_end AS p ON p.runway_end_id = r.primary_end_id
      JOIN runway_end AS s ON s.runway_end_id = r.secondary_end_id
      WHERE r.airport_id = ?
    `).all(airport.airport_id).filter(row =>
      [row.primary_lonx, row.primary_laty, row.secondary_lonx, row.secondary_laty].every(Number.isFinite)).map(row => ({
      widthM: Math.round(finiteOr(row.width, 148) * FEET * 10) / 10,
      lengthM: Number.isFinite(row.length) ? Math.round(row.length * FEET) : null,
      ends: [
        { ident: runwayName(row.primary_name), lat: row.primary_laty, lon: row.primary_lonx, displacedM: Math.round(Math.max(0, finiteOr(row.primary_offset, 0)) * FEET) },
        { ident: runwayName(row.secondary_name), lat: row.secondary_laty, lon: row.secondary_lonx, displacedM: Math.round(Math.max(0, finiteOr(row.secondary_offset, 0)) * FEET) },
      ],
    }));
    const stands = db.prepare(`
      SELECT name, number, suffix, heading, lonx, laty FROM parking
      WHERE airport_id = ? AND lonx IS NOT NULL AND laty IS NOT NULL
    `).all(airport.airport_id).map(row => ({
      name: [row.name, row.number >= 0 ? row.number : null, row.suffix].filter(part => part != null && part !== '').join(' ').trim(),
      lat: row.laty, lon: row.lonx, headingTrue: finiteOr(row.heading),
    })).filter(stand => stand.name);
    return {
      source, airac, status: 'ready',
      airport: { icao: place.ident, name: place.name ?? null, lat: place.laty, lon: place.lonx, elevationFt: finiteOr(airport.altitude) },
      runways, stands,
    };
  });
}

const tma = "(upper(name) LIKE '% TMA%' OR upper(name) LIKE 'TMA %' OR upper(name) LIKE '%(TMA)%' OR upper(name) LIKE '%APPROACH CONTROL AREA%')";
const chartBoundaryFilters = {
  fir: "type = 'FIR'",
  acc: `NOT ${tma} AND (
    (type = 'C' AND upper(name) NOT LIKE '%(FIR)%' AND upper(name) NOT LIKE '% FIR' AND upper(name) NOT LIKE '% SECTOR%'
      AND upper(name) NOT GLOB '* CTA [A-Z][A-Z][A-Z][A-Z]AR*')
    OR (type IN ('CA','GCA') AND upper(name) LIKE '% CTA%'))`,
  tma: `type IN ('C','CA','CB','CC','CD','CE','GCA','RD') AND ${tma}`,
  ctr: `NOT ${tma} AND (type IN ('CC','CD','T','MCTR','TRSA') OR upper(name) LIKE '% CTR%')`,
  sua: "type IN ('P','R','DA','W','M','AL')",
  airspace: `type IN ('C','CA','CB','CC','CD','GCA','MCTR','TRSA','T','RD')
    OR (type = 'CE' AND (${tma} OR upper(name) LIKE '%CTR%' OR upper(name) LIKE '%CONTROL AREA%' OR upper(name) LIKE '% CTA%'))`,
};
const layerLimits = { high: 1400, low: 1400, airports: 700, fixes: 650, vor: 450, ndb: 450,
  fir: 450, acc: 450, tma: 450, ctr: 450, sua: 450, airspace: 450, mora: 900, holdings: 300 };

export function chartQuery(params) {
  const bounds = Object.fromEntries(['west', 'east', 'south', 'north'].map(key => {
    const value = params.get(key);
    return [key, value?.trim() ? Number(value) : NaN];
  }));
  const { west, south, north } = bounds;
  let { east } = bounds;
  const layers = [...new Set(params.get('layers')?.split(',') ?? [])];
  if (!Object.values(bounds).every(Number.isFinite) || west < -180 || west >= 180 ||
      east <= west || east - west > 360.001 || south < -90 || north > 90 || north <= south ||
      !layers.length || layers.some(layer => !Object.hasOwn(layerLimits, layer))) return null;
  if (east - west > 360) east = west + 360;
  return { west, east, south, north, layers };
}

// Little Navmap stores a big-endian point count, then float32 lon/lat pairs.
function boundaryRing(bytes) {
  if (!bytes || bytes.byteLength < 28) return null;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = data.getUint32(0);
  if (data.byteLength !== 4 + count * 8) return null;
  const points = [];
  for (let index = 0; index < count; index++) {
    const lon = data.getFloat32(4 + index * 8), lat = data.getFloat32(8 + index * 8);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) return null;
    points.push([lon, lat]);
  }
  return points;
}

function tableColumns(db, table) {
  try {
    return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(col => col.name));
  } catch {
    return new Set();
  }
}

function vorKind(row) {
  const t = String(row.type ?? '').toUpperCase();
  if (t === 'TC') return 'tacan';
  if (t.startsWith('VT')) return 'vortac';
  if (Number.isFinite(row.dme_lonx) || (typeof row.channel === 'string' && row.channel.trim())) return 'vordme';
  return 'vor';
}

function formatVorFreq(freq) {
  return Number.isFinite(freq) && freq > 0 ? (freq / 1000).toFixed(2) : null;
}

function formatNdbFreq(freq) {
  if (!Number.isFinite(freq) || freq <= 0) return null;
  const khz = freq / 100;
  return Number.isInteger(khz) ? String(khz) : khz.toFixed(1);
}

function formatComFreq(freq) {
  if (!Number.isFinite(freq) || freq <= 0) return null;
  return (freq / 1000).toFixed(3);
}

function readMoraCells(db, ranges, south, north, limit) {
  const cols = tableColumns(db, 'mora_grid');
  if (!cols.has('geometry') || !cols.has('lonx_columns') || !cols.has('laty_rows')) return { cells: [], truncated: false };
  const row = db.prepare('SELECT lonx_columns, laty_rows, geometry FROM mora_grid LIMIT 1').get();
  if (!row?.geometry) return { cells: [], truncated: false };
  const lonCols = Number(row.lonx_columns), latRows = Number(row.laty_rows);
  if (lonCols !== 360 || latRows !== 180) return { cells: [], truncated: false };
  const bytes = row.geometry;
  const gridBytes = lonCols * latRows * 2;
  let offset = 0;
  if (bytes.byteLength === gridBytes + 8) offset = 8;
  else if (bytes.byteLength !== gridBytes) return { cells: [], truncated: false };
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, gridBytes);
  const minLat = Math.max(-90, Math.floor(south));
  const maxLat = Math.min(89, Math.floor(north));
  const cells = [];
  let truncated = false;
  for (const [westBound, eastBound] of ranges) {
    const minLon = Math.max(-180, Math.floor(westBound));
    const maxLon = Math.min(179, Math.floor(eastBound));
    for (let lat = minLat; lat <= maxLat; lat++) {
      const r = 89 - lat;
      for (let lon = minLon; lon <= maxLon; lon++) {
        const c = lon + 180;
        const val = view.getUint16((r * 360 + c) * 2, false);
        if (val > 0 && val < 1000) {
          if (cells.length >= limit) {
            truncated = true;
            return { cells, truncated };
          }
          cells.push([lon, lat, val]);
        }
      }
    }
  }
  return { cells, truncated };
}

export function readChartNavdata({ west, east, south, north, layers }, path) {
  const empty = { airac: null, layers: {}, incomplete: [] };
  return withNavdata(path, empty, (db, airac) => {
    const ranges = east > 180 ? [[west, 180], [-180, east - 360]] : [[west, east]];
    const longitude = (left, right) => ranges.map(() =>
      left === right ? `${left} BETWEEN ? AND ?`
        : `((${left} <= ${right} AND ${right} >= ? AND ${left} <= ?)
          OR (${left} > ${right} AND (${right} >= ? OR ${left} <= ?)))`
    ).join(' OR ');
    const spatial = (left, right, bottom, top) => ({
      where: `${top} >= ? AND ${bottom} <= ? AND (${longitude(left, right)})`,
      args: [south, north, ...ranges.flatMap(range => left === right ? range : [...range, ...range])],
    });
    const points = spatial('lonx', 'lonx', 'laty', 'laty');
    const airways = spatial('left_lonx', 'right_lonx', 'bottom_laty', 'top_laty');
    const sectors = spatial('min_lonx', 'max_lonx', 'min_laty', 'max_laty');
    const result = { airac, status: 'ready', layers: {}, incomplete: [] };
    for (const layer of layers) {
      const limit = layerLimits[layer];
      let rows;
      if (layer === 'mora') {
        const { cells, truncated } = readMoraCells(db, ranges, south, north, limit);
        result.layers.mora = cells;
        if (truncated) result.incomplete.push('mora');
        continue;
      } else if (layer === 'holdings') {
        const cols = tableColumns(db, 'holding');
        if (!cols.has('course') || !cols.has('lonx')) {
          result.layers.holdings = [];
          continue;
        }
        rows = db.prepare(`
          SELECT nav_ident, airport_ident, course, mag_var, turn_direction, leg_length, leg_time,
            minimum_altitude, maximum_altitude, speed_limit, lonx, laty
          FROM holding
          WHERE ${points.where} AND nav_ident <> ''
          LIMIT ?
        `).all(...points.args, limit * 2 + 1);
        const merged = new Map();
        for (const row of rows) {
          const course = Number.isFinite(row.course) ? Math.round(row.course) : null;
          if (course == null) continue;
          const turn = String(row.turn_direction || 'R').toUpperCase() === 'L' ? 'L' : 'R';
          const key = `${row.nav_ident}:${course}:${turn}:${row.lonx.toFixed(3)}:${row.laty.toFixed(3)}`;
          const minAlt = Number.isFinite(row.minimum_altitude) && row.minimum_altitude > 0 ? Math.round(row.minimum_altitude) : null;
          const maxAlt = Number.isFinite(row.maximum_altitude) && row.maximum_altitude > 0 && row.maximum_altitude < 99000 ? Math.round(row.maximum_altitude) : null;
          const speed = Number.isFinite(row.speed_limit) && row.speed_limit > 0 ? Math.round(row.speed_limit) : null;
          const existing = merged.get(key);
          if (existing) {
            if (minAlt != null && (existing[2].minAlt == null || minAlt < existing[2].minAlt)) existing[2].minAlt = minAlt;
            if (maxAlt != null && (existing[2].maxAlt == null || maxAlt > existing[2].maxAlt)) existing[2].maxAlt = maxAlt;
            if (speed != null && existing[2].speed == null) existing[2].speed = speed;
          } else if (merged.size < limit) {
            merged.set(key, [
              row.nav_ident,
              [row.lonx, row.laty],
              {
                course,
                magVar: Number.isFinite(row.mag_var) ? Number(row.mag_var.toFixed(1)) : 0,
                turn,
                legNm: Number.isFinite(row.leg_length) && row.leg_length > 0 ? Number(row.leg_length.toFixed(1)) : null,
                legMin: Number.isFinite(row.leg_time) && row.leg_time > 0 ? Number(row.leg_time.toFixed(1)) : null,
                minAlt,
                maxAlt,
                speed,
                airport: row.airport_ident || null,
              },
            ]);
          }
        }
        result.layers.holdings = [...merged.values()];
        if (merged.size >= limit && rows.length > limit) result.incomplete.push('holdings');
        continue;
      } else if (layer === 'high' || layer === 'low') {
        const cols = tableColumns(db, 'airway');
        const rich = cols.has('direction') || cols.has('minimum_altitude');
        const extra = `${cols.has('direction') ? ', direction' : ''}${cols.has('minimum_altitude') ? ', minimum_altitude' : ''}${cols.has('maximum_altitude') ? ', maximum_altitude' : ''}`;
        rows = db.prepare(`
          SELECT airway_name AS ident, from_lonx, from_laty, to_lonx, to_laty${extra} FROM airway
          WHERE airway_type IN ('B', ?) AND ${airways.where} LIMIT ?
        `).all(layer === 'high' ? 'J' : 'V', ...airways.args, limit + 1);
        result.layers[layer] = rows.slice(0, limit).map(row => {
          const base = [row.ident, [row.from_lonx, row.from_laty], [row.to_lonx, row.to_laty]];
          if (!rich) return base;
          const dir = ['F', 'B'].includes(row.direction) ? row.direction : 'N';
          const minAlt = Number.isFinite(row.minimum_altitude) && row.minimum_altitude > 0 ? Math.round(row.minimum_altitude) : null;
          const maxAlt = Number.isFinite(row.maximum_altitude) && row.maximum_altitude > 0 && row.maximum_altitude < 99000 ? Math.round(row.maximum_altitude) : null;
          return [...base, { dir, minAlt, maxAlt }];
        });
      } else if (Object.hasOwn(chartBoundaryFilters, layer)) {
        const cols = tableColumns(db, 'boundary');
        const rich = cols.has('min_altitude') || cols.has('com_frequency');
        const extra = rich
          ? `${cols.has('restrictive_designation') ? ', restrictive_designation' : ''}${cols.has('min_altitude') ? ', min_altitude, min_altitude_type' : ''}${cols.has('max_altitude') ? ', max_altitude, max_altitude_type' : ''}${cols.has('com_frequency') ? ', com_frequency, com_type' : ''}`
          : '';
        rows = db.prepare(`
          SELECT DISTINCT name, type, geometry${extra} FROM boundary WHERE geometry IS NOT NULL AND ${sectors.where}
          AND (${chartBoundaryFilters[layer]})
          LIMIT ?
        `).all(...sectors.args, limit + 1);
        result.layers[layer] = rows.slice(0, limit).flatMap(row => {
          const ring = boundaryRing(row.geometry);
          if (!ring) return [];
          if (!rich) return [[row.name, row.type, ring]];
          return [[row.name, row.type, ring, {
            desig: row.restrictive_designation || null,
            minAlt: Number.isFinite(row.min_altitude) ? Math.round(row.min_altitude) : null,
            minType: row.min_altitude_type || null,
            maxAlt: Number.isFinite(row.max_altitude) ? Math.round(row.max_altitude) : null,
            maxType: row.max_altitude_type || null,
            comFreq: formatComFreq(row.com_frequency),
            comType: row.com_type || null,
          }]];
        });
      } else if (layer === 'airports') {
        const cols = tableColumns(db, 'airport');
        const rich = cols.has('longest_runway_heading') && cols.has('num_runway_end_ils');
        const hasName = cols.has('name');
        const hasWid = cols.has('longest_runway_width');
        const hasHard = cols.has('num_runway_hard');
        const extra = rich
          ? `, longest_runway_length, longest_runway_heading, num_runway_end_ils, is_military, altitude${hasName ? ', name' : ''}${hasWid ? ', longest_runway_width' : ''}${hasHard ? ', num_runway_hard' : ''}`
          : '';
        rows = db.prepare(`
          SELECT COALESCE(NULLIF(icao, ''), ident) AS ident, lonx, laty${extra} FROM airport
          WHERE ${points.where} AND coalesce(is_closed, 0) = 0 AND (icao <> '' OR ident <> '')
          ORDER BY longest_runway_length DESC, ident LIMIT ?
        `).all(...points.args, limit + 1);
        result.layers.airports = rows.slice(0, limit).map(row => rich ? [
          row.ident,
          [row.lonx, row.laty],
          {
            ...(hasName && row.name ? { name: row.name } : {}),
            rwyLenFt: Number.isFinite(row.longest_runway_length) ? Math.round(row.longest_runway_length) : null,
            ...(hasWid ? { rwyWidFt: Number.isFinite(row.longest_runway_width) ? Math.round(row.longest_runway_width) : null } : {}),
            ...(hasHard ? { hard: Number(row.num_runway_hard) > 0 } : {}),
            rwyHdg: Number.isFinite(row.longest_runway_heading) ? Math.round(row.longest_runway_heading) : null,
            ils: Number(row.num_runway_end_ils) > 0,
            ...(row.num_runway_end_ils > 1 ? { ilsEnds: Number(row.num_runway_end_ils) } : {}),
            mil: Number(row.is_military) === 1,
            elevFt: Number.isFinite(row.altitude) ? Math.round(row.altitude) : null,
          },
        ] : [row.ident, [row.lonx, row.laty]]);
      } else {
        const table = layer === 'fixes' ? 'waypoint' : layer;
        const cols = tableColumns(db, table);
        const filter = layer === 'fixes'
          ? `${cols.has('airport_id') ? 'AND airport_id IS NULL ' : ''}${cols.has('artificial') ? 'AND coalesce(artificial, 0) = 0' : ''}`.trim()
          : layer === 'vor' && cols.has('dme_only') ? 'AND coalesce(dme_only, 0) = 0' : '';
        if (layer === 'vor' && cols.has('type') && cols.has('frequency')) {
          const hasDme = cols.has('dme_lonx');
          const hasCh = cols.has('channel');
          const hasName = cols.has('name');
          rows = db.prepare(`
            SELECT ident, lonx, laty, type, frequency${hasCh ? ', channel' : ''}${hasDme ? ', dme_lonx' : ''}${hasName ? ', name' : ''} FROM vor
            WHERE ${points.where} AND ident <> '' ${filter} LIMIT ?
          `).all(...points.args, limit + 1);
          result.layers.vor = rows.slice(0, limit).map(row => [
            row.ident,
            [row.lonx, row.laty],
            {
              ...(hasName && row.name ? { name: row.name } : {}),
              kind: vorKind(row),
              freq: formatVorFreq(row.frequency),
              ch: hasCh && typeof row.channel === 'string' && row.channel.trim() ? row.channel.trim() : null,
            },
          ]);
        } else if (layer === 'ndb' && cols.has('frequency')) {
          const hasName = cols.has('name');
          rows = db.prepare(`
            SELECT ident, lonx, laty, frequency${hasName ? ', name' : ''} FROM ndb
            WHERE ${points.where} AND ident <> '' LIMIT ?
          `).all(...points.args, limit + 1);
          result.layers.ndb = rows.slice(0, limit).map(row => [
            row.ident,
            [row.lonx, row.laty],
            {
              ...(hasName && row.name ? { name: row.name } : {}),
              freq: formatNdbFreq(row.frequency),
            },
          ]);
        } else if (layer === 'fixes' && cols.has('arinc_type')) {
          const hasJet = cols.has('num_jet_airway');
          const hasVic = cols.has('num_victor_airway');
          rows = db.prepare(`
            SELECT ident, lonx, laty, arinc_type${hasJet ? ', num_jet_airway' : ''}${hasVic ? ', num_victor_airway' : ''} FROM waypoint
            WHERE ${points.where} AND ident <> '' ${filter}
            ${hasJet ? 'ORDER BY (num_jet_airway > 0) DESC, num_jet_airway DESC, ident' : ''} LIMIT ?
          `).all(...points.args, limit + 1);
          result.layers.fixes = rows.slice(0, limit).map(row => [
            row.ident,
            [row.lonx, row.laty],
            {
              rnav: !String(row.arinc_type ?? '').startsWith('V'),
              high: hasJet ? Number(row.num_jet_airway) > 0 : false,
            },
          ]);
        } else {
          rows = db.prepare(`
            SELECT ident, lonx, laty FROM ${table}
            WHERE ${points.where} AND ident <> '' ${filter} LIMIT ?
          `).all(...points.args, limit + 1);
          result.layers[layer] = rows.slice(0, limit).map(row => [row.ident, [row.lonx, row.laty]]);
        }
      }
      if (rows.length > limit) result.incomplete.push(layer);
    }
    return result;
  });
}

const STRAIGHT_LEGS = new Set(['TF', 'DF', 'CF']);
const CURVED_LEGS = new Set(['RF', 'AF']);
const fixedTerminator = type => type === 'IF' || STRAIGHT_LEGS.has(type) || CURVED_LEGS.has(type);
const RUNWAY_CLIMB = new Set(['VA', 'CA']);
const chartPoint = (lon, lat) => Number.isFinite(lon) && Number.isFinite(lat) &&
  Math.abs(lon) <= 180 && Math.abs(lat) <= 90 ? [lon, lat] : null;

export function chartProcedureQuery(params) {
  const icao = params.get('icao')?.trim().toUpperCase();
  const side = params.get('side');
  if (!/^[A-Z0-9]{4}$/u.test(icao ?? '') || !['departure', 'arrival'].includes(side)) return null;
  const values = Object.fromEntries(['runway', 'procedure', 'transition', 'approach', 'via'].map(key =>
    [key, (params.get(key) ?? '').trim().toUpperCase().replace(/\s+/gu, ' ')]));
  if (Object.values(values).some(value => value.length > 40)) return null;
  if (values.via && side !== 'arrival') return null;
  if (values.via && values.via !== 'NONE' && (!values.approach || values.approach === 'NONE')) return null;
  return { icao, side, ...values };
}

export function chartRouteQuery(params) {
  const route = params.get('route')?.trim().toUpperCase() ?? '';
  const origin = params.get('origin')?.toUpperCase() ?? '';
  const destination = params.get('destination')?.toUpperCase() ?? '';
  if (!route || route.length > 1200 || !/^[A-Z0-9]{4}$/u.test(origin) ||
      !/^[A-Z0-9]{4}$/u.test(destination)) return null;
  return { route, origin, destination };
}

function airwayPath(rows, start, end) {
  const nodes = new Map(), links = new Map();
  for (const row of rows) {
    for (const [id, ident, lat, lon] of [
      [row.from_id, row.from_ident, row.from_laty, row.from_lonx],
      [row.to_id, row.to_ident, row.to_laty, row.to_lonx],
    ]) {
      if (!nodes.has(id)) {
        nodes.set(id, { ident, lat, lon });
        links.set(id, []);
      }
    }
    if (row.direction !== 'B') links.get(row.from_id).push(row.to_id);
    if (row.direction !== 'F') links.get(row.to_id).push(row.from_id);
  }
  const entry = [...nodes.keys()].find(id => {
    const fix = nodes.get(id);
    return fix.ident === start.ident && Math.abs(fix.lat - start.lat) < .01 &&
      Math.abs(fix.lon - start.lon) < .01;
  });
  const pending = entry == null ? [] : [entry];
  const previous = new Map([[entry, null]]);
  for (let i = 0; i < pending.length; i++) {
    const id = pending[i];
    if (id !== entry && nodes.get(id).ident === end) {
      const path = [];
      for (let at = id; at !== entry; at = previous.get(at)) path.push(nodes.get(at));
      return path.reverse();
    }
    for (const next of links.get(id)) {
      if (previous.has(next)) continue;
      previous.set(next, id);
      pending.push(next);
    }
  }
  return null;
}

export function readChartRoute({ route, origin, destination }, path) {
  return withNavdata(path, { points: [] }, db => {
    const invalid = error => ({ status: 'invalid', points: [], error });
    const tokens = route.split(/\s+/u);
    if (tokens.length > 120) return invalid('Route has too many entries');
    if (!tokens.every(token => /^[A-Z0-9]{1,12}$/u.test(token))) {
      return invalid('Use waypoint, airway or DCT identifiers separated by spaces');
    }
    if (tokens[0] === origin) tokens.shift();
    if (tokens.at(-1) === destination) tokens.pop();
    const originPoint = db.prepare('SELECT lonx AS lon, laty AS lat FROM airport WHERE ident = ? OR icao = ? LIMIT 1').get(origin, origin);
    const lookups = ['waypoint', 'vor', 'ndb', 'airport']
      .filter(table => tableColumns(db, table).has('lonx'))
      .map(table => db.prepare(`SELECT ident, lonx AS lon, laty AS lat FROM ${table} WHERE ident = ?`));
    const airway = db.prepare(`
      SELECT a.direction, a.from_waypoint_id AS from_id, a.to_waypoint_id AS to_id,
        f.ident AS from_ident, t.ident AS to_ident, a.from_laty, a.from_lonx, a.to_laty, a.to_lonx
      FROM airway a JOIN waypoint f ON f.waypoint_id = a.from_waypoint_id
      JOIN waypoint t ON t.waypoint_id = a.to_waypoint_id WHERE a.airway_name = ?
      ORDER BY a.airway_fragment_no, a.sequence_no
    `);
    const points = [];
    for (let i = 0; i < tokens.length; i++) {
      const ident = tokens[i], previous = points.at(-1);
      if (ident === 'DCT') {
        if (tokens[i + 1] === 'DCT') {
          return invalid('DCT must connect two points');
        }
        continue;
      }
      const rows = i > 0 && tokens[i - 1] !== 'DCT' ? airway.all(ident) : [];
      if (rows.length && previous) {
        const exit = tokens[++i];
        if (!exit || exit === 'DCT') return invalid(`Airway ${ident} needs an exit waypoint`);
        const segment = airwayPath(rows, previous, exit);
        if (!segment) return invalid(`${ident} does not connect ${previous.ident} to ${exit}`);
        points.push(...segment.map(point => ({ ...point, viaAirway: ident })));
        continue;
      }
      const candidates = lookups.flatMap(lookup => lookup.all(ident))
        .filter(point => Number.isFinite(point.lat) && Number.isFinite(point.lon));
      const reference = previous ?? originPoint;
      if (reference) {
        const distance = p => Math.hypot(p.lat - reference.lat,
          (((p.lon - reference.lon + 540) % 360) - 180) * Math.cos(reference.lat * Math.PI / 180));
        candidates.sort((a, b) => distance(a) - distance(b));
      }
      if (!candidates.length) return invalid(`Unrecognized waypoint or airway: ${ident}`);
      points.push({ ...candidates[0], viaAirway: 'DCT' });
    }
    return { status: 'ready', points };
  });
}

export function procedurePreviewQuery(params) {
  const icao = params.get('icao')?.trim().toUpperCase();
  const side = params.get('side');
  if (!/^[A-Z0-9]{4}$/u.test(icao ?? '') || !['departure', 'arrival'].includes(side)) return null;
  const rawRunway = (params.get('runway') ?? '').trim().toUpperCase();
  if (rawRunway.length > 10) return null;
  const runway = rawRunway ? runwayName(rawRunway) : '';
  if (runway && !/^\d{2}[LCR]?$/u.test(runway)) return null;
  return { icao, side, runway };
}

function createLegMapper(db) {
  const appLegCols = tableColumns(db, 'approach_leg');
  const transLegCols = tableColumns(db, 'transition_leg');
  const baseLegFields = 'type, fix_ident, fix_lonx, fix_laty, alt_descriptor, altitude1, altitude2, speed_limit_type, speed_limit';
  const optionalLegCols = cols => [
    'is_flyover', 'course', 'turn_direction', 'distance', 'rho',
    'recommended_fix_type', 'recommended_fix_ident', 'recommended_fix_region',
    'recommended_fix_lonx', 'recommended_fix_laty',
  ].filter(col => cols.has(col)).map(col => `, ${col}`).join('');
  const waypointCols = tableColumns(db, 'waypoint');
  const vorCols = tableColumns(db, 'vor');
  const ndbCols = tableColumns(db, 'ndb');
  const findWaypointByIdent = waypointCols.has('lonx')
    ? db.prepare(`SELECT ${waypointCols.has('region') ? 'region' : 'NULL AS region'}, lonx, laty FROM waypoint WHERE ident = ?`) : null;
  const findVorByIdent = vorCols.has('lonx')
    ? db.prepare(`SELECT ${vorCols.has('region') ? 'region' : 'NULL AS region'}, lonx, laty FROM vor WHERE ident = ?`) : null;
  const findNdbByIdent = ndbCols.has('lonx')
    ? db.prepare(`SELECT ${ndbCols.has('region') ? 'region' : 'NULL AS region'}, lonx, laty FROM ndb WHERE ident = ?`) : null;

  function resolveArc(row, fixAt) {
    if (!CURVED_LEGS.has(row.type) || !fixAt) return null;
    let center = chartPoint(row.recommended_fix_lonx, row.recommended_fix_laty);
    if (!center && row.recommended_fix_ident) {
      const recType = String(row.recommended_fix_type || '').toUpperCase();
      const queries = recType === 'V' ? [findVorByIdent, findWaypointByIdent]
        : recType === 'N' ? [findNdbByIdent, findWaypointByIdent]
        : [findWaypointByIdent, findVorByIdent, findNdbByIdent];
      const [refLon, refLat] = fixAt;
      const cosLat = Math.cos(refLat * Math.PI / 180) || 1;
      const targetRegion = String(row.recommended_fix_region || '').toUpperCase();
      let best = null, bestScore = Infinity;
      for (const query of queries) {
        if (!query) continue;
        for (const candidate of query.all(row.recommended_fix_ident)) {
          const pt = chartPoint(candidate.lonx, candidate.laty);
          if (!pt) continue;
          let dLon = pt[0] - refLon;
          if (dLon > 180) dLon -= 360;
          else if (dLon < -180) dLon += 360;
          const dLat = pt[1] - refLat;
          const degDist = Math.hypot(dLon * cosLat, dLat);
          // Terminal RF/AF center must be within ~2 degrees (~120 NM) of the leg's end fix.
          if (degDist > 2.0) continue;
          const regionBonus = targetRegion && String(candidate.region || '').toUpperCase() === targetRegion ? 0 : 0.25;
          const score = degDist + regionBonus;
          if (score < bestScore) { bestScore = score; best = pt; }
        }
        if (best) break;
      }
      center = best;
    }
    if (!center) return null;
    const rawTurn = String(row.turn_direction || '').trim().toUpperCase();
    const turn = rawTurn === 'L' || rawTurn === 'R' ? rawTurn : null;
    const radiusNm = Number.isFinite(row.rho) && row.rho > 0 ? Number(row.rho) : null;
    return {
      type: row.type,
      center,
      turn,
      ...(radiusNm != null ? { radiusNm } : {}),
    };
  }

  function mapLeg(row, missed = false) {
    const at = chartPoint(row.fix_lonx, row.fix_laty);
    const arc = resolveArc(row, at);
    return {
      type: row.type,
      ident: row.fix_ident,
      at,
      connect: missed ? true : (STRAIGHT_LEGS.has(row.type) || CURVED_LEGS.has(row.type)),
      ...(arc ? { arc } : {}),
      flyover: Boolean(row.is_flyover),
      ...(missed ? {
        course: Number.isFinite(row.course) ? Math.round(row.course) : null,
        turn: row.turn_direction || null,
      } : {}),
      altitude: row.altitude1 > 0 ? [row.alt_descriptor, row.altitude1, row.altitude2] : null,
      speed: row.speed_limit > 0 ? [row.speed_limit_type, row.speed_limit] : null,
    };
  }

  return { appLegCols, transLegCols, baseLegFields, optionalLegCols, resolveArc, mapLeg };
}

/** Batch-read all SID, STAR and approach geometry for an airport/runway in a single SQLite open. */
export function readProcedureCatalog({ icao, side, runway = '' }, path) {
  const normalizedRunway = runwayName(runway);
  const empty = {
    source, airac: null, icao, side, runway: normalizedRunway,
    airport: null, runways: [], ils: {}, procedures: [], approaches: [],
  };
  return withAirport(icao, path, empty, (db, airport, airac) => {
    const departures = side === 'departure';
    const airportCols = tableColumns(db, 'airport');
    const place = airportCols.has('lonx') && airportCols.has('laty')
      ? db.prepare(`SELECT ident, ${airportCols.has('name') ? 'name' : 'NULL AS name'}, lonx, laty FROM airport WHERE airport_id = ?`).get(airport.airport_id)
      : null;
    const rwyCols = tableColumns(db, 'runway');
    const endCols = tableColumns(db, 'runway_end');
    const hasRwyCoords = rwyCols.has('primary_lonx') && rwyCols.has('secondary_lonx');
    const rwyRows = hasRwyCoords ? db.prepare(`
      SELECT r.length, r.width, r.primary_lonx AS lon1, r.primary_laty AS lat1,
        r.secondary_lonx AS lon2, r.secondary_laty AS lat2,
        p.name AS first, p.heading AS heading1,
        ${endCols.has('has_closed_markings') ? 'p.has_closed_markings AS closed1, s.has_closed_markings AS closed2,' : '0 AS closed1, 0 AS closed2,'}
        ${endCols.has('is_takeoff') ? 'p.is_takeoff AS tkof1, s.is_takeoff AS tkof2,' : '1 AS tkof1, 1 AS tkof2,'}
        ${endCols.has('is_landing') ? 'p.is_landing AS ldg1, s.is_landing AS ldg2,' : '1 AS ldg1, 1 AS ldg2,'}
        s.name AS second, s.heading AS heading2
      FROM runway r
      JOIN runway_end p ON p.runway_end_id = r.primary_end_id
      JOIN runway_end s ON s.runway_end_id = r.secondary_end_id
      WHERE r.airport_id = ?
    `).all(airport.airport_id) : [];

    const runways = [];
    const usableNames = [];
    for (const row of rwyRows) {
      const p1 = chartPoint(row.lon1, row.lat1);
      const p2 = chartPoint(row.lon2, row.lat2);
      if (!p1 || !p2) continue;
      const ends = [
        { ident: runwayName(row.first), ends: [p1, p2], headingTrue: finiteOr(row.heading1), closed: Boolean(row.closed1), ok: departures ? row.tkof1 !== 0 : row.ldg1 !== 0 },
        { ident: runwayName(row.second), ends: [p2, p1], headingTrue: finiteOr(row.heading2), closed: Boolean(row.closed2), ok: departures ? row.tkof2 !== 0 : row.ldg2 !== 0 },
      ];
      for (const end of ends) {
        if (!end.ident) continue;
        runways.push({
          ident: end.ident,
          ends: end.ends,
          headingTrue: end.headingTrue,
          lengthFt: finiteOr(row.length),
          widthFt: finiteOr(row.width),
        });
        if (!end.closed && end.ok) usableNames.push(end.ident);
      }
    }
    const allRunways = [...new Set(usableNames.length ? usableNames : runways.map(r => r.ident))].sort();

    // ILS localizer feathers for arrival comparison map.
    const ilsFeathers = {};
    const ilsMeta = new Map();
    const ilsCols = tableColumns(db, 'ils');
    if (!departures && ilsCols.has('loc_airport_ident') && ilsCols.has('loc_runway_name')) {
      const hasFeather = ilsCols.has('end1_lonx') && ilsCols.has('end2_lonx');
      const ilsRows = db.prepare(`
        SELECT ident, frequency, loc_heading, mag_var, gs_pitch, loc_runway_name
          ${hasFeather ? ', lonx, laty, end1_lonx, end1_laty, end_mid_lonx, end_mid_laty, end2_lonx, end2_laty' : ''}
        FROM ils WHERE loc_airport_ident = ? AND loc_runway_name IS NOT NULL
      `).all(airport.ident);
      for (const row of ilsRows) {
        const rwy = runwayName(row.loc_runway_name);
        if (!rwy) continue;
        if (!ilsMeta.has(rwy)) {
          ilsMeta.set(rwy, {
            ident: row.ident || '',
            frequencyMHz: Number.isFinite(row.frequency) ? (row.frequency / 1000).toFixed(2) : null,
            courseMag: Number.isFinite(row.loc_heading) ? heading(row.loc_heading - (row.mag_var ?? airport.mag_var ?? 0)) : null,
            glideslopeDeg: Number.isFinite(row.gs_pitch) && row.gs_pitch > 0 ? row.gs_pitch : null,
          });
        }
        if (hasFeather && !ilsFeathers[rwy]) {
          const origin = chartPoint(row.lonx, row.laty);
          const end1 = chartPoint(row.end1_lonx, row.end1_laty);
          const endMid = chartPoint(row.end_mid_lonx, row.end_mid_laty);
          const end2 = chartPoint(row.end2_lonx, row.end2_laty);
          if (origin && end1 && endMid && end2) {
            ilsFeathers[rwy] = {
              ident: row.ident || '',
              freqMHz: formatVorFreq(row.frequency),
              locHeading: Number.isFinite(row.loc_heading) ? Math.round(row.loc_heading) : null,
              origin, end1, endMid, end2,
            };
          }
        }
      }
    }

    const { appLegCols, transLegCols, baseLegFields, optionalLegCols, mapLeg } = createLegMapper(db);
    const hasAppLegs = appLegCols.has('approach_id') && appLegCols.has('fix_lonx');
    const hasTrans = tableColumns(db, 'transition').has('transition_id') && transLegCols.has('transition_id') && transLegCols.has('fix_lonx');
    const appRows = db.prepare(`
      SELECT a.approach_id, a.type, a.suffix, a.fix_ident, a.arinc_name,
        COALESCE(e.name, a.runway_name) AS runway
      FROM approach a LEFT JOIN runway_end e USING (runway_end_id)
      WHERE a.airport_id = ?
      ORDER BY a.approach_id
    `).all(airport.airport_id);

    const mainLegsById = new Map();
    const missedLegsById = new Map();
    if (hasAppLegs) {
      const hasMissed = appLegCols.has('is_missed');
      const legFields = baseLegFields.split(', ').map(f => `l.${f}`).join(', ') +
        optionalLegCols(appLegCols).replace(/, /gu, ', l.');
      for (const row of db.prepare(`
        SELECT a.approach_id, ${hasMissed ? 'COALESCE(l.is_missed, 0) AS is_missed' : '0 AS is_missed'}, ${legFields}
        FROM approach a JOIN approach_leg l USING (approach_id)
        WHERE a.airport_id = ?
        ORDER BY a.approach_id, l.approach_leg_id
      `).iterate(airport.airport_id)) {
        const target = row.is_missed ? missedLegsById : mainLegsById;
        if (!target.has(row.approach_id)) target.set(row.approach_id, []);
        target.get(row.approach_id).push(row);
      }
    }

    const transByAppId = new Map();
    if (hasTrans) {
      const legFields = baseLegFields.split(', ').map(f => `l.${f}`).join(', ') +
        optionalLegCols(transLegCols).replace(/, /gu, ', l.');
      for (const row of db.prepare(`
        SELECT t.approach_id, t.transition_id, UPPER(t.fix_ident) AS trans_name, ${legFields}
        FROM approach a JOIN transition t USING (approach_id) JOIN transition_leg l USING (transition_id)
        WHERE a.airport_id = ? AND t.fix_ident <> ''
        ORDER BY t.approach_id, t.transition_id, l.transition_leg_id
      `).iterate(airport.airport_id)) {
        if (!transByAppId.has(row.approach_id)) transByAppId.set(row.approach_id, new Map());
        const byTrans = transByAppId.get(row.approach_id);
        const key = `${row.trans_name}#${row.transition_id}`;
        if (!byTrans.has(key)) byTrans.set(key, { name: row.trans_name, rows: [] });
        byTrans.get(key).rows.push(row);
      }
    }

    const isProc = row => row.type === 'GPS' && ['D', 'A'].includes(row.suffix);
    const targetSuffix = departures ? 'D' : 'A';
    const procGroups = new Map();
    for (const row of appRows) {
      if (!isProc(row) || row.suffix !== targetSuffix || !row.fix_ident) continue;
      const name = String(row.fix_ident).trim().toUpperCase();
      const applicability = runwayName(row.runway || row.arinc_name);
      const served = appliesTo(applicability, allRunways);
      if (normalizedRunway) {
        if (!served.includes(normalizedRunway)) continue;
      }
      const matchScore = normalizedRunway ? (applicability === normalizedRunway ? 2 : 1) : (applicability === 'ALL' || !applicability ? 2 : 1);
      const rawLegs = mainLegsById.get(row.approach_id) ?? [];
      const mapped = rawLegs.map(leg => mapLeg(leg, false));
      const hasCoords = mapped.some(leg => leg.at);
      let runwayLink = null;
      if (departures && normalizedRunway && hasCoords) {
        const first = mapped.findIndex(leg => leg.at);
        if (first >= 0 && rawLegs[first].type === 'DF' && rawLegs.slice(0, first).every(leg => RUNWAY_CLIMB.has(leg.type))) {
          runwayLink = { to: mapped[first].at, approximate: first > 0 };
        }
      }
      const existing = procGroups.get(name);
      if (!existing) {
        procGroups.set(name, {
          name,
          kind: departures ? 'sid' : 'star',
          score: matchScore,
          runways: new Set(served),
          legs: hasCoords ? mapped : [],
          runwayLink,
          transitions: {},
        });
      } else {
        for (const r of served) existing.runways.add(r);
        if (hasCoords && (!existing.legs.length || matchScore > existing.score)) {
          existing.legs = mapped;
          existing.score = matchScore;
          existing.runwayLink = runwayLink;
        }
      }
      const group = procGroups.get(name);
      const transMap = transByAppId.get(row.approach_id);
      if (transMap) {
        for (const entry of transMap.values()) {
          if (group.transitions[entry.name]) continue;
          const tLegs = entry.rows.map(leg => mapLeg(leg, false));
          if (tLegs.some(leg => leg.at)) group.transitions[entry.name] = tLegs;
        }
      }
    }
    const procedures = [...procGroups.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(({ name, kind, runways: rSet, legs, runwayLink, transitions }) => ({
        name, kind, runways: [...rSet].sort(), legs,
        ...(runwayLink ? { runwayLink } : {}),
        transitions,
      }));

    const approaches = [];
    if (!departures) {
      const appGroups = new Map();
      for (const row of appRows) {
        if (isProc(row)) continue;
        const end = runwayName(row.runway) || null;
        if (normalizedRunway && end && end !== normalizedRunway) continue;
        const type = approachType(row.type);
        const suffix = row.suffix?.trim() || '';
        const label = approachLabel(row.type, row.suffix, end);
        const rawMain = mainLegsById.get(row.approach_id) ?? [];
        const main = rawMain.map(leg => mapLeg(leg, false));
        const rawMissed = missedLegsById.get(row.approach_id) ?? [];
        const missed = rawMissed.map(leg => mapLeg(leg, true));
        const existing = appGroups.get(label);
        if (!existing) {
          appGroups.set(label, {
            label, type, suffix, runway: end,
            ils: end && LOCALIZER_TYPES.has(type) ? ilsMeta.get(end) ?? null : null,
            legs: main.some(l => l.at) ? main : [],
            missed: missed.some(l => l.at) ? missed : [],
            vias: {},
          });
        } else {
          if (!existing.legs.length && main.some(l => l.at)) existing.legs = main;
          if (!existing.missed.length && missed.some(l => l.at)) existing.missed = missed;
        }
        const group = appGroups.get(label);
        const transMap = transByAppId.get(row.approach_id);
        if (transMap) {
          for (const entry of transMap.values()) {
            if (group.vias[entry.name]) continue;
            const vLegs = entry.rows.map(leg => mapLeg(leg, false));
            if (vLegs.some(leg => leg.at)) group.vias[entry.name] = vLegs;
          }
        }
      }
      approaches.push(...[...appGroups.values()].sort((a, b) =>
        (a.runway === null) - (b.runway === null) || (a.runway ?? '').localeCompare(b.runway ?? '') ||
        (APPROACH_ORDER.indexOf(a.type) + 1 || 99) - (APPROACH_ORDER.indexOf(b.type) + 1 || 99) ||
        b.suffix.localeCompare(a.suffix)));
    }

    return {
      source,
      airac,
      status: 'ready',
      icao: airport.ident,
      side,
      runway: normalizedRunway,
      airport: place ? {
        icao: place.ident,
        name: place.name ?? null,
        lat: place.laty,
        lon: place.lonx,
        elevationFt: finiteOr(airport.altitude),
        transitionAltitudeFt: finiteOr(airport.transition_altitude),
        transitionLevelFt: finiteOr(airport.transition_level),
        magVar: finiteOr(airport.mag_var),
      } : null,
      runways,
      ils: ilsFeathers,
      procedures,
      approaches,
    };
  });
}

export function readChartProcedures({ icao, side, runway, procedure, transition, approach, via }, path) {
  if (procedure === 'NONE') procedure = '';
  if (transition === 'NONE') transition = '';
  if (approach === 'NONE') approach = '';
  const empty = { airac: null, runway: null, paths: [], unresolved: [] };
  return withAirport(icao, path, empty, (db, airport, airac) => {
    const result = { ...empty, airac, status: 'ready' };
    const runways = db.prepare(`
      SELECT p.name AS first, s.name AS second, p.heading AS heading1, s.heading AS heading2, r.primary_lonx AS lon1, r.primary_laty AS lat1,
        r.secondary_lonx AS lon2, r.secondary_laty AS lat2 FROM runway r
      JOIN runway_end p ON p.runway_end_id = r.primary_end_id
      JOIN runway_end s ON s.runway_end_id = r.secondary_end_id
      WHERE r.airport_id = ?
    `).all(airport.airport_id);
    runway = runwayName(runway);
    if (runway) {
      const row = runways.find(r => [r.first, r.second].some(name => runwayName(name) === runway));
      const first = row && chartPoint(row.lon1, row.lat1), second = row && chartPoint(row.lon2, row.lat2);
      if (first && second) {
        const useFirst = runwayName(row.first) === runway;
        result.runway = {
          ident: runway, ends: useFirst ? [first, second] : [second, first], headingTrue: useFirst ? row.heading1 : row.heading2,
        };
      } else result.unresolved.push(runway);
    }

    const rows = db.prepare(`
      SELECT a.approach_id, a.type, a.suffix, a.fix_ident, a.arinc_name,
        COALESCE(e.name, a.runway_name) AS runway FROM approach a
      LEFT JOIN runway_end e USING (runway_end_id)
      WHERE a.airport_id = ? ORDER BY a.approach_id
    `).all(airport.airport_id);
    const departures = side === 'departure';
    const isProcedure = row => row.type === 'GPS' && ['D', 'A'].includes(row.suffix);
    const appLegCols = tableColumns(db, 'approach_leg');
    const transLegCols = tableColumns(db, 'transition_leg');
    const baseLegFields = 'type, fix_ident, fix_lonx, fix_laty, alt_descriptor, altitude1, altitude2, speed_limit_type, speed_limit';
    const optionalLegCols = cols => [
      'is_flyover', 'course', 'turn_direction', 'distance', 'rho',
      'recommended_fix_type', 'recommended_fix_ident', 'recommended_fix_region',
      'recommended_fix_lonx', 'recommended_fix_laty',
    ].filter(col => cols.has(col)).map(col => `, ${col}`).join('');
    const mainLegs = db.prepare(`
      SELECT ${baseLegFields}${optionalLegCols(appLegCols)} FROM approach_leg
      WHERE approach_id = ? AND COALESCE(is_missed, 0) = 0 ORDER BY approach_leg_id
    `);
    const missedLegsQuery = db.prepare(`
      SELECT ${baseLegFields}${optionalLegCols(appLegCols)} FROM approach_leg
      WHERE approach_id = ? AND COALESCE(is_missed, 0) = 1 ORDER BY approach_leg_id
    `);
    const transLegs = db.prepare(`
      SELECT ${baseLegFields}${optionalLegCols(transLegCols)} FROM transition_leg
      WHERE transition_id = ? ORDER BY transition_leg_id
    `);
    const findTransition = db.prepare(`
      SELECT transition_id FROM transition WHERE approach_id = ? AND UPPER(fix_ident) = ?
      ORDER BY transition_id LIMIT 1
    `);
    const waypointCols = tableColumns(db, 'waypoint');
    const vorCols = tableColumns(db, 'vor');
    const ndbCols = tableColumns(db, 'ndb');
    const findWaypointByIdent = waypointCols.has('lonx')
      ? db.prepare(`SELECT ${waypointCols.has('region') ? 'region' : 'NULL AS region'}, lonx, laty FROM waypoint WHERE ident = ?`) : null;
    const findVorByIdent = vorCols.has('lonx')
      ? db.prepare(`SELECT ${vorCols.has('region') ? 'region' : 'NULL AS region'}, lonx, laty FROM vor WHERE ident = ?`) : null;
    const findNdbByIdent = ndbCols.has('lonx')
      ? db.prepare(`SELECT ${ndbCols.has('region') ? 'region' : 'NULL AS region'}, lonx, laty FROM ndb WHERE ident = ?`) : null;

    function resolveArc(row, fixAt) {
      if (!CURVED_LEGS.has(row.type) || !fixAt) return null;
      let center = chartPoint(row.recommended_fix_lonx, row.recommended_fix_laty);
      if (!center && row.recommended_fix_ident) {
        const recType = String(row.recommended_fix_type || '').toUpperCase();
        const queries = recType === 'V' ? [findVorByIdent, findWaypointByIdent]
          : recType === 'N' ? [findNdbByIdent, findWaypointByIdent]
          : [findWaypointByIdent, findVorByIdent, findNdbByIdent];
        const [refLon, refLat] = fixAt;
        const cosLat = Math.cos(refLat * Math.PI / 180) || 1;
        const targetRegion = String(row.recommended_fix_region || '').toUpperCase();
        let best = null, bestScore = Infinity;
        for (const query of queries) {
          if (!query) continue;
          for (const candidate of query.all(row.recommended_fix_ident)) {
            const pt = chartPoint(candidate.lonx, candidate.laty);
            if (!pt) continue;
            let dLon = pt[0] - refLon;
            if (dLon > 180) dLon -= 360;
            else if (dLon < -180) dLon += 360;
            const dLat = pt[1] - refLat;
            const degDist = Math.hypot(dLon * cosLat, dLat);
            // Terminal RF/AF center must be within ~2 degrees (~120 NM) of the leg's end fix.
            if (degDist > 2.0) continue;
            const regionBonus = targetRegion && String(candidate.region || '').toUpperCase() === targetRegion ? 0 : 0.25;
            const score = degDist + regionBonus;
            if (score < bestScore) { bestScore = score; best = pt; }
          }
          if (best) break;
        }
        center = best;
      }
      if (!center) return null;
      const rawTurn = String(row.turn_direction || '').trim().toUpperCase();
      const turn = rawTurn === 'L' || rawTurn === 'R' ? rawTurn : null;
      const radiusNm = Number.isFinite(row.rho) && row.rho > 0 ? Number(row.rho) : null;
      return {
        type: row.type,
        center,
        turn,
        ...(radiusNm != null ? { radiusNm } : {}),
      };
    }

    function pathFor(kind, label, legs) {
      return {
        kind, label,
        legs: legs.map(row => {
          const at = chartPoint(row.fix_lonx, row.fix_laty);
          const arc = resolveArc(row, at);
          return {
            type: row.type,
            ident: row.fix_ident,
            at,
            connect: STRAIGHT_LEGS.has(row.type) || CURVED_LEGS.has(row.type),
            ...(arc ? { arc } : {}),
            flyover: Boolean(row.is_flyover),
            altitude: row.altitude1 > 0 ? [row.alt_descriptor, row.altitude1, row.altitude2] : null,
            speed: row.speed_limit > 0 ? [row.speed_limit_type, row.speed_limit] : null,
          };
        }),
      };
    }

    // Attach ILS localizer feather geometry for the arrival runway when available.
    if (!departures && runway && tableColumns(db, 'ils').has('end1_lonx')) {
      const ilsRows = db.prepare(`
        SELECT ident, frequency, loc_heading, loc_runway_name, lonx, laty,
          end1_lonx, end1_laty, end_mid_lonx, end_mid_laty, end2_lonx, end2_laty
        FROM ils WHERE loc_airport_ident = ? AND loc_runway_name IS NOT NULL
      `).all(airport.ident);
      const match = ilsRows.find(r => runwayName(r.loc_runway_name) === runway);
      const origin = match && chartPoint(match.lonx, match.laty);
      const end1 = match && chartPoint(match.end1_lonx, match.end1_laty);
      const endMid = match && chartPoint(match.end_mid_lonx, match.end_mid_laty);
      const end2 = match && chartPoint(match.end2_lonx, match.end2_laty);
      if (origin && end1 && endMid && end2) {
        result.ils = {
          ident: match.ident || '',
          freqMHz: formatVorFreq(match.frequency),
          locHeading: Number.isFinite(match.loc_heading) ? Math.round(match.loc_heading) : null,
          origin, end1, endMid, end2,
        };
      }
    }
    function addPath(section) {
      if (section.legs.some(leg => leg.at)) result.paths.push(section);
      else result.unresolved.push(section.label);
    }

    if (procedure && !(departures && procedure === 'RV')) {
      const kind = departures ? 'sid' : 'star';
      const candidates = rows.filter(row => isProcedure(row) && row.suffix === (departures ? 'D' : 'A') &&
        row.fix_ident === procedure).map(row => {
        const applicability = runwayName(row.runway || row.arinc_name);
        const match = runway ? applicability === runway ? 2 : appliesTo(applicability, [runway]).length : 0;
        const branch = transition && findTransition.get(row.approach_id, transition);
        return { row, applicability, match, branch };
      }).filter(candidate => runway ? candidate.match > 0 : candidate.applicability === 'ALL' || !candidate.applicability);
      candidates.sort((a, b) => Number(Boolean(b.branch)) - Number(Boolean(a.branch)) || b.match - a.match);
      const selection = candidates[0];
      if (selection) {
        const rawLegs = mainLegs.all(selection.row.approach_id);
        const center = pathFor(kind, procedure, rawLegs);
        if (departures && result.runway) {
          const first = center.legs.findIndex(leg => leg.at);
          if (first >= 0 && rawLegs[first].type === 'DF' &&
              rawLegs.slice(0, first).every(leg => RUNWAY_CLIMB.has(leg.type))) {
            // A climb-to-altitude leg has no fixed turn point. Draw its connection schematically.
            result.runwayLink = { to: center.legs[first].at, approximate: first > 0 };
          }
        }
        const branch = selection.branch && pathFor('transition', transition, transLegs.all(selection.branch.transition_id));
        if (transition && !branch) result.unresolved.push(transition);
        if (!departures && branch) addPath(branch);
        addPath(center);
        if (departures && branch) addPath(branch);
      } else result.unresolved.push(procedure, ...(transition ? [transition] : []));
    }

    if (!departures && approach) {
      let matches = rows.filter(row => {
        if (isProcedure(row)) return false;
        const end = runwayName(row.runway);
        if (runway && end && end !== runway) return false;
        const label = approachLabel(row.type, row.suffix, end);
        return approach === label || (runway && end === runway && approach === label.slice(0, -(end.length + 1)));
      });
      if (!matches.length) {
        matches = rows.filter(row => {
          if (isProcedure(row)) return false;
          const end = runwayName(row.runway);
          if (runway && end && end !== runway) return false;
          const base = approachLabel(row.type, '', end);
          return approach === base || (runway && end === runway && approach === approachType(row.type));
        }).sort((a, b) => String(b.suffix || '').localeCompare(String(a.suffix || '')));
      }
      let selection = matches[0];
      const explicitVia = via && via !== 'NONE';
      if (selection) {
        const starExit = result.paths.find(path => path.kind === 'star')?.legs.at(-1);
        // A blank VIA permits the existing exact STAR connection. NONE suppresses it.
        const name = via === 'NONE' ? '' : via || (starExit?.at && fixedTerminator(starExit.type) && starExit.ident);
        if (name) {
          let resolved = false;
          for (const candidate of matches) {
            const branch = findTransition.get(candidate.approach_id, name);
            if (!branch) continue;
            const entry = pathFor('approach-transition', name, transLegs.all(branch.transition_id));
            const first = entry.legs[0];
            if (!explicitVia && !(first?.ident === starExit.ident && fixedTerminator(first.type) &&
              first.at?.every((value, axis) => Math.abs(value - starExit.at[axis]) < .001))) continue;
            if (!entry.legs.some(leg => leg.at)) continue;
            addPath(entry);
            selection = candidate;
            resolved = true;
            break;
          }
          if (explicitVia && !resolved) result.unresolved.push(name);
        }
        addPath(pathFor('approach', approach, mainLegs.all(selection.approach_id)));
        const rawMissed = missedLegsQuery.all(selection.approach_id);
        const missed = rawMissed.map(row => {
          const at = chartPoint(row.fix_lonx, row.fix_laty);
          const arc = resolveArc(row, at);
          return {
            type: row.type,
            ident: row.fix_ident,
            at,
            connect: true,
            ...(arc ? { arc } : {}),
            flyover: Boolean(row.is_flyover),
            course: Number.isFinite(row.course) ? Math.round(row.course) : null,
            turn: row.turn_direction || null,
            altitude: row.altitude1 > 0 ? [row.alt_descriptor, row.altitude1, row.altitude2] : null,
            speed: row.speed_limit > 0 ? [row.speed_limit_type, row.speed_limit] : null,
          };
        });
        if (missed.some(leg => leg.at)) result.missed = missed;
      } else result.unresolved.push(approach, ...(explicitVia ? [via] : []));
    }
    return result;
  });
}
