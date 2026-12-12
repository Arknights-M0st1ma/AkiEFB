import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { weatherFetch } from './weather-fetch.mjs';

function parseFlFeet(value) {
  if (Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toUpperCase();
  if (!trimmed || trimmed === 'SFC' || trimmed === 'GND') return 0;
  const fl = trimmed.match(/^(?:FL)?(\d{2,3})$/u);
  if (fl) return Number(fl[1]) * 100;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

export function sigwxCategory(hazard) {
  const h = String(hazard ?? '').trim().toUpperCase();
  if (/^(TS|CONVECTIVE|EMBD|OBSC|FRQ|SQL)/u.test(h)) return 'convective';
  if (/^(TC|TROPICAL)/u.test(h)) return 'cyclone';
  if (/^(VA|VOLCANIC)/u.test(h)) return 'volcanic';
  if (/^(TURB|MTW|LLWS)/u.test(h)) return 'turbulence';
  if (/^(ICE|ICING|FZLVL|M_FZLVL)/u.test(h)) return 'icing';
  return 'ifr';
}

export function normalizeSigwxFeatures({ isigmet = [], airsigmet = [], gairmet = [] } = {}) {
  const out = [];
  const validGeometry = g => g && ['Polygon', 'MultiPolygon', 'LineString'].includes(g.type) && Array.isArray(g.coordinates);

  for (const feature of isigmet) {
    if (!validGeometry(feature?.geometry)) continue;
    const p = feature.properties ?? {};
    const hazard = String(p.hazard ?? '').trim().toUpperCase();
    if (!hazard) continue;
    const move = [p.dir, p.spd ? `${p.spd} kt` : ''].filter(Boolean).join(' ');
    out.push({
      id: `isig:${p.firId ?? p.icaoId ?? ''}:${p.seriesId ?? ''}:${p.validTimeFrom ?? ''}:${out.length}`,
      source: 'ISIGMET',
      category: sigwxCategory(hazard),
      hazard,
      qualifier: p.qualifier ? String(p.qualifier).trim() : '',
      fir: p.firName || p.firId || p.icaoId || '',
      series: p.seriesId ? String(p.seriesId) : '',
      baseFt: parseFlFeet(p.base),
      topFt: parseFlFeet(p.top),
      validFrom: p.validTimeFrom ?? null,
      validTo: p.validTimeTo ?? null,
      movement: move || null,
      rawText: p.rawSigmet ? String(p.rawSigmet).trim() : '',
      geometry: feature.geometry,
    });
  }

  for (const feature of airsigmet) {
    if (!validGeometry(feature?.geometry)) continue;
    const p = feature.properties ?? {};
    const hazard = String(p.hazard ?? '').trim().toUpperCase();
    if (!hazard) continue;
    const move = Number.isFinite(p.movementDir) && Number.isFinite(p.movementSpd)
      ? `${String(p.movementDir).padStart(3, '0')}° ${p.movementSpd} kt`
      : null;
    out.push({
      id: `asig:${p.icaoId ?? ''}:${p.seriesId ?? p.alphaChar ?? ''}:${p.validTimeFrom ?? ''}:${out.length}`,
      source: p.airSigmetType || 'SIGMET',
      category: sigwxCategory(hazard),
      hazard: hazard === 'CONVECTIVE' ? 'TS' : hazard,
      qualifier: hazard === 'CONVECTIVE' ? 'CONVECTIVE' : '',
      fir: p.icaoId || 'CONUS',
      series: p.seriesId ? String(p.seriesId) : '',
      baseFt: parseFlFeet(p.altitudeLow1 ?? p.altitudeLow2),
      topFt: parseFlFeet(p.altitudeHi1 ?? p.altitudeHi2),
      validFrom: p.validTimeFrom ?? null,
      validTo: p.validTimeTo ?? null,
      movement: move,
      rawText: p.rawAirSigmet ? String(p.rawAirSigmet).trim() : '',
      geometry: feature.geometry,
    });
  }

  // Keep only the nearest active forecast hour from G-AIRMET so stacked 0/3/6/9/12h polygons don't clutter the chart.
  const forecasts = gairmet
    .map(f => Number(f?.properties?.forecast))
    .filter(Number.isFinite);
  const nearestForecast = forecasts.length ? Math.min(...forecasts) : null;
  for (const feature of gairmet) {
    if (!validGeometry(feature?.geometry)) continue;
    const p = feature.properties ?? {};
    if (nearestForecast != null && Number.isFinite(Number(p.forecast)) && Number(p.forecast) !== nearestForecast) continue;
    const hazard = String(p.hazard ?? '').trim().toUpperCase();
    if (!hazard) continue;
    const levelFt = parseFlFeet(p.level);
    out.push({
      id: `gair:${p.product ?? ''}:${hazard}:${p.tag ?? ''}:${out.length}`,
      source: 'G-AIRMET',
      category: sigwxCategory(hazard),
      hazard,
      qualifier: p.due_to ? String(p.due_to).trim() : (p.product ? String(p.product) : ''),
      fir: 'CONUS',
      series: p.tag ? String(p.tag) : '',
      baseFt: levelFt ?? parseFlFeet(p.base),
      topFt: levelFt ?? parseFlFeet(p.top),
      validFrom: p.validTime ?? p.issueTime ?? null,
      validTo: null,
      movement: null,
      rawText: [p.product, hazard, p.due_to].filter(Boolean).join(' · '),
      geometry: feature.geometry,
    });
  }

  return out;
}

export function createWxData({ fetcher = weatherFetch, directory = fileURLToPath(new URL('../.local/wx/', import.meta.url)) } = {}) {
  const cache = new Map();
  async function cached(key, ttl, load) {
    const present = cache.get(key);
    if (present?.expires > Date.now()) return present.promise;
    const promise = (async () => {
      let previous = present?.value;
      if (!previous) {
        try { previous = JSON.parse(await readFile(join(directory, key + '.json'), 'utf8')); } catch { /* First request. */ }
      }
      try {
        const value = { ...await load(), fetchedAt: new Date().toISOString(), cached: false };
        if (cache.get(key)?.promise === promise) cache.get(key).value = value;
        try {
          await mkdir(directory, { recursive: true });
          const temp = join(directory, key + '.tmp');
          await writeFile(temp, JSON.stringify(value));
          await rename(temp, join(directory, key + '.json'));
        } catch { /* Memory cache remains usable if disk is unavailable. */ }
        return value;
      } catch (error) {
        if (previous) return { ...previous, cached: true };
        if (cache.get(key)?.promise === promise) cache.delete(key);
        throw error;
      }
    })();
    cache.set(key, { expires: Date.now() + ttl, promise, value: present?.value });
    if (cache.size > 20) cache.delete(cache.keys().next().value);
    return promise;
  }
  async function read(url) {
    const response = await fetcher(url, { signal: AbortSignal.timeout(14_000) });
    if (!response.ok) throw new Error('Weather provider HTTP ' + response.status);
    if (response.status === 204) return [];
    return response.json();
  }
  return {
    sigmets() {
      return cached('sigmets', 120_000, async () => {
        const data = await read('https://aviationweather.gov/api/data/isigmet?format=geojson');
        if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error('Invalid SIGMET response');
        return { features: data.features, source: 'NOAA AWC' };
      });
    },
    sigwx() {
      return cached('sigwx', 300_000, async () => {
        const readFeatures = async url => {
          const data = await read(url);
          if (Array.isArray(data)) return [];
          if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error('Invalid SIGWX response');
          return data.features;
        };
        const results = await Promise.allSettled([
          readFeatures('https://aviationweather.gov/api/data/isigmet?format=geojson'),
          readFeatures('https://aviationweather.gov/api/data/airsigmet?format=geojson'),
          readFeatures('https://aviationweather.gov/api/data/gairmet?format=geojson'),
        ]);
        if (results.every(r => r.status === 'rejected')) {
          throw results[0].reason ?? new Error('SIGWX provider unavailable');
        }
        const features = normalizeSigwxFeatures({
          isigmet: results[0].status === 'fulfilled' ? results[0].value : [],
          airsigmet: results[1].status === 'fulfilled' ? results[1].value : [],
          gairmet: results[2].status === 'fulfilled' ? results[2].value : [],
        });
        return { features, source: 'NOAA AWC SIGWX' };
      });
    },
    grid({ south, north, west, east }) {
      const key = 'grid-' + [south, north, west, east].map(n => n.toFixed(1)).join('_');
      return cached(key, 10 * 60_000, async () => {
        const coordinates = [];
        for (let row = 0; row < 5; row++) {
          for (let col = 0; col < 7; col++) {
            coordinates.push({ latitude: south + (north - south) * row / 4, longitude: west + (east - west) * col / 6 });
          }
        }
        const params = new URLSearchParams({
          latitude: coordinates.map(p => p.latitude.toFixed(3)).join(','),
          longitude: coordinates.map(p => ((p.longitude + 540) % 360 - 180).toFixed(3)).join(','),
          hourly: 'cloud_cover,precipitation,wind_speed_10m,wind_direction_10m',
          forecast_hours: '36', past_hours: '1', wind_speed_unit: 'kn', timeformat: 'unixtime',
          models: 'gfs_seamless',
        });
        const data = await read('https://api.open-meteo.com/v1/forecast?' + params);
        if (!Array.isArray(data) || data.length !== coordinates.length || data.some(p => !Array.isArray(p.hourly?.time))) {
          throw new Error('Invalid weather grid');
        }
        return {
          bounds: { south, north, west, east }, rows: 5, cols: 7, source: 'Open-Meteo · GFS',
          times: data[0].hourly.time,
          points: data.map((p, index) => ({
            ...coordinates[index],
            cloud: p.hourly.cloud_cover, rain: p.hourly.precipitation,
            speed: p.hourly.wind_speed_10m, direction: p.hourly.wind_direction_10m,
          })),
        };
      });
    },
  };
}
