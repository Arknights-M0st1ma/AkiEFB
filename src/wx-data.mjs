import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { weatherFetch } from './weather-fetch.mjs';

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
