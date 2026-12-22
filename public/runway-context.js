// Pure expected-runway resolution from live ATIS and METAR/TAF wind (no DOM).
import { windComponents } from './arrival-model.js';

const NEGATIVE_CLAUSE = /\b(?:CLSD|CLOSED|CLOSE|NOT\s+AVBL|UNAVAILABLE|UNSERVICEABLE|U\/S|OUT\s+OF\s+SERVICE|WIP|WORK\s+IN\s+PROGRESS|MAINTENANCE|CONSTRUCTION|RVR|TDZ|MIDPOINT|ROLLOUT|BRAKING|BA\s+(?:GOOD|MEDIUM|POOR|NIL)|RSC|RWYCC|FICON|SNOW|SLUSH|ICE|STANDING\s+WATER|CONTAMINATED|NOTAM|CAUTION|BIRD|LASER|CRANE|GLIDESLOPE|LOCALIZER|PAPI|ALS|LIGHTING|REDUCED|SHORTENED|TWY|TAXIWAY|APRON|STAND|GATE)\b/iu;

const DEP_CUE = /\b(?:DEP|DEPS|DEPG|DEPARTURE|DEPARTURES|DEPARTING|TKOF|TAKEOFF|TAKE-OFF)\b/iu;
const ARR_CUE = /\b(?:ARR|ARRS|ARRVG|ARRIVAL|ARRIVALS|ARRIVING|LDG|LNDG|LANDING|LAND|APCH|APPROACH|APPROACHES|ILS|RNAV|RNP|LOC|VOR|GLS|VISUAL)\b/iu;
const GENERAL_ACTIVE_CUE = /\b(?:IN\s+USE|ACTIVE|OPERATING|EXPECT)\b/iu;

export function normalizeRunwayIdent(value) {
  const raw = String(value ?? '').trim().toUpperCase().replace(/^RWY?\s*/u, '');
  const match = raw.match(/^(\d{1,2})([LCR]?)$/u);
  if (!match) return '';
  const num = Number(match[1]);
  if (num < 1 || num > 36) return '';
  return String(num).padStart(2, '0') + match[2];
}

function extractRunwaysFromText(text, publishedSet) {
  const found = [];
  const seen = new Set();
  // Some D-ATIS reports give the runway number only once, e.g. "RWYS 07C/R".
  text = text.replace(/\b([0-3]?\d)([LCR])\s*\/\s*([LCR])(?:\s*\/\s*([LCR]))?\b/giu,
    (_, number, first, second, third) => number + first + '/' + number + second + (third ? '/' + number + third : ''));
  // Match RWY/RUNWAY/RWYS/RUNWAYS followed by one or more runway tokens separated by spaces, /, &, AND, OR, commas.
  const regex = /\b(?:RWYS?|RUNWAYS?)\s+([0-3]?\d[LCR]?(?:(?:\s*(?:,|\/|&|\bAND\b|\bOR\b)\s*|\s+)[0-3]?\d[LCR]?)*)/giu;
  for (const match of text.matchAll(regex)) {
    const tokens = match[1].split(/[\s,/&]+/u);
    for (const token of tokens) {
      if (/^(?:AND|OR)$/iu.test(token)) continue;
      const ident = normalizeRunwayIdent(token);
      if (!ident) continue;
      if (publishedSet && publishedSet.size && !publishedSet.has(ident)) continue;
      if (!seen.has(ident)) {
        seen.add(ident);
        found.push(ident);
      }
    }
  }
  // Also allow explicit approach-type + runway (e.g. "ILS Z RWY 34L" already caught above, or "ILS 34L", "EXPECT VISUAL 27R").
  const appRegex = /\b(?:ILS|RNAV|RNP|GLS|LOC|VISUAL)(?:\s+[A-Z])?\s+([0-3]?\d[LCR]?)\b/giu;
  for (const match of text.matchAll(appRegex)) {
    const ident = normalizeRunwayIdent(match[1]);
    if (!ident) continue;
    if (publishedSet && publishedSet.size && !publishedSet.has(ident)) continue;
    if (!seen.has(ident)) {
      seen.add(ident);
      found.push(ident);
    }
  }
  return found;
}

function splitRoleSegments(clause) {
  // Split combined clauses like "ARR RWY 34L 34R DEP RWY 34R 05" so each side stays isolated.
  const markers = /\b(?=(?:ARR(?:IVAL|IVALS|IVING|VG|S)?|LDG|LNDG|LANDING|DEP(?:ARTURE|ARTURES|ARTING|G|S)?|TKOF|TAKEOFF|TAKE-OFF)\b)/giu;
  const parts = clause.split(markers).map(s => s.trim()).filter(Boolean);
  return parts.length > 1 ? parts : [clause];
}

function matchesSide(segment, side) {
  const hasDep = DEP_CUE.test(segment);
  const hasArr = ARR_CUE.test(segment);
  const hasGeneral = GENERAL_ACTIVE_CUE.test(segment);
  if (side === 'departure') {
    if (hasDep) return true;
    if (hasGeneral && !hasArr) return true;
    return false;
  }
  if (hasArr) return true;
  if (hasGeneral && !hasDep) return true;
  return false;
}

/**
 * Conservatively parse active/expected runways from ATIS report(s) for a side ('departure' | 'arrival').
 * Explicitly ignores closures (CLSD/CLOSED), RVR, braking/surface condition, and NOTAM clauses.
 */
export function parseAtisExpectedRunways(reportsOrText, side, publishedRunways = []) {
  const publishedSet = new Set((publishedRunways ?? []).map(normalizeRunwayIdent).filter(Boolean));
  let reports = [];
  if (typeof reportsOrText === 'string') {
    if (reportsOrText.trim()) reports = [{ kind: 'ATIS', text: reportsOrText }];
  } else if (Array.isArray(reportsOrText)) {
    reports = reportsOrText.filter(r => r && typeof r.text === 'string' && r.text.trim());
  }
  if (!reports.length) {
    return { runways: [], sourceReport: null, matchedClauses: [], ignoredClauses: [] };
  }

  const preferredOrder = side === 'departure' ? ['DEP', 'ATIS'] : ['ARR', 'ATIS'];
  const ordered = [];
  for (const kind of preferredOrder) {
    for (const r of reports) {
      const k = String(r.kind || 'ATIS').toUpperCase();
      if (k === kind) ordered.push(r);
    }
  }
  // Never borrow a DEP-only ATIS for arrival or ARR-only ATIS for departure.
  if (!ordered.length) {
    return { runways: [], sourceReport: null, matchedClauses: [], ignoredClauses: [] };
  }

  const runways = [];
  const seen = new Set();
  const matchedClauses = [];
  const ignoredClauses = [];
  let sourceReport = null;

  for (const report of ordered) {
    const clauses = report.text.replace(/\r\n/gu, '\n').split(/(?:[.;\n]+|\s{2,})/u).map(s => s.trim()).filter(Boolean);
    let reportMatched = false;
    for (const clause of clauses) {
      if (NEGATIVE_CLAUSE.test(clause)) {
        if (/\b(?:RWYS?|RUNWAYS?)\b/iu.test(clause)) ignoredClauses.push(clause);
        continue;
      }
      for (const segment of splitRoleSegments(clause)) {
        if (NEGATIVE_CLAUSE.test(segment)) {
          if (/\b(?:RWYS?|RUNWAYS?)\b/iu.test(segment)) ignoredClauses.push(segment);
          continue;
        }
        if (!matchesSide(segment, side)) continue;
        const found = extractRunwaysFromText(segment, publishedSet);
        if (!found.length) continue;
        reportMatched = true;
        matchedClauses.push(segment);
        for (const ident of found) {
          if (!seen.has(ident)) {
            seen.add(ident);
            runways.push(ident);
          }
        }
      }
    }
    if (reportMatched && !sourceReport) sourceReport = report;
    // Prefer side-specific report (DEP or ARR) when it already yielded active runways.
    if (runways.length && String(report.kind || '').toUpperCase() === (side === 'departure' ? 'DEP' : 'ARR')) break;
  }

  return { runways, sourceReport, matchedClauses, ignoredClauses };
}

/**
 * Estimate expected runway(s) from surface wind when ATIS has no explicit active runway.
 * Returns empty when wind is missing, calm, variable, or < 3 kt (honest unavailable).
 */
export function estimateWindRunways(wind, runwayDetails, { limit = 3 } = {}) {
  if (!wind || !Number.isFinite(wind.speed) || wind.speed < 3 || !Number.isFinite(wind.direction)) return [];
  const entries = Object.entries(runwayDetails ?? {})
    .map(([ident, detail]) => {
      const comp = windComponents(wind, detail?.headingTrue);
      if (!comp || !Number.isFinite(comp.headwind)) return null;
      return {
        ident: normalizeRunwayIdent(ident),
        headwind: comp.headwind,
        crosswind: comp.crosswind ?? 0,
        headingTrue: detail.headingTrue,
        lengthFt: detail.lengthFt ?? 0,
      };
    })
    .filter(item => item && item.ident && item.headwind >= 0);
  if (!entries.length) return [];
  entries.sort((a, b) => b.headwind - a.headwind || a.crosswind - b.crosswind || b.lengthFt - a.lengthFt || a.ident.localeCompare(b.ident));
  const best = entries[0];
  // Include parallel or closely aligned runways within 15° of best wind alignment (and within 2 kt headwind).
  const angularDiff = (a, b) => {
    const d = Math.abs((a - b + 540) % 360 - 180);
    return d;
  };
  return entries
    .filter(e => angularDiff(e.headingTrue, best.headingTrue) <= 15 && best.headwind - e.headwind <= 2)
    .slice(0, limit)
    .map(e => e.ident);
}

/**
 * Resolve expected runway context with honest provenance:
 * 1. 'atis' (badge: 'ATIS') — conservatively parsed from active ATIS
 * 2. 'wind' (badge: 'Wind est.' / 'TAF ETA est.') — estimated from surface wind
 * 3. 'none' (badge: 'Unavailable') — neither ATIS nor directional wind available
 */
export function resolveExpectedRunways({
  side,
  atisReports = [],
  wind = null,
  windSourceLabel = 'Wind est.',
  runwayDetails = {},
  publishedRunways = [],
} = {}) {
  const known = publishedRunways.length ? publishedRunways : Object.keys(runwayDetails ?? {});
  const atis = parseAtisExpectedRunways(atisReports, side, known);
  const firstReport = atis.sourceReport ?? (Array.isArray(atisReports) ? atisReports[0] ?? null : null);
  if (atis.runways.length) {
    return {
      source: 'atis',
      badge: 'ATIS',
      runways: atis.runways,
      atisCode: atis.sourceReport?.code ?? null,
      atisText: atis.sourceReport?.text ?? null,
      matchedClauses: atis.matchedClauses,
      ignoredClauses: atis.ignoredClauses,
      detail: atis.sourceReport?.code ? `Info ${atis.sourceReport.code}` : 'Live ATIS',
    };
  }
  const windRunways = estimateWindRunways(wind, runwayDetails);
  if (windRunways.length) {
    const dir = String(Math.round(wind.direction) % 360 || 360).padStart(3, '0');
    const gust = Number.isFinite(wind.gust) && wind.gust > wind.speed ? `G${wind.gust}` : '';
    return {
      source: 'wind',
      badge: windSourceLabel || 'Wind est.',
      runways: windRunways,
      atisCode: firstReport?.code ?? null,
      atisText: firstReport?.text ?? null,
      matchedClauses: [],
      ignoredClauses: atis.ignoredClauses,
      detail: `${dir}/${wind.speed}${gust}kt`,
    };
  }
  return {
    source: 'none',
    badge: 'Unavailable',
    runways: [],
    atisCode: firstReport?.code ?? null,
    atisText: firstReport?.text ?? null,
    matchedClauses: [],
    ignoredClauses: atis.ignoredClauses,
    detail: atis.ignoredClauses.length ? 'No active RWY in ATIS' : 'No ATIS or wind',
  };
}
