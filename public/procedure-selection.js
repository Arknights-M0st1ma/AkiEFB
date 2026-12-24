import { procedureName as upper, terminalValues } from './clearance-procedures.js';
import { normalizeRunwayIdent } from './runway-context.js';
import { runwayApproaches } from './arrival-model.js';

// Short OFP labels may omit the runway. Never pick the first variant of an ambiguous type.
export function resolveApproachRow(airport, label, runway = '') {
  const target = upper(label), rwy = upper(runway);
  if (!target || target === 'NONE') return null;
  const rows = runwayApproaches(airport?.approaches, rwy);
  const exact = rows.find(row => row.label === target || (rwy && row.label === target + ' ' + rwy));
  if (exact) return exact;
  const variants = rows.filter(row => rwy && row.runway === rwy && upper(row.type) === target);
  return variants.length === 1 ? variants[0] : null;
}

export function procedureRows(side, airport, rwy) {
  const arrival = side === 'arrival';
  const key = arrival ? 'star' : 'sid';
  const rows = (arrival ? airport?.starProcedures : airport?.procedures) ?? [];
  const listed = arrival ? airport?.stars : airport?.sids;
  const names = rwy ? listed?.[rwy] : arrival ? airport?.allStars : airport?.allSids;
  const choices = rows.filter(row => !rwy || row.runways?.includes(rwy));
  // Older airport responses can contain names but no transition definitions.
  const seen = new Set(choices.map(row => row[key]));
  return choices.concat((names ?? []).filter(name => !seen.has(name)).map(name => ({ [key]: name, runways: [rwy] })));
}

// Same OFP fallback as MAP and LOG. Only saved fields, never these hints, can earn an ACTIVE badge.
export function procedureState(side, flight, airport, saved) {
  const arrival = side === 'arrival';
  const key = arrival ? 'star' : 'sid';
  const { runway: rwy, procedure, transition: trans, approach, via } = terminalValues(side, saved, flight);
  const rows = procedureRows(side, airport, rwy);
  const selected = rows.filter(row => row[key] === procedure);
  const transitions = [...new Set(selected.flatMap(row => row.transitions ?? []))].sort();
  const appRow = resolveApproachRow(airport, approach, rwy);
  const vias = appRow?.transitions ?? [];
  return {
    rwy, [key]: procedure, trans, app: appRow?.label ?? approach, via,
    rows, transitions, vias, appRow, hasTransitions: Boolean(transitions.length), hasVias: Boolean(vias.length),
    transitionsKnown: selected.length > 0 && selected.every(row => Array.isArray(row.transitions)),
  };
}

// Reconcile one deliberate edit atomically, including dependent fields for Undo.
// Missing data is not evidence of incompatibility. An explicit NONE blocks a stale OFP fallback.
export function procedurePatch(side, flight, airport, saved, edit) {
  const arrival = side === 'arrival', key = arrival ? 'star' : 'sid';
  const patch = Object.fromEntries(Object.entries(edit).map(([name, value]) => [name, upper(value)]));
  if ('rwy' in patch) patch.rwy = normalizeRunwayIdent(patch.rwy) || patch.rwy;
  const before = terminalValues(side, saved, flight);
  const next = { ...saved, ...patch };
  const eff = procedureState(side, flight, airport, next);
  const { rwy, app, via, trans, [key]: proc } = eff;
  const changeRunway = rwy !== before.runway;
  // Without a parent the child would be saved but silently dropped by MAP.
  if ('trans' in patch && (!proc || ['NONE', 'RV'].includes(proc))) patch.trans = '';
  if ('via' in patch && (!app || app === 'NONE')) patch.via = '';
  if (arrival && ('rwy' in patch || 'app' in patch)) {
    const prevRow = resolveApproachRow(airport, before.approach, before.runway);
    const row = airport?.approaches?.find(item => item.label === app);
    const end = row?.runway || (app && app.match(/ (\d{2}[LCR]?)$/u)?.[1]);
    const incompatible = end && rwy && end !== rwy;
    const lostRunway = changeRunway && !eff.appRow && !end && (prevRow?.runway || (!app && saved.via));
    if (!('app' in patch) && (incompatible || lostRunway)) {
      patch.app = '';
      patch.via = '';
    } else {
      if ('app' in patch && patch.app && eff.appRow) patch.app = eff.appRow.label;
      const parentChanged = (prevRow?.label ?? before.approach) !== app;
      if (!app || app === 'NONE' || (parentChanged && !eff.appRow) ||
          (via && !['NONE', 'AUTO'].includes(via) && eff.appRow?.transitions && !eff.vias.includes(via))) {
        if (next.via || saved.via || 'app' in patch) patch.via = '';
      }
    }
  }
  if ('rwy' in patch || key in patch || 'app' in patch) {
    const named = ((arrival ? airport?.starProcedures : airport?.procedures) ?? []).filter(row => row[key] === proc);
    const wrongRunway = rwy && named.length && named.every(row => row.runways?.length && !row.runways.includes(rwy));
    if (wrongRunway && !patch[key] && !['NONE', 'RV'].includes(proc)) {
      const planned = before.plannedProcedure;
      patch[key] = planned && !eff.rows.some(row => row[key] === planned) ? 'NONE' : '';
      patch.trans = '';
    } else if (!proc || ['NONE', 'RV'].includes(proc)) {
      if (saved.trans || key in patch) patch.trans = '';
    } else if ((trans && trans !== 'NONE' && eff.transitionsKnown && !eff.transitions.includes(trans)) ||
               (proc !== before.procedure && !eff.transitionsKnown && !('trans' in patch))) {
      patch.trans = proc === before.plannedProcedure && before.plannedTransition &&
        !eff.transitions.includes(before.plannedTransition) ? 'NONE' : '';
    }
  }
  return patch;
}
