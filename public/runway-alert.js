// Ground taxi runway proximity & incursion prevention detector.
// Evaluates aircraft ground track against airport runway boundaries and holding positions.

const DEG_TO_RAD = Math.PI / 180;
const METERS_PER_DEG_LAT = 111_320;
const MPS_TO_KT = 1.9438444924406048;

export const DEFAULT_RUNWAY_ALERT_OPTIONS = Object.freeze({
  minGroundSpeedKt: 2,
  maxGroundSpeedKt: 45,
  bufferM: 85,
  lookAheadSec: 10,
  minLookAheadM: 55,
  maxLookAheadM: 120,
  runwayEdgePadM: 18,
  holdingPadM: 14,
  onRunwayMarginM: 6,
  cooldownMs: 45_000,
  clearDistanceM: 140,
});

function toLocalMeters(lat, lon, refLat, refLon) {
  const cosLat = Math.max(0.05, Math.cos(refLat * DEG_TO_RAD));
  return [
    (lon - refLon) * METERS_PER_DEG_LAT * cosLat,
    (lat - refLat) * METERS_PER_DEG_LAT,
  ];
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function pointToAabbDist(x, y, minX, maxX, minY, maxY) {
  const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
  const dy = y < minY ? minY - y : y > maxY ? y - maxY : 0;
  return Math.hypot(dx, dy);
}

/** Minimum Euclidean distance between segment (x0,y0)->(x1,y1) and axis-aligned box [minX,maxX]x[minY,maxY]. */
function segmentToAabbDist(x0, y0, x1, y1, minX, maxX, minY, maxY) {
  // Liang-Barsky intersection check: if segment crosses the box, distance is 0.
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  const edges = [
    [-dx, x0 - minX],
    [dx, maxX - x0],
    [-dy, y0 - minY],
    [dy, maxY - y0],
  ];
  let intersects = true;
  for (const [p, q] of edges) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) { intersects = false; break; }
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) { intersects = false; break; }
        if (r > t0) t0 = r;
      } else {
        if (r < t0) { intersects = false; break; }
        if (r < t1) t1 = r;
      }
    }
  }
  if (intersects && t0 <= t1) {
    const hitT = clamp(t0, 0, 1);
    return { dist: 0, hitT };
  }

  // Otherwise sample critical parameter values along the segment plus endpoints.
  let bestDist = Infinity;
  let bestT = 0;
  const candidates = [0, 1];
  if (Math.abs(dx) > 1e-9) {
    candidates.push(clamp((minX - x0) / dx, 0, 1), clamp((maxX - x0) / dx, 0, 1));
  }
  if (Math.abs(dy) > 1e-9) {
    candidates.push(clamp((minY - y0) / dy, 0, 1), clamp((maxY - y0) / dy, 0, 1));
  }
  // Check closest point on segment to each of the 4 box corners.
  const lenSq = dx * dx + dy * dy;
  if (lenSq > 1e-9) {
    for (const [cx, cy] of [[minX, minY], [minX, maxY], [maxX, minY], [maxX, maxY]]) {
      candidates.push(clamp(((cx - x0) * dx + (cy - y0) * dy) / lenSq, 0, 1));
    }
  }
  for (const t of candidates) {
    const px = x0 + dx * t;
    const py = y0 + dy * t;
    const d = pointToAabbDist(px, py, minX, maxX, minY, maxY);
    if (d < bestDist) {
      bestDist = d;
      bestT = t;
    }
  }
  return { dist: bestDist, hitT: bestT };
}

function pointToSegmentDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(px - ax, py - ay);
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

function segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const cross = (px, py, qx, qy, rx, ry) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = cross(cx, cy, dx, dy, ax, ay);
  const d2 = cross(cx, cy, dx, dy, bx, by);
  const d3 = cross(ax, ay, bx, by, cx, cy);
  const d4 = cross(ax, ay, bx, by, dx, dy);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function segmentToSegmentDist(ax, ay, bx, by, cx, cy, dx, dy) {
  if (segmentsCross(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
  return Math.min(
    pointToSegmentDist(ax, ay, cx, cy, dx, dy),
    pointToSegmentDist(bx, by, cx, cy, dx, dy),
    pointToSegmentDist(cx, cy, ax, ay, bx, by),
    pointToSegmentDist(dx, dy, ax, ay, bx, by),
  );
}

/** Precompute local metric runway boxes and holding-position segments for an airport ground payload. */
export function buildAirportRunwayGeometry(groundData) {
  const airport = groundData?.airport;
  const rawRunways = Array.isArray(groundData?.runways) ? groundData.runways : [];
  if (!airport || !Number.isFinite(airport.lat) || !Number.isFinite(airport.lon) || !rawRunways.length) {
    return null;
  }
  const refLat = airport.lat;
  const refLon = airport.lon;
  const runways = [];

  for (const rwy of rawRunways) {
    const ends = Array.isArray(rwy?.ends) ? rwy.ends : [];
    if (ends.length < 2) continue;
    const [e0, e1] = ends;
    if (![e0?.lat, e0?.lon, e1?.lat, e1?.lon].every(Number.isFinite)) continue;
    const [ax, ay] = toLocalMeters(e0.lat, e0.lon, refLat, refLon);
    const [bx, by] = toLocalMeters(e1.lat, e1.lon, refLat, refLon);
    const dx = bx - ax;
    const dy = by - ay;
    const lengthM = Math.hypot(dx, dy);
    if (lengthM < 100) continue;
    const dirX = dx / lengthM;
    const dirY = dy / lengthM;
    const perpX = -dirY;
    const perpY = dirX;
    const halfWidthM = Math.max(15, (Number.isFinite(rwy.widthM) && rwy.widthM > 0 ? rwy.widthM : 45) / 2);
    const id0 = String(e0.ident ?? '').trim().toUpperCase();
    const id1 = String(e1.ident ?? '').trim().toUpperCase();
    const pairKey = [id0, id1].filter(Boolean).sort().join('/') || `RWY-${runways.length}`;
    runways.push({
      key: pairKey,
      end0: id0 || 'RWY',
      end1: id1 || id0 || 'RWY',
      ax,
      ay,
      dirX,
      dirY,
      perpX,
      perpY,
      lengthM,
      halfWidthM,
    });
  }
  if (!runways.length) return null;

  const holdingPositions = [];
  const rawHoldings = groundData?.layout?.taxiwayholdingposition ?? [];
  const pushSegment = (p0, p1, meta) => {
    if (!Array.isArray(p0) || !Array.isArray(p1) || p0.length < 2 || p1.length < 2) return;
    if (![p0[0], p0[1], p1[0], p1[1]].every(Number.isFinite)) return;
    const [x0, y0] = toLocalMeters(p0[1], p0[0], refLat, refLon);
    const [x1, y1] = toLocalMeters(p1[1], p1[0], refLat, refLon);
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2;
    // Associate holding position with the nearest runway within 250 m.
    let bestRunway = null;
    let bestDist = 250;
    let bestAlong = 0;
    for (const rwy of runways) {
      const s = (mx - rwy.ax) * rwy.dirX + (my - rwy.ay) * rwy.dirY;
      const d = (mx - rwy.ax) * rwy.perpX + (my - rwy.ay) * rwy.perpY;
      const dist = pointToAabbDist(s, d, 0, rwy.lengthM, -rwy.halfWidthM, rwy.halfWidthM);
      if (dist < bestDist) {
        bestDist = dist;
        bestRunway = rwy;
        bestAlong = s;
      }
    }
    if (bestRunway) {
      holdingPositions.push({
        x0,
        y0,
        x1,
        y1,
        runway: bestRunway,
        alongM: bestAlong,
        idlin: meta?.idlin ?? null,
      });
    }
  };

  for (const item of rawHoldings) {
    const g = item?.g;
    if (!g || !Array.isArray(g.coordinates)) continue;
    if (g.type === 'LineString') {
      for (let i = 1; i < g.coordinates.length; i += 1) {
        pushSegment(g.coordinates[i - 1], g.coordinates[i], item.p);
      }
    } else if (g.type === 'MultiLineString') {
      for (const line of g.coordinates) {
        if (!Array.isArray(line)) continue;
        for (let i = 1; i < line.length; i += 1) {
          pushSegment(line[i - 1], line[i], item.p);
        }
      }
    } else if (g.type === 'Point' && g.coordinates.length >= 2) {
      pushSegment(g.coordinates, g.coordinates, item.p);
    }
  }

  return {
    icao: String(airport.icao ?? groundData?.icao ?? '').toUpperCase(),
    refLat,
    refLon,
    runways,
    holdingPositions,
  };
}

/** Resolve specific runway end designator (e.g. "27R") or midfield pair (e.g. "09L/27R"). */
export function resolveRunwayDesignator(runway, alongM) {
  if (!runway) return 'RWY';
  const frac = runway.lengthM > 0 ? alongM / runway.lengthM : 0.5;
  if (frac <= 0.35 && runway.end0) return runway.end0;
  if (frac >= 0.65 && runway.end1) return runway.end1;
  if (runway.end0 && runway.end1 && runway.end0 !== runway.end1) {
    return `${runway.end0}/${runway.end1}`;
  }
  return runway.end0 || runway.end1 || 'RWY';
}

/**
 * Pure single-frame evaluation of runway approach proximity during ground taxi.
 * Returns null if outside taxi envelope, already on a runway, or not converging on any runway.
 */
export function evaluateRunwayApproach(sample, geometry, options = {}) {
  const cfg = { ...DEFAULT_RUNWAY_ALERT_OPTIONS, ...options };
  if (!sample || !geometry || !geometry.runways?.length) return null;
  if (!sample.onGround || sample.paused || sample.replay) return null;
  if (!Number.isFinite(sample.latitude) || !Number.isFinite(sample.longitude)) return null;

  const gsMps = Number(sample.groundSpeedMps);
  if (!Number.isFinite(gsMps)) return null;
  const gsKt = gsMps * MPS_TO_KT;
  if (gsKt <= cfg.minGroundSpeedKt || gsKt >= cfg.maxGroundSpeedKt) return null;

  const trackDeg = Number.isFinite(sample.groundTrackDeg)
    ? sample.groundTrackDeg
    : Number(sample.trueHeadingDeg);
  if (!Number.isFinite(trackDeg)) return null;

  const [px, py] = toLocalMeters(sample.latitude, sample.longitude, geometry.refLat, geometry.refLon);
  // Quick airport proximity guard (> 12 km from ARP cannot be taxiing on this airfield).
  if (Math.hypot(px, py) > 12_000) return null;

  const trackRad = trackDeg * DEG_TO_RAD;
  const ux = Math.sin(trackRad);
  const uy = Math.cos(trackRad);
  const lookAheadM = clamp(gsMps * cfg.lookAheadSec, cfg.minLookAheadM, Math.max(cfg.bufferM, cfg.maxLookAheadM));
  const qx = px + ux * lookAheadM;
  const qy = py + uy * lookAheadM;

  // Check if aircraft is already on any runway pavement — never trigger while on a runway.
  const rwyMetrics = new Map();
  for (const rwy of geometry.runways) {
    const s0 = (px - rwy.ax) * rwy.dirX + (py - rwy.ay) * rwy.dirY;
    const d0 = (px - rwy.ax) * rwy.perpX + (py - rwy.ay) * rwy.perpY;
    const distNow = pointToAabbDist(s0, d0, 0, rwy.lengthM, -rwy.halfWidthM, rwy.halfWidthM);
    if (distNow <= cfg.onRunwayMarginM) {
      return null;
    }
    const s1 = (qx - rwy.ax) * rwy.dirX + (qy - rwy.ay) * rwy.dirY;
    const d1 = (qx - rwy.ax) * rwy.perpX + (qy - rwy.ay) * rwy.perpY;
    const distAhead = pointToAabbDist(s1, d1, 0, rwy.lengthM, -rwy.halfWidthM, rwy.halfWidthM);
    const ray = segmentToAabbDist(s0, d0, s1, d1, 0, rwy.lengthM, -rwy.halfWidthM, rwy.halfWidthM);
    const hitAlong = s0 + (s1 - s0) * ray.hitT;
    rwyMetrics.set(rwy.key, { rwy, s0, d0, distNow, distAhead, rayDist: ray.dist, hitAlong });
  }

  let bestCandidate = null;

  // 1. Check explicit holding positions first (most precise when available in airport layout).
  for (const hold of geometry.holdingPositions ?? []) {
    const m = rwyMetrics.get(hold.runway.key);
    if (!m) continue;
    const distHoldNow = pointToSegmentDist(px, py, hold.x0, hold.y0, hold.x1, hold.y1);
    if (distHoldNow > cfg.bufferM) continue;
    const distHoldAhead = pointToSegmentDist(qx, qy, hold.x0, hold.y0, hold.x1, hold.y1);
    const rayHoldDist = segmentToSegmentDist(px, py, qx, qy, hold.x0, hold.y0, hold.x1, hold.y1);
    const movingTowardHold = distHoldAhead < distHoldNow - 1 || rayHoldDist <= cfg.holdingPadM;
    const movingTowardRunway = m.distAhead < m.distNow - 2;
    if (movingTowardHold && movingTowardRunway && rayHoldDist <= cfg.holdingPadM) {
      const designator = resolveRunwayDesignator(hold.runway, hold.alongM);
      if (!bestCandidate || distHoldNow < bestCandidate.distanceM) {
        bestCandidate = {
          icao: geometry.icao,
          runwayKey: hold.runway.key,
          designator,
          label: `APPROACHING RWY ${designator}`,
          distanceM: Math.round(distHoldNow),
          runwayDistanceM: Math.round(m.distNow),
          source: 'holding-position',
        };
      }
    }
  }

  // 2. Check runway boundaries directly (works at every airport via Little Navmap runways).
  for (const m of rwyMetrics.values()) {
    const maxEnvelopeM = Math.max(cfg.bufferM, lookAheadM + 10);
    if (m.distNow > maxEnvelopeM) continue;
    // Must be converging toward the runway boundary along the ground track.
    if (!(m.distAhead < m.distNow - 2)) continue;
    // Forward look-ahead ray must reach the runway protection buffer.
    const hitsProtection = m.rayDist <= cfg.runwayEdgePadM
      || (m.distNow <= cfg.bufferM && m.rayDist <= cfg.runwayEdgePadM + 10);
    if (!hitsProtection) continue;
    const designator = resolveRunwayDesignator(m.rwy, m.hitAlong);
    const candidate = {
      icao: geometry.icao,
      runwayKey: m.rwy.key,
      designator,
      label: `APPROACHING RWY ${designator}`,
      distanceM: Math.round(m.distNow),
      runwayDistanceM: Math.round(m.distNow),
      source: 'runway-boundary',
    };
    if (!bestCandidate || candidate.distanceM < bestCandidate.distanceM) {
      bestCandidate = candidate;
    }
  }

  return bestCandidate;
}

/**
 * Stateful tracker adding ground-track estimation (from successive GPS positions)
 * and per-runway cooldown / hysteresis so alerts do not flicker while holding short.
 */
export class RunwayIncursionTracker {
  constructor(options = {}) {
    this.options = { ...DEFAULT_RUNWAY_ALERT_OPTIONS, ...options };
    this.geometry = null;
    this.lastPosition = null;
    this.cooldownUntil = new Map(); // runwayKey -> timestamp ms
    this.suppressedRunways = new Set(); // runwayKey currently inside buffer (must clear > clearDistanceM or expire cooldown)
  }

  setGroundData(groundData) {
    const nextIcao = String(groundData?.airport?.icao ?? groundData?.icao ?? '').toUpperCase();
    if (this.geometry?.icao === nextIcao && groundData?.runways?.length === this.geometry?.runways?.length) {
      return;
    }
    this.geometry = buildAirportRunwayGeometry(groundData);
    this.cooldownUntil.clear();
    this.suppressedRunways.clear();
  }

  reset() {
    this.lastPosition = null;
    this.cooldownUntil.clear();
    this.suppressedRunways.clear();
  }

  /**
   * Ingest a telemetry sample and return a new alert event when triggered, or null.
   */
  observe(sample, nowMs = Date.now()) {
    if (!sample || !sample.onGround || sample.paused || sample.replay) {
      this.lastPosition = null;
      if (sample && !sample.onGround) {
        this.cooldownUntil.clear();
        this.suppressedRunways.clear();
      }
      return null;
    }
    if (!Number.isFinite(sample.latitude) || !Number.isFinite(sample.longitude)) return null;

    // Derive ground track from consecutive samples when displacement >= 1.5 m; fallback to heading.
    let derivedTrackDeg = Number.isFinite(sample.groundTrackDeg) ? sample.groundTrackDeg : null;
    if (derivedTrackDeg == null && this.lastPosition) {
      const [dx, dy] = toLocalMeters(
        sample.latitude,
        sample.longitude,
        this.lastPosition.latitude,
        this.lastPosition.longitude,
      );
      const stepM = Math.hypot(dx, dy);
      if (stepM >= 1.5 && stepM <= 200) {
        derivedTrackDeg = ((Math.atan2(dx, dy) / DEG_TO_RAD) + 360) % 360;
      } else if (stepM > 200) {
        // Teleported or jumped — reset state.
        this.cooldownUntil.clear();
        this.suppressedRunways.clear();
      }
    }
    this.lastPosition = { latitude: sample.latitude, longitude: sample.longitude };

    if (!this.geometry) return null;

    // Release hysteresis for runways we have clearly moved away from.
    const [px, py] = toLocalMeters(sample.latitude, sample.longitude, this.geometry.refLat, this.geometry.refLon);
    for (const rwy of this.geometry.runways) {
      if (!this.suppressedRunways.has(rwy.key)) continue;
      const s = (px - rwy.ax) * rwy.dirX + (py - rwy.ay) * rwy.dirY;
      const d = (px - rwy.ax) * rwy.perpX + (py - rwy.ay) * rwy.perpY;
      const dist = pointToAabbDist(s, d, 0, rwy.lengthM, -rwy.halfWidthM, rwy.halfWidthM);
      if (dist >= this.options.clearDistanceM) {
        this.suppressedRunways.delete(rwy.key);
      }
    }

    const enrichedSample = derivedTrackDeg != null
      ? { ...sample, groundTrackDeg: derivedTrackDeg }
      : sample;

    const match = evaluateRunwayApproach(enrichedSample, this.geometry, this.options);
    if (!match) return null;

    const until = this.cooldownUntil.get(match.runwayKey) ?? 0;
    if (nowMs < until || this.suppressedRunways.has(match.runwayKey)) {
      return null;
    }

    this.cooldownUntil.set(match.runwayKey, nowMs + this.options.cooldownMs);
    this.suppressedRunways.add(match.runwayKey);
    return {
      ...match,
      triggeredAtMs: nowMs,
    };
  }
}
