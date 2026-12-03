// Regenerate MAP's offline tiles from Natural Earth 1:10m land and lakes (public domain).
// Source: https://github.com/nvkelso/natural-earth-vector/tree/v5.1.2/geojson
// Usage: node scripts/build-chart-basemap.mjs land.geojson lakes.geojson d3-array.js d3-geo.js
// Use the UMD builds of d3-array 3.2.4 and d3-geo 3.1.1. They are build inputs only.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';

const [landFile, lakesFile, arrayFile, geoFile] = process.argv.slice(2);
if (!landFile || !lakesFile || !arrayFile || !geoFile) {
  throw new Error('Expected land GeoJSON, lakes GeoJSON, d3-array.js and d3-geo.js');
}
const namespace = createContext({});
const [landJson, lakesJson, arrayCode, geoCode] = await Promise.all(
  [landFile, lakesFile, arrayFile, geoFile].map(file => readFile(file, 'utf8')));
runInContext(arrayCode, namespace);
runInContext(geoCode, namespace);
const { d3 } = namespace;

// D3 expects clockwise exterior rings for spherical polygons smaller than a hemisphere.
function polygons(json) {
  return JSON.parse(json).features.flatMap(({ geometry }) => {
    if (geometry?.type === 'MultiPolygon') return geometry.coordinates;
    return geometry?.type === 'Polygon' ? [geometry.coordinates] : [];
  }).map(coordinates => {
    const polygon = { type: 'Polygon', coordinates };
    if (d3.geoArea({ type: 'Polygon', coordinates: [coordinates[0]] }) > 2 * Math.PI) {
      polygon.coordinates = coordinates.map(ring => [...ring].reverse());
    }
    return polygon;
  });
}

const land = polygons(landJson), lakes = polygons(lakesJson);
if (!land.length || !lakes.length) throw new Error('Expected land and lake polygons');
const size = 256, count = 8, step = size / count;
const projection = d3.geoMercator().scale(size / (2 * Math.PI)).translate([size / 2, size / 2]).precision(.002);
const projected = d3.geoPath(projection).digits(4);
const out = new URL('../public/chart-basemap/ne-10m/', import.meta.url);
await mkdir(out, { recursive: true });
for (let row = 0; row < count; row++) {
  for (let col = 0; col < count; col++) {
    // A small overlap keeps adjacent fills from showing antialiased tile seams.
    const pad = .0015;
    projection.clipExtent([
      [col * step - pad, row * step - pad],
      [(col + 1) * step + pad, (row + 1) * step + pad],
    ]);
    const tile = {
      land: land.map(polygon => projected(polygon) || '').join(''),
      lakes: lakes.map(polygon => projected(polygon) || '').join(''),
    };
    await writeFile(new URL(`${col}-${row}.json`, out), JSON.stringify(tile) + '\n');
  }
}
