import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';

const HK_ATIS_URL = 'https://atis.cad.gov.hk/ATIS/ATISweb/atis.php';
const US_ATIS_URL = 'https://atis.info/api/';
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

function hongKongReports(html) {
  const reports = [];
  for (const [, body] of html.matchAll(/<div\b[^>]*class=["']data_name_(?:dep|arr)["'][^>]*>([\s\S]*?)<\/div>/giu)) {
    const text = body.replace(/<br\s*\/?>/giu, '\n').replace(/<[^>]*>/gu, '')
      .replaceAll('&nbsp;', ' ').replaceAll('&amp;', '&').trim();
    const header = text.match(/^VHHH\s+(DEP|ARR)\s+ATIS\s+([A-Z])\s+(\d{4})Z\b/u);
    if (header) reports.push({ kind: header[1], code: header[2], time: `${header[3]}Z`, text });
  }
  return reports;
}

function usReports(data, icao) {
  const kinds = { departure: 'DEP', arrival: 'ARR', combined: 'ATIS' };
  return (Array.isArray(data) ? data : []).filter(report => report?.airport === icao && report.datis?.trim?.())
    .map(report => ({ kind: kinds[report.type] ?? 'ATIS', code: report.code, time: /^\d{4}$/u.test(report.time) ? `${report.time}Z` : null, text: report.datis.trim() }));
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

export function createDepartureData({ fetcher = fetch, weatherFetcher = fetcher, weatherDirectory,
  hongKongAtis = process.env.AKIEFB_HK_ATIS === '1', usAtis = process.env.AKIEFB_US_ATIS === '1' } = {}) {
  async function read(url, format, timeoutMs = 6500, get = fetcher) {
    const response = await get(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`Departure data HTTP ${response.status}`);
    if (response.status === 204) return [];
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
    const hk = icao === 'VHHH';
    if (!hk && !/^(?:K[A-Z0-9]{3}|P[AGH][A-Z0-9]{2}|TJ[A-Z0-9]{2}|TIS[A-Z0-9])$/u.test(icao)) {
      return { reason: 'unsupported' };
    }
    if (!(hk ? hongKongAtis : usAtis)) {
      return { reason: 'disabled', setting: hk ? 'AKIEFB_HK_ATIS' : 'AKIEFB_US_ATIS' };
    }
    // Auto and Real-world share a provider request, never a VATSIM fallback.
    if (!realByAirport.has(icao)) {
      if (realByAirport.size >= 50) realByAirport.delete(realByAirport.keys().next().value);
      realByAirport.set(icao, cacheFor(45_000, async () => {
        const reports = hk ? hongKongReports(await read(HK_ATIS_URL, 'text'))
          : usReports(await read(US_ATIS_URL + icao, 'json'), icao);
        return reports.length ? { source: hk ? 'Hong Kong CAD' : 'ATIS.info · Real D-ATIS', reports } : { reason: 'empty' };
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
