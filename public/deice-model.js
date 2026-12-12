import { distanceNm, navlogKey } from './navlog-model.js';
import { FLUIDS, SEASON, fluidOptions, mixInRange, seasonCurrent } from './deice-fluids.js';

const finite = Number.isFinite;
const supported = ['frost', 'fog', 'snowVeryLight', 'snowLight', 'snowModerate', 'fzraLight', 'fzdz'];
const contaminated = ['snow', 'ice', 'frost'];
const hasProduct = id => FLUIDS.some(fluid => fluid.id === id);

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
  if (!match || !fresh || !sample) return { error: 'Waiting for live departure telemetry.' };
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
export function startUnix(hhmm, clock) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm) || !finite(clock)) return null;
  const [h, m] = hhmm.split(':').map(Number);
  let start = Math.floor(clock / 86400) * 86400 + h * 3600 + m * 60;
  if (start > clock) start -= 86400;
  return clock - start < 12 * 3600 ? start : null;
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
  const hold = (reason, invalid = false) => ({
    record: invalid && !record.invalid ? { ...record, invalid: reason } : record,
    state: 'review', label: 'Review', reason,
  });
  if (record.invalid) return hold(record.invalid);
  if (ground.error) return hold(ground.error);
  const { clock, source, sample } = ground;
  if (source !== record.source || clock < record.checked) return hold('Flight clock changed. Check the treatment record.', true);
  if (ground.simulator !== record.simulator || (ground.warning && ground.warning !== record.warning))
    return hold('Flight telemetry changed. Check the treatment record.', true);
  if (!seasonCurrent(nowMs)) return hold('HOT data needs review.', true);
  record = { ...record, coldest: Math.min(record.coldest, sample.oatC), checked: clock };
  if (!mixInRange(record.product, record.mix, sample.oatC))
    return hold('Temperature outside the recorded mix limits. No standard HOT.', true);
  const elapsed = (clock - record.start) / 60;
  // A missing weather report cannot postpone an already reached upper limit.
  if (weather.code === 'unknown' && elapsed < record.high) return hold('Confirm current weather at the aircraft.');
  const code = weather.code === 'none' && record.code === 'frost' ? 'frost' : weather.code;
  const oatC = code === 'frost' ? record.coldest : sample.oatC;
  let low = record.low, high = record.high;
  if (code !== 'none' && elapsed < high) {
    const match = fluidOptions({ product: record.product, code,
      oatC, coldSoaked: false, nowMs }).find(item => item.mix === record.mix);
    if (!match) return hold('Conditions outside the recorded mix limits. No standard HOT.', true);
    low = Math.min(low, match.low);
    high = Math.min(high, match.high);
  }
  const next = { ...record, low, high };
  const remaining = limit => Math.max(0, Math.floor(limit - elapsed));
  const label = (low === high ? remaining(high) : remaining(low) + '–' + remaining(high)) + ' min';
  if (elapsed >= high) return { record: next, elapsed, state: 'expired', label: 'Expired', reason: 'Upper HOT limit reached. Reassess the aircraft.' };
  if (elapsed >= low) return { record: next, elapsed, state: 'limit', label: 'Check', reason: 'Lower HOT limit reached. Check for contamination.' };
  if (low - elapsed <= 5) return { record: next, elapsed, state: 'near', label, reason: 'Approaching the lower HOT limit.' };
  return { record: next, elapsed, state: 'active', label, reason: 'Estimated time remaining' };
}
