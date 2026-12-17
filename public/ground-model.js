// Pure helpers for airport map projection, runways, stands and labels.
import { TILE, mapRotation, project, unproject } from './map-projection.js';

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
export function fitView(frame, bounds, width, height, { padding = 28, maxZoom = 18.5, minZoom = 11, bearing = 0 } = {}) {
  const w = Math.max(1, bounds.maxX - bounds.minX), h = Math.max(1, bounds.maxY - bounds.minY);
  const { cos, sin } = mapRotation(bearing);
  const scale = Math.min(Math.max(1, width - padding * 2) / (w * Math.abs(cos) + h * Math.abs(sin)),
    Math.max(1, height - padding * 2) / (w * Math.abs(sin) + h * Math.abs(cos)));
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

function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

function nearRing(x, y, ring, tolSq) {
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    const dx = bx - ax, dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lenSq)) : 0;
    const px = ax + dx * t - x, py = ay + dy * t - y;
    if (px * px + py * py <= tolSq) return true;
  }
  return false;
}

function pointCoveredByPolygon(x, y, polygon, tolSq) {
  if (!polygon.length || polygon[0].length < 3) return false;
  if (pointInRing(x, y, polygon[0])) {
    for (let i = 1; i < polygon.length; i++) {
      if (polygon[i].length >= 3 && pointInRing(x, y, polygon[i]) && !nearRing(x, y, polygon[i], tolSq)) return false;
    }
    return true;
  }
  return nearRing(x, y, polygon[0], tolSq);
}

function convexHull(points) {
  if (points.length <= 2) return points.slice();
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function bufferHull(hull, pad) {
  const ring = [];
  if (hull.length === 1) {
    const [cx, cy] = hull[0];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ring.push([cx + Math.cos(a) * pad, cy + Math.sin(a) * pad]);
    }
    return ring;
  }
  if (hull.length === 2) {
    const [[ax, ay], [bx, by]] = hull;
    const base = Math.atan2(by - ay, bx - ax);
    for (let i = 0; i <= 6; i++) {
      const a = base + Math.PI / 2 + (i / 6) * Math.PI;
      ring.push([ax + Math.cos(a) * pad, ay + Math.sin(a) * pad]);
    }
    for (let i = 0; i <= 6; i++) {
      const a = base - Math.PI / 2 + (i / 6) * Math.PI;
      ring.push([bx + Math.cos(a) * pad, by + Math.sin(a) * pad]);
    }
    return ring;
  }
  const normals = hull.map((a, i) => {
    const b = hull[(i + 1) % hull.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    return [dy / len, -dx / len];
  });
  for (let i = 0; i < hull.length; i++) {
    const [vx, vy] = hull[i];
    const nPrev = normals[(i + hull.length - 1) % hull.length];
    const nNext = normals[i];
    const a0 = Math.atan2(nPrev[1], nPrev[0]);
    let delta = Math.atan2(nNext[1], nNext[0]) - a0;
    if (delta < 0) delta += Math.PI * 2;
    const steps = delta > 0.25 ? 3 : 1;
    for (let s = 0; s <= steps; s++) {
      const a = a0 + (delta * s) / steps;
      ring.push([vx + Math.cos(a) * pad, vy + Math.sin(a) * pad]);
    }
  }
  return ring;
}

/**
 * Synthesize clean apron pad polygons (in local frame units) around AIRAC stands that fall
 * outside outdated OSM apron polygons so newly constructed aprons remain visible beneath
 * stands, buildings, and taxiways.
 */
export function supplementStandAprons(frame, layout, stands, { edgeToleranceM = 22, clusterRadiusM = 180, padM = 52 } = {}) {
  if (!frame || !Array.isArray(stands) || !stands.length) return [];
  const local = ([lon, lat]) => frame.toLocal(lat, lon);
  const existing = [];
  for (const layer of ['apronelement', 'parkingstandarea']) {
    for (const item of layout?.[layer] ?? []) {
      const polys = item?.g?.type === 'Polygon' ? [item.g.coordinates]
        : item?.g?.type === 'MultiPolygon' ? item.g.coordinates : [];
      for (const poly of polys) {
        const rings = poly.map(r => r.map(local)).filter(r => r.length >= 3);
        if (!rings.length) continue;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const [x, y] of rings[0]) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
        existing.push({ rings, minX, minY, maxX, maxY });
      }
    }
  }
  const tol = edgeToleranceM * frame.unitsPerMeter;
  const tolSq = tol * tol;
  const uncovered = [];
  for (const stand of stands) {
    if (!Number.isFinite(stand?.lat) || !Number.isFinite(stand?.lon)) continue;
    const [x, y] = frame.toLocal(stand.lat, stand.lon);
    const covered = existing.some(poly =>
      x >= poly.minX - tol && x <= poly.maxX + tol && y >= poly.minY - tol && y <= poly.maxY + tol
      && pointCoveredByPolygon(x, y, poly.rings, tolSq));
    if (!covered) uncovered.push([x, y]);
  }
  if (!uncovered.length) return [];
  const clusterSq = (clusterRadiusM * frame.unitsPerMeter) ** 2;
  const visited = new Uint8Array(uncovered.length);
  const pad = padM * frame.unitsPerMeter;
  const pads = [];
  for (let i = 0; i < uncovered.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const queue = [uncovered[i]];
    const cluster = [uncovered[i]];
    while (queue.length) {
      const [ax, ay] = queue.pop();
      for (let j = 0; j < uncovered.length; j++) {
        if (visited[j]) continue;
        const dx = uncovered[j][0] - ax, dy = uncovered[j][1] - ay;
        if (dx * dx + dy * dy <= clusterSq) {
          visited[j] = 1;
          queue.push(uncovered[j]);
          cluster.push(uncovered[j]);
        }
      }
    }
    pads.push(bufferHull(convexHull(cluster), pad));
  }
  return pads;
}
