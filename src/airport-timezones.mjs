import { readFile } from 'node:fs/promises';

const { mapping } = JSON.parse(await readFile(new URL('./airport-timezones.json', import.meta.url), 'utf8'));

export function airportTimeZone(icao) {
  return typeof icao === 'string' ? mapping[icao.toUpperCase()] ?? null : null;
}
