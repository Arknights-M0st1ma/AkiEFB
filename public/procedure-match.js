import { procedureName as upper } from './clearance-procedures.js';
import { routeContext, isCoordinate } from './procedure-corridor.js';
import { sameFix, located, legFix, trackEvidence, approachJoin, validVia, sectionsJoin } from './procedure-track.js';

const minLead = 10; // simulator ranking margin, not a probability
const vector = /^(?:RV|VECTORS?|NONE)$/u;

function matchesRoute(anchor, point) {
  if (!anchor || !point) return false;
  // Named fixes require both the ident and the position. An explicit ICAO
  // coordinate can also describe a named local fix, at higher precision.
  return isCoordinate(anchor.ident)
    ? sameFix({ ...anchor, ident: point.ident }, point)
    : sameFix(anchor, point, .01);
}

// Group before scoring. Repeated definitions must agree on the terminator.
// The published main path is also an option when en-route branches exist.
function groupRows(rows, key, end, runway) {
  const groups = new Map();
  for (const row of rows ?? []) {
    const name = upper(row[key]);
    if (!name || vector.test(name) || (runway && !row.runways?.includes(runway))) continue;
    if (!groups.has(name)) groups.set(name, new Map());
    const branches = groups.get(name);
    function add(id, point) {
      if (!branches.has(id)) branches.set(id, []);
      branches.get(id).push(point);
    }
    add('', row[end]);
    for (const raw of row.transitions ?? []) {
      const id = upper(raw);
      if (id && !vector.test(id)) add(id, row.transitionFixes?.[raw]);
    }
  }
  return groups;
}

function rank(a, b) {
  return Number(b.eligible) - Number(a.eligible) || b.score - a.score || a.name.localeCompare(b.name);
}

// A small geometry difference or alphabetical tie is not a reason to
// recommend one chart over another. Keep tied candidates as matches.
function nominate(choices, enabled) {
  const [best, next] = choices.sort(rank);
  if (best) best.recommended = Boolean(enabled && best.eligible && (!next?.eligible || best.score - next.score >= minLead));
  return best;
}

function evaluatePath(context, entry, name, ends, filed, approach, via) {
  const { departure, end, anchor, adjacent, transition } = context;
  const main = (entry?.branchPaths?.[name] ?? entry)?.legs;
  const branch = name ? entry?.transitions?.[name] : null;
  const outer = name ? branch : main;
  const terminal = legFix(departure ? outer?.at(-1) : outer?.[0]);
  const point = ends[0] === undefined ? terminal : ends[0];
  const known = point?.ident && !vector.test(upper(point.ident)) && located(point) &&
    ends.every(p => p === undefined || sameFix(point, p)) && (!outer || sameFix(point, terminal));
  const endpointMatch = Boolean(known && matchesRoute(anchor, point));
  const ofp = filed && name === transition;
  const join = approachJoin(approach, legFix(main?.at(-1)), via);
  const evidence = endpointMatch && outer?.length ? trackEvidence(
    departure ? [...(main ?? []), ...(branch ?? [])] : [...(branch ?? []), ...(main ?? [])],
    departure, adjacent,
  ) : {};
  const { turn, extraNm } = evidence;
  const reversal = turn >= 150;
  // Verified corridor and filed combination outweigh geometry. A known
  // reversal or unverified APP connection cannot earn a suggestion.
  const brokenBranch = name && entry && (!branch?.length || !main?.length ||
    !(departure ? sectionsJoin(main, branch) : sectionsJoin(branch, main)));
  const disconnected = Boolean(brokenBranch || evidence.disconnected);
  const match = endpointMatch && !disconnected;
  // Keep corridor evidence separate from an actual connection on the
  // selected approach. A named VIA that still needs picking is only a hint.
  const entryOnly = match && context.hasApproach && !join.direct && (!join.via || join.manual);
  const eligible = match && !reversal && !entryOnly;
  let score = match ? 100 : 0;
  if (ofp) score += match ? 45 : 5;
  else if (filed && match) score += transition ? 5 : 25;
  if (join.direct || join.via) score += 30;
  if (join.gap) score -= 25;
  if (reversal) score -= 85;
  else if (turn != null) score += Math.round(12 - turn / 8);
  if (extraNm != null) score -= Math.min(18, Math.round(extraNm / 3));
  return {
    name, ofp, match, entryOnly, recommended: false, eligible, score, join, reversal, disconnected,
    [end]: known ? upper(point.ident) : '',
  };
}

export function procedureSuggestions(plan, side, runway, procedures, options = {}) {
  const departure = side === 'departure';
  const key = departure ? 'sid' : 'star';
  const end = departure ? 'exit' : 'entry';
  const { airport, catalog, app, via, unavailable = [] } = options;
  const all = (departure ? airport?.procedures : airport?.starProcedures) ?? procedures;
  const hasApproach = !departure && Boolean(app) && app !== 'NONE';
  const context = { ...routeContext(plan, side, all), departure, end, hasApproach };
  const { anchor, procedure, transition } = context;
  const fix = anchor?.ident ?? '';
  const rwy = upper(runway);
  const local = options.airac || airport?.airac || catalog?.airac;
  const stale = (local && catalog?.airac && String(local) !== String(catalog.airac)) ||
    (catalog?.runway && rwy && catalog.runway !== rwy) || (catalog?.side && catalog.side !== side);
  const blocked = unavailable.includes(rwy) || (airport?.runways?.length && !airport.runways.includes(rwy));
  const approach = hasApproach && catalog?.approaches?.find(row =>
    row.label === app && (!row.runway || row.runway === rwy));
  const enabled = rwy && !blocked && !stale && (!catalog?.status || catalog.status === 'ready') &&
    (!hasApproach || approach);
  const entries = new Map((catalog?.procedures ?? []).map(row => [row.name, row]));
  const groups = groupRows(procedures, key, end, rwy);
  const items = [];
  for (const [name, branches] of groups) {
    const ofp = name === procedure;
    const entry = entries.get(name);
    if (entry?.runways?.length && rwy && !entry.runways.includes(rwy)) continue;
    const paths = Array.from(branches, ([id, ends]) =>
      evaluatePath(context, entry, id, ends, ofp, approach, via));
    if (catalog?.status === 'ready' && !entry) {
      for (const path of paths) path.eligible = false;
    }
    const direct = paths[0];
    const best = nominate(paths, enabled);
    const transitions = paths.filter(path => path.name);
    const ambiguousBranch = paths[1]?.eligible && best.score - paths[1].score < minLead;
    // Selecting a parent still requires an independent transition decision.
    items.push({
      ...best, name, ofp, transitions, direct, bestBranch: best.name,
      recommended: false, ambiguousBranch: Boolean(ambiguousBranch), [end]: direct[end],
    });
  }
  nominate(items, enabled);
  const warnings = [];
  if (stale) warnings.push('Navdata changed · reload');
  else if (plan?.airac && local && String(plan.airac) !== String(local)) {
    warnings.push(`AIRAC ${plan.airac} OFP / ${local} local`);
  }
  const filed = items.find(item => item.ofp);
  if (hasApproach && catalog?.status === 'ready' && !approach) warnings.push('Check APP ' + app);
  if (procedure && rwy) {
    if (!filed) warnings.push(`Check OFP ${procedure} for RWY ${rwy}`);
    else if (transition && !filed.transitions.some(t => t.ofp && t.eligible)) warnings.push(`Check OFP ${procedure} / ${transition}`);
    else if ((!filed.match || filed.reversal) && anchor) warnings.push(`Check OFP ${procedure} at ${fix}`);
  }
  return { fix, items, ...(anchor && { anchor }), ...(warnings.length && { warning: warnings.join(' · ') }) };
}

/** En-route corridor anchor fix with coordinates for DEP/ARR procedure maps. */
export function corridorAnchor(plan, side, procedures) {
  return routeContext(plan, side, procedures).anchor;
}

/** Human-readable match reason for a SID/STAR suggestion card or comparison readout. */
export function matchReason(item, side, anchorFix) {
  if (!item) return '';
  const end = side === 'departure' ? 'exit' : 'entry';
  if (item.disconnected) return 'Check track discontinuity';
  if (item.reversal) return 'Check turn at ' + anchorFix;
  if (!item.match) return item.ofp ? 'OFP' : '';
  const branches = item.transitions ?? [];
  const branch = item.ambiguousBranch ? '' : item.bestBranch ?? branches.find(t => t.match)?.name;
  if (branch) {
    const filed = branches.some(t => t.name === branch && t.ofp);
    return filed ? 'OFP · via ' + branch : `Matches ${anchorFix || 'route'} via ${branch}`;
  }
  if (item.ofp) return anchorFix ? `OFP · ${end} ${anchorFix}` : 'OFP';
  return anchorFix ? `Matches ${end} ${anchorFix}` : 'Matches route';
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
      if (validVia(app, via, starExit)) {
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
