// Opt-in, read-only replay. Only aggregate counts go to stdout. Never export the OFP or the database.
// node tools/evaluate-procedure-advice.mjs --cached-ofps
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createAppDataStore } from '../src/appdata-store.mjs';
import { navdataPath, readAirportNavdata, readArrivalNavdata, readProcedureCatalog } from '../src/navdata.mjs';
import { procedureSuggestions } from '../public/procedure-match.js';

// Compare the original PR #55 matcher on the same inputs, without checking out or writing files.
const baseline = 'f9c245125921bdbb11b214eca923f38ad2f74f65';
async function originalMatcher() {
  const source = name => execFileSync('git', ['show', baseline + ':public/' + name], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const moduleUrl = js => 'data:text/javascript;base64,' + Buffer.from(js).toString('base64');
  const js = source('procedure-match.js').replace('./clearance-procedures.js', moduleUrl(source('clearance-procedures.js')));
  return (await import(moduleUrl(js))).procedureSuggestions;
}

const upper = value => String(value ?? '').trim().toUpperCase();

function project({ airac, atcFlightPlan, flight, planned }) {
  const keys = ['origin', 'destination', 'originLatitude', 'originLongitude', 'destinationLatitude',
    'destinationLongitude', 'departureRunway', 'arrivalRunway', 'sid', 'sidTransition', 'star',
    'starTransition', 'arrivalApproach', 'route'];
  const navlog = (planned.navlog ?? []).map(({ ident, latitude, longitude, viaAirway }) =>
    ({ ident: upper(ident), latitude, longitude, viaAirway: upper(viaAirway) }));
  return { airac, atcFlightPlan, flight: Object.fromEntries(keys.map(k => [k, flight[k]])), planned: { navlog } };
}

// Independent control from consecutive *inbound* leg labels. Keep the final SID fix
// and the fix BEFORE the first STAR leg. Skip ambiguous samples instead of guessing.
export function maskProcedures(plan) {
  const { flight: f, planned, airac } = project(plan);
  const dep = new Set(['SID', f.sid, f.sidTransition].map(upper).filter(Boolean));
  const arr = new Set(['STAR', f.star, f.starTransition].map(upper).filter(Boolean));
  const skip = new Set(['', 'TOC', 'TOD', 'T/C', 'T/D', upper(f.origin), upper(f.destination)]);
  const points = planned.navlog.filter(p => !skip.has(p.ident) && !/^RWY?\d{1,2}[LCR]?$/u.test(p.ident));
  const first = points.findIndex(p => !dep.has(p.viaAirway)) - 1;
  const last = points.findLastIndex(p => !arr.has(p.viaAirway));
  if (first < 0 || last < first || last === points.length - 1) return null;
  const navlog = points.slice(first, last + 1);
  navlog[0].viaAirway = '';
  if (navlog.some(p => dep.has(p.viaAirway) || arr.has(p.viaAirway))) return null;
  const words = upper(f.route).split(/[\s.]+/u);
  const tokens = words.map(word => word.split('/')[0]);
  const start = tokens.indexOf(navlog[0].ident), end = tokens.lastIndexOf(navlog.at(-1).ident);
  if (start < 0 || end < start || tokens.slice(start, end + 1).some(w =>
    [upper(f.sid), upper(f.star), 'SID', 'STAR'].includes(w))) return null;
  const trans = [upper(f.sidTransition), upper(f.starTransition)].filter(Boolean);
  if (tokens.slice(start + 1, end).some(w => trans.includes(w))) return null;
  const { sid, star, sidTransition, starTransition, arrivalApproach, ...flight } = f;
  return { airac, flight: { ...flight, route: words.slice(start, end + 1).join(' ') }, planned: { navlog } };
}

function record(stats, result, filed, anchor, current) {
  const { items, fix } = result;
  stats.cases++;
  if (items[0]?.name === filed) {
    stats.firstEqualsFiled++;
    if (items[0].match) stats.firstEqualsFiledAndConnects++;
  }
  if (items.some(p => p.name === filed && p.match)) stats.filedConnects++;
  if (items.filter(p => p.match).length > 1) stats.multipleMatches++;
  if (anchor && fix === anchor) stats.anchorEqualsNavlog++;
  if (items.some(p => p.ofp)) stats.ofpBadges++;
  // The older UI never advertised the first list entry as a recommendation.
  if (!current) return;
  if (result.warning?.includes('AIRAC')) stats.cycleWarnings++;
  const advice = items.filter(p => p.recommended);
  if (!advice.length) stats.abstained++;
  else if (advice.length > 1) stats.multipleRecommendations++;
  else if (advice[0].name === filed) stats.recommendedFiled++;
  else stats.recommendedOther++;
}

function comparison() {
  const counts = { cases: 0, firstEqualsFiled: 0, firstEqualsFiledAndConnects: 0,
    filedConnects: 0, multipleMatches: 0, anchorEqualsNavlog: 0, ofpBadges: 0 };
  return { baseline: counts, current: { ...counts, abstained: 0, multipleRecommendations: 0,
    recommendedFiled: 0, recommendedOther: 0, cycleWarnings: 0 } };
}

// Hypothetical APP choices are not filed references. Independently check each
// proposed STAR's final published fix against the selected APP or VIA first leg.
function checkApproaches(stats, masked, runway, airport, catalog) {
  const fixed = leg => leg?.ident && leg.at && /^(?:IF|TF|DF|CF|RF|AF)$/u.test(leg.type);
  for (const app of catalog.approaches) {
    for (const via of ['AUTO', '__UNPUBLISHED__', ...Object.keys(app.vias ?? {})]) {
      const mode = via === 'AUTO' ? 'auto' : via === '__UNPUBLISHED__' ? 'missing' : 'named';
      const count = stats[mode] ??= { cases: 0, recommended: 0, direct: 0, via: 0, disconnected: 0 };
      count.cases++;
      const { items } = procedureSuggestions(masked, 'arrival', runway, airport.starProcedures,
        { airport, catalog, app: app.label, via });
      for (const item of items.filter(p => p.recommended)) {
        count.recommended++;
        const star = catalog.procedures.find(p => p.name === item.name);
        const exit = (star?.branchPaths?.[item.bestBranch] ?? star)?.legs.at(-1);
        const connects = leg => fixed(exit) && fixed(leg) && exit.ident === leg.ident &&
          Math.abs(exit.at[0] - leg.at[0]) < .001 && Math.abs(exit.at[1] - leg.at[1]) < .001;
        const branch = via === 'AUTO' ? item.join?.via : via;
        if (branch && connects(app.vias?.[branch]?.[0])) count.via++;
        else if (!branch && connects(app.legs?.[0])) count.direct++;
        else count.disconnected++;
      }
    }
  }
}

async function replay() {
  const db = navdataPath();
  if (!db) throw new Error('Missing database');
  const previous = await originalMatcher();
  const store = createAppDataStore();
  const airports = new Set(), routes = new Set();
  const stats = { baseline, plans: 0, filedEnds: 0, availableOnRunway: 0, filedTransitions: 0,
    filedApproaches: 0, differentCycles: 0, withPlan: comparison(), masked: comparison(), hypotheticalApproaches: {} };
  for (const { key } of await store.listSavedOfps()) {
    const entry = await store.getSavedOfp(key);
    if (!entry) continue;
    const plan = project(entry.plan), masked = maskProcedures(plan), f = plan.flight;
    routes.add(f.origin + '/' + f.destination);
    stats.plans++;
    if (f.arrivalApproach) stats.filedApproaches++;
    for (const side of ['departure', 'arrival']) {
      const dep = side === 'departure', field = dep ? 'sid' : 'star';
      const icao = upper(dep ? f.origin : f.destination), filed = upper(f[field]);
      const runway = upper(dep ? f.departureRunway : f.arrivalRunway);
      if (!icao || !filed || /^(?:RV|NONE|VECTORS?)$/u.test(filed)) continue;
      airports.add(icao);
      stats.filedEnds++;
      if (f[field + 'Transition']) stats.filedTransitions++;
      const airport = (dep ? readAirportNavdata : readArrivalNavdata)(icao, db);
      const rows = (dep ? airport.procedures : airport.starProcedures) ?? [];
      if (plan.airac && airport.airac && String(plan.airac) !== airport.airac) stats.differentCycles++;
      if (!rows.some(r => upper(r[field]) === filed && r.runways.includes(runway))) continue;
      stats.availableOnRunway++;
      const catalog = readProcedureCatalog({ icao, side, runway }, db);
      const anchor = masked?.planned.navlog.at(dep ? 0 : -1).ident;
      if (!dep && masked) checkApproaches(stats.hypotheticalApproaches, masked, runway, airport, catalog);
      for (const [input, totals] of [[plan, stats.withPlan], [masked, stats.masked]]) {
        if (!input) continue;
        const args = [input, side, runway, rows, { catalog, airport, airac: airport.airac }];
        record(totals.baseline, previous(...args), filed, anchor, false);
        record(totals.current, procedureSuggestions(...args), filed, anchor, true);
      }
    }
  }
  return { ...stats, uniqueAirports: airports.size, uniqueAirportPairs: routes.size };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3 || process.argv[2] !== '--cached-ofps') {
    console.error('Usage: node tools/evaluate-procedure-advice.mjs --cached-ofps');
    process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(await replay(), null, 2));
    } catch {
      console.error('Replay failed. Check the local OFP cache, Little Navmap database and Git revision ' + baseline);
      process.exitCode = 1;
    }
  }
}
