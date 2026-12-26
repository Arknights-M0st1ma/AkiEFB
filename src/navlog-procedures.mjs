import { chartProcedureQuery, readChartProcedures, chartRouteQuery, readChartRoute } from './navdata.mjs';
import { arrivalSelection, departureSelection, enrouteText, runwayFix, sameWaypoint } from '../public/navlog-procedures.js';
import { validPosition } from '../public/navlog-model.js';

// Only accept text. Coordinates and airway expansions always come from the
// Bridge's own database, just as they do for a MAP preview.
export function resolveModification(flight, input, read = readChartRoute) {
  if (typeof input !== 'string' || !input.trim() || input.length > 1200) throw new Error('Enter a route of up to 1,200 characters');
  const text = input.trim().toUpperCase().replace(/\s+/gu, ' ');
  const query = chartRouteQuery(new URLSearchParams({ route: enrouteText(flight, text),
    origin: flight.origin, destination: flight.destination }));
  if (!query) throw new Error('Check the flight airports and route');
  let result;
  try { result = read(query); }
  catch { throw new Error('Could not read Little Navmap navdata'); }
  if (result.status === 'missing') throw new Error('Install Little Navmap navdata');
  if (result.status !== 'ready') throw new Error(result.error || 'Could not resolve the route');
  const fixes = result.points.map(({ ident, lat, lon, viaAirway }) =>
    ({ ident, latitude: lat, longitude: lon, viaAirway, stage: 'MAP', revisedLeg: true }));
  if (fixes.some(fix => !fix.ident || !validPosition(fix))) throw new Error('Invalid waypoint in route');
  return { text, fixes };
}

// Resolve on the bridge so manual edits, the procedure picker and restored clearances all use
// the same local navdata as MAP, even when MAP has never been opened.
function clearanceQuery(side, flight, clearance) {
  const departure = side === 'departure';
  const fields = departure ? ['rwy', 'sid', 'trans'] : ['rwy', 'star', 'trans', 'app', 'via'];
  if (!clearance || typeof clearance !== 'object' || Array.isArray(clearance) || !fields.every(name =>
    typeof (clearance[name] ?? '') === 'string' && (clearance[name] ?? '').length <= 40)) {
    throw new Error('Invalid ' + side + ' clearance');
  }
  const selection = (departure ? departureSelection : arrivalSelection)(flight, clearance);
  if (!selection) return null;
  const query = chartProcedureQuery(new URLSearchParams(selection.query));
  if (!query) throw new Error('Invalid ' + side + ' clearance');
  return query;
}

function readLegs(query, read) {
  const label = [query.procedure, query.approach, query.runway].find(value => value && value !== 'NONE');
  let data;
  try { data = read(query); }
  catch { throw new Error('Could not read Little Navmap navdata for ' + label); }
  if (data.status === 'missing') throw new Error('Install Little Navmap navdata to load ' + label);
  if (data.status !== 'ready' || data.unresolved.length) {
    throw new Error('No ' + query.side + ' legs for ' + (data.unresolved.join(', ') || label));
  }
  const stages = { sid: 'SID', transition: query.side === 'departure' ? 'TRANS' : 'STAR TRANS',
    star: 'STAR', 'approach-transition': 'APP VIA', approach: 'APP' };
  const fixes = [];
  for (const path of data.paths) {
    for (const leg of path.legs) {
      if (!leg.ident || leg.at?.length !== 2 || !leg.at.every(Number.isFinite) || !(leg.connect || leg.type === 'IF')) continue;
      if (leg.ident === query.icao || runwayFix(leg.ident)) continue;
      const fix = { ident: leg.ident, latitude: leg.at[1], longitude: leg.at[0],
        viaAirway: path.label, stage: stages[path.kind] };
      if (!sameWaypoint(fixes.at(-1), fix)) fixes.push(fix);
    }
  }
  return { data, fixes };
}

export function resolveDeparture(flight, clearance, read = readChartProcedures) {
  const query = clearanceQuery('departure', flight, clearance);
  if (!query) return null;
  const { runway: rwy, procedure: sid, transition: trans } = query;
  if (sid === 'NONE' || sid === 'RV') return { rwy, sid, trans, fixes: [] };
  const { fixes } = readLegs(query, read);
  if (!fixes.length) throw new Error('No fixed waypoints for ' + sid);
  return { rwy, sid, trans, fixes };
}

export function resolveArrival(flight, clearance, read = readChartProcedures) {
  const query = clearanceQuery('arrival', flight, clearance);
  if (!query) return null;
  const { runway: rwy, procedure: star, transition: trans, approach: app, via } = query;
  const arrival = { rwy, star, trans, app, via };
  const procedure = [star, app].find(value => value && value !== 'NONE');
  if (!rwy && !procedure) return { ...arrival, fixes: [] };
  const { data, fixes } = readLegs(query, read);
  if (procedure && !fixes.length) throw new Error('No fixed waypoints for ' + procedure);
  // MAP supplies the runway ends in landing order. Never append its separate missed approach.
  if (rwy) {
    const end = data.runway?.ends?.[0];
    if (end?.length !== 2 || !end.every(Number.isFinite)) throw new Error('No runway position for ' + rwy);
    fixes.push({ ident: 'RW' + data.runway.ident, latitude: end[1], longitude: end[0],
      viaAirway: app && app !== 'NONE' ? app : 'DCT', stage: 'RWY' });
  }
  const autoVia = !via && data.paths.find(path => path.kind === 'approach-transition')?.label;
  return { ...arrival, ...(autoVia && { autoVia }), fixes };
}

// Reserve the unchanged end first so repeated fixes retain the correct checks.
export function remapNavlog(before, after, records, route, arrivalChanged = false) {
  const indexes = new Map();
  let first = 0, i = before.length - 1, j = after.length - 1;
  if (arrivalChanged) {
    while (first <= i && first <= j && (before[first] === after[first] || sameWaypoint(before[first], after[first]))) {
      indexes.set(first, first);
      first++;
    }
  }
  while (i >= first && j >= first && (before[i] === after[j] || sameWaypoint(before[i], after[j]))) {
    indexes.set(i--, j--);
  }
  let next = first;
  for (let old = first; old <= i; old++) {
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
    const from = Math.floor(direct.fromProgress);
    const shift = indexes.has(from) ? indexes.get(from) - from : arrivalChanged ? 0 : targetIndex - direct.targetIndex;
    const fromProgress = Math.min(targetIndex, Math.max(-1, direct.fromProgress + shift));
    updated.direct = { ...direct, fromIndex, fromProgress, targetIndex,
      previousHoldUntilIndex: indexes.get(direct.previousHoldUntilIndex) };
    for (let n = fromIndex; n < targetIndex; n++) {
      updated.skipped[n] ??= { reason: 'direct', directId: direct.id, recordedAtMs: Date.now() };
    }
  }
  return { records: updatedRecords, route: updated };
}
