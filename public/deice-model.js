import { distanceNm, navlogKey } from './navlog-model.js';
import { FLUIDS, SEASON, fluidOptions, mixInRange, seasonCurrent } from './deice-fluids.js';

const finite = Number.isFinite;
const supported = ['frost', 'fog', 'snowVeryLight', 'snowLight', 'snowModerate', 'fzraLight', 'fzdz'];
const contaminated = ['snow', 'ice', 'frost'];
const hasProduct = id => FLUIDS.some(fluid => fluid.id === id);
const CLOCK_JITTER_TOLERANCE_SEC = 5;

// Approximate solar altitude for the simulator scene. Leave twilight for manual assessment.
export function daylightAt(unix, latitude, longitude) {
  if (![unix, latitude, longitude].every(finite) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const rad = Math.PI / 180;
  const days = unix / 86400 - 10957.5;
  const anomaly = rad * (357.529 + 0.98560028 * days);
  const lambda = rad * (280.459 + 0.98564736 * days + 1.915 * Math.sin(anomaly) + 0.020 * Math.sin(2 * anomaly));
  const tilt = rad * (23.439 - 0.00000036 * days);
  const dec = Math.asin(Math.sin(tilt) * Math.sin(lambda));
  const ra = Math.atan2(Math.cos(tilt) * Math.sin(lambda), Math.cos(lambda));
  const hourAngle = rad * (280.46061837 + 360.98564736629 * days + longitude) - ra;
  const phi = latitude * rad;
  const altitude = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(hourAngle)) / rad;
  return altitude > 3 ? true : altitude < -6 ? false : null;
}

export function groundState(plan, { snapshot, fresh }) {
  const live = snapshot?.live;
  const sample = snapshot?.latest;
  const match = plan && live?.flightKey === navlogKey(plan);
  const events = match && live.events;
  const ended = Boolean(events?.off || events?.on || events?.in);
  if (ended) return { ended, error: 'Departure already recorded.' };
  if (!match || !fresh || !sample) return { preflight: true, error: 'Waiting for live departure telemetry.' };
  if (sample.replay || sample.paused) return { error: 'Resume the live flight to review conditions.' };
  if (sample.onGround !== true) return { error: 'Available on the ground before departure.', airborne: sample.onGround === false };
  const range = distanceNm(sample, { latitude: plan.flight.originLatitude, longitude: plan.flight.originLongitude });
  if (range == null || range > 10) return { error: 'Check aircraft position at the departure airport.' };
  if (!finite(sample.oatC)) return { error: 'Waiting for outside air temperature.' };
  // LiveFlight keeps its gap warning for the rest of the flight, even after the clock recovers.
  if (!finite(live.clockUnix)) return { error: 'Check the flight clock.' };
  return {
    sample, clock: live.clockUnix, source: live.timeSource ?? 'simulator', simulator: snapshot.simulator,
    daylight: daylightAt(live.simulatorUnix, sample.latitude, sample.longitude), warning: live.warning ?? null,
  };
}

export function assessTreatment({ wing, code, product, oatC, confirmed, minutes, elapsed = 0, nowMs }) {
  const stop = (title, detail, caution = true) => ({ title, detail, caution, options: [] });
  if (!contaminated.includes(wing) && wing !== 'clean') return stop('Check the wing surface', 'Ground icing conditions alone do not confirm contamination.', false);
  const dirty = wing !== 'clean';
  const removal = 'Heated Type I for removal. Check the product freezing point chart for dilution.';
  if (code === 'none') return dirty
    ? stop('De-ice only · Type I', removal + ' No HOT calculated.', false)
    : stop('Monitor the wing', 'No contamination or ongoing icing reported.', false);
  if (code === 'unknown') return stop('Confirm local weather', dirty ? removal : 'Check current conditions at the aircraft.');
  if (!supported.includes(code)) return stop('No standard HOT', 'Weather outside supported conditions. Reassess with ground crew.');
  const title = dirty ? 'Two steps · Type I → Type IV' : 'Anti-ice · Type IV';
  if (!seasonCurrent(nowMs)) return stop('HOT data needs review', 'Outside the FAA ' + SEASON + ' dataset review window.');
  if (!finite(oatC) || oatC > 0) return stop('No standard HOT', 'This profile only covers OAT at or below 0°C.');
  if (!confirmed) return stop('Check Type IV applicability', 'Confirm aircraft, configuration and wing temperature before selecting a mix.');
  if (!hasProduct(product)) return stop(title, 'Select the Type IV product available at the airport.', false);
  const options = fluidOptions({ product, code, oatC, coldSoaked: false, nowMs });
  if (!options.length) return stop('No standard HOT', 'No listed mix for this product, temperature and weather.');
  // Planning preference only. The operator still records the actual mix independently.
  const waitKnown = Number.isInteger(minutes) && minutes >= 0 && finite(elapsed) && elapsed >= 0;
  const preferred = waitKnown ? options.find(option => option.low > minutes + elapsed)?.mix : null;
  return {
    title, options, preferred,
    detail: dirty ? removal : 'Apply only to a clean surface.',
    warning: waitKnown && !preferred ? 'Expected wait reaches the lower limit of every listed mix.' : '',
  };
}

// The last application may have begun just before midnight. Never interpret a future minute as today.
// When exactNow is true and hhmm matches the current UTC minute, preserve exact clock seconds so
// recording at HH:MM:50Z does not immediately burn 50 seconds of holdover time.
export function startUnix(hhmm, clock, { exactNow = false } = {}) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm) || !finite(clock)) return null;
  const [h, m] = hhmm.split(':').map(Number);
  let start = Math.floor(clock / 86400) * 86400 + h * 3600 + m * 60;
  if (start > clock) start -= 86400;
  if (clock - start >= 12 * 3600) return null;
  if (exactNow && clock - start >= 0 && clock - start < 60) return Math.floor(clock);
  return start;
}

export function validRecord(record, key) {
  return Boolean(record && record.key === key && record.season === SEASON &&
    hasProduct(record.product) && supported.includes(record.code) &&
    ['simulator', 'real'].includes(record.source) &&
    [record.start, record.checked, record.oatC, record.coldest, record.savedAt, record.low, record.high].every(finite) &&
    record.start <= record.checked && record.coldest <= record.oatC && record.low > 0 && record.low <= record.high &&
    fluidOptions({ product: record.product, code: record.code, oatC: record.oatC,
      coldSoaked: false, nowMs: record.savedAt }).some(item =>
      item.mix === record.mix && record.low <= item.low && record.high <= item.high));
}

// A change affects the original application. Never switch the product, restart the clock,
// or regain minutes when the weather improves. An uncovered interval invalidates the estimate.
export function trackTreatment(record, ground, weather, nowMs) {
  const review = reason => ({ record, state: 'review', label: 'Review', reason });
  const fail = reason => ({
    record: record.invalid ? record : { ...record, invalid: reason },
    state: 'invalid', label: 'Invalid', reason,
  });
  if (record.invalid) return fail(record.invalid);
  if (ground.error) return review(ground.error);
  const { clock, source, sample } = ground;
  if (source !== record.source) return fail('Flight clock changed. Check the treatment record.');
  if (ground.simulator !== record.simulator) return fail('Flight telemetry changed. Check the treatment record.');
  if (!seasonCurrent(nowMs)) return fail('HOT data needs review.');

  // Tolerate minor simulator/NTP clock jitter (<= 5s) without rewinding checked or invalidating.
  let effectiveClock = clock;
  if (clock < record.checked) {
    if (record.checked - clock <= CLOCK_JITTER_TOLERANCE_SEC) effectiveClock = record.checked;
    else return fail('Flight clock changed. Check the treatment record.');
  }

  // Transient LiveFlight telemetry gap warnings trigger temporary review rather than permanent invalidation.
  if (ground.warning && ground.warning !== record.warning) {
    return review('Telemetry gap detected. Confirm aircraft and weather conditions.');
  }

  const nextColdest = Math.min(record.coldest, sample.oatC);
  record = { ...record, coldest: nextColdest, checked: effectiveClock };
  // Warming slightly above 0°C during taxi stays within the top "−3°C and above" band without adding time.
  if (!mixInRange(record.product, record.mix, sample.oatC, { allowAboveZero: true }))
    return fail('Temperature outside the recorded mix limits. No standard HOT.');
  const elapsed = (effectiveClock - record.start) / 60;
  // A missing weather report cannot postpone an already reached upper limit.
  if (weather.code === 'unknown' && elapsed < record.high) return review('Confirm current weather at the aircraft.');
  const code = weather.code === 'none' && record.code === 'frost' ? 'frost' : weather.code;
  const oatC = code === 'frost' ? record.coldest : sample.oatC;
  let low = record.low, high = record.high;
  let shortenedBy = record.shortenedBy ?? null;
  if (code !== 'none' && elapsed < high) {
    const match = fluidOptions({ product: record.product, code,
      oatC, coldSoaked: false, nowMs, allowAboveZero: true }).find(item => item.mix === record.mix);
    if (!match) return fail('Conditions outside the recorded mix limits. No standard HOT.');
    if (match.low < low || match.high < high) {
      low = Math.min(low, match.low);
      high = Math.min(high, match.high);
      shortenedBy = { code, oatC: Math.round(oatC * 10) / 10, minOatC: Math.round(record.coldest * 10) / 10 };
    }
  }
  const next = shortenedBy ? { ...record, low, high, shortenedBy } : { ...record, low, high };
  const remaining = limit => Math.max(0, Math.floor(limit - elapsed));
  const label = (low === high ? remaining(high) : remaining(low) + '–' + remaining(high)) + ' min';
  if (elapsed >= high) return { record: next, elapsed, state: 'expired', label: 'Expired', reason: 'Upper HOT limit reached. Reassess the aircraft.' };
  if (elapsed >= low) return { record: next, elapsed, state: 'limit', label: 'Check', reason: 'Lower HOT limit reached. Check for contamination.' };
  if (low - elapsed <= 5) return { record: next, elapsed, state: 'near', label, reason: 'Approaching the lower HOT limit.' };
  return { record: next, elapsed, state: 'active', label, reason: 'Estimated time remaining' };
}
