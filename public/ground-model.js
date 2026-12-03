// Pure helpers for airport map projection, runways, stands and labels.
import { TILE, project, unproject } from './map-projection.js';

/** Geometry is stored in Web Mercator pixels at this zoom, relative to the airport, so Path2D keeps full precision. */
export const REF_ZOOM = 20;
const EARTH_RADIUS = 6378137;

export function metersPerPixel(lat, zoom) {
  return 2 * Math.PI * EARTH_RADIUS * Math.cos(lat * Math.PI / 180) / (TILE * 2 ** zoom);
}

export function createFrame(lat, lon) {
  const origin = project(lat, lon, REF_ZOOM);
  return {
    lat, lon,
    toLocal(pointLat, pointLon) {
      const p = project(pointLat, pointLon, REF_ZOOM);
      return [p.x - origin.x, p.y - origin.y];
    },
    toGeo(x, y) { return unproject(origin.x + x, origin.y + y, REF_ZOOM); },
    unitsPerMeter: 1 / metersPerPixel(lat, REF_ZOOM),
  };
}

/** Runway rectangle from its two ends and width, in local units. */
export function runwayOutline(frame, runway) {
  const [a, b] = runway.ends.map(end => frame.toLocal(end.lat, end.lon));
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!length) return null;
  const half = (runway.widthM || 45) / 2 * frame.unitsPerMeter;
  const nx = -(b[1] - a[1]) / length * half, ny = (b[0] - a[0]) / length * half;
  return {
    corners: [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]],
    ends: [a, b],
    // Screen bearing of the runway axis from the first end, clockwise from north.
    bearing: (Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180 / Math.PI + 360) % 360,
  };
}

/** Point halfway along a polyline of local points, with the segment direction there. */
export function alongLine(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  if (!total) return points.length ? { x: points[0][0], y: points[0][1], length: 0, angle: 0 } : null;
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1], [x1, y1] = points[i];
    const step = Math.hypot(x1 - x0, y1 - y0);
    if (walked + step >= total / 2) {
      const t = step ? (total / 2 - walked) / step : 0;
      return { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, length: total, angle: Math.atan2(y1 - y0, x1 - x0) };
    }
    walked += step;
  }
  const last = points.at(-1);
  return { x: last[0], y: last[1], length: total, angle: 0 };
}

/** Centre of a ring's bounding box: good enough for apron and building names. */
export function ringCenter(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, size: Math.max(maxX - minX, maxY - minY) };
}

const TAXIWAY_PREFIX = /^(?:main\s+twy|main|route|twy|taxiway)\s+/iu;
export function taxiwayName(idlin) {
  return String(idlin ?? '').replace(TAXIWAY_PREFIX, '').trim().toUpperCase();
}

const standKey = value => String(value ?? '').toUpperCase().replace(/[\s#-]+/gu, '');
export function standIdent(value) {
  const text = String(value ?? '').trim();
  return standKey(text.replace(/^(?:PARKING(?:[\s-]+STAND)?|STAND|GATE|BAY)(?:[\s#-]+|(?=\d))/iu, ''));
}

export function findStand(stands, query, { partial = true } = {}) {
  const key = standKey(query);
  const ident = standIdent(query);
  if (!ident) return null;
  const exact = stands.filter(stand => standKey(stand.name) === key);
  const matches = exact.length ? exact : stands.filter(stand => standIdent(stand.name) === ident);
  if (matches.length) return partial || matches.length === 1 ? matches[0] : null;
  return partial ? stands.find(stand => standIdent(stand.name).startsWith(ident)) ?? null : null;
}

/** View {lat, lon, zoom} that fits local bounds into a width × height box with padding. */
export function fitView(frame, bounds, width, height, { padding = 28, maxZoom = 18.5, minZoom = 11 } = {}) {
  const w = Math.max(1, bounds.maxX - bounds.minX), h = Math.max(1, bounds.maxY - bounds.minY);
  const scale = Math.min(Math.max(1, width - padding * 2) / w, Math.max(1, height - padding * 2) / h);
  const zoom = Math.max(minZoom, Math.min(maxZoom, REF_ZOOM + Math.log2(scale)));
  const center = frame.toGeo((bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2);
  return { lat: center.lat, lon: center.lon, zoom };
}

/** Labels are placed in priority order and skipped when they would overlap one already placed. */
export function placeLabels(candidates, measure, { width, height, margin = 3 } = {}) {
  const placed = [];
  const cells = new Map();
  const cell = 64;
  const keys = box => {
    const result = [];
    for (let x = Math.floor(box.x0 / cell); x <= Math.floor(box.x1 / cell); x++) {
      for (let y = Math.floor(box.y0 / cell); y <= Math.floor(box.y1 / cell); y++) result.push(x + ':' + y);
    }
    return result;
  };
  const sameNames = new Map();
  for (const label of [...candidates].sort((a, b) => a.priority - b.priority)) {
    const size = measure(label);
    const name = label.kind + label.text;
    const nearby = sameNames.get(name) ?? [];
    for (const [x, y] of label.anchors ?? [[label.x, label.y]]) {
      const box = { x0: x - size.width / 2 - margin, y0: y - size.height / 2 - margin, x1: x + size.width / 2 + margin, y1: y + size.height / 2 + margin };
      if (label.anchors
        ? box.x0 < 0 || box.y0 < 0 || box.x1 > width || box.y1 > height
        : box.x1 < 0 || box.y1 < 0 || box.x0 > width || box.y0 > height) continue;
      if (label.spacing && nearby.some(p => Math.hypot(p.x - x, p.y - y) < label.spacing)) continue;
      const boxKeys = keys(box);
      if (boxKeys.some(key => (cells.get(key) ?? []).some(other =>
        other.x0 < box.x1 && other.x1 > box.x0 && other.y0 < box.y1 && other.y1 > box.y0))) continue;
      for (const key of boxKeys) {
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(box);
      }
      if (label.spacing) {
        nearby.push({ x, y });
        sameNames.set(name, nearby);
      }
      placed.push(label.anchors ? { ...label, x, y } : label);
      break;
    }
  }
  return placed;
}
