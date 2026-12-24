// Pure arrival calculations shared by the ARR page and its tests (no DOM, no imports).
const finite = Number.isFinite;
const KNOTS = { KT: 1, MPS: 1.943844, KMH: 1 / 1.852 };

/** Saved arrival entries belong to one SimBrief plan, like the DEP clearance. */
export function arrivalKey(plan, pilotId) {
  if (!plan?.flight) return null;
  const { flight, planned } = plan;
  return 'akiefb-arrival-v1:' + JSON.stringify([
    pilotId, flight.airline?.callsign ?? flight.number, flight.origin, flight.destination,
    planned?.times?.offBlockUnix, plan.generatedUnix, plan.release, flight.route, flight.arrivalRunway, flight.star,
  ]);
}

/** Surface wind group from a raw METAR or TAF, in knots and degrees true. */
export function metarWind(raw) {
  // Do not mistake a trend group for a missing observation.
  const observation = typeof raw === 'string' && raw.split(/\b(?:BECMG|TEMPO|RMK)\b/iu, 1)[0];
  const match = observation && observation.match(/(?:^|\s)(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS|KMH)(?=\s|=|$)/iu);
  if (!match || Number(match[1]) > 360) return null;
  const factor = KNOTS[match[4].toUpperCase()];
  return {
    direction: match[1].toUpperCase() === 'VRB' ? 'VRB' : Number(match[1]) % 360,
    speed: Math.round(Number(match[2]) * factor),
    gust: match[3] ? Math.round(Number(match[3]) * factor) : null,
  };
}

/** Aviation Weather Center JSON wind first, then the report text. */
export function reportWind(data, raw) {
  if (finite(data?.wspd) && data.wspd >= 0) {
    const direction = finite(data.wdir) && data.wdir >= 0 && data.wdir <= 360
      ? data.wdir % 360 : data.wdir === 'VRB' ? 'VRB' : null;
    if (direction === null && data.wspd > 0) return metarWind(raw);
    return {
      direction,
      speed: data.wspd, gust: finite(data.wgst) ? data.wgst : null,
    };
  }
  return metarWind(raw);
}

/** Strongest wind among the TAF groups in force at a time, so the brief errs on the safe side. */
export function tafWindAt(forecasts, unix) {
  if (!finite(unix)) return null;
  const strength = period => period.wgst ?? period.wspd;
  const periods = (forecasts ?? []).filter(period => finite(period?.timeFrom) && finite(period.timeTo) &&
    unix >= period.timeFrom && unix < period.timeTo && reportWind(period));
  if (!periods.length) return null;
  return reportWind(periods.reduce((worst, period) => strength(period) > strength(worst) ? period : worst));
}

/** Head and crosswind for a runway. Positive headwind is on the nose; side is where the wind comes from. */
export function windComponents(wind, runwayHeadingTrue) {
  if (!wind || !finite(wind.speed) || wind.speed < 0) return null;
  if (wind.speed === 0) return { calm: true };
  if (!finite(wind.direction)) return { variable: true, speed: wind.speed, gust: wind.gust ?? null };
  if (wind.direction < 0 || wind.direction > 360 || !finite(runwayHeadingTrue) || runwayHeadingTrue < 0 || runwayHeadingTrue > 360) return null;
  const angle = (wind.direction - runwayHeadingTrue) * Math.PI / 180;
  const along = speed => Math.round(speed * Math.cos(angle)) || 0;
  const across = speed => Math.round(Math.abs(speed * Math.sin(angle)));
  const cross = Math.sin(angle);
  const gust = finite(wind.gust) && wind.gust > wind.speed ? wind.gust : null;
  return {
    headwind: along(wind.speed),
    crosswind: across(wind.speed),
    side: across(wind.speed) === 0 ? '' : cross > 0 ? 'R' : 'L',
    gustCrosswind: gust == null ? null : across(gust),
  };
}

/** Compact runway wind text such as "HW 12 · XW 6R G9" and whether it is a tailwind. */
export function componentText(components) {
  if (!components) return null;
  if (components.calm) return { text: 'Calm', tailwind: false };
  if (components.variable) return { text: `VRB ${components.speed}${components.gust ? 'G' + components.gust : ''} kt`, tailwind: false };
  const tailwind = components.headwind < 0;
  const along = tailwind ? `TW ${-components.headwind}` : `HW ${components.headwind}`;
  const gust = components.gustCrosswind > components.crosswind ? ` G${components.gustCrosswind}` : '';
  return { text: `${along} · XW ${components.crosswind}${components.side}${gust}`, tailwind };
}

/** Altimeter group as reported, e.g. Q1013 or A2992. */
export function reportQnh(raw) {
  return typeof raw === 'string' ? raw.match(/(?:^|\s)([QA]\d{4})(?=\s|$)/u)?.[1] ?? null : null;
}

/** Final reserve burn per minute: the OFP's 30-minute holding fuel. */
export function holdFlowPerMinute(fuel, times) {
  return finite(fuel?.reserve) && finite(times?.reserveSeconds) && times.reserveSeconds > 0
    ? fuel.reserve / (times.reserveSeconds / 60) : null;
}

function plannedAlternates(plan) {
  if (plan?.alternates?.length) return plan.alternates;
  const icao = plan?.flight?.alternate;
  if (!icao) return [];
  return [{ icao, burn: plan.planned?.fuel?.alternate, runway: plan.weather?.find(report => report.icao === icao)?.runway ?? null }];
}

/**
 * Diversion table in the airline style: MDF = fuel to the alternate + final reserve,
 * Hold = destination EFOB − MDF, Time = Hold at the final-reserve fuel flow.
 */
export function diversionRows(plan, { efob = null, landingUnix = null } = {}) {
  const fuel = plan?.planned?.fuel ?? {}, times = plan?.planned?.times ?? {};
  const destinationEfob = finite(efob) ? efob : fuel.landing;
  const flow = holdFlowPerMinute(fuel, times);
  const eta = finite(landingUnix) ? landingUnix : times.estimatedLandingUnix ?? times.landingUnix;
  return plannedAlternates(plan).map((airport, index) => {
    const burn = finite(airport.burn) ? airport.burn : index === 0 ? fuel.alternate : null;
    const mdf = finite(burn) && finite(fuel.reserve) ? burn + fuel.reserve : null;
    const hold = finite(mdf) && finite(destinationEfob) ? destinationEfob - mdf : null;
    return {
      icao: airport.icao, runway: airport.runway ?? null, distanceNm: airport.distanceNm ?? null, mdf, hold,
      holdMinutes: finite(hold) && hold >= 0 && flow ? Math.floor(hold / flow) : null,
      etaUnix: finite(eta) && finite(airport.eteSeconds) ? eta + airport.eteSeconds : null,
    };
  });
}

/** Arrival ATIS first, then combined, then departure. */
export function arrivalAtisOrder(reports) {
  const order = { ARR: 0, ATIS: 1, DEP: 2 };
  return [...(reports ?? [])].sort((a, b) => (order[a.kind] ?? 1) - (order[b.kind] ?? 1));
}

/** Approaches for a runway, or every approach when no runway is chosen. */
export function runwayApproaches(approaches, runway) {
  return (approaches ?? []).filter(approach => !runway || approach.runway === runway || !approach.runway);
}

/** STAR candidates and STAR/approach mismatch checks for the entry form. */
export function arrivalChecks(data, { rwy, star, app }) {
  const runway = rwy?.trim().toUpperCase() ?? '';
  const procedure = star?.trim().toUpperCase() ?? '';
  const approach = app?.trim().toUpperCase() ?? '';
  const stars = data?.stars ?? {};
  const known = Object.hasOwn(stars, runway);
  const starOptions = runway ? stars[runway] ?? [] : data?.allStars ?? [];
  const transitions = [...new Set((data?.starProcedures ?? [])
    .filter(row => row.star === procedure && (!runway || row.runways?.includes(runway)))
    .flatMap(row => row.transitions ?? []))].sort();
  const approachOptions = runwayApproaches(data?.approaches, known ? runway : '').map(row => row.label);
  const approachRow = (data?.approaches ?? []).find(row => row.label === approach);
  return {
    starOptions, transitions, approachOptions,
    starMismatch: known && Boolean(procedure) && procedure !== 'NONE' && !starOptions.includes(procedure),
    approachMismatch: known && Boolean(approachRow?.runway) && approachRow.runway !== runway,
  };
}
