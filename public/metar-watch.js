// Decides when a METAR change should raise an on-screen prompt. The caller refreshes
// the weather and hands in the report plus the flight context; nothing here touches
// the DOM, so the rules can be tested directly.
export const ARRIVAL_RANGE_NM = 150;
export const DEPARTURE_RANGE_NM = 15;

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
  constructor({ rangeNm = ARRIVAL_RANGE_NM, departureRangeNm = DEPARTURE_RANGE_NM } = {}) {
    this.rangeNm = rangeNm;
    this.departureRangeNm = departureRangeNm;
    this.seen = new Map();
    this.departed = false;
  }

  reset() {
    this.seen.clear();
    this.departed = false;
  }

  /**
   * Records the report for this airport and returns the change worth showing, with
   * the report that was showing before it. The first report for an airport is only
   * remembered, because arriving at a value is not an update.
   *
   * A departure report matters only before takeoff while on the ground near the
   * origin airport; once airborne or departed, departure updates stay silent even
   * after landing. An arrival report matters once inside the watch range.
   */
  observe({ role, icao, report, onGround, rangeNm, departed = false, originRangeNm = null }) {
    if (departed === true || onGround === false) this.departed = true;
    const signature = metarSignature(report);
    if (!icao || !signature) return null;
    const key = `${role}:${icao}`;
    const previous = this.seen.get(key);
    this.seen.set(key, { signature, report });
    if (!previous || previous.signature === signature) return null;
    const hit = { role, icao, report, previous: previous.report };
    if (role === 'departure') {
      if (this.departed || departed === true || onGround !== true) return null;
      if (Number.isFinite(originRangeNm) && originRangeNm > this.departureRangeNm) return null;
      return hit;
    }
    if (role === 'arrival') return Number.isFinite(rangeNm) && rangeNm <= this.rangeNm ? { ...hit, rangeNm } : null;
    return null;
  }
}
