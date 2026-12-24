import { procedureName as upper } from './clearance-procedures.js';

const vector = /^(?:RV|VECTORS?|NONE)$/u;
const speed = /^(?:[KN]\d{4}|M\d{3})(?:[FA]\d{3}|[SM]\d{4}|VFR)?$/u;

// Only inspect the imported OFP. A MAP edit or a clearance must never change the suggestion.
function corridor(flight, navlog, departure) {
  const skip = new Set(['', 'DCT', 'TOC', 'TOD', 'T/C', 'T/D', upper(flight.origin), upper(flight.destination)]);
  const ignore = ident => skip.has(ident) || /^RWY?\d{1,2}[LCR]?$/u.test(ident);
  const points = navlog.map(p => ({
    ident: upper(p.ident), lat: p.latitude, lon: p.longitude, via: upper(p.viaAirway),
  })).filter(p => !ignore(p.ident));
  if (!departure) points.reverse();

  // viaAirway describes the inbound leg. The SID ends on its last leg, whereas
  // the STAR starts at the fix immediately before its first leg.
  const labels = (departure ? ['SID', flight.sid, flight.sidTransition] : ['STAR', flight.star, flight.starTransition])
    .map(upper).filter(label => !ignore(label) && !vector.test(label));
  let count = 0;
  while (count < points.length && labels.includes(points[count].via)) count++;
  const boundary = count ? points[departure ? count - 1 : count] : null;

  const route = upper(flight.route);
  if (!route) return boundary;
  const procedures = ['SID', 'STAR', flight.sid, flight.star, flight.arrivalApproach].map(upper)
    .filter(name => !vector.test(name));
  const tokens = route.split(/[\s.]+/u).filter(word => !ignore(word)).map(word => word.split('/')[0])
    .filter(word => !ignore(word) && !speed.test(word) && !procedures.includes(word));
  if (!departure) tokens.reverse();
  // A named TRANS can also be the published fix. Keep it if the navlog locates it.
  for (const word of tokens) {
    if (vector.test(word)) return null;
    if (word === boundary?.ident) return boundary;
    const index = points.findIndex(p => p.ident === word);
    // A TRANS named for an inner fix is not itself an enroute connection.
    if (labels.includes(word) && index < count && boundary) return boundary;
    if (index >= 0) return points[index];
    if (labels.includes(word)) continue;
    // Some OFPs omit the procedure field but still label its legs.
    if (word === points[0]?.via) continue;
    return null;
  }
  return null;
}

// Same coordinate tolerance as joinMapRoute. A reused ident alone is insufficient.
function sameFix(a, b) {
  return !!a && !!b && upper(a.ident) === upper(b.ident) &&
    [a.lat, a.lon, b.lat, b.lon].every(Number.isFinite) &&
    Math.abs(a.lat - b.lat) < .01 && Math.abs(a.lon - b.lon) < .01;
}

function rank(a, b) {
  return b.ofp - a.ofp || b.match - a.match || a.name.localeCompare(b.name);
}

export function procedureSuggestions(plan, side, runway, procedures) {
  const departure = side === 'departure';
  const key = departure ? 'sid' : 'star';
  const end = departure ? 'exit' : 'entry';
  const flight = plan?.flight ?? {};
  const point = corridor(flight, plan?.planned?.navlog ?? [], departure);
  const fix = point && !vector.test(point.ident) ? point.ident : '';
  const groups = new Map();
  for (const row of procedures ?? []) {
    const name = upper(row[key]);
    if (!name || vector.test(name) || (runway && !row.runways?.includes(upper(runway)))) continue;
    if (!groups.has(name)) groups.set(name, { direct: [], branches: new Map() });
    const { direct, branches } = groups.get(name);
    if (!row.transitions?.length) direct.push(row[end]);
    for (const raw of row.transitions ?? []) {
      const trans = upper(raw);
      if (!trans || vector.test(trans)) continue;
      if (!branches.has(trans)) branches.set(trans, []);
      branches.get(trans).push(row.transitionFixes?.[raw]);
    }
  }
  function connection(ends) {
    const first = ends[0];
    const unique = first && ends.every(other => sameFix(first, other)) && !vector.test(upper(first.ident));
    return { entry: '', exit: '', [end]: unique ? upper(first.ident) : '', match: !!(fix && unique && sameFix(point, first)) };
  }
  const items = Array.from(groups, ([name, { direct, branches }]) => {
    const ofp = name === upper(flight[key]);
    const transitions = Array.from(branches, ([trans, ends]) => ({
      name: trans, ofp: ofp && trans === upper(flight[key + 'Transition']), ...connection(ends),
    })).sort(rank);
    const item = { name, ofp, ...connection(direct), transitions };
    if (transitions.some(t => t.match)) item.match = true;
    return item;
  }).sort(rank);
  return { fix, items };
}

/** En-route corridor anchor fix with coordinates for DEP/ARR procedure maps. */
export function corridorAnchor(plan, side) {
  const departure = side === 'departure';
  const point = corridor(plan?.flight ?? {}, plan?.planned?.navlog ?? [], departure);
  if (!point || vector.test(point.ident)) return null;
  const lat = Number.isFinite(point.lat) ? point.lat : null;
  const lon = Number.isFinite(point.lon) ? point.lon : null;
  return { ident: point.ident, lat, lon, role: departure ? 'exit' : 'entry' };
}

/** Human-readable match reason for a SID/STAR suggestion card or comparison readout. */
export function matchReason(item, side, anchorFix) {
  if (!item) return '';
  const departure = side === 'departure';
  const matchedTrans = (item.transitions ?? []).filter(t => t.match).map(t => t.name);
  if (item.ofp && item.match) {
    return matchedTrans.length
      ? `OFP · via ${matchedTrans[0]}`
      : anchorFix ? `OFP · ${departure ? 'exit' : 'entry'} ${anchorFix}` : 'OFP';
  }
  if (item.ofp) return 'OFP';
  if (item.match) {
    if (matchedTrans.length) return `Matches ${anchorFix || 'route'} via ${matchedTrans[0]}`;
    return anchorFix ? `Matches ${departure ? 'exit' : 'entry'} ${anchorFix}` : 'Matches route';
  }
  return '';
}

/**
 * Match published approach VIAs against the active STAR's published exit fix.
 * Returns { starExitIdent, matchedVias: Set<string>, byApproach: Map<string, string[]> }.
 */
export function matchApproachVias(approaches, starExit) {
  const ident = upper(starExit?.ident);
  const byApproach = new Map();
  const matchedVias = new Set();
  if (!ident || vector.test(ident)) return { starExitIdent: '', matchedVias, byApproach };
  for (const app of approaches ?? []) {
    const vias = (app.transitions ?? Object.keys(app.vias ?? {})).map(upper);
    const hits = [];
    for (const via of vias) {
      // Only the first published leg can establish a join. An ident can be reused,
      // and a vector or a missing fix before the first located point is a gap.
      const first = app.vias?.[via]?.[0];
      if (!first?.at || upper(first.ident) !== ident ||
          (first.type && !['IF', 'TF', 'DF', 'CF', 'RF', 'AF'].includes(first.type))) continue;
      if (Math.abs(first.at[1] - starExit.lat) < .001 && Math.abs(first.at[0] - starExit.lon) < .001) {
        hits.push(via);
        matchedVias.add(via);
      }
    }
    if (hits.length) byApproach.set(app.label, hits);
  }
  return { starExitIdent: ident, matchedVias, byApproach };
}

/** Extract filed OFP navlog coordinates for the procedure map context line. */
export function routeGeometryFromPlan(plan) {
  const navlog = plan?.planned?.navlog ?? [];
  const points = [];
  for (const pt of navlog) {
    if (!Number.isFinite(pt.latitude) || !Number.isFinite(pt.longitude)) continue;
    points.push({
      ident: upper(pt.ident),
      lat: pt.latitude,
      lon: pt.longitude,
      via: upper(pt.viaAirway),
    });
  }
  return points;
}
