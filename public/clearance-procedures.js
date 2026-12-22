// Runways and procedures shown outside DEP and ARR: the crew's clearance when entered, else the OFP.

/** DEP and ARR fire this after saving a runway or procedure, and when the plan changes. */
export const CLEARANCE_EVENT = 'akiefb:clearance';

export function procedureName(value) {
  return String(value ?? '').trim().toUpperCase();
}

function pick(entered, planned) {
  const ofp = procedureName(planned) || null;
  const value = procedureName(entered);
  if (!value) return { value: ofp, source: 'ofp', planned: ofp };
  if (value === 'NONE') return { value: null, source: 'clearance', planned: ofp };
  return { value, source: value === ofp ? 'ofp' : 'clearance', planned: ofp };
}

/** `clearance` is the saved DEP form ({ rwy, sid }); `flight` is the SimBrief flight. */
export function departureProcedures(flight, clearance) {
  return {
    runway: pick(clearance?.rwy, flight?.departureRunway),
    sid: pick(clearance?.sid, flight?.sid),
  };
}

/** ARR approach labels end with their runway ("ILS Y 26"); the OFP gives only the type ("ILS Y"). */
export function approachType(label, runway) {
  const words = procedureName(label).split(/\s+/u).filter(Boolean);
  if (words.length > 1 && runway && words.at(-1) === runway) words.pop();
  return words.join(' ');
}

// Keep a manually entered approach for the new runway. Clear a stale APP and its VIA
// in the same edit so the picker can restore both with Undo.
export function arrivalRunwayPatch(value, current, flight) {
  const rwy = procedureName(value);
  const previous = procedureName(current?.rwy) || procedureName(flight?.arrivalRunway);
  const next = rwy || procedureName(flight?.arrivalRunway);
  const app = procedureName(current?.app);
  if (previous !== next && (app || current?.via) && app !== 'NONE' && !(next && app.endsWith(' ' + next))) {
    return { rwy, app: '', via: '' };
  }
  return { rwy };
}

/**
 * `clearance` is the saved ARR form ({ rwy, star, app }). The OFP approach is kept only while the
 * runway is still the OFP runway, so a new runway never shows the old runway's approach.
 */
export function arrivalProcedures(flight, clearance) {
  const runway = pick(clearance?.rwy, flight?.arrivalRunway);
  const plannedApproach = procedureName(flight?.arrivalApproach) || null;
  const approach = pick(approachType(clearance?.app, runway.value), runway.source === 'ofp' ? plannedApproach : null);
  const label = value => [value.runway, value.approach].filter(Boolean).join(' ') || null;
  return {
    runway: {
      value: label({ runway: runway.value, approach: approach.value }),
      source: runway.source === 'clearance' || approach.source === 'clearance' ? 'clearance' : 'ofp',
      planned: label({ runway: runway.planned, approach: plannedApproach }),
    },
    star: pick(clearance?.star, flight?.star),
  };
}

/** MAP keeps explicit NONE distinct from a blank field, which inherits the OFP. */
export function terminalSelection(side, clearance, flight) {
  const departure = side === 'departure';
  const icao = departure ? flight?.origin : flight?.destination;
  if (!icao) return null;
  const plannedRunway = procedureName(departure ? flight.departureRunway : flight.arrivalRunway);
  const plannedProcedure = procedureName(departure ? flight.sid : flight.star);
  const plannedTransition = procedureName(departure ? flight.sidTransition : flight.starTransition);
  const plannedApproach = departure ? '' : procedureName(flight.arrivalApproach);
  const runway = procedureName(clearance?.rwy) || plannedRunway;
  const procedure = procedureName(departure ? clearance?.sid : clearance?.star) || plannedProcedure;
  const transition = procedure && procedure !== 'RV' && procedure !== 'NONE'
    ? procedureName(clearance?.trans) || (procedure === plannedProcedure ? plannedTransition : '') : '';
  const approach = departure ? '' : procedureName(clearance?.app) || (runway === plannedRunway ? plannedApproach : '');
  const via = approach && approach !== 'NONE' ? procedureName(clearance?.via) : '';
  if (![runway, procedure, transition, approach].some(Boolean)) return null;
  const query = new URLSearchParams({ icao, side, runway, procedure, transition, approach });
  if (via) query.set('via', via);
  return {
    runway, procedure, transition, approach, via, query: query.toString(),
    summary: [icao, runway && `RWY ${runway}`, procedure, transition, approach, via && via !== 'NONE' && `VIA ${via}`]
      .filter(value => value && value !== 'NONE').join(' · '),
    kind: departure ? 'SID' : 'STAR', plannedProcedure, plannedTransition, plannedApproach,
    replace: procedure !== plannedProcedure || transition !== plannedTransition,
    replaceApproach: approach !== plannedApproach || Boolean(via),
  };
}

export function replacedProcedureNames(entry) {
  const paths = entry.result?.paths ?? [];
  const procedure = entry.replace || paths.some(path => path.kind === 'sid' || path.kind === 'star');
  const approach = entry.replaceApproach || paths.some(path => path.kind === 'approach');
  return [procedure && entry.kind, procedure && entry.plannedProcedure, procedure && entry.plannedTransition,
    (procedure || approach) && entry.plannedApproach].filter(Boolean);
}
