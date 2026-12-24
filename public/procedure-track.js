import { procedureName as upper } from './clearance-procedures.js';
import { bearingDeg, haversineNm, sampleArcPoints } from './procedure-map.js';

// A heading, hold or vector may carry coordinates. It is not a fixed terminator.
const fixed = new Set(['IF', 'TF', 'DF', 'CF', 'RF', 'AF']);
export function located(point) {
  return Number.isFinite(point?.lat) && Number.isFinite(point.lon) &&
    Math.abs(point.lat) <= 90 && Math.abs(point.lon) <= 180;
}

export function legFix(leg) {
  if (!leg?.ident || /^(?:RV|VECTORS?|NONE)$/iu.test(leg.ident) || (leg.type && !fixed.has(leg.type))) return null;
  const point = { ident: upper(leg.ident), lat: leg.at?.[1], lon: leg.at?.[0] };
  return located(point) ? point : null;
}

export function sameFix(a, b, tolerance = .001) {
  return located(a) && located(b) && upper(a.ident) === upper(b.ident) &&
    Math.abs(a.lat - b.lat) < tolerance && Math.abs(a.lon - b.lon) < tolerance;
}

// IF starts a new path. It only continues the preceding section when both
// repeat the same located fix. Other fixed legs need an explicit connection.
export function sectionsJoin(before, after) {
  if (!before || !after) return true;
  const end = legFix(before.at(-1)), start = legFix(after[0]);
  if (!end || !start) return false;
  return sameFix(end, start) || (after[0].type !== 'IF' && after[0].connect === true);
}

export function validVia(approach, name, exit) {
  const legs = approach?.vias?.[name];
  const main = (approach?.branchPaths?.[name] ?? approach)?.legs;
  return sameFix(exit, legFix(legs?.[0])) && sectionsJoin(legs, main) && !trackEvidence(legs, false).disconnected;
}

// A VIA whose name differs from its initial fix requires a manual choice.
// Auto-connection on MAP still uses the stricter exactApproachVia rule.
export function approachJoin(approach, exit, via) {
  if (!approach) return {};
  // NO VIA suppresses automatic branches. The main approach may still
  // start at the STAR exit.
  if (via === 'NONE') return sameFix(exit, legFix(approach.legs?.[0])) ? { direct: true } : {};
  const manual = via && via !== 'AUTO';
  if (!exit) return { gap: true };
  const paths = approach.vias ?? {};
  const hits = Object.keys(paths).filter(name => validVia(approach, name, exit));
  if (manual) return hits.includes(via) ? { via } : { gap: true };
  if (hits.includes(exit.ident)) return { via: exit.ident };
  if (sameFix(exit, legFix(approach.legs?.[0]))) return { direct: true };
  if (hits.length === 1) return { via: hits[0], manual: true };
  return { gap: true };
}

// Evaluate only consecutive published legs. No interpolation over an IF,
// vector, unknown arc or discontinuity, and no penalty for a missing track.
export function trackEvidence(legs, departure, adjacent) {
  let previous, start, segment, distance = 0, complete = true;
  let pendingBreak = false, disconnected = false;
  for (const leg of legs) {
    const point = legFix(leg) && leg.at;
    if (!point) {
      // Manual termination or a missing fixed leg breaks a path. An
      // altitude or intercept leg can lack a position without proving a gap.
      if (start && (fixed.has(leg?.type) || ['VM', 'FM'].includes(leg?.type))) pendingBreak = true;
      previous = null;
      if (departure) segment = null;
      complete = false;
      continue;
    }
    // A terminal vector alone does not invalidate a known STAR entry.
    if (pendingBreak) disconnected = true;
    start ??= point;
    if (previous && haversineNm(previous, point) > .01) {
      const curved = ['RF', 'AF'].includes(leg.type);
      const center = leg.arc?.center;
      const arcKnown = Array.isArray(center) && center.length === 2 && center.every(Number.isFinite);
      if (leg.connect === false || leg.type === 'IF' || (curved && !arcKnown)) {
        disconnected = true;
        if (departure) segment = null;
        complete = false;
      } else {
        const path = curved ? sampleArcPoints(previous, point, leg.arc) : [previous, point];
        for (let i = 1; i < path.length; i++) {
          distance += haversineNm(path[i - 1], path[i]);
          if (departure || (complete && !segment)) segment = [path[i - 1], path[i]];
        }
      }
    }
    previous = point;
  }
  let turn = null;
  if (segment && located(adjacent)) {
    // Both bearings originate at the common fix, so high-latitude tracks
    // and routes crossing 180 degrees use the local inbound course.
    const [at, inner] = departure ? [segment[1], segment[0]] : segment;
    const outside = bearingDeg(at, [adjacent.lon, adjacent.lat]);
    const inside = bearingDeg(at, inner);
    if (outside != null && inside != null) turn = Math.abs(180 - Math.abs(outside - inside));
  }
  const extraNm = complete && segment ? Math.max(0, distance - haversineNm(start, previous)) : null;
  return { turn, extraNm, disconnected };
}
