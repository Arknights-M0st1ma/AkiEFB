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
    if (!name || vector.test(name) || !row.runways?.includes(upper(runway))) continue;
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
