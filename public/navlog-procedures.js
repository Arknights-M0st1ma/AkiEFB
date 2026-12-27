import { approachType, procedureName as upper, terminalSelection } from './clearance-procedures.js';

// A blank clearance inherits the OFP. A runway change can select different legs of the same SID.
export function departureSelection(flight, clearance) {
  const entry = terminalSelection('departure', clearance, flight);
  if (!entry?.procedure) return null;
  const transition = entry.transition === 'NONE' ? '' : entry.transition;
  if (entry.runway === upper(flight.departureRunway) && entry.procedure === entry.plannedProcedure &&
      transition === entry.plannedTransition) return null;
  return entry;
}

export function arrivalSelection(flight, clearance) {
  const entry = terminalSelection('arrival', clearance, flight);
  if (!entry) return null;
  const { runway, procedure, transition, approach, via } = entry;
  const branch = transition === 'NONE' ? '' : transition;
  if (runway === upper(flight.arrivalRunway) && procedure === entry.plannedProcedure &&
      branch === entry.plannedTransition && !via &&
      approachType(approach, runway) === approachType(entry.plannedApproach, runway)) return null;
  return entry;
}

export function sameWaypoint(a, b) {
  return !!a && !!b && upper(a.ident) === upper(b.ident) &&
    [a.latitude, a.longitude, b.latitude, b.longitude].every(Number.isFinite) &&
    Math.abs(a.latitude - b.latitude) < .01 && Math.abs(a.longitude - b.longitude) < .01;
}

export function arrivalSummary(arrival) {
  if (!arrival) return '';
  const { rwy, star, trans, app, via, autoVia } = arrival;
  const entry = [trans === 'NONE' ? 'NO TRANS' : trans, star === 'NONE' ? 'NO STAR' : star].filter(Boolean).join(' ');
  const transition = via || autoVia;
  const approach = app === 'NONE' ? '' : approachType(app, rwy);
  const final = [approach || (rwy && 'RWY'), rwy].filter(Boolean).join(' ');
  return [entry, transition === 'NONE' ? 'NO VIA' : transition && 'VIA ' + transition,
    app === 'NONE' && 'NO APP', final].filter(Boolean).join(' · ');
}

function changedLeg(fix) {
  // Keep the OFP comparison at a shared fix, but never attribute its old inbound leg to a new one.
  return { ...fix, revisedLeg: true, distanceNm: null, trackMagDeg: null, moraFt: null, timeLegSeconds: null };
}

// Only fold a consecutive overlap at a join. An ident can recur elsewhere in the flight.
function overlap(left, right) {
  for (let count = Math.min(left.length, right.length); count > 0; count--) {
    if (!sameWaypoint(left.at(-1), right[count - 1])) continue;
    if (left.slice(-count).every((fix, n) => sameWaypoint(fix, right[n]))) return count;
  }
  return 0;
}

// Keep OFP comparisons on shared fixes. A new inbound leg has no filed track, time or distance.
function replaceLegs(base, start, end, fixes) {
  const navlog = base.slice(0, start);
  let search = start;
  for (const fix of fixes) {
    let match = search;
    while (match < end && !sameWaypoint(fix, base[match])) match++;
    if (match < end) {
      const original = base[match];
      const sameLeg = match === 0 ? !navlog.length : sameWaypoint(navlog.at(-1), base[match - 1]);
      navlog.push({ ...(sameLeg ? original : changedLeg(original)), viaAirway: fix.viaAirway,
        stage: fix.stage });
      search = match + 1;
    } else {
      navlog.push(fix);
    }
  }
  if (end < base.length && (end > start || fixes.length) && !sameWaypoint(navlog.at(-1), base[end - 1])) {
    navlog.push(changedLeg(base[end++]));
  }
  navlog.push(...base.slice(end));
  return navlog;
}

export const runwayFix = ident => /^RWY?\d{1,2}[LCR]?$/u.test(upper(ident));

// MAP accepts the whole filed route or just the enroute portion. DEP and ARR
// remain authoritative for procedures, including after reverting a route edit.
export function enrouteText(flight, text) {
  const tokens = upper(text).split(/\s+/u);
  for (const name of [flight.origin, flight.sid, flight.sidTransition].map(upper).filter(Boolean)) {
    if (tokens[0] === name) tokens.shift();
  }
  for (const name of [flight.destination, flight.arrivalApproach, flight.star, flight.starTransition].map(upper).filter(Boolean)) {
    if (tokens.at(-1) === name) tokens.pop();
  }
  return tokens.join(' ') || 'DCT';
}

// DCT and NONE can mean no procedure in the OFP. Matching them as
// procedure names would protect ordinary direct legs from a MAP edit.
const isProcedure = name => name && name !== 'DCT' && name !== 'NONE';

function departureEnd(base, flight, start) {
  const labels = ['SID', flight.sid, flight.sidTransition].map(upper).filter(isProcedure);
  let end = start;
  while (end < base.length && upper(base[end].ident) !== upper(flight.destination) &&
    (labels.includes(upper(base[end].viaAirway)) || runwayFix(base[end].ident))) end++;
  return end;
}

function arrivalStart(base, flight, first, end) {
  const labels = ['STAR', 'STAR TRANS', 'APP', 'APPR', 'APPROACH', 'APP VIA', flight.star, flight.starTransition,
    flight.arrivalApproach, flight.arrivalApproach && flight.arrivalApproach + ' ' + flight.arrivalRunway]
    .map(upper).filter(isProcedure);
  let start = end;
  while (start > first && (labels.includes(upper(base[start - 1].viaAirway)) || runwayFix(base[start - 1].ident))) start--;
  return start;
}

export function withEnroute(plan, modification, departure, arrival) {
  if (!modification) return plan;
  const { flight, planned } = plan;
  const base = planned.navlog ?? [];
  const first = upper(base[0]?.ident) === upper(flight.origin) ? 1 : 0;
  const last = upper(base.at(-1)?.ident) === upper(flight.destination) ? base.length - 1 : base.length;
  const start = departureEnd(base, flight, first);
  const end = arrivalStart(base, flight, start, last);
  // An explicit terminal edit will replace the old join below. In that case
  // keep every typed fix until the selected procedure can consume the overlap.
  const fixes = modification.fixes.slice(departure ? 0 : overlap(base.slice(0, start), modification.fixes));
  const shared = arrival ? 0 : overlap(fixes, base.slice(end));
  const navlog = replaceLegs(base, start, end, fixes.slice(0, fixes.length - shared));
  if (last === base.length && flight.destination && Number.isFinite(flight.destinationLatitude) &&
      Number.isFinite(flight.destinationLongitude)) {
    navlog.push({ ident: flight.destination, latitude: flight.destinationLatitude, longitude: flight.destinationLongitude,
      viaAirway: 'DCT', revisedLeg: true });
  }
  return { ...plan, modification, filedNavlog: base, planned: { ...planned, navlog } };
}

export function withDeparture(plan, departure) {
  if (!departure) return plan;
  const { flight, planned } = plan;
  const base = planned.navlog ?? [];
  const start = base.length && upper(base[0].ident) === upper(flight.origin) ? 1 : 0;
  let end = departureEnd(base, flight, start);
  end += overlap(departure.fixes, base.slice(end));
  const navlog = replaceLegs(base, start, end, departure.fixes);
  return { ...plan, departure, planned: { ...planned, navlog } };
}

export function withArrival(plan, arrival) {
  if (!arrival) return plan;
  const { flight, planned } = plan;
  const base = planned.navlog ?? [];
  const hasDestination = base.length && upper(base.at(-1).ident) === upper(flight.destination);
  const end = hasDestination ? base.length - 1 : base.length;
  const first = (upper(base[0]?.ident) === upper(flight.origin) ? 1 : 0) + (plan.departure?.fixes.length ?? 0);
  const start = arrivalStart(base, flight, first, end);

  // Retain the enroute leg into the STAR entry, even when it also starts the transition.
  const shared = overlap(base.slice(0, start), arrival.fixes);
  const navlog = replaceLegs(base, start, end, arrival.fixes.slice(shared));
  if (hasDestination) {
    // Keep the airport row for its OFP comparisons and checks. The runway ends the flight.
    const airport = navlog.at(-1);
    navlog[navlog.length - 1] = arrival.rwy
      ? { ...changedLeg(airport), stage: 'ARR', viaAirway: 'RWY ' + arrival.rwy, distanceNm: 0 }
      : { ...airport, stage: 'ARR', viaAirway: 'DCT' };
  }
  return { ...plan, arrival, planned: { ...planned, navlog } };
}

// The bridge and tablet always rebuild both ends from the same immutable OFP.
export function withProcedures(plan, departure, arrival, modification) {
  return withArrival(withDeparture(withEnroute(plan, modification, departure, arrival), departure), arrival);
}
