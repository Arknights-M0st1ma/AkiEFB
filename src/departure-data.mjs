import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { htmlToText } from '../public/html-text.js';

const GURU_ATIS_URL = 'https://atis.guru/atis/';
const VATSIM_URL = 'https://data.vatsim.net/v3/vatsim-data.json';
const WEATHER_URL = 'https://aviationweather.gov/api/data/';
function cacheFor(ttl, load) {
  let entry;
  return () => {
    if (entry?.expires > Date.now()) return entry.promise;
    const promise = load().catch(error => { entry = null; throw error; });
    entry = { expires: Date.now() + ttl, promise };
    return promise;
  };
}

function guruReports(html, icao) {
  // Blazor streams the actual cards after the initial "No ATIS" placeholder.
  // METAR and TAF use the same .atis class, so check both headings.
  const reports = new Map();
  for (const card of html.split(/<h5\b[^>]*>/iu).slice(1)) {
    const title = card.match(/^\s*(?:(Arrival|Departure|Combined)\s+)?(?:D-)?ATIS\s*<\/h5>/iu);
    if (!title) continue;
    const body = card.match(/<div\b[^>]*\bclass=["']atis["'][^>]*>([\s\S]*?)<\/div>/iu);
    if (!body) continue;
    const text = htmlToText(body[1]).replace(/^[ \t]+|[ \t]+$/gmu, '').trim();
    const header = text.match(/^([A-Z0-9]{4})\s+(?:(ARR|DEP|COM)\s+)?(?:D-)?ATIS\b(?:\s+(?:INFO\s+)?([A-Z])\b)?/iu);
    if (!header || header[1].toUpperCase() !== icao || text === header[0]) continue;
    const heading = title[1]?.slice(0, 3).toUpperCase();
    const prefix = header[2]?.toUpperCase();
    if (heading && prefix && heading !== prefix) continue;
    const direction = heading ?? prefix;
    const kind = direction === 'DEP' || direction === 'ARR' ? direction : 'ATIS';
    const time = text.match(/\b(?:[01]\d|2[0-3])[0-5]\dZ\b/iu)?.[0].toUpperCase();
    const requestedAt = card.match(/<h6\b[^>]*>\s*(\d{4}-\d\d-\d\d \d\d:\d\d UTC)\s*<\/h6>/iu)?.[1];
    reports.set(kind, { kind, code: header[3]?.toUpperCase(), time, requestedAt, text });
  }
  return [...reports.values()];
}

function vatsimReports(data) {
  const index = new Map();
  const updated = Date.parse(data?.general?.update_timestamp);
  if (!Number.isFinite(updated) || Date.now() - updated > 180_000) return index;
  for (const report of data.atis ?? []) {
    const match = report.callsign?.match(/^([A-Z0-9]{4})(?:_(D|A))?_ATIS$/u);
    const text = Array.isArray(report.text_atis) ? report.text_atis.filter(line => typeof line === 'string').join('\n').trim() : '';
    if (!match || !text) continue;
    const [, icao, suffix] = match;
    const reports = index.get(icao) ?? [];
    reports.push({ kind: suffix === 'D' ? 'DEP' : suffix === 'A' ? 'ARR' : 'ATIS', code: report.atis_code, text });
    index.set(icao, reports);
  }
  return index;
}

export function createDepartureData({ fetcher = fetch, weatherFetcher = fetcher, weatherDirectory } = {}) {
  async function read(url, format, timeoutMs = 6500, get = fetcher) {
    const response = await get(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`Departure data HTTP ${response.status}`);
    if (response.status === 204) return format === 'text' ? '' : [];
    return response[format]();
  }

  const vatsimIndex = cacheFor(30_000, async () => vatsimReports(await read(VATSIM_URL, 'json')));
  const realByAirport = new Map();
  const weatherByAirport = new Map();
  async function loadWeather(icao) {
    async function report(kind, field, timeField) {
      const rows = await read(`${WEATHER_URL}${kind}?ids=${icao}&format=json`, 'json', 6500, weatherFetcher);
      const latest = rows.filter(row => row.icaoId === icao && row[field])
        .sort((a, b) => Date.parse(b[timeField]) - Date.parse(a[timeField]))[0];
      return latest ? { text: latest[field], issued: latest[timeField], data: latest } : null;
    }
    const [metar, taf] = await Promise.allSettled([
      report('metar', 'rawOb', 'reportTime'), report('taf', 'rawTAF', 'issueTime'),
    ]);
    const result = { metar: metar.value ?? null, taf: taf.value ?? null };
    if (!weatherDirectory) return result;
    const file = new URL('airport-' + icao + '.json', weatherDirectory);
    let previous = {};
    try { previous = JSON.parse(await readFile(file, 'utf8')); } catch { /* First report. */ }
    const saved = { ...previous };
    for (const kind of ['metar', 'taf']) {
      if (result[kind]) saved[kind] = result[kind];
      else if (previous[kind]) result[kind] = { ...previous[kind], cached: true };
    }
    if (metar.value || taf.value) {
      try {
        await mkdir(weatherDirectory, { recursive: true });
        const temp = new URL(file.href + '.tmp');
        await writeFile(temp, JSON.stringify(saved));
        await rename(temp, file);
      } catch { /* Return fresh data even when disk is unavailable. */ }
    }
    return result;
  }
  async function realAtis(icao) {
    if (!/^[A-Z0-9]{4}$/u.test(icao)) return { reason: 'unsupported' };
    // Auto and Real-world share a provider request, never a VATSIM fallback.
    if (!realByAirport.has(icao)) {
      if (realByAirport.size >= 50) realByAirport.delete(realByAirport.keys().next().value);
      realByAirport.set(icao, cacheFor(45_000, async () => {
        const reports = guruReports(await read(GURU_ATIS_URL + icao, 'text'), icao);
        return reports.length ? { source: 'ATIS.guru', reports } : { reason: 'empty' };
      }));
    }
    try {
      return await realByAirport.get(icao)();
    } catch { return { reason: 'offline' }; }
  }

  async function atis(icao, source = 'auto') {
    let result = source === 'vatsim' ? {} : await realAtis(icao);
    if (source !== 'real' && !result.reports?.length) {
      const index = await vatsimIndex().catch(() => null);
      const reports = index?.get(icao);
      result = reports?.length ? { source: 'VATSIM', reports } : { reason: index ? 'empty' : 'offline' };
    }
    const order = { DEP: 0, ATIS: 1, ARR: 2 };
    return { source: null, ...result, checkedAt: new Date().toISOString(),
      reports: [...(result.reports ?? [])].sort((a, b) => order[a.kind] - order[b.kind]) };
  }

  return {
    weather(icao) {
      if (!weatherByAirport.has(icao)) {
        if (weatherByAirport.size >= 50) weatherByAirport.delete(weatherByAirport.keys().next().value);
        weatherByAirport.set(icao, cacheFor(60_000, () => loadWeather(icao)));
      }
      return weatherByAirport.get(icao)();
    },
    atis,
  };
}
