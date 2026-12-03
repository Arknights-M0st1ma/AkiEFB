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
function approachType(label, runway) {
  const words = procedureName(label).split(/\s+/u).filter(Boolean);
  if (words.length > 1 && runway && words.at(-1) === runway) words.pop();
  return words.join(' ');
}

/**
 * `clearance` is the saved ARR form ({ rwy, star, app }). The OFP approach is kept only while the
 * runway is still the OFP runway, so a new runway never shows the old runway's approach.
 */
export function arrivalProcedures(flight, clearance) {
  const runway = pick(clearance?.rwy, flight?.arrivalRunway);
  const plannedApproach = procedureName(flight?.arrivalApproach) || null;
  const entered = approachType(clearance?.app, runway.value);
  const approach = entered
    ? { value: entered, source: entered === plannedApproach && runway.source === 'ofp' ? 'ofp' : 'clearance', planned: plannedApproach }
    : { value: runway.source === 'ofp' ? plannedApproach : null, source: runway.source, planned: plannedApproach };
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
