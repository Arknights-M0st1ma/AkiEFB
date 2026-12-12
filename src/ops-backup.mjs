export const MAX_OPS_REPORTS = 10_000;
export const MAX_OPS_REPORT_BYTES = 1024 * 1024;
export const MAX_OPS_BACKUP_BYTES = 64 * 1024 * 1024;

// Only accept fields produced by OPS. In particular, never forward a whole
// SimBrief plan, credentials or arbitrary extra metadata from a local file.
function record(fields) {
  const checks = Object.entries(fields);
  return value => value != null && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).every(key => Object.hasOwn(fields, key))
    && checks.every(([key, valid]) => valid(value[key]));
}
const optional = valid => value => value == null || valid(value);
const list = (limit, valid) => values => {
  if (!Array.isArray(values) || values.length > limit) return false;
  for (const value of values) if (!valid(value)) return false;
  return true;
};
const range = (min, max) => value => Number.isFinite(value) && value >= min && value <= max;
const text = value => typeof value === 'string' && value.length <= 256 && !/[\u0000-\u001f]/u.test(value);
const airport = value => typeof value === 'string' && /^[A-Za-z0-9]{1,10}$/u.test(value);
const latitude = range(-90, 90), longitude = range(-180, 180);
const unix = range(0, 253402300799);
const measure = range(-1e8, 1e8);
const number = optional(measure);
const nonnegative = optional(range(0, 1e8));
const events = valid => record({ out: valid, off: valid, on: valid, in: valid });
const times = events(optional(unix));
const fuelRow = record({ actual: nonnegative, planned: nonnegative });
const airline = record({ icao: optional(text), callsign: optional(text) });
const flight = record({
  number: optional(text), airline: optional(value => text(value) || airline(value)),
  origin: airport, destination: airport, originName: optional(text), destinationName: optional(text),
  originLatitude: optional(latitude), originLongitude: optional(longitude),
  destinationLatitude: optional(latitude), destinationLongitude: optional(longitude),
  aircraft: optional(text), aircraftName: optional(text), registration: optional(text),
});

const contact = record({
  offsetSec: value => value === undefined || measure(value),
  rateFpm: number, peakG: number, surfaceFpm: number, sampleHz: nonnegative,
  method: optional(value => ['pre-contact-fit', 'last-airborne'].includes(value)),
  latitude: optional(latitude), longitude: optional(longitude), trackDeg: number,
  windFromDeg: number, windSpeedMps: number, pitchDeg: number, bankDeg: number, speedKt: number,
});
const landing = record({
  interrupted: optional(value => typeof value === 'boolean'),
  contacts: list(256, contact),
  series: optional(list(2048, record({ t: measure, input: number, pitch: number, agl: number, g: number, vvi: number }))),
  location: optional(record({
    icao: optional(airport), runway: optional(text), thresholdM: number, displacedM: number, offsetM: number,
    widthM: optional(range(0.01, 1e5)), lengthM: number, pastThresholdM: number, centerlineM: number,
    wind: optional(record({ headwindKt: number, crosswindKt: number })),
  })),
});
const points = list(6000, p => Array.isArray(p) && p.length === 2 && longitude(p[0]) && latitude(p[1]));
const segments = list(6000, points);
const track = record({
  segments: value => segments(value) && value.reduce((n, segment) => n + segment.length, 0) <= 6000,
  plannedRoute: optional(points),
});

const reportV1 = record({
  version: value => value === 1,
  id: value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/u.test(value),
  completedUnix: unix, flight, planned: times, actual: times,
  simulator: optional(value => ['xplane', 'msfs2024'].includes(value)),
  clockSource: optional(value => ['real', 'simulator'].includes(value)),
  // Older v1 reports predate OOOI edits and planned duration fields.
  actualSources: optional(events(optional(value => ['manual', 'auto'].includes(value)))),
  plannedDurations: optional(record({ airborneSec: nonnegative, blockSec: nonnegative })),
  fuel: optional(record({ taxiOut: fuelRow, airborne: fuelRow, taxiIn: fuelRow, block: fuelRow })),
  landing: optional(landing), track: optional(track),
  efficiency: optional(record({
    taxiMinutes: number, taxiExtraMinutes: number, asmaMinutes: number, asmaExtraMinutes: number,
    actualTripKg: number, plannedTripKg: number, fuelDeltaKg: number,
  })),
});

export function validateOpsReports(reports) {
  if (!Array.isArray(reports) || reports.length > MAX_OPS_REPORTS) throw new Error('Invalid OPS report list.');
  const ids = new Set();
  let bytes = 2;
  for (const [i, report] of reports.entries()) {
    if (!reportV1(report)) throw new Error(`Invalid OPS report at position ${i + 1}.`);
    // The Windows archive directory is case-insensitive.
    const key = report.id.toLowerCase();
    if (ids.has(key)) throw new Error('Duplicate OPS report ID.');
    ids.add(key);
    const size = Buffer.byteLength(JSON.stringify(report));
    bytes += size + (i ? 1 : 0);
    if (size > MAX_OPS_REPORT_BYTES || bytes > MAX_OPS_BACKUP_BYTES) throw new Error('OPS backup is too large.');
  }
  return reports;
}
