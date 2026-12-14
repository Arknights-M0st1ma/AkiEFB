// Simulation only. FAA HOT Guidelines, winter 2026–27, Table 57 (p. 74).
// https://www.faa.gov/other_visit/aviation_industry/airline_operators/airline_safety/deicing/FAA-2026-27_Holdover_Tables.pdf#page=74
// Upper limits for heavy, moderate and light snow. The table pairs 1 SM
// with 1600 m. Use its own equivalences to preserve exact bin boundaries.
function snowfall(visibilityM, oatC, daylight) {
  const cold = oatC <= -1;
  const [heavy, moderate, light] = daylight
    ? (cold ? [600, 1400, 2600] : [1000, 1400, 3000])
    : (cold ? [1000, 2600, 4400] : [1400, 2600, 5200]);
  if (visibilityM <= heavy) return 'snowHeavy';
  if (visibilityM <= moderate) return 'snowModerate';
  return visibilityM <= light ? 'snowLight' : 'snowVeryLight';
}

// Require a fresh manual observation on material changes, not every metre of visibility.
export function weatherSignature(automatic, sample, daylight) {
  const vis = sample?.visibilityM;
  const category = !Number.isFinite(vis) ? null : typeof daylight === 'boolean'
    ? snowfall(vis, sample.oatC, daylight) : vis <= 1600;
  return JSON.stringify([automatic.raw, automatic.code, automatic.reason, sample?.precipState,
    sample?.inCloud, daylight, category]);
}

function milesToTableMetres(value) {
  const parts = String(value).match(/^([MP])?(?:(\d+) )?(\d+(?:\.\d+)?)(?:\/(\d+))?$/u);
  if (!parts) return null;
  const [, bound, whole, number, denominator] = parts;
  const miles = Number(whole ?? 0) + Number(number) / Number(denominator ?? 1);
  if (!Number.isFinite(miles) || (bound === 'M' && miles > 3 / 8) || (bound === 'P' && miles < 3.25)) return null;
  return miles * 1600;
}

function prevailingVisibility(body, remarks, data) {
  // Prefer surface visibility when both surface and tower values are given.
  // Match whole groups so RVR (R09/0450), sector minima and QNH never qualify.
  const surface = remarks?.match(/\bSFC VIS ((?:\d+ )?[MP]?\d+(?:\/\d+)?)(?:SM)?(?: |$)/u);
  if (surface) return milesToTableMetres(surface[1]);
  if (remarks?.includes('SFC VIS ')) return null;
  if (/\bCAVOK\b/u.test(body)) return 10000;
  const metres = body.match(/(?:^| )(\d{4})(?:NDV)?(?: |$)/u);
  if (metres) return metres[1] === '9999' ? 10000 : Number(metres[1]);
  const miles = body.match(/(?:^| )((?:\d+ )?[MP]?\d+(?:\/\d+)?)SM(?: |$)/u);
  if (miles) return milesToTableMetres(miles[1]);
  return milesToTableMetres(data?.visib);
}

function observationTime(data, issued, group, now) {
  if (!group) return null;
  const [day, hour, minute] = group.match(/\d{2}/gu).map(Number);
  if (day < 1 || hour > 23 || minute > 59) return null;
  // AWC's reportTime may be rounded. Anchor the raw DDHHMMZ to the closest
  // month of the timestamp, including UTC month changes around midnight.
  const stamp = Number.isFinite(data?.obsTime) ? data.obsTime * 1000 : Date.parse(issued ?? data?.reportTime ?? '');
  const reference = Number.isFinite(stamp) ? stamp : now;
  const date = new Date(reference);
  for (const delta of [0, -1, 1]) {
    const candidate = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + delta, day, hour, minute);
    const tolerance = Number.isFinite(data?.obsTime) ? 60000 : 86400000;
    if (new Date(candidate).getUTCDate() === day && Math.abs(reference - candidate) < tolerance) return candidate;
  }
  return null;
}

const manualCodes = new Set([
  'none', 'frost', 'fog', 'snowVeryLight', 'snowLight', 'snowModerate', 'snowHeavy',
  'fzraLight', 'fzdz', 'unsupported',
]);
const weatherGroup = /^[+-]?(?:VC)?(?:MI|PR|BC|DR|BL|SH|TS|FZ)?(?:DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS){1,3}$|^(?:VC)?(?:TS|SH)$/u;

/** Assess only the departure observation. Never infer wing condition from pavement or visibility. */
export function assessWeather({ sample, metar, station, nowMs = Date.now(), daylight, override, source, preflight = false } = {}) {
  const data = metar?.data;
  const raw = String(metar?.text ?? data?.rawOb ?? '').trim().toUpperCase().replace(/\s+/gu, ' ').replace(/=$/u, '');
  const [main, remarks] = raw.split(' RMK ');
  const body = main.split(/ (?:NOSIG|TEMPO|BECMG|PROB\d{2}|FM\d{4,6})\b/u, 1)[0];
  const header = body.match(/^(?:(?:METAR|SPECI) )?(?:COR )?([A-Z0-9]{4}) (\d{6})Z\b/u);
  const observedAt = observationTime(data, metar?.issued, header?.[2], nowMs);
  const current = body.slice(header?.[0].length ?? 0);
  const visibilityM = prevailingVisibility(current, remarks, data);
  const phenomena = current.split(' ').filter(token => weatherGroup.test(token));
  const reported = phenomena.join(' ');
  const tempToken = body.match(/ (M?\d\d)\//u)?.[1];
  const reportedC = Number.isFinite(data?.temp) ? data.temp : Number(tempToken?.replace('M', '-'));
  const metarTempC = Number.isFinite(reportedC) ? reportedC : null;
  const manual = manualCodes.has(override);
  const result = (code, reason) => ({
    code, reason, observedAt, raw, visibilityM, reported, manual, metarTempC,
    needsReview: ['unknown', 'unsupported', 'snowHeavy'].includes(code),
  });
  const review = reason => result('unknown', reason);
  if (manual) return result(override, preflight ? 'Manual preflight preview weather.' : 'Manually confirmed simulator weather.');
  if (!header || !station || header[1] !== station || (data?.icaoId && data.icaoId !== station))
    return review('Confirm weather at the departure airport.');
  // App freshness limits allow a typical hourly report and a small clock offset.
  if (metar?.cached || !Number.isFinite(nowMs) || !Number.isFinite(observedAt)
      || nowMs - observedAt > 75 * 60000 || observedAt - nowMs > 5 * 60000)
    return review('Departure METAR unavailable or out of date.');
  if (/(?:^| )(?:NIL|CNL|\/{2,})(?: |$)/u.test(body) || visibilityM == null || (reported && body.includes(' CAVOK')))
    return review('Incomplete METAR. Check prevailing visibility.');

  const oatC = preflight ? metarTempC : sample?.oatC;
  if (!Number.isFinite(oatC)) return review(preflight ? 'Departure METAR temperature unavailable.' : 'Check simulator OAT.');
  if (!preflight && metarTempC != null && Math.abs(metarTempC - oatC) > 2)
    return review('Simulator and METAR temperatures differ.');

  // GS can mean snow pellets or small hail, and a sub-zero BR can conceal
  // freezing mist. Mixed precipitation needs separate columns or allowance times.
  // FAA General Information Document 2026–27, pp. 15, 21.
  const groups = phenomena.filter(item => !/^(?:BR|HZ|FU|FG|DRSN|BLSN)$/u.test(item));
  const snow = groups.length === 1 && /^[+-]?(?:SH)?(?:SN|SG)$/u.test(groups[0]);
  const freezingRain = groups.length === 1 && groups[0] === '-FZRA';
  const drizzle = groups.length === 1 && /^[+-]?FZDZ$/u.test(groups[0]);
  const fog = groups.length === 1 && groups[0] === 'FZFG';
  if (groups.length && !(snow || freezingRain || drizzle || fog))
    return result('unsupported', 'Mixed or unsupported weather. Check actual conditions.');
  if (phenomena.includes('FG') || (phenomena.includes('BR') && oatC <= 0))
    return review('Check for freezing fog or mist at the aircraft.');
  if (!snow && /(?:BL|DR)SN/u.test(reported)) return review('Confirm whether snow is falling.');
  if ((fog || freezingRain || drizzle) && oatC > 0) return review('Check the reported freezing conditions.');

  // X-Plane classifies rain vs snow from temperature alone. Only its
  // precipitation presence can be compared with the station observation.
  const mask = sample?.precipState;
  if (Number.isFinite(mask)) {
    const precip = mask & 12;
    if (Boolean(precip) !== (snow || freezingRain || drizzle)
        || (source !== 'xplane' && precip && precip !== (snow ? 8 : 4)))
      return review('Simulator precipitation differs from the METAR.');
  }
  const simVis = sample?.visibilityM;
  const hasSimVis = Number.isFinite(simVis) && simVis >= 0;
  if (snow) {
    if (typeof daylight !== 'boolean') return review('Confirm day or night for snow intensity.');
    const code = snowfall(visibilityM, oatC, daylight);
    if (code === 'snowHeavy') return result(code, 'Heavy snow has no standard holdover time.');
    if (groups[0].startsWith('+') || (hasSimVis && snowfall(simVis, oatC, daylight) !== code))
      return review('Check snowfall intensity against prevailing visibility.');
    if (phenomena.some(item => ['HZ', 'FU', 'BR', 'BLSN', 'DRSN'].includes(item)))
      return result(code, 'Other obscuration may increase the visibility-based snow estimate.');
    return result(code, 'Snow intensity from prevailing visibility, OAT and ' + (daylight ? 'daylight.' : 'night.'));
  }
  if (fog && hasSimVis && simVis > 1600) return review('Confirm freezing fog at the aircraft.');
  if (fog) return result('fog', 'Freezing fog reported.');
  if (freezingRain) return result('fzraLight', 'Light freezing rain reported.');
  if (drizzle) return result('fzdz', 'Freezing drizzle reported.');
  if (visibilityM <= 1600 || (hasSimVis && simVis <= 1600) || sample?.inCloud)
    return review('Check for mist or cloud at the aircraft.');
  return result('none', 'No precipitation reported. Check for surface frost.');
}
