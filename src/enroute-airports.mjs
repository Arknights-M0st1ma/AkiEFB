import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { navdataPath } from './navdata.mjs';
import { distanceNm } from '../public/navlog-model.js';

// Conservative application screening thresholds in metres, not certified landing distances.
const profiles = [
  [/^(A388|B748)$/u, 3000, 60],
  [/^(A35[09K]|B77[23789WL]|A34[0256]|B74[1234567S])$/u, 3000, 45],
  [/^(A33[02389]|B78[789X]|B76[234]|A30[0B]|A310|MD11|DC10)$/u, 2800, 45],
  [/^(A3(?:18|19|20|21)|A(?:19|20|21)N|B73[123456789BCDEHJM]|B3[789]M|B75[23]|BCS[13]|E19[025])$/u, 2200, 45],
  [/^(E1[347]0|E[1759]0L|CRJ[1279X]|MD8[12378]|B712)$/u, 1800, 30],
  [/^(AT4[2356]|AT7[2568]|DH8[ABCD]|SF34|JS[34][12])$/u, 1400, 30],
  [/^(C172|C182|C208|SR20|SR22|PA28|DA40|DA42|BE58)$/u, 1000, 18],
];
export function aircraftRunwayProfile(aircraft) {
  const entry = profiles.find(([pattern]) => pattern.test(aircraft));
  return entry ? { aircraft, lengthM: entry[1], widthM: entry[2], instrumentApproach: entry[1] >= 1800 } : null;
}

export function enrouteAirports({ latitude, longitude, aircraft }, path) {
  const profile = aircraftRunwayProfile(aircraft);
  const empty = { profile, airac: null, airports: [] };
  if (!profile) return { ...empty, status: 'unknown-aircraft' };
  const file = navdataPath(path);
  if (!file || !existsSync(file)) return { ...empty, status: 'missing' };
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const meta = db.prepare('SELECT airac_cycle, data_source FROM metadata').get();
    if (!/^(NAVIGRAPH|JEPPESEN|NG)$/iu.test(meta?.data_source ?? '')) throw new Error('Unsupported navigation database');
    const rows = db.prepare(`
      SELECT a.airport_id, COALESCE(NULLIF(a.icao, ''), a.ident) AS icao, a.name,
        a.laty AS latitude, a.lonx AS longitude, a.altitude AS elevationFt,
        e.name AS runway, r.length * .3048 AS lengthM, r.width * .3048 AS widthM,
        (r.length - e.offset_threshold) * .3048 AS landingLengthM,
        r.surface, p.type AS approachType, p.suffix AS approachSuffix
      FROM airport a JOIN runway r USING (airport_id)
      JOIN runway_end e ON e.runway_end_id IN (r.primary_end_id, r.secondary_end_id)
      LEFT JOIN approach p ON p.airport_id = a.airport_id AND p.runway_end_id = e.runway_end_id
        AND NOT (p.type = 'GPS' AND COALESCE(p.suffix, '') IN ('A', 'D'))
      WHERE a.is_closed = 0 AND a.is_military = 0 AND a.laty BETWEEN ? AND ?
        AND e.has_closed_markings = 0 AND e.is_landing = 1
        AND r.width * .3048 >= ? AND (r.length - e.offset_threshold) * .3048 >= ?
        AND (r.surface IS NULL OR r.surface IN ('A', 'C', 'B', 'ASPHALT', 'CONCRETE', 'BITUMINOUS', 'UH'))
    `).all(Math.max(-90, latitude - 10), Math.min(90, latitude + 10), profile.widthM - .5, profile.lengthM - .5);
    const best = new Map();
    const priority = type => type === 'ILS' ? 0 : ['RNAV', 'GPS', 'GLS'].includes(type) ? 1 : type ? 2 : 3;
    for (const row of rows) {
      // Navigraph retains Kai Tak procedures for simulator use although the airport closed in 1998.
      if (row.icao === 'VHHX') continue;
      if (!/^[A-Z0-9]{4}$/u.test(row.icao) || profile.instrumentApproach && !row.approachType) continue;
      const distance = distanceNm({ latitude, longitude }, row);
      if (!Number.isFinite(distance) || distance > 600) continue;
      const previous = best.get(row.airport_id);
      if (!previous || priority(row.approachType) < priority(previous.approachType) ||
          priority(row.approachType) === priority(previous.approachType) && row.landingLengthM > previous.landingLengthM) {
        best.set(row.airport_id, { ...row, distanceNm: distance });
      }
    }
    return {
      profile, airac: String(meta.airac_cycle), status: 'ready',
      airports: [...best.values()].sort((a, b) => a.distanceNm - b.distanceNm || a.icao.localeCompare(b.icao)).slice(0, 3)
        .map(({ airport_id, ...airport }) => airport),
    };
  } finally { db.close(); }
}
