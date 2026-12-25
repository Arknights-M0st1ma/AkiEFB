// Pure expected-runway resolution from live ATIS and METAR/TAF wind (no DOM).
import { reportWind, tafWindAt, windComponents } from './arrival-model.js';

const NEGATIVE_CLAUSE = /\b(?:CLSD|CLOSED|CLOSE|NOT\s+AVBL|UNAVAILABLE|UNSERVICEABLE|U\/S|OUT\s+OF\s+SERVICE|WIP|WORK\s+IN\s+PROGRESS|MAINTENANCE|CONSTRUCTION|RVR|TDZ|MIDPOINT|ROLLOUT|BRAKING|BA\s+(?:GOOD|MEDIUM|POOR|NIL)|RSC|RWYCC|FICON|SNOW|SLUSH|ICE|STANDING\s+WATER|CONTAMINATED|NOTAM|CAUTION|BIRD|LASER|CRANE|GLIDESLOPE|LOCALIZER|PAPI|ALS|LIGHTING|REDUCED|SHORTENED|TWY|TAXIWAY|APRON|STAND|GATE)\b/iu;

const DEP_CUE = /\b(?:DEP|DEPS|DEPG|DEPARTURE|DEPARTURES|DEPARTING|TKOF|TAKEOFF|TAKE-OFF)\b/iu;
const ARR_CUE = /\b(?:ARR|ARRS|ARRVG|ARRIVAL|ARRIVALS|ARRIVING|LDG|LNDG|LANDING|LAND|APCH|APPROACH|APPROACHES|ILS|RNAV|RNP|LOC|VOR|GLS|VISUAL)\b/iu;
const GENERAL_ACTIVE_CUE = /\b(?:IN\s+USE|ACTIVE|OPERATING|EXPECT)\b/iu;
const RUNWAY_MENTION = /\b(?:RW?YS?|RUNWAYS?)\b/iu;
const PREFERENCE = /\b(?:PREFER(?:RED|ENTIAL)|PREF)\b/iu;
const CONDITIONAL = /\b(?:IF|WHEN|EXCEPT|EXC|FROM|BTN|BETWEEN|AFTER|BEFORE|DURING|WILL|PLANNED|POSSIBLE|SUBJECT\s+TO|(?:AT|WEF|FM)\s*\d{3,4}(?:Z|UTC)?|\d{4}Z?\s*[-/]\s*\d{4}Z?)\b/iu;

export function normalizeRunwayIdent(value) {
  const raw = String(value ?? '').trim().toUpperCase().replace(/^(?:RWY?|RY)\s*/u, '');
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
  // US D-ATIS may use RY or RYS in place of RWY or RWYS.
  const regex = /\b(?:RW?YS?|RUNWAYS?)\s+([0-3]?\d[LCR]?\b(?:(?:\s*(?:,|\/|&|\bAND\b|\bOR\b)\s*|\s+)[0-3]?\d[LCR]?\b)*)/giu;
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
  if (!DEP_CUE.test(clause) || !ARR_CUE.test(clause)) return [clause];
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

// Match restrictions on the runway itself. A closed taxiway, ILS outage or
// conditional/future NOTAM near a runway number is not a runway closure.
function runwayRestriction(clause, side, publishedSet) {
  const role = clause.match(/^(DEP(?:ARTURES?|G|S)?|TKOF|TAKE-?OFF|ARR(?:IVALS?|VG|S)?|LNDG|LDG|LANDING)\s+/iu);
  if (role) {
    if (!matchesSide(role[1], side)) return [];
    clause = clause.slice(role[0].length);
  }
  const match = clause.match(/^(?:NOTAM\s+)?(?:RW?YS?|RUNWAYS?)\s+(\d{1,2}[LCR]?(?:(?:\s*(?:,|\/|&|AND)\s*|\s+)(?:\d{1,2}[LCR]?|[LCR]\b))*)\s+(?:(?:IS|ARE)\s+)?(.+)$/iu);
  if (!match) return [];
  const [, numbers, status] = match;
  const only = /^(?:FOR\s+)?(?:DEP(?:ARTURES?)?|TKOF|TAKE-?OFF|ARR(?:IVALS?)?|LNDG|LDG|LANDING)\s+ONLY\b/iu.test(status);
  if (!only && !/^(?:CLSD|CLOSED|NOT\s+(?:AVBL|IN\s+USE)|UNAVAILABLE|UNSERVICEABLE|U\/S)\b/iu.test(status)) return [];
  const departure = DEP_CUE.test(status), arrival = ARR_CUE.test(status);
  if (departure !== arrival) {
    const applies = side === 'departure' ? departure : arrival;
    if (only ? applies : !applies) return [];
  }
  return extractRunwaysFromText('RWY ' + numbers, publishedSet);
}

/**
 * Conservatively parse active/expected runways from ATIS report(s) for a side ('departure' | 'arrival').
 * Return direct restrictions separately from active runways and ignored clauses.
 */
export function parseAtisExpectedRunways(reportsOrText, side, publishedRunways = []) {
  const publishedSet = new Set((publishedRunways ?? []).map(normalizeRunwayIdent).filter(Boolean));
  let reports = [];
  if (typeof reportsOrText === 'string') {
    if (reportsOrText.trim()) reports = [{ kind: 'ATIS', text: reportsOrText }];
  } else if (Array.isArray(reportsOrText)) {
    reports = reportsOrText.filter(r => r && typeof r.text === 'string' && r.text.trim());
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
  const runways = [];
  const unavailable = new Set();
  const preferred = new Set();
  const seen = new Set();
  const matchedClauses = [];
  const ignoredClauses = [];
  let sourceReport = null;

  for (const report of ordered) {
    const clauses = report.text.replace(/\b(RW?YS?|RUNWAYS?)(?=\d)/giu, '$1 ')
      // EHAM D-ATIS separates the runway from its suffix, e.g. "RWY 18 R".
      .replace(/\b(RW?YS?|RUNWAYS?)\s+([0-3]?\d)[ \t]+([LCR])\b/giu, '$1 $2$3')
      .split(/[.;\n]+|,\s*(?=EXPECT\b|(?:RW?YS?|RUNWAYS?)\s+\d{1,2}[LCR]?\s+(?:CLSD|CLOSED|IN\s+USE)\b)/iu)
      .map(s => s.trim()).filter(Boolean);
    let reportMatched = false;
    for (const clause of clauses) {
      if (CONDITIONAL.test(clause)) {
        if (RUNWAY_MENTION.test(clause)) ignoredClauses.push(clause);
        continue;
      }
      for (const ident of runwayRestriction(clause, side, publishedSet)) unavailable.add(ident);
      if (NEGATIVE_CLAUSE.test(clause) || /\b(?:ONLY|NOT\s+IN\s+USE)\b/iu.test(clause)) {
        if (RUNWAY_MENTION.test(clause)) ignoredClauses.push(clause);
        continue;
      }
      if (PREFERENCE.test(clause)) {
        const applies = side === 'departure' ? !ARR_CUE.test(clause) : !DEP_CUE.test(clause);
        if (applies) for (const id of extractRunwaysFromText(clause, publishedSet)) preferred.add(id);
        if (!GENERAL_ACTIVE_CUE.test(clause)) continue;
      }
      // Check combined reports for closures even after a side-specific match.
      if (sourceReport && report.kind !== sourceReport.kind) continue;
      for (const segment of splitRoleSegments(clause)) {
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
  }

  return {
    runways: runways.filter(id => !unavailable.has(id)), sourceReport, matchedClauses, ignoredClauses,
    unavailable: [...unavailable], preferred: [...preferred], report: sourceReport ?? ordered[0] ?? null,
  };
}

/**
 * Use a prevailing TAF at the planned takeoff / estimated landing time for
 * advance planning. One hour is a UI heuristic, not a METAR validity limit.
 * A pilot's explicit ARR source stays selected even outside TAF coverage.
 */
export function runwayWindContext({ side, liveWeather, ofpWeather, targetUnix, mode = 'auto', nowUnix = Date.now() / 1000 }) {
  const { metar, taf } = liveWeather ?? {};
  const observed = reportWind(metar?.data, metar?.text);
  const obsTime = Number.isFinite(metar?.data?.obsTime) ? metar.data.obsTime : Date.parse(metar?.issued) / 1000;
  const stale = Number.isFinite(obsTime) ? nowUnix - obsTime > 7200 : Boolean(metar?.cached);
  const ofp = !observed || stale ? reportWind(null, ofpWeather?.metar) : null;
  const current = ofp ?? (stale ? null : observed);
  const periods = Array.isArray(taf?.data?.fcsts) ? taf.data.fcsts : [];
  const conditional = p => p?.probability || /PROB|TEMPO|INTER/iu.test(p?.fcstChange);
  const forecast = tafWindAt(periods.filter(p => !conditional(p)), targetUnix);
  const temporary = tafWindAt(periods.filter(conditional), targetUnix);
  const advance = Number.isFinite(targetUnix) && targetUnix - nowUnix > 3600;
  const autoForecast = forecast && (advance || !current || ofp);
  const useTaf = mode === 'eta' || (mode === 'auto' && autoForecast);
  const forecastLabel = (taf?.cached ? 'Cached ' : '') + (side === 'departure' ? 'TAF ETD' : 'TAF ETA');
  const observedLabel = ofp ? 'OFP METAR' : metar?.cached ? 'Cached METAR' : 'METAR';
  const windLabel = useTaf ? forecastLabel : observedLabel;
  return {
    wind: useTaf ? forecast : current,
    windMode: useTaf ? 'eta' : 'metar',
    windLabel,
    windSourceLabel: windLabel + ' est.',
    checkWind: useTaf ? current : forecast,
    checkLabel: useTaf ? observedLabel : forecastLabel,
    temporaryWind: temporary,
  };
}

/** Estimate only from directional wind and published true runway headings. */
export function estimateWindRunways(wind, runwayDetails, { limit = 3, preferred = [], planned, side } = {}) {
  if (!wind || !Number.isFinite(wind.speed) || wind.speed < 3 || !Number.isFinite(wind.direction)) return [];
  const entries = [];
  for (const [name, detail] of Object.entries(runwayDetails ?? {})) {
    const ident = normalizeRunwayIdent(name);
    const comp = windComponents(wind, detail?.headingTrue);
    if (!ident || !Number.isFinite(comp?.headwind) || comp.headwind < 0) continue;
    // A small preference can break a near-tie but cannot admit a tailwind.
    const score = comp.headwind - 0.5 * (comp.gustCrosswind ?? comp.crosswind)
      + (preferred.includes(ident) ? 2 : 0) + (ident === planned ? 0.5 : 0);
    const length = (side === 'arrival' ? detail.ldaFt : null) ?? detail.lengthFt ?? 0;
    entries.push({ ident, score, length, heading: detail.headingTrue });
  }
  entries.sort((a, b) => b.score - a.score || b.length - a.length || a.ident.localeCompare(b.ident));
  const best = entries[0];
  return entries.filter(e => Math.abs((e.heading - best.heading + 540) % 360 - 180) <= 15 && best.score - e.score <= 3)
    .slice(0, limit).map(e => e.ident);
}

function conflicts({ selected, planned, runways, unavailable, source, details, wind, windLabel, checkWind, checkLabel, temporaryWind }) {
  const choice = selected || planned;
  const messages = [];
  if (choice && unavailable.includes(choice)) messages.push(`${choice} restricted`);
  else if (choice && runways.length && !runways.includes(choice)) {
    messages.push(`${selected ? 'Selected' : 'OFP'} ${choice} differs`);
  }
  if (planned && selected && selected !== planned) messages.push(`OFP ${planned}`);
  // Compare unlike sources rather than treating either as a clearance.
  const reference = details[selected] ? selected : runways[0] ?? choice;
  const heading = details[reference]?.headingTrue;
  const tail = sample => windComponents(sample, heading)?.headwind < 0;
  if ((source === 'atis' || selected) && tail(wind)) messages.push(`${reference} ${windLabel} tailwind`);
  else if (tail(checkWind)) messages.push(`${reference} ${checkLabel} tailwind`);
  else if (tail(temporaryWind)) messages.push(`${reference} possible TAF tailwind`);
  return messages.join(' · ');
}

/** Keep pilot input, plan and operating advice distinct. No selection writes. */
export function resolveExpectedRunways({
  side, atisReports = [], wind = null, windSourceLabel = 'Wind est.', windLabel = 'Wind',
  checkWind, checkLabel, temporaryWind, runwayDetails = {}, publishedRunways,
  plannedRunway, selectedRunway,
} = {}) {
  const known = (publishedRunways ?? Object.keys(runwayDetails ?? {})).map(normalizeRunwayIdent).filter(Boolean);
  const atis = parseAtisExpectedRunways(atisReports, side);
  const { unavailable, report, preferred } = atis;
  const details = Object.fromEntries(Object.entries(runwayDetails ?? {})
    .map(([name, detail]) => [normalizeRunwayIdent(name), detail])
    .filter(([id]) => known.includes(id) && !unavailable.includes(id)));
  const selected = normalizeRunwayIdent(selectedRunway);
  const planned = normalizeRunwayIdent(plannedRunway);
  // Keep the ATIS report visible even if none of its numbers exist in this AIRAC.
  const active = atis.runways.filter(id => known.includes(id));
  const runways = atis.runways.length ? active : estimateWindRunways(wind, details, { preferred, planned, side });
  const source = active.length ? 'atis' : runways.length ? 'wind' : 'none';
  const badge = source === 'atis' ? 'ATIS' : source === 'wind' ? windSourceLabel : 'Unavailable';
  const conflict = atis.runways.length && !active.length ? 'ATIS runway missing in navdata'
    : conflicts({ selected, planned, runways, unavailable, source, details, wind, windLabel, checkWind, checkLabel, temporaryWind });
  let detail = atis.ignoredClauses.length ? 'No active RWY in ATIS' : 'No reliable wind or active runway';
  if (source === 'atis') detail = report?.code ? 'Info ' + report.code : 'ATIS';
  if (source === 'wind') {
    const dir = String(Math.round(wind.direction) % 360 || 360).padStart(3, '0');
    const gust = Number.isFinite(wind.gust) && wind.gust > wind.speed ? 'G' + wind.gust : '';
    detail = `${dir}°T/${wind.speed}${gust}kt` + (preferred.includes(runways[0]) ? ' · ATIS preference' : '');
  }
  return {
    source, badge, runways, selected, conflict, unavailable, detail,
    atisCode: report?.code ?? null, atisText: report?.text ?? null,
    matchedClauses: atis.matchedClauses, ignoredClauses: atis.ignoredClauses,
  };
}

export function runwayPillText({ runways, badge, conflict }) {
  return ['EXP ' + (runways.join('/') || '—'), badge, conflict].filter(Boolean).join(' · ');
}
