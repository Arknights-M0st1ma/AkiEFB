import { navlogEstimates, navlogKey, navlogRows, navlogSignature, validPosition } from './navlog-model.js';
import { withProcedures } from './navlog-procedures.js';

// Derive one display snapshot for all pages. OPS, actual OOOI events and the
// simulator's distance to the destination keep their original measurements.
export function withRouteSummary(plan, flightId, snapshot, fresh) {
  if (!fresh || !plan || !flightId || snapshot?.flightId !== flightId) return snapshot;
  const { navlog: log, latest, live, timeSource } = snapshot;
  const route = log?.route;
  // holdUntilIndex is also set when ordinary tracking detects an unplanned bypass.
  if (!route || (!log.modification && !route.direct && !log.records?.[route.holdUntilIndex]?.sensed?.direct)) return snapshot;
  if (log.flightKey !== navlogKey(plan) || live?.flightKey !== log.flightKey ||
      live.events?.on || live.events?.in || !validPosition(latest) || latest.onGround || latest.replay) return snapshot;
  const active = withProcedures(plan, log.departure, log.arrival, log.modification);
  if (log.signature !== navlogSignature(active)) return snapshot;

  const routeEstimates = navlogEstimates(active, navlogRows(active), log.records, live, timeSource, route, { snapshot, fresh });
  const display = { ...snapshot, routeEstimates };
  // LOG predicts touchdown. DASH and the OTP communications panel show gate arrival.
  const times = plan.planned.times;
  const taxi = times.taxiInSeconds ?? (Number.isFinite(times.estimatedOnBlockUnix) && Number.isFinite(times.estimatedLandingUnix)
    ? times.estimatedOnBlockUnix - times.estimatedLandingUnix : null);
  const landing = routeEstimates.landingUnix;
  if (!Number.isFinite(landing) || !Number.isFinite(taxi) || taxi < 0 ||
      !Number.isFinite(live.clockUnix) || landing < live.clockUnix) return display;
  const etaUnix = landing + taxi;
  display.live = {
    ...live, etaUnix, etaSource: 'EFB route + OFP taxi-in', estimateExpired: false,
    delaySeconds: Number.isFinite(times.onBlockUnix) ? times.onBlockUnix - etaUnix : null,
  };
  return display;
}
