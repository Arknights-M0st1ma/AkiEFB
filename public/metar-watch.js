// Decides when a METAR change should raise an on-screen prompt. The caller refreshes
// the weather and hands in the report plus the flight context; nothing here touches
// the DOM, so the rules can be tested directly.
export const ARRIVAL_RANGE_NM = 150;
export const DEPARTURE_RANGE_NM = 15;
export const DEPARTURE_CLIMB_RANGE_NM = 60;
export const DEFAULT_TRANSITION_ALT_FT = 10_000;

/** Raw text of a report, which is what changes between updates. */
export function metarText(report) {
  const text = typeof report === 'string' ? report : report?.text ?? report?.raw ?? '';
  const trimmed = String(text ?? '').trim();
  return trimmed ? trimmed : null;
}

/** Identity of a report. Kept as an alias so callers can talk about signatures. */
export const metarSignature = metarText;

function fromGroup(text) {
  // DDHHMMZ, with no month: assume the current month and step back when the day is ahead.
  const match = text?.match(/\b(\d{2})(\d{2})(\d{2})Z\b/u);
  if (!match) return null;
  const now = new Date();
  const [, day, hour, minute] = match.map(Number);
  if (![day, hour, minute].every(Number.isFinite) || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  let stamp = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day, hour, minute);
  if (stamp - now.getTime() > 24 * 3600 * 1000) stamp = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, day, hour, minute);
  return Math.round(stamp / 1000);
}

/**
 * Observation time in Unix seconds: the server's report time wins, otherwise the
 * DDHHMMZ group in the report text is used. Null when neither is available.
 */
export function metarTime(report) {
  const issued = typeof report === 'object' && report ? Date.parse(report.issued ?? '') : NaN;
  if (Number.isFinite(issued)) return Math.round(issued / 1000);
  return fromGroup(metarText(report));
}

export class MetarWatch {
  constructor({
    rangeNm = ARRIVAL_RANGE_NM,
    departureRangeNm = DEPARTURE_RANGE_NM,
    departureClimbRangeNm = DEPARTURE_CLIMB_RANGE_NM,
    defaultTransitionAltFt = DEFAULT_TRANSITION_ALT_FT,
  } = {}) {
    this.rangeNm = rangeNm;
    this.departureRangeNm = departureRangeNm;
    this.departureClimbRangeNm = departureClimbRangeNm;
    this.defaultTransitionAltFt = defaultTransitionAltFt;
    this.seen = new Map();
    this.wasAirborne = false;
    this.passedTransitionAlt = false;
    this.landed = false;
  }

  reset() {
    this.seen.clear();
    this.wasAirborne = false;
    this.passedTransitionAlt = false;
    this.landed = false;
  }

  effectiveTransitionAltFt(transitionAltitudeFt) {
    return Number.isFinite(transitionAltitudeFt) && transitionAltitudeFt > 0
      ? transitionAltitudeFt
      : this.defaultTransitionAltFt;
  }

  /**
   * Advance flight-phase latches (airborne, passing transition altitude, landing)
   * from live telemetry. Safe to call even before fetching weather.
   */
  updateFlightState({
    onGround,
    departed = false,
    landed = false,
    altitudeFt = null,
    transitionAltitudeFt = null,
  } = {}) {
    const taFt = this.effectiveTransitionAltFt(transitionAltitudeFt);
    if (onGround === false) {
      this.wasAirborne = true;
      // Re-open arrival alerts if the aircraft executes a go-around (becomes airborne again without ON/IN).
      if (landed !== true) this.landed = false;
    }
    if (Number.isFinite(altitudeFt) && altitudeFt >= taFt) {
      this.passedTransitionAlt = true;
    }
    if (landed === true || (onGround === true && (this.wasAirborne || departed === true))) {
      this.landed = true;
    }
  }

  /**
   * Departure METAR alerts stay active before takeoff and during initial climb
   * below Transition Altitude; once passing Transition Altitude (or once landed,
   * or far from origin), departure alerts stop permanently for the flight.
   */
  shouldWatchDeparture({
    onGround,
    departed = false,
    landed = false,
    altitudeFt = null,
    transitionAltitudeFt = null,
    originRangeNm = null,
  } = {}) {
    this.updateFlightState({ onGround, departed, landed, altitudeFt, transitionAltitudeFt });
    if (this.passedTransitionAlt || this.landed || landed === true) return false;
    const taFt = this.effectiveTransitionAltFt(transitionAltitudeFt);
    if (Number.isFinite(altitudeFt) && altitudeFt >= taFt) return false;
    if (onGround === true) {
      if (departed === true) return false;
      if (Number.isFinite(originRangeNm) && originRangeNm > this.departureRangeNm) return false;
      return true;
    }
    if (onGround === false) {
      // Airborne: continue departure METAR updates only while live altitude is known and below TA,
      // and still within climb range of the departure airport.
      if (!Number.isFinite(altitudeFt)) return false;
      if (Number.isFinite(originRangeNm) && originRangeNm > this.departureClimbRangeNm) return false;
      return altitudeFt < taFt;
    }
    return false;
  }

  /**
   * Arrival METAR alerts stay active inside the arrival watch range until touchdown/landing;
   * once landed, arrival METAR alerts stop.
   */
  shouldWatchArrival({ onGround, departed = false, landed = false, rangeNm = null } = {}) {
    this.updateFlightState({ onGround, departed, landed });
    if (this.landed || landed === true) return false;
    if (Number.isFinite(rangeNm)) return rangeNm <= this.rangeNm;
    return true;
  }

  /**
   * Records the report for this airport and returns the change worth showing, with
   * the report that was showing before it. The first report for an airport is only
   * remembered, because arriving at a value is not an update.
   */
  observe({
    role,
    icao,
    report,
    onGround,
    rangeNm,
    departed = false,
    landed = false,
    altitudeFt = null,
    transitionAltitudeFt = null,
    originRangeNm = null,
  }) {
    this.updateFlightState({ onGround, departed, landed, altitudeFt, transitionAltitudeFt });
    const signature = metarSignature(report);
    if (!icao || !signature) return null;
    const key = `${role}:${icao}`;
    const previous = this.seen.get(key);
    this.seen.set(key, { signature, report });
    if (!previous || previous.signature === signature) return null;
    const hit = { role, icao, report, previous: previous.report };
    if (role === 'departure') {
      if (!this.shouldWatchDeparture({ onGround, departed, landed, altitudeFt, transitionAltitudeFt, originRangeNm })) {
        return null;
      }
      return {
        ...hit,
        onGround: onGround === true,
        transitionAltitudeFt: this.effectiveTransitionAltFt(transitionAltitudeFt),
      };
    }
    if (role === 'arrival') {
      if (this.landed || landed === true) return null;
      return Number.isFinite(rangeNm) && rangeNm <= this.rangeNm ? { ...hit, rangeNm } : null;
    }
    return null;
  }
}
