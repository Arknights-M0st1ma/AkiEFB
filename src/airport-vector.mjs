// OpenMapTiles aeroway, water and building layers only. Never replace the
// runway thresholds, markings or stand positions supplied by the local AIRAC.
import { setImmediate as nextTurn } from 'node:timers/promises';
import { project, TILE, unproject, wrapNear } from '../public/map-projection.js';
import { metersPerPixel } from '../public/ground-model.js';

const decoder = new TextDecoder();
const text = bytes => bytes instanceof Uint8Array && bytes.length <= 96 ? decoder.decode(bytes).trim() : '';
function check(ok) { if (!ok) throw new RangeError('Invalid airport vector tile'); }

// Protobuf wire types used by MVT. Unknown fields (including uint64 feature
// IDs) are skipped. Lengths and packed geometry values are always uint32.
class Reader {
  constructor(bytes) {
    check(bytes instanceof Uint8Array);
    this.bytes = bytes;
    this.pos = 0;
  }
  get more() { return this.pos < this.bytes.length; }
  uint(wide = false) {
    let n = 0;
    for (let i = 0, m = 1; i < (wide ? 10 : 5); i++, m *= 128) {
      const b = this.bytes[this.pos++];
      check(b !== undefined);
      n += (b & 127) * m;
      if (b < 128) {
        if (wide && n > 0xffffffff) return null;
        check(n <= 0xffffffff);
        return n;
      }
    }
    check(false);
  }
  delta() { const v = this.uint(); return (v >>> 1) ^ -(v & 1); }
  *fields() {
    let count = 0;
    while (this.more) {
      const tag = this.uint(), field = tag >>> 3, wire = tag & 7;
      check(field && ++count <= 65536);
      if (wire === 0) yield [field, this.uint(true)];
      else if (wire === 2) {
        const length = this.uint(), start = this.pos;
        check(length <= this.bytes.length - start);
        this.pos += length;
        yield [field, this.bytes.subarray(start, this.pos)];
      } else {
        check(wire === 1 || wire === 5);
        this.pos += wire === 1 ? 8 : 4;
        check(this.pos <= this.bytes.length);
      }
    }
  }
}

function layerOf(bytes) {
  let name, extent = 4096;
  const features = [], keys = [], values = [];
  for (const [field, value] of new Reader(bytes).fields()) {
    if (field === 1) {
      name = text(value);
      if (!['aeroway', 'building', 'water'].includes(name)) return null;
    } else if (field === 2) features.push(value);
    else if (field === 3) keys.push(text(value));
    else if (field === 4) {
      let label = '';
      for (const [key, v] of new Reader(value).fields()) if (key === 1) label = text(v);
      values.push(label);
    } else if (field === 5) extent = value;
  }
  check(Number.isInteger(extent) && extent > 0 && extent <= 65536);
  return name && { name, extent, features, keys, values };
}

function featureOf(bytes, layer) {
  let type, geometry, kind = layer.name, ref;
  for (const [field, value] of new Reader(bytes).fields()) {
    if (field === 3) type = value;
    else if (field === 4) geometry = value;
    else if (field === 2 && layer.name === 'aeroway') {
      const tags = new Reader(value);
      while (tags.more) {
        const key = layer.keys[tags.uint()], label = layer.values[tags.uint()];
        if (key === 'class') kind = label;
        if (key === 'ref') ref = label;
      }
    }
  }
  if (type === 2 && kind === 'taxiway') return { kind, ref, geometry };
  if (type === 3 && ['apron', 'building', 'water'].includes(kind)) return { kind, ref, geometry };
  return null;
}

// Each part starts with MoveTo, followed by LineTo and, for rings, ClosePath.
// The delta cursor does not reset between parts of a feature.
function* parts({ geometry, kind }, extent, budget) {
  const r = new Reader(geometry), ring = kind !== 'taxiway';
  let x = 0, y = 0;
  while (r.more) {
    check(r.uint() === 9);
    x += r.delta(); y += r.delta();
    const command = r.uint(), count = command >>> 3;
    budget.points -= count + 1;
    check((command & 7) === 2 && count >= (ring ? 2 : 1) && count <= 65535 && budget.points >= 0);
    const path = [];
    let left = x, right = x, top = y, bottom = y;
    for (let i = 0; i <= count; i++) {
      if (i) { x += r.delta(); y += r.delta(); }
      check(x >= -extent && x <= extent * 2 && y >= -extent && y <= extent * 2);
      path.push([x, y]);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
    if (ring) check(r.uint() === 15);
    yield { path, left, right, top, bottom };
  }
}

// Clip to the tile core so adjacent tiles don't double-draw buffered edges.
// Also clip the outer tiles to the airport neighbourhood. An open taxiway can
// leave and re-enter the box; its pieces must not be joined across the gap.
function clip(paths, ring, axis, edge, direction) {
  const result = [];
  for (const path of paths) {
    let a = ring ? path.at(-1) : path[0], line = [];
    for (const b of path) {
      const inside = (b[axis] - edge) * direction >= 0;
      if (inside !== ((a[axis] - edge) * direction >= 0)) {
        const t = (edge - a[axis]) / (b[axis] - a[axis]);
        line.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        if (!ring && !inside) { result.push(line); line = []; }
      }
      if (inside) line.push(b);
      a = b;
    }
    if (line.length >= (ring ? 3 : 2)) result.push(line);
  }
  return result;
}

function signedArea(points) {
  let twice = 0, a = points.at(-1);
  for (const b of points) { twice += a[0] * b[1] - a[1] * b[0]; a = b; }
  return twice / 2;
}

function addLayer(layer, tile, origin, out, budget) {
  const { z, x, y } = tile, { extent } = layer;
  const scale = TILE / extent, meters = scale * metersPerPixel(origin.lat, z);
  const center = project(origin.lat, origin.lon, z);
  const world = 2 ** z;
  const cx = (center.x / TILE - x) * extent, cy = (center.y / TILE - y) * extent;
  const ox = cx - Math.round(cx / (world * extent)) * world * extent;
  const radius = origin.radiusM / meters;
  const west = Math.max(0, ox - radius), east = Math.min(extent, ox + radius);
  const north = Math.max(0, cy - radius), south = Math.min(extent, cy + radius);
  if (west >= east || north >= south) return;
  function geo([u, v]) {
    const point = unproject(x * TILE + u * scale, y * TILE + v * scale, z);
    return [Math.round(wrapNear(point.lon, origin.lon) * 1e7) / 1e7, Math.round(point.lat * 1e7) / 1e7];
  }
  for (const bytes of layer.features) {
    const feature = featureOf(bytes, layer);
    if (!feature) continue;
    const { kind, ref } = feature;
    let polygon;
    for (const { path, left, right, top, bottom } of parts(feature, extent, budget)) {
      const ring = kind !== 'taxiway', outer = ring && signedArea(path) > 0;
      if (outer) polygon = null;
      if (right < west || left >= east || bottom < north || top >= south) continue;
      const dx = Math.max(0, left - ox, ox - right), dy = Math.max(0, top - cy, cy - bottom);
      if (dx * dx + dy * dy > radius * radius) continue;
      let pieces = [path];
      if (left < west) pieces = clip(pieces, ring, 0, west, 1);
      if (right > east) pieces = clip(pieces, ring, 0, east, -1);
      if (top < north) pieces = clip(pieces, ring, 1, north, 1);
      if (bottom > south) pieces = clip(pieces, ring, 1, south, -1);
      for (const line of pieces) {
        if (kind === 'taxiway' || kind === 'apron') {
          budget.airportPoints -= line.length;
          check(--budget.airportParts >= 0 && budget.airportPoints >= 0);
        }
        if (ring) {
          if (outer) {
            const area = signedArea(line) * meters ** 2;
            if (area < (kind === 'apron' ? 1 : 300)) continue;
            polygon = [];
            out[kind].push({ polygon, area, ref, geo });
          }
          if (polygon) {
            polygon.push(line);
          }
        } else {
          if (!line.some(([u, v]) => u !== line[0][0] || v !== line[0][1])) continue;
          if (!out.taxiway.has(ref)) out.taxiway.set(ref, []);
          out.taxiway.get(ref).push(line.map(geo));
        }
      }
    }
  }
}

function projectPolygon({ polygon, geo }) {
  return polygon.map(line => {
    const points = line.map(geo);
    points.push(points[0]);
    return points;
  });
}

/** Decode already-decompressed MVTs. A broken or irrelevant response must
 * leave the local runway map available, never cache a city as an airport. */
export async function airportLayoutFromTiles(tiles, origin, signal) {
  if (!Array.isArray(tiles) || !tiles.length || tiles.length > 30 ||
      ![origin?.lat, origin?.lon, origin?.radiusM].every(Number.isFinite) ||
      Math.abs(origin.lat) > 85.0511 || Math.abs(origin.lon) > 180 || origin.radiusM <= 0 || origin.radiusM > 10000) return null;
  const out = { taxiway: new Map(), apron: [], building: [], water: [] };
  const budget = { points: 400000, airportPoints: 64000, airportParts: 6000 };
  const seen = new Set();
  let size = 0;
  try {
    for (const tile of tiles) {
      const { z, x, y, bytes } = tile;
      check([x, y, z].every(Number.isInteger) && z >= 0 && z <= 22 && z === tiles[0].z
        && x >= 0 && y >= 0 && x < 2 ** z && y < 2 ** z);
      size += bytes.length;
      check(size <= 16 * 1024 * 1024);
      const key = x + '/' + y;
      if (seen.has(key)) continue;
      // Let telemetry and other HTTP requests run between dense city tiles.
      if (seen.size) await nextTurn();
      if (signal?.aborted) return null;
      seen.add(key);
      for (const [field, value] of new Reader(bytes).fields()) {
        if (field !== 3) continue;
        const layer = layerOf(value);
        if (layer) addLayer(layer, tile, origin, out, budget);
      }
    }
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) return null;
    throw error;
  }
  if (!out.taxiway.size && !out.apron.length) return null;
  const layout = {};
  if (out.taxiway.size) layout.taxiwayguidanceline = Array.from(out.taxiway, ([ref, coordinates]) => ({
    g: { type: 'MultiLineString', coordinates }, ...(ref && { p: { idlin: ref } }),
  }));
  if (out.apron.length) layout.apronelement = out.apron.map(item => ({
    g: { type: 'Polygon', coordinates: projectPolygon(item) }, ...(item.ref && { p: { idapron: item.ref } }),
  }));
  for (const [layer, shapes] of [['water', out.water], ['verticalpolygonalstructure', out.building]]) {
    // Background detail should not dominate the size of the airport response.
    const coordinates = [];
    let remaining = 12000;
    for (const shape of shapes.sort((a, b) => b.area - a.area)) {
      const cost = shape.polygon.reduce((n, ring) => n + ring.length + 1, 0);
      if (cost > remaining) continue;
      remaining -= cost;
      coordinates.push(projectPolygon(shape));
      if (coordinates.length >= 200) break;
    }
    if (coordinates.length) layout[layer] = [{ g: { type: 'MultiPolygon', coordinates } }];
  }
  return layout;
}
