import { chartProcedureQuery, readChartProcedures } from './navdata.mjs';
import { departureSelection, sameWaypoint } from '../public/navlog-departure.js';

// Resolve on the bridge so manual edits, the procedure picker and restored clearances all use
// the same local navdata as MAP, even when MAP has never been opened.
export function resolveDeparture(flight, clearance, read = readChartProcedures) {
  if (!clearance || typeof clearance !== 'object' || Array.isArray(clearance) || !['rwy', 'sid', 'trans'].every(name =>
    typeof (clearance[name] ?? '') === 'string' && (clearance[name] ?? '').length <= 40)) {
    throw new Error('Invalid departure clearance');
  }
  const selection = departureSelection(flight, clearance);
  if (!selection) return null;
  const query = chartProcedureQuery(new URLSearchParams(selection.query));
  if (!query) throw new Error('Invalid departure clearance');
  const { runway: rwy, procedure: sid, transition: trans } = query;
  const fixes = [];
  if (sid !== 'NONE' && sid !== 'RV') {
    let data;
    try { data = read(query); }
    catch { throw new Error('Could not read Little Navmap navdata for ' + sid); }
    if (data.status === 'missing') throw new Error('Install Little Navmap navdata to load ' + sid);
    if (data.status !== 'ready' || data.unresolved.length) {
      throw new Error('No departure legs for ' + (data.unresolved.join(', ') || sid));
    }
    for (const path of data.paths) {
      for (const leg of path.legs) {
        if (!leg.ident || !leg.at?.every(Number.isFinite) || !(leg.connect || leg.type === 'IF')) continue;
        if (leg.ident === flight.origin || /^RWY?\d{1,2}[LCR]?$/u.test(leg.ident)) continue;
        const fix = { ident: leg.ident, latitude: leg.at[1], longitude: leg.at[0],
          viaAirway: path.label, stage: path.kind === 'sid' ? 'SID' : 'TRANS' };
        if (!sameWaypoint(fixes.at(-1), fix)) fixes.push(fix);
      }
    }
    if (!fixes.length) throw new Error('No fixed waypoints for ' + sid);
  }
  return { rwy, sid, trans, fixes };
}

// Match the unchanged tail first. Repeated idents farther down the route keep their own records.
export function remapNavlog(before, after, records, route) {
  const indexes = new Map();
  let i = before.length - 1, j = after.length - 1;
  while (i >= 0 && j >= 0 && (before[i] === after[j] || sameWaypoint(before[i], after[j]))) {
    indexes.set(i--, j--);
  }
  let next = 0;
  for (let old = 0; old <= i; old++) {
    for (let n = next; n <= j; n++) {
      if (before[old] !== after[n] && !sameWaypoint(before[old], after[n])) continue;
      indexes.set(old, n);
      next = n + 1;
      break;
    }
  }
  const remap = entries => {
    const result = {};
    for (const [index, value] of Object.entries(entries ?? {})) {
      if (indexes.has(+index)) result[indexes.get(+index)] = value;
    }
    return result;
  };
  const lost = Object.keys(records).find(index => !indexes.has(+index));
  if (lost != null) throw new Error('Recorded waypoint ' + before[lost].ident + ' would be removed');
  const updatedRecords = remap(records);
  const updated = { ...route, skipped: remap(route.skipped) };
  if (route.holdUntilIndex != null) updated.holdUntilIndex = indexes.get(route.holdUntilIndex);
  if (route.direct) {
    const direct = route.direct;
    const targetIndex = indexes.get(direct.targetIndex);
    if (targetIndex == null) throw new Error('Cancel Direct to before removing its target');
    const fromIndex = Math.max(-1, ...Object.keys(updatedRecords).map(Number)) + 1;
    const fromProgress = Math.max(-1, direct.fromProgress + targetIndex - direct.targetIndex);
    updated.direct = { ...direct, fromIndex, fromProgress, targetIndex,
      previousHoldUntilIndex: indexes.get(direct.previousHoldUntilIndex) };
    for (let n = fromIndex; n < targetIndex; n++) {
      updated.skipped[n] ??= { reason: 'direct', directId: direct.id, recordedAtMs: Date.now() };
    }
  }
  return { records: updatedRecords, route: updated };
}
