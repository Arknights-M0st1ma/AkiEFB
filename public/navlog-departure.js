import { procedureName as upper, terminalSelection } from './clearance-procedures.js';

// A blank clearance inherits the OFP. A runway change can select different legs of the same SID.
export function departureSelection(flight, clearance) {
  const entry = terminalSelection('departure', clearance, flight);
  if (!entry?.procedure) return null;
  const transition = entry.transition === 'NONE' ? '' : entry.transition;
  if (entry.runway === upper(flight.departureRunway) && entry.procedure === entry.plannedProcedure &&
      transition === entry.plannedTransition) return null;
  return entry;
}

export function sameWaypoint(a, b) {
  return !!a && !!b && upper(a.ident) === upper(b.ident) &&
    [a.latitude, a.longitude, b.latitude, b.longitude].every(Number.isFinite) &&
    Math.abs(a.latitude - b.latitude) < .01 && Math.abs(a.longitude - b.longitude) < .01;
}

function changedLeg(fix) {
  // Keep the OFP comparison at a shared fix, but never attribute its old inbound leg to a new one.
  return { ...fix, revisedLeg: true, distanceNm: null, trackMagDeg: null, moraFt: null, timeLegSeconds: null };
}

// Both the bridge recorder and the tablet build the same indexed route from the immutable OFP.
export function withDeparture(plan, departure) {
  if (!departure) return plan;
  const { flight, planned } = plan;
  const base = planned.navlog ?? [];
  const labels = ['SID', flight.sid, flight.sidTransition].map(upper).filter(Boolean);
  const start = base.length && upper(base[0].ident) === upper(flight.origin) ? 1 : 0;
  let end = start;
  while (end < base.length && upper(base[end].ident) !== upper(flight.destination) &&
    (labels.includes(upper(base[end].viaAirway)) || /^RWY?\d{1,2}[LCR]?$/u.test(upper(base[end].ident)))) end++;

  // The OFP can file the end of the transition as one or more enroute points.
  // Only fold a consecutive overlap at the join, never an ident later in the flight.
  const exit = departure.fixes.at(-1);
  for (let count = Math.min(departure.fixes.length, base.length - end); count > 0; count--) {
    if (!sameWaypoint(exit, base[end + count - 1])) continue;
    if (!departure.fixes.slice(-count).every((fix, n) => sameWaypoint(fix, base[end + n]))) continue;
    end += count;
    break;
  }
  const navlog = base.slice(0, start);
  let search = start;
  for (const fix of departure.fixes) {
    let match = search;
    while (match < end && !sameWaypoint(fix, base[match])) match++;
    if (match < end) {
      const original = base[match];
      const sameLeg = match === 0 ? !navlog.length : sameWaypoint(navlog.at(-1), base[match - 1]);
      navlog.push({ ...(sameLeg ? original : changedLeg(original)), viaAirway: fix.viaAirway,
        stage: original.stage || fix.stage });
      search = match + 1;
    } else {
      navlog.push(fix);
    }
  }
  if (end < base.length && (end > start || exit) && !sameWaypoint(navlog.at(-1), base[end - 1])) {
    navlog.push(changedLeg(base[end++]));
  }
  navlog.push(...base.slice(end));
  return { ...plan, departure, planned: { ...planned, navlog } };
}
