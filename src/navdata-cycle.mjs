// AIRAC cycle calendar: worldwide cycles last exactly 28 days and never leave a gap.
// Labels are YYII — the two-digit year a cycle starts in and its 1-based index in that year.
const DAY_MS = 86400000;
const CYCLE_DAYS = 28;
const labelPattern = /^\d{4}$/u;

export const AIRAC_ANCHOR = { cycle: '2601', validFrom: '2026-01-22' };

const dayOf = text => {
  const [year, month, day] = text.split('-').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
};

const dayText = day => new Date(day * DAY_MS).toISOString().slice(0, 10);

const anchorDay = dayOf(AIRAC_ANCHOR.validFrom);

/** UTC calendar day number of a Date, so local time zones never shift a cycle boundary. */
function utcDay(date) {
  const value = date instanceof Date ? date : new Date(date);
  const day = Math.floor(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()) / DAY_MS);
  if (!Number.isFinite(day)) throw new TypeError('Expected a valid Date');
  return day;
}

// Cycle index of the first cycle starting in `year`, relative to the anchor.
const firstIndex = year => Math.ceil((Math.floor(Date.UTC(year, 0, 1) / DAY_MS) - anchorDay) / CYCLE_DAYS);

const startOf = index => anchorDay + index * CYCLE_DAYS;

function labelOf(index) {
  const year = new Date(startOf(index) * DAY_MS).getUTCFullYear();
  const ordinal = index - firstIndex(year) + 1;
  return `${String(year % 100).padStart(2, '0')}${String(ordinal).padStart(2, '0')}`;
}

function windowOf(index) {
  return {
    validFrom: dayText(startOf(index)),
    validTo: dayText(startOf(index) + CYCLE_DAYS - 1),
    next: labelOf(index + 1),
    nextValidFrom: dayText(startOf(index + 1)),
  };
}

/** The AIRAC cycle containing `date`, using its UTC calendar date. */
export function cycleFromDate(date) {
  const index = Math.floor((utcDay(date) - anchorDay) / CYCLE_DAYS);
  return { cycle: labelOf(index), ...windowOf(index) };
}

/** Window of a YYII label, or null when the label is not a real AIRAC cycle. */
export function cycleWindow(cycle) {
  if (typeof cycle !== 'string' || !labelPattern.test(cycle)) return null;
  const year = 2000 + Number(cycle.slice(0, 2));
  const ordinal = Number(cycle.slice(2));
  if (ordinal < 1) return null;
  const index = firstIndex(year) + ordinal - 1;
  // Years hold 13 or 14 cycles, so only a label that round-trips really exists.
  return labelOf(index) === cycle ? windowOf(index) : null;
}
