import { runwayFix } from './navlog-procedures.js';

function sameFix(a, b) {
  return a?.located && b?.located && a.ident === b.ident &&
    Math.abs(a.lat - b.lat) < .01 && Math.abs(a.lon - b.lon) < .01;
}

// SimBrief can mix named procedures, generic stages and runway-qualified APP
// labels in one arrival. Strip only contiguous filed legs at the affected end.
function replacedLeg(point, names, fromStart) {
  if (!names?.length || point.airport || point.connector) return false;
  if (runwayFix(point.ident)) return true;
  const label = point.viaAirway?.trim().toUpperCase();
  if (!label || label === 'DCT' || label === 'NONE') return false;
  if (names.includes(label)) return true;
  if (fromStart) return false;
  return ['APP', 'APPR', 'APPROACH', 'APP VIA'].includes(label) ||
    (label === 'STAR TRANS' && names.includes('STAR')) ||
    names.includes(label.replace(/ \d{1,2}[LCR]?$/u, ''));
}

export function joinMapRoute(base, departure = [], arrival = [], planned = {}) {
  const join = (points, terminal, names, side) => {
    if (!terminal.length && !names?.length) return points;
    const fromStart = side === 'departure';
    const ordered = fromStart ? points : points.slice().reverse();
    // On a direct route the next airport is already the opposite endpoint.
    const start = ordered[0]?.airport ? 1 : 0;
    let count = start;
    while (count < ordered.length && replacedLeg(ordered[count], names, fromStart)) count++;
    // NONE or RV can remove a published procedure even without a runway threshold.
    if (!terminal.length) {
      if (count === start) return points;
      const rest = [...ordered.slice(0, start), ...ordered.slice(count)];
      return fromStart ? rest : rest.reverse();
    }
    const boundary = ordered[count - 1];
    const anchor = fromStart ? terminal.at(-1) : terminal[0];
    // A transition may repeat several consecutive enroute fixes. Retain the
    // common anchor on the main polyline and draw the rest only as procedure.
    const path = fromStart ? terminal : terminal.slice().reverse();
    for (let shared = Math.min(path.length, ordered.length - count); shared > 1; shared--) {
      if (!sameFix(anchor, ordered[count + shared - 1])) continue;
      if (path.slice(-shared).every((fix, i) => sameFix(fix, ordered[count + i]))) {
        count += shared - 1;
        break;
      }
    }
    const rest = ordered.slice(count);
    if (sameFix(anchor, rest[0])) return fromStart ? rest : rest.reverse();
    const connector = { ...anchor, connector: true, viaAirway: fromStart ? null : 'DCT' };
    if (sameFix(boundary, anchor)) connector.viaAirway = null;
    if (fromStart && rest[0]) rest[0] = { ...rest[0], viaAirway: rest[0].viaAirway || 'DCT' };
    return fromStart ? [connector, ...rest] : [...rest.reverse(), connector];
  };
  const main = join(join(base, departure, planned.departure, 'departure'), arrival, planned.arrival, 'arrival');
  const dep = sameFix(departure.at(-1), main[0]) && !main[0].connector ? departure.slice(0, -1) : departure;
  const arr = sameFix(arrival[0], main.at(-1)) && !main.at(-1).connector ? arrival.slice(1) : arrival;
  let index = dep.length;
  const located = main.flatMap(point => {
    const routeIndex = point.connector ? -1 : index++;
    return point.located ? [{ ...point, index: routeIndex }] : [];
  });
  return {
    located,
    route: [...dep, ...main.filter(point => !point.connector), ...arr].map((point, index) => ({ ...point, index })),
  };
}
