// Route-scoped ICAO High/Mid-Level Significant Weather (SIGWX) model derived from
// the active SimBrief OFP.
//
// Separation of responsibility between MAP and WX views:
// - MAP (`public/chart-ui.js` & `public/chart-map.js`) is strictly an aeronautical
//   navigation chart. Under its SIGWX overlay it renders ONLY non-SIGMET upper-air
//   forecast features from the OFP navlog (Jet Stream cores/barbs, Tropopause height
//   boxes, and wind-shear CAT corridors). Active SIGMET hazard polygons are
//   intentionally excluded from MAP so convective/turbulence/icing advisories never
//   obscure airways, waypoints, airspace boundaries, or procedures.
// - WX (`public/wx-ui.js` & `public/wx-map.js`) is the EXCLUSIVE view for displaying
//   SIGMET hazard polygons (live NOAA AWC ISIGMET GeoJSON from `/api/wx-sigmets`,
//   with optional OFP SIGMET fallback via `ofpSigmetsToWxFeatures(plan)`).

const finite = Number.isFinite;
const DEG_TO_RAD = Math.PI / 180;

function distanceNm(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (((lon2 - lon1 + 540) % 360) - 180) * DEG_TO_RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * DEG_TO_RAD) * Math.cos(lat2 * DEG_TO_RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(a)));
}

function pointToSegmentNm(lat, lon, aLat, aLon, bLat, bLon) {
  const cosLat = Math.max(0.1, Math.cos(((aLat + bLat) / 2) * DEG_TO_RAD));
  const px = (((lon - aLon + 540) % 360) - 180) * 60 * cosLat;
  const py = (lat - aLat) * 60;
  const bx = (((bLon - aLon + 540) % 360) - 180) * 60 * cosLat;
  const by = (bLat - aLat) * 60;
  const lenSq = bx * bx + by * by;
  const t = lenSq > 1e-8 ? Math.max(0, Math.min(1, (px * bx + py * by) / lenSq)) : 0;
  return Math.hypot(px - bx * t, py - by * t);
}

/**
 * Parse an ICAO latitude/longitude token pair like "N3130 E12845", "S0515 W07730",
 * "N34 E128", or "N3130.5 E12845.2" into [lon, lat] decimal degrees.
 */
export function parseIcaoCoordPair(latToken, lonToken) {
  const latM = String(latToken ?? '').trim().toUpperCase().match(/^([NS])(\d{2})(\d{2}(?:\.\d+)?)?$/u);
  const lonM = String(lonToken ?? '').trim().toUpperCase().match(/^([EW])(\d{3})(\d{2}(?:\.\d+)?)?$/u);
  if (!latM || !lonM) return null;
  const latDeg = Number(latM[2]) + (latM[3] ? Number(latM[3]) / 60 : 0);
  const lonDeg = Number(lonM[2]) + (lonM[3] ? Number(lonM[3]) / 60 : 0);
  if (latDeg > 90 || lonDeg > 180) return null;
  const lat = latM[1] === 'S' ? -latDeg : latDeg;
  const lon = lonM[1] === 'W' ? -lonDeg : lonDeg;
  return [Math.round(lon * 1e4) / 1e4, Math.round(lat * 1e4) / 1e4];
}

/**
 * Extract the primary ICAO coordinate polygon ring ([[lon, lat], ...]) from SIGMET text.
 * Supports "WI N3130 E12845 - N3400 E12845 - ..." as well as PSN/radius fallback circles.
 */
export function parseIcaoPolygon(text) {
  const raw = String(text ?? '').toUpperCase();
  if (!raw) return null;
  // Prefer coordinates inside the first "WI ..." block before any "FCST AT" block so we don't concatenate two separate polygons.
  const wiMatch = raw.match(/\bWI\s+([\s\S]*?)(?:\bTOP\b|\bFL\d|\bSFC\b|\bSTNR\b|\bMOV\b|\bFCST\b|\bNC\b|\bINTSF\b|\bWKN\b|=|$)/u);
  const pairRegex = /\b([NS]\d{2}(?:\d{2}(?:\.\d+)?)?)\s+([EW]\d{3}(?:\d{2}(?:\.\d+)?)?)\b/gu;
  const wiCoords = wiMatch && pairRegex.test(wiMatch[1]);
  pairRegex.lastIndex = 0;
  const target = wiCoords ? wiMatch[1] : raw.split(/\bFCST\s+AT\b/u)[0];
  const ring = [];
  for (const match of target.matchAll(pairRegex)) {
    const pt = parseIcaoCoordPair(match[1], match[2]);
    if (!pt) continue;
    const prev = ring.at(-1);
    if (!prev || Math.abs(prev[0] - pt[0]) > 1e-4 || Math.abs(prev[1] - pt[1]) > 1e-4) {
      ring.push(pt);
    }
  }
  if (ring.length >= 3) {
    // Strip duplicate closing vertex so rendering functions can close cleanly.
    const first = ring[0], last = ring.at(-1);
    if (ring.length > 3 && Math.abs(first[0] - last[0]) < 1e-3 && Math.abs(first[1] - last[1]) < 1e-3) {
      ring.pop();
    }
    return ring.length >= 3 ? ring : null;
  }
  // Single point (e.g. "PSN N1420 E12530" or volcanic ash / TC center): synthesize a 16-point ~45 NM ring.
  if (ring.length === 1) {
    const [cLon, cLat] = ring[0];
    const radiusM = raw.match(/\bWI\s+(\d{1,3})\s*(NM|KM)\b/u);
    const radiusNm = radiusM ? (radiusM[2] === 'KM' ? Number(radiusM[1]) * 0.539957 : Number(radiusM[1])) : 45;
    const r = Math.max(20, Math.min(180, radiusNm));
    const cosLat = Math.max(0.15, Math.cos(cLat * DEG_TO_RAD));
    const circle = [];
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      circle.push([
        Math.round((cLon + (r / 60 / cosLat) * Math.cos(a)) * 1e4) / 1e4,
        Math.round((cLat + (r / 60) * Math.sin(a)) * 1e4) / 1e4,
      ]);
    }
    return circle;
  }
  return null;
}

/**
 * Parse ICAO SIGMET vertical limits (e.g. "TOP FL480", "FL240/FL380", "FL240/420",
 * "SFC/FL200", "ABV FL240", "BLW FL180", "BTN FL260 AND FL360") into { baseFl, topFl }.
 */
export function parseIcaoAltBand(text) {
  const raw = String(text ?? '').toUpperCase();
  if (!raw) return { baseFl: null, topFl: null };
  const sfcBand = raw.match(/\b(?:SFC|GND)\s*\/\s*FL(\d{2,3})\b/u);
  if (sfcBand) return { baseFl: 0, topFl: Number(sfcBand[1]) };
  const flBand = raw.match(/\bFL(\d{2,3})\s*\/\s*(?:FL)?(\d{2,3})\b/u);
  if (flBand) return { baseFl: Number(flBand[1]), topFl: Number(flBand[2]) };
  const btn = raw.match(/\bBTN\s+FL(\d{2,3})\s+AND\s+FL(\d{2,3})\b/u);
  if (btn) return { baseFl: Number(btn[1]), topFl: Number(btn[2]) };
  const top = raw.match(/\b(?:TOP|TOPS)\s+(?:ABV\s+|BLW\s+)?FL(\d{2,3})\b/u);
  if (top) return { baseFl: null, topFl: Number(top[1]) };
  const abv = raw.match(/\bABV\s+FL(\d{2,3})\b/u);
  if (abv) return { baseFl: Number(abv[1]), topFl: null };
  const blw = raw.match(/\bBLW\s+FL(\d{2,3})\b/u);
  if (blw) return { baseFl: null, topFl: Number(blw[1]) };
  const single = raw.match(/\bFL(\d{2,3})\b/u);
  if (single) return { baseFl: null, topFl: Number(single[1]) };
  return { baseFl: null, topFl: null };
}

export function parseIcaoMovement(text) {
  const raw = String(text ?? '').toUpperCase();
  if (/\bSTNR\b/u.test(raw)) return 'STNR';
  const mov = raw.match(/\bMOV\s+([NSEW]{1,3})\s+(\d{1,3})\s*KT\b/u);
  if (mov) return `MOV ${mov[1]} ${mov[2]} kt`;
  const movDir = raw.match(/\bMOV\s+([NSEW]{1,3})\b/u);
  if (movDir) return `MOV ${movDir[1]}`;
  return null;
}

export function formatIcaoFl(fl) {
  if (fl == null || !finite(fl)) return 'XXX';
  if (fl <= 0) return 'XXX';
  return String(Math.round(fl)).padStart(3, '0');
}

function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    const hit = ((yi > lat) !== (yj > lat)) && (lon < (xj - xi) * (lat - yi) / ((yj - yi) || 1e-12) + xi);
    if (hit) inside = !inside;
  }
  return inside;
}

function routeVertices(plan) {
  const pts = [];
  const f = plan?.flight;
  if (finite(f?.originLatitude) && finite(f?.originLongitude)) {
    pts.push({ lat: f.originLatitude, lon: f.originLongitude });
  }
  for (const fix of plan?.planned?.navlog ?? []) {
    if (finite(fix?.latitude) && finite(fix?.longitude)) {
      pts.push({ lat: fix.latitude, lon: fix.longitude });
    }
  }
  if (finite(f?.destinationLatitude) && finite(f?.destinationLongitude)) {
    pts.push({ lat: f.destinationLatitude, lon: f.destinationLongitude });
  }
  return pts;
}

/**
 * Returns true if any vertex of the polygon is within `bufferNm` of the active route
 * OR if any route point lies inside the polygon.
 */
export function polygonNearRoute(ring, routePts, bufferNm = 220) {
  if (!Array.isArray(ring) || ring.length < 3 || !routePts?.length) return false;
  for (const rp of routePts) {
    if (pointInRing(rp.lon, rp.lat, ring)) return true;
  }
  // Check polygon vertices and edge midpoints against route segments.
  const samples = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    samples.push(a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  }
  for (const [lon, lat] of samples) {
    if (routePts.length === 1) {
      if (distanceNm(lat, lon, routePts[0].lat, routePts[0].lon) <= bufferNm) return true;
      continue;
    }
    for (let i = 1; i < routePts.length; i++) {
      const a = routePts[i - 1], b = routePts[i];
      if (pointToSegmentNm(lat, lon, a.lat, a.lon, b.lat, b.lon) <= bufferNm) return true;
    }
  }
  return false;
}

/**
 * Build a smooth elongated corridor polygon (capsule) wrapping a sequence of navlog fixes
 * for route-derived CAT (Clear Air Turbulence) zones.
 */
function buildCorridorCapsule(fixes, halfWidthNm = 36) {
  if (!fixes.length) return null;
  if (fixes.length === 1) {
    const { latitude: lat, longitude: lon } = fixes[0];
    const cosLat = Math.max(0.15, Math.cos(lat * DEG_TO_RAD));
    const ring = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ring.push([
        Math.round((lon + (halfWidthNm / 60 / cosLat) * Math.cos(a)) * 1e4) / 1e4,
        Math.round((lat + (halfWidthNm / 60) * Math.sin(a)) * 1e4) / 1e4,
      ]);
    }
    return ring;
  }
  const left = [], right = [];
  const offset = (lat, lon, nx, ny, distNm) => {
    const cosLat = Math.max(0.15, Math.cos(lat * DEG_TO_RAD));
    return [
      Math.round((lon + (nx * distNm) / (60 * cosLat)) * 1e4) / 1e4,
      Math.round((lat + (ny * distNm) / 60) * 1e4) / 1e4,
    ];
  };
  for (let i = 0; i < fixes.length; i++) {
    const prev = fixes[Math.max(0, i - 1)];
    const next = fixes[Math.min(fixes.length - 1, i + 1)];
    const lat = fixes[i].latitude, lon = fixes[i].longitude;
    const cosLat = Math.max(0.15, Math.cos(lat * DEG_TO_RAD));
    let dx = (((next.longitude - prev.longitude + 540) % 360) - 180) * cosLat;
    let dy = next.latitude - prev.latitude;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len; dy /= len;
    const nx = -dy, ny = dx;
    if (i === 0) left.push(offset(lat, lon, -dx, -dy, halfWidthNm * 0.65));
    left.push(offset(lat, lon, nx, ny, halfWidthNm));
    right.unshift(offset(lat, lon, -nx, -ny, halfWidthNm));
    if (i === fixes.length - 1) left.push(offset(lat, lon, dx, dy, halfWidthNm * 0.65));
  }
  return [...left, ...right];
}

function advanceGeo(lat, lon, bearingDeg, distNm) {
  const rad = bearingDeg * DEG_TO_RAD;
  const dLat = (distNm / 60) * Math.cos(rad);
  const cosLat = Math.max(0.12, Math.cos(lat * DEG_TO_RAD));
  const dLon = ((distNm / 60) * Math.sin(rad)) / cosLat;
  return [
    Math.round((lon + dLon) * 1e4) / 1e4,
    Math.round(Math.max(-85, Math.min(85, lat + dLat)) * 1e4) / 1e4,
  ];
}

/**
 * Extract Jet Stream core curves (>= 80 kt) from OFP navlog wind / max-wind sounding data.
 */
function buildJetStreams(fixes) {
  const jetFixes = [];
  for (const fix of fixes) {
    if (!finite(fix?.latitude) || !finite(fix?.longitude)) continue;
    const maxW = fix.maxWind;
    const speedKt = finite(maxW?.speedKt) && maxW.speedKt >= (fix.windSpeedKt ?? 0)
      ? maxW.speedKt
      : fix.windSpeedKt;
    const directionDeg = finite(maxW?.speedKt) && maxW.speedKt >= (fix.windSpeedKt ?? 0) && finite(maxW?.directionDeg)
      ? maxW.directionDeg
      : fix.windDirectionDeg;
    const altitudeFt = finite(maxW?.speedKt) && maxW.speedKt >= (fix.windSpeedKt ?? 0) && finite(maxW?.altitudeFt)
      ? maxW.altitudeFt
      : fix.altitudeFt;
    if (!finite(speedKt) || !finite(directionDeg) || speedKt < 80) continue;
    jetFixes.push({
      ident: fix.ident,
      lat: fix.latitude,
      lon: fix.longitude,
      speedKt: Math.round(speedKt),
      directionDeg: Math.round(directionDeg),
      fl: finite(altitudeFt) ? Math.round(altitudeFt / 100) : null,
    });
  }
  if (!jetFixes.length) return [];

  // Group into contiguous jet stream segments (break if gap > 350 NM or direction shifts > 65 deg).
  const groups = [[jetFixes[0]]];
  for (let i = 1; i < jetFixes.length; i++) {
    const prev = jetFixes[i - 1], curr = jetFixes[i];
    const gap = distanceNm(prev.lat, prev.lon, curr.lat, curr.lon);
    const dirDiff = Math.abs(((curr.directionDeg - prev.directionDeg + 540) % 360) - 180);
    if (gap > 350 || dirDiff > 65) groups.push([curr]);
    else groups.at(-1).push(curr);
  }

  const streams = [];
  for (const [gIdx, grp] of groups.entries()) {
    // Orient points downwind (along average wind flow = windFrom + 180 deg) so arrowheads always point WITH the jet!
    const avgFromX = grp.reduce((s, p) => s + Math.sin(p.directionDeg * DEG_TO_RAD), 0);
    const avgFromY = grp.reduce((s, p) => s + Math.cos(p.directionDeg * DEG_TO_RAD), 0);
    const flowDeg = ((Math.atan2(avgFromX, avgFromY) / DEG_TO_RAD) + 180 + 360) % 360;
    const flowX = Math.sin(flowDeg * DEG_TO_RAD), flowY = Math.cos(flowDeg * DEG_TO_RAD);

    let ordered = [...grp];
    if (ordered.length >= 2) {
      const a = ordered[0], b = ordered.at(-1);
      const dx = (((b.lon - a.lon + 540) % 360) - 180) * Math.cos(((a.lat + b.lat) / 2) * DEG_TO_RAD);
      const dy = b.lat - a.lat;
      if (dx * flowX + dy * flowY < 0) ordered.reverse();
    }

    // Offset slightly parallel to the route (~28 NM perpendicular) so the jet core doesn't sit directly on top of the magenta route line,
    // and extend ends smoothly upwind/downwind by 75 NM for clean WAFC jet-ribbon aesthetics.
    const perpDeg = (flowDeg - 90 + 360) % 360;
    let corePoints;
    if (ordered.length === 1) {
      const p = ordered[0];
      const [cLon, cLat] = advanceGeo(p.lat, p.lon, perpDeg, 26);
      const tail = advanceGeo(cLat, cLon, (flowDeg + 180) % 360, 85);
      const head = advanceGeo(cLat, cLon, flowDeg, 85);
      corePoints = [tail, [cLon, cLat], head];
    } else {
      // Subsample fixes so bends are graceful and at least ~45 NM apart.
      const thinned = [ordered[0]];
      for (let i = 1; i < ordered.length - 1; i++) {
        const last = thinned.at(-1);
        if (distanceNm(last.lat, last.lon, ordered[i].lat, ordered[i].lon) >= 45) thinned.push(ordered[i]);
      }
      thinned.push(ordered.at(-1));
      const shifted = thinned.map(p => advanceGeo(p.lat, p.lon, perpDeg, 28));
      const startPt = shifted[0], endPt = shifted.at(-1);
      const leadIn = advanceGeo(startPt[1], startPt[0], (flowDeg + 180) % 360, 65);
      const leadOut = advanceGeo(endPt[1], endPt[0], flowDeg, 65);
      corePoints = [leadIn, ...shifted, leadOut];
    }

    // Pick cleanly spaced wind barb stations along the jet core (>= 120 NM apart, at least 1, max 5 per jet).
    const barbs = [];
    for (const p of ordered) {
      const [bLon, bLat] = advanceGeo(p.lat, p.lon, perpDeg, 28);
      if (!barbs.length || distanceNm(barbs.at(-1).lat, barbs.at(-1).lon, bLat, bLon) >= 130) {
        barbs.push({ lon: bLon, lat: bLat, speedKt: p.speedKt, directionDeg: p.directionDeg, fl: p.fl });
      }
    }
    const peak = ordered.reduce((best, p) => p.speedKt > best.speedKt ? p : best, ordered[0]);
    if (barbs.length > 5) {
      const step = (barbs.length - 1) / 4;
      const picked = [];
      for (let k = 0; k < 5; k++) picked.push(barbs[Math.round(k * step)]);
      barbs.splice(0, barbs.length, ...picked);
    }

    streams.push({
      id: `jet:${gIdx}`,
      points: corePoints,
      barbs,
      maxSpeedKt: peak.speedKt,
      fl: peak.fl,
      directionDeg: peak.directionDeg,
      flowDeg: Math.round(flowDeg),
    });
  }
  return streams;
}

/**
 * Extract spaced ICAO Tropopause height callouts along the route corridor.
 */
function buildTropopauseCallouts(fixes) {
  const valid = fixes.filter(f => finite(f?.latitude) && finite(f?.longitude) && finite(f?.tropopauseFt) && f.tropopauseFt >= 15000);
  if (!valid.length) return [];
  const picked = [];
  let side = 1;
  for (const fix of valid) {
    if (!picked.length || distanceNm(picked.at(-1).routeLat, picked.at(-1).routeLon, fix.latitude, fix.longitude) >= 190) {
      // Offset ~58 NM off-track so tropopause boxes sit cleanly beside the route like WAFC charts.
      const bearing = finite(fix.trackMagDeg) ? (fix.trackMagDeg + side * 90 + 360) % 360 : (side > 0 ? 180 : 0);
      const [lon, lat] = advanceGeo(fix.latitude, fix.longitude, bearing, 58);
      picked.push({
        id: `tropo:${fix.ident ?? picked.length}`,
        ident: fix.ident || '',
        routeLat: fix.latitude,
        routeLon: fix.longitude,
        lon,
        lat,
        tropopauseFt: Math.round(fix.tropopauseFt),
        fl: Math.round(fix.tropopauseFt / 100),
        oatC: finite(fix.oatC) ? Math.round(fix.oatC) : null,
      });
      side *= -1;
      if (picked.length >= 7) break;
    }
  }
  return picked;
}

/**
 * Convert SimBrief OFP SIGMET records into standard GeoJSON Polygon features compatible
 * with the WX view's SIGMET overlay (`public/wx-map.js` & `public/wx-ui.js`).
 *
 * Used exclusively by the WX page (e.g., as an offline/route fallback when live NOAA AWC
 * `/api/wx-sigmets` data is unavailable). MAP never renders these SIGMET polygons.
 */
export function ofpSigmetsToWxFeatures(plan) {
  const features = [];
  for (const raw of plan?.ofpSigmets ?? []) {
    const ring = Array.isArray(raw.ring) && raw.ring.length >= 3 ? raw.ring : parseIcaoPolygon(raw.text);
    if (!ring) continue;
    const closed = ring.length >= 3 && (ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1])
      ? [...ring, ring[0]]
      : ring;
    const alt = (raw.topFl != null || raw.baseFl != null)
      ? { baseFl: raw.baseFl ?? null, topFl: raw.topFl ?? null }
      : parseIcaoAltBand(raw.text);
    features.push({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [closed] },
      properties: {
        firId: raw.fir || raw.firName || '',
        hazard: String(raw.hazard ?? '').trim().toUpperCase() || 'SIGMET',
        validTimeFrom: raw.validFrom ?? null,
        validTimeTo: raw.validTo ?? null,
        base: alt.baseFl != null ? alt.baseFl * 100 : null,
        top: alt.topFl != null ? alt.topFl * 100 : null,
        rawSigmet: raw.text || '',
        source: 'SimBrief OFP',
      },
    });
  }
  return features;
}

/**
 * Build route-scoped ICAO SIGWX vector layers from the active SimBrief OFP.
 * Zero network polling: uses OFP navlog jet/CAT/tropopause fields.
 *
 * By default `includeSigmets` is `false` because SIGMET hazard polygons are excluded from
 * the aeronautical MAP view and rendered exclusively as an overlay in the WX view
 * (`public/wx-map.js` & `public/wx-ui.js`). Callers that explicitly require OFP SIGMET
 * classification can opt in with `{ includeSigmets: true }`.
 */
export function buildOfpSigwx(plan, { bufferNm = 220, includeSigmets = false } = {}) {
  if (!plan) {
    return { cbAreas: [], catAreas: [], jetStreams: [], tropopause: [], otherHazards: [], source: 'SimBrief OFP' };
  }
  const routePts = routeVertices(plan);
  const fixes = plan.planned?.navlog ?? [];
  const cbAreas = [];
  const catAreas = [];
  const otherHazards = [];

  if (includeSigmets) {
    for (const [idx, raw] of (plan.ofpSigmets ?? []).entries()) {
      const ring = Array.isArray(raw.ring) && raw.ring.length >= 3 ? raw.ring : parseIcaoPolygon(raw.text);
      if (!ring) continue;
      if (routePts.length && !polygonNearRoute(ring, routePts, bufferNm)) continue;

      const hazard = String(raw.hazard ?? '').trim().toUpperCase();
      const qualifier = String(raw.qualifier ?? '').trim().toUpperCase();
      const alt = (raw.topFl != null || raw.baseFl != null)
        ? { baseFl: raw.baseFl ?? null, topFl: raw.topFl ?? null }
        : parseIcaoAltBand(raw.text);
      const movement = raw.movement ?? parseIcaoMovement(raw.text);
      const baseItem = {
        id: `ofp-sig:${raw.fir ?? ''}:${raw.id ?? idx}`,
        fir: raw.firName || raw.fir || '',
        series: raw.id || '',
        hazard,
        qualifier,
        baseFl: alt.baseFl,
        topFl: alt.topFl,
        validFrom: raw.validFrom ?? null,
        validTo: raw.validTo ?? null,
        movement,
        rawText: raw.text || '',
        ring,
        source: 'SimBrief OFP SIGMET',
      };

      if (/^(TS|CONVECTIVE|TC)/u.test(hazard)) {
        const coverage = ['ISOL', 'OCNL', 'FRQ', 'EMBD', 'OBSC', 'SQL'].includes(qualifier) ? qualifier : 'OCNL';
        cbAreas.push({
          ...baseItem,
          kind: 'cb',
          coverage,
          cloudType: hazard === 'TC' ? 'TC' : 'CB',
        });
      } else if (/^(TURB|MTW|CAT)/u.test(hazard)) {
        const severity = /SEV/u.test(qualifier) || /\bSEV\b/u.test(raw.text ?? '') ? 'severe' : 'moderate';
        catAreas.push({
          ...baseItem,
          kind: 'cat',
          severity,
        });
      } else {
        otherHazards.push({
          ...baseItem,
          kind: /^(ICE|ICING)/u.test(hazard) ? 'icing' : /^VA/u.test(hazard) ? 'volcanic' : 'other',
        });
      }
    }
  }

  // Synthesize route-corridor CAT zones from OFP navlog shear indices / vertical wind shear
  // for segments not already covered by an OFP TURB SIGMET.
  const shearRuns = [];
  let currentRun = null;
  for (const fix of fixes) {
    if (!finite(fix?.latitude) || !finite(fix?.longitude)) continue;
    const shear = finite(fix.shear) ? fix.shear : 0;
    const vShear = finite(fix.verticalShearKtPer1kFt) ? fix.verticalShearKtPer1kFt : 0;
    const active = shear >= 2 || vShear >= 4;
    if (active) {
      if (!currentRun) currentRun = [];
      currentRun.push(fix);
    } else if (currentRun) {
      shearRuns.push(currentRun);
      currentRun = null;
    }
  }
  if (currentRun) shearRuns.push(currentRun);

  for (const [rIdx, run] of shearRuns.entries()) {
    const mid = run[Math.floor(run.length / 2)];
    // Avoid duplicating an explicit OFP TURB SIGMET that already encloses this segment.
    if (catAreas.some(c => pointInRing(mid.longitude, mid.latitude, c.ring))) continue;
    const ring = buildCorridorCapsule(run, 34);
    if (!ring) continue;
    const maxShear = Math.max(...run.map(f => finite(f.shear) ? f.shear : 0));
    const maxVShear = Math.max(...run.map(f => finite(f.verticalShearKtPer1kFt) ? f.verticalShearKtPer1kFt : 0));
    const alts = run.map(f => f.altitudeFt).filter(finite);
    const minAlt = alts.length ? Math.min(...alts) : (plan.flight?.cruiseAltitudeFt ?? 32000);
    const maxAlt = alts.length ? Math.max(...alts) : (plan.flight?.cruiseAltitudeFt ?? 36000);
    const baseFl = Math.max(100, Math.round((minAlt - 4000) / 1000) * 10);
    const topFl = Math.min(450, Math.round((maxAlt + 4000) / 1000) * 10);
    const severity = maxShear >= 5 || maxVShear >= 8 ? 'severe' : 'moderate';
    catAreas.push({
      id: `ofp-cat:${rIdx}`,
      kind: 'cat',
      hazard: 'CAT',
      qualifier: severity === 'severe' ? 'SEV' : 'MOD',
      severity,
      fir: run[0].fir || '',
      series: `AREA ${rIdx + 1}`,
      baseFl,
      topFl,
      maxShear,
      maxVShear: maxVShear ? Math.round(maxVShear * 10) / 10 : null,
      waypoints: [run[0].ident, run.at(-1).ident].filter(Boolean).join(' – '),
      validFrom: null,
      validTo: null,
      movement: null,
      rawText: `OFP forecast wind shear (${maxShear ? `SHR ${maxShear}` : `${maxVShear.toFixed(1)} kt/1000ft`}) between ${run[0].ident || 'route'} and ${run.at(-1).ident || 'route'}.`,
      ring,
      source: 'SimBrief OFP Wind Shear',
    });
  }

  const jetStreams = buildJetStreams(fixes);
  const tropopause = buildTropopauseCallouts(fixes);

  return {
    cbAreas,
    catAreas,
    jetStreams,
    tropopause,
    otherHazards,
    sigwxChartUrl: plan.sigwxChartUrl ?? null,
    source: 'SimBrief OFP',
  };
}
