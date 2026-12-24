import { procedureName as upper } from './clearance-procedures.js';

const vector = /^(?:RV|VECTORS?|NONE)$/u;
const speed = /^(?:[KN]\d{4}|M\d{3})(?:[FA]\d{3}|[SM]\d{4}|VFR)?$/u;
const airway = /^[UKS]?[A-Z]\d{1,3}[A-Z]?$/u;

// ICAO item 15 only. A fix or procedure in an alternate or RMK must not match.
function filedRoute(text) {
  const fields = upper(text).split(')')[0].split('-').map(field => field.trim());
  if (fields[0].endsWith('FPL')) return fields[6] ?? '';
  return fields.find(field => field.includes(' ') && speed.test(field.split(/\s+/u)[0])) ?? '';
}

function coordinate(ident) {
  const match = /^(\d{2})(\d{2})?([NS])\/?(\d{3})(\d{2})?([EW])$/u.exec(ident);
  if (!match || Boolean(match[2]) !== Boolean(match[5])) return null;
  const [, degreesN, minutesN = 0, ns, degreesE, minutesE = 0, ew] = match;
  const lat = Number(degreesN) + minutesN / 60, lon = Number(degreesE) + minutesE / 60;
  if (minutesN >= 60 || minutesE >= 60 || lat > 90 || lon > 180) return null;
  return { ident: ident.replace('/', ''), lat: ns === 'S' ? -lat : lat, lon: ew === 'W' ? -lon : lon };
}

export function isCoordinate(ident) {
  return Boolean(coordinate(upper(ident)));
}

function location(point) {
  if (!point || vector.test(point.ident)) return null;
  const { ident, lat, lon } = point;
  if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
    return { ident, lat, lon };
  }
  return coordinate(ident) ?? { ident, lat: null, lon: null };
}

function textFix(ident) {
  if (!ident || vector.test(ident) || airway.test(ident) || ident === 'DCT') return null;
  return coordinate(ident) ?? (/^[A-Z0-9]{1,5}$/u.test(ident) && /[A-Z]/u.test(ident) ? location({ ident }) : null);
}

// With a named SID/STAR but no leg labels, the first filed fix encountered
// from this end must be our target. Do not cross another filed fix or airway.
function unlabelledIndex(points, words) {
  const route = new Set(words);
  for (const [index, point] of points.entries()) {
    if (route.has(point.ident)) return point.ident === words[0] ? index : 0;
    if (vector.test(point.ident) || (point.via && point.via !== 'DCT')) break;
  }
  return 0;
}

function plannedConnection(flight, key, rows, words, filed, points) {
  const known = new Set(rows.map(row => upper(row[key])).filter(Boolean));
  const terminalVia = points[0]?.via;
  const declared = upper(flight[key]).split('.');
  if (key === 'star' && !known.has(declared[0])) declared.reverse();
  // Only the terminal position can name a procedure. A via label can also
  // corroborate a procedure missing from this particular local AIRAC.
  const named = word => word && word !== 'DCT' && !vector.test(word) && word !== points[0]?.ident &&
    (known.has(word) || (word === terminalVia && !airway.test(word)));
  let procedure = declared[0];
  if (!procedure || ['DCT', 'SID', 'STAR'].includes(procedure) || vector.test(procedure)) {
    procedure = [words[0], filed[0]].find(named) ?? (known.has(terminalVia) ? terminalVia : '');
  }
  const branches = new Set(rows.filter(row => upper(row[key]) === procedure)
    .flatMap(row => row.transitions ?? []).map(upper));
  let transition = upper(flight[key + 'Transition']) || declared[1] || '';
  if (transition === 'NONE') transition = '';
  if (!transition || transition === 'DCT') {
    const source = [words, filed].find(list => list[0] === procedure && branches.has(list[1]));
    const afterMain = points.find(p => p.via !== procedure && p.via !== upper(key))?.via;
    transition = source?.[1] ?? (branches.has(afterMain) && !airway.test(afterMain) ? afterMain : '');
  }
  return { procedure, transition };
}

// Read both ends from the airport towards cruise. Use only the imported plan,
// independently of previews, changes to the map route, or saved clearances.
export function routeContext(plan, side, procedures = []) {
  const departure = side === 'departure';
  const key = departure ? 'sid' : 'star';
  const other = departure ? 'star' : 'sid';
  const flight = plan?.flight ?? {};
  const skip = new Set(['', 'TOC', 'TOD', 'T/C', 'T/D', upper(flight.origin), upper(flight.destination)]);
  const ignore = ident => skip.has(ident) || /^RWY?\d{1,2}[LCR]?$/u.test(ident);
  const points = (plan?.planned?.navlog ?? []).map(p => ({
    ident: upper(p.ident), lat: p.latitude, lon: p.longitude, via: upper(p.viaAirway),
  })).filter(p => !ignore(p.ident) && p.ident !== 'DCT');
  if (!departure) points.reverse();

  function tokens(route) {
    const words = route.replace(/([NS])\/(?=\d{3,5}[EW])/gu, '$1').split(/[\s.]+/u)
      .filter(word => !ignore(word)).map(word => word.split('/')[0])
      .filter(word => !ignore(word) && !speed.test(word) && !['SID', 'STAR', 'IFR', 'VFR'].includes(word));
    if (!departure) {
      words.reverse();
      const approach = upper(flight.arrivalApproach).split(/\s+/u).reverse();
      if (approach.every((word, i) => word === words[i])) words.splice(0, approach.length);
    }
    return words;
  }
  const route = upper(flight.route);
  const filed = tokens(filedRoute(plan?.atcFlightPlan));
  const routeText = /^\(?FPL-/u.test(route) ? filedRoute(route) : route;
  const words = routeText ? tokens(routeText) : filed;
  const { procedure, transition } = plannedConnection(flight, key, procedures ?? [], words, filed, points);
  const result = { procedure, transition, anchor: null, adjacent: null };

  // viaAirway describes the inbound leg. The SID ends at its last fix, the
  // STAR starts one fix before its first labelled leg. A transition may also
  // name an internal fix, so establish this boundary before matching names.
  const labels = new Set([upper(key), procedure, transition].filter(word => word && !vector.test(word)));
  let legs = 0;
  while (legs < points.length && labels.has(points[legs].via)) legs++;
  let index = departure && legs ? legs - 1 : legs;
  if (words[0] === procedure) words.shift();
  const labelledTransition = legs && words[0] === transition;
  const transAsFix = !legs && (!words[1] || words[1] === 'DCT' || airway.test(words[1]));
  if (words[0] === transition && words[0] !== points[index]?.ident && !transAsFix) words.shift();
  while (words[0] === 'DCT' || (airway.test(words[0]) && words[0] !== points[index]?.ident)) words.shift();
  const first = words[0];
  if (!legs && procedure && first && first !== points[0]?.ident) index = unlabelledIndex(points, words);
  const boundary = points[index];
  if (vector.test(first) || vector.test(boundary?.via) || vector.test(transition)) return result;
  if (!points.length && first === upper(flight[other])) return result;
  const coord = coordinate(first);
  const samePosition = coord && Number.isFinite(boundary?.lat) && Number.isFinite(boundary?.lon) &&
    Math.abs(coord.lat - boundary.lat) < .01 && Math.abs(coord.lon - boundary.lon) < .01;
  // Do not scan the whole log for a homonym after a missing or unrecognised
  // terminal point. An explicit coordinate is usable even without a navlog.
  let point, next;
  if (coord || !points.length) {
    point = coord ?? textFix(first);
    next = samePosition ? location(points[index + 1]) : textFix(words[1] === 'DCT' ? words[2] : words[1]);
  } else if (labelledTransition || (first && first === boundary?.ident) ||
      (legs && (!first || points.slice(0, legs).some(p => p.ident === first)))) {
    point = location(boundary);
    next = location(points[index + 1]);
  }
  if (point) {
    result.anchor = { ...point, role: departure ? 'exit' : 'entry' };
    // When the SID and STAR share a single fix the adjacent leg belongs to
    // the other procedure. Its direction is not an enroute course.
    const via = departure ? points[index + 1]?.via : boundary?.via;
    const terminal = [upper(other), upper(flight[other]), upper(flight[other + 'Transition'])];
    if (!via || (!vector.test(via) && !terminal.includes(via))) result.adjacent = next;
  }
  return result;
}
