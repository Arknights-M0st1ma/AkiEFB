// Pure cartographic symbology (ICAO Annex 4), chart presets, zoom LOD, and 8-direction label decluttering.

export const CHART_PRESETS = Object.freeze({
  high: {
    label: 'High Enroute',
    layers: ['airports', 'vor', 'mora', 'fir', 'acc'],
    vfrLand: false,
  },
  low: {
    label: 'Low Enroute',
    layers: ['low', 'airports', 'vor', 'ndb', 'fixes', 'holdings', 'fir', 'tma', 'ctr', 'mora'],
    vfrLand: false,
  },
  terminal: {
    label: 'Terminal',
    layers: ['airports', 'vor', 'ndb', 'fixes', 'holdings', 'tma', 'ctr'],
    vfrLand: false,
  },
  vfr: {
    label: 'VFR',
    layers: ['airports', 'fixes', 'vor', 'ndb', 'fir', 'tma', 'ctr', 'mora'],
    vfrLand: true,
  },
});

export const DEFAULT_MAP_PRESET = 'high';

/** Fresh default Enroute MAP layer & overlay configuration when no user override is stored. */
export function createDefaultMapState() {
  return {
    preset: DEFAULT_MAP_PRESET,
    theme: 'day',
    layers: [...CHART_PRESETS[DEFAULT_MAP_PRESET].layers],
    sigwx: true,
    radar: true,
    vatsimCtr: false,
    track: true,
    rings: true,
    runwayFilter: true,
    runwayFilterMode: 'auto',
  };
}

export function matchChartPreset(enabledSet) {
  for (const [id, preset] of Object.entries(CHART_PRESETS)) {
    if (enabledSet.size === preset.layers.length && preset.layers.every(layer => enabledSet.has(layer))) {
      return id;
    }
  }
  return 'custom';
}

/** Legible zoom window for 1°×1° Grid MORA numerals (~64 px/deg at z=6.5, hiding clutter when zoomed out). */
export const MORA_ZOOM_MIN = 6.5;
export const MORA_ZOOM_MAX = 9.2;

export function chartLod(zoom, preset = 'high') {
  const terminalBias = preset === 'terminal' || preset === 'low' ? -0.6 : 0;
  return {
    showHighAirways: zoom >= 4.0,
    showLowAirways: zoom >= 5.0 + terminalBias,
    showAirwayLabels: zoom >= 4.8 + terminalBias,
    showAirwayArrows: zoom >= 5.2 + terminalBias,
    showAirwayMea: zoom >= 6.4 + terminalBias,
    showAirspaceFill: zoom >= 5.5,
    showAirspaceLabels: zoom >= 4.5,
    showAirspaceDetails: zoom >= 6.2 + terminalBias,
    showSua: zoom >= 4.6 + terminalBias,
    showMora: zoom >= MORA_ZOOM_MIN && zoom <= MORA_ZOOM_MAX,
    showHoldings: zoom >= 6.4 + terminalBias,
    showMissed: zoom >= 6.0,
    showMajorAirports: zoom >= 3.2,
    showMinorAirports: zoom >= 5.8 + terminalBias,
    showVor: zoom >= 4.0,
    showVorFreq: zoom >= 6.8 + terminalBias,
    showNdb: zoom >= 5.4 + terminalBias,
    showNdbFreq: zoom >= 7.2 + terminalBias,
    showHighFixes: zoom >= 6.0 + terminalBias,
    showAllFixes: zoom >= 7.4 + terminalBias,
    showFixLabels: zoom >= 7.0 + terminalBias,
    showLegBadges: zoom >= 4.8,
    showIlsFeather: zoom >= 5.8,
  };
}

/** Choose 3 clean concentric NM range rings appropriate for the current zoom and viewport size. */
export function rangeRingRadii(nmPerPixel, minViewportPx) {
  if (!Number.isFinite(nmPerPixel) || nmPerPixel <= 0 || !Number.isFinite(minViewportPx) || minViewportPx <= 0) return [];
  const maxNm = nmPerPixel * (minViewportPx * 0.42);
  const steps = [5, 10, 20, 25, 40, 50, 80, 100, 160, 200, 320, 400];
  let outer = steps[0];
  for (const s of steps) {
    if (s <= maxNm) outer = s;
  }
  const mid = outer / 2;
  const inner = outer / 4;
  return [inner, mid, outer].filter(nm => nm / nmPerPixel >= 26);
}

/** Generate 8 candidate center points around a point feature (N, NE, E, SE, S, SW, W, NW). */
export function eightDirectionAnchors(x, y, pad, width, height) {
  const hw = width / 2 + pad;
  const hh = height / 2 + pad;
  const dx = hw * 0.85;
  const dy = hh * 0.85;
  return [
    [x, y + hh],       // S (preferred below symbol)
    [x, y - hh],       // N
    [x + hw, y],       // E
    [x - hw, y],       // W
    [x + dx, y + dy],  // SE
    [x + dx, y - dy],  // NE
    [x - dx, y + dy],  // SW
    [x - dx, y - dy],  // NW
  ];
}

function segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

export function boxIntersectsSegment(box, [x1, y1, x2, y2], pad = 3) {
  const x0 = box.x0 - pad, y0 = box.y0 - pad, xMax = box.x1 + pad, yMax = box.y1 + pad;
  // Quick AABB reject
  if (Math.max(x1, x2) < x0 || Math.min(x1, x2) > xMax || Math.max(y1, y2) < y0 || Math.min(y1, y2) > yMax) {
    return false;
  }
  // Endpoint inside box
  if ((x1 >= x0 && x1 <= xMax && y1 >= y0 && y1 <= yMax) || (x2 >= x0 && x2 <= xMax && y2 >= y0 && y2 <= yMax)) {
    return true;
  }
  return segmentsCross(x1, y1, x2, y2, x0, y0, xMax, y0)
    || segmentsCross(x1, y1, x2, y2, xMax, y0, xMax, yMax)
    || segmentsCross(x1, y1, x2, y2, xMax, yMax, x0, yMax)
    || segmentsCross(x1, y1, x2, y2, x0, yMax, x0, y0);
}

/**
 * Priority-sorted spatial-hash label placer with 8-direction anchor probing,
 * active-route corridor protection, and obstacle avoidance (e.g., aircraft icon).
 */
export function placeChartLabels(candidates, measure, {
  width,
  height,
  margin = 3,
  corridor = [],
  obstacles = [],
  corridorPriority = 2,
} = {}) {
  const placed = [];
  const cells = new Map();
  const cell = 64;
  const keys = box => {
    const result = [];
    for (let x = Math.floor(box.x0 / cell); x <= Math.floor(box.x1 / cell); x++) {
      for (let y = Math.floor(box.y0 / cell); y <= Math.floor(box.y1 / cell); y++) result.push(`${x}:${y}`);
    }
    return result;
  };
  const register = box => {
    for (const key of keys(box)) {
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(box);
    }
  };
  for (const obs of obstacles) register(obs);

  const sameNames = new Map();
  for (const label of [...candidates].sort((a, b) => a.priority - b.priority)) {
    const size = measure(label);
    const name = `${label.kind}:${label.text}`;
    const nearby = sameNames.get(name) ?? [];
    const pad = label.anchorPad ?? 7;
    const anchorList = label.anchors
      ? label.anchors
      : label.pointAnchor
        ? (label.priority < 1
          ? [
            ...eightDirectionAnchors(label.x, label.y, pad, size.width, size.height),
            ...eightDirectionAnchors(label.x, label.y, pad + 16, size.width, size.height),
          ]
          : eightDirectionAnchors(label.x, label.y, pad, size.width, size.height))
        : [[label.x, label.y]];
    const avoidCorridor = corridor.length > 0 && label.priority >= corridorPriority;

    for (const [x, y] of anchorList) {
      const box = {
        x0: x - size.width / 2 - margin,
        y0: y - size.height / 2 - margin,
        x1: x + size.width / 2 + margin,
        y1: y + size.height / 2 + margin,
      };
      const strictBounds = Boolean(label.anchors || label.pointAnchor);
      if (strictBounds
        ? box.x0 < 2 || box.y0 < 2 || box.x1 > width - 2 || box.y1 > height - 2
        : box.x1 < 0 || box.y1 < 0 || box.x0 > width || box.y0 > height) continue;
      if (label.spacing && nearby.some(p => Math.hypot(p.x - x, p.y - y) < label.spacing)) continue;
      const boxKeys = keys(box);
      if (boxKeys.some(key => (cells.get(key) ?? []).some(other =>
        other.x0 < box.x1 && other.x1 > box.x0 && other.y0 < box.y1 && other.y1 > box.y0))) continue;
      if (avoidCorridor && corridor.some(seg => boxIntersectsSegment(box, seg, 4))) continue;

      register(box);
      if (label.spacing) {
        nearby.push({ x, y });
        sameNames.set(name, nearby);
      }
      placed.push({ ...label, x, y, box, size });
      break;
    }
  }
  return placed;
}

// ---------------------------------------------------------------- ICAO Annex 4 Vector Symbols

function hexPoints(x, y, r) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3;
    pts.push([x + Math.cos(a) * r, y + Math.sin(a) * r]);
  }
  return pts;
}

export function drawIcaoVor(ctx, x, y, kind, color, halo) {
  const r = 5.4;
  ctx.save();
  ctx.lineJoin = 'miter';
  ctx.lineCap = 'butt';

  if (kind === 'vordme') {
    const rx = r + 1.4, ry = r * 0.92 + 1.1;
    ctx.fillStyle = halo;
    ctx.fillRect(x - rx, y - ry, rx * 2, ry * 2);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(x - rx, y - ry, rx * 2, ry * 2);
  }

  const pts = hexPoints(x, y, r);
  ctx.beginPath();
  pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
  ctx.closePath();
  ctx.fillStyle = halo;
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  ctx.stroke();

  if (kind === 'vortac' || kind === 'tacan') {
    // ICAO VORTAC/TACAN: three filled external lobes on alternating faces (angles -120°, 0°, 120° rotated to top-left, top-right, bottom).
    ctx.fillStyle = color;
    for (const faceIdx of [1, 3, 5]) {
      const [ax, ay] = pts[faceIdx];
      const [bx, by] = pts[(faceIdx + 1) % 6];
      const mx = (ax + bx) / 2, my = (ay + by) / 2;
      const len = Math.hypot(mx - x, my - y) || 1;
      const ox = (mx - x) / len * 2.6, oy = (my - y) / len * 2.6;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.lineTo(bx + ox, by + oy);
      ctx.lineTo(ax + ox, ay + oy);
      ctx.closePath();
      ctx.fill();
    }
  }

  // Center dot
  ctx.beginPath();
  ctx.arc(x, y, 1.35, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

export function drawIcaoNdb(ctx, x, y, color, halo) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 6.2, 0, Math.PI * 2);
  ctx.fillStyle = halo;
  ctx.globalAlpha = 0.72;
  ctx.fill();
  ctx.globalAlpha = 1;

  ctx.strokeStyle = color;
  ctx.lineWidth = 1.15;
  ctx.setLineDash([1.4, 2.0]);
  ctx.beginPath();
  ctx.arc(x, y, 6.0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, 3.6, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.beginPath();
  ctx.arc(x, y, 1.4, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

export function drawIcaoWaypoint(ctx, x, y, { rnav = true, flyover = false, filled = false, radius = 4.2 }, color, halo) {
  ctx.save();
  if (flyover) {
    ctx.beginPath();
    ctx.arc(x, y, radius + 2.1, 0, Math.PI * 2);
    ctx.fillStyle = halo;
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }
  ctx.beginPath();
  if (rnav) {
    // ICAO 4-point concave RNAV star
    const outer = radius, inner = radius * 0.34;
    for (let i = 0; i < 8; i++) {
      const rad = i % 2 === 0 ? outer : inner;
      const a = i * Math.PI / 4 - Math.PI / 2;
      const px = x + Math.cos(a) * rad, py = y + Math.sin(a) * rad;
      if (i) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    }
    ctx.closePath();
  } else {
    // ICAO equilateral triangle reporting point
    for (let i = 0; i < 3; i++) {
      const a = i * 2 * Math.PI / 3 - Math.PI / 2;
      const px = x + Math.cos(a) * radius, py = y + Math.sin(a) * radius;
      if (i) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    }
    ctx.closePath();
  }
  ctx.fillStyle = filled ? color : halo;
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.15;
  ctx.stroke();
  ctx.restore();
}

export function drawIcaoAirport(ctx, x, y, meta, color, halo, bearing = 0) {
  const major = Boolean(meta?.ils || (meta?.rwyLenFt && meta.rwyLenFt >= 7000));
  const mil = Boolean(meta?.mil);
  const r = major ? 5.6 : 4.2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = halo;
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = major ? 1.55 : 1.15;
  ctx.stroke();

  if (mil) {
    ctx.beginPath();
    ctx.arc(x, y, r * 0.56, 0, Math.PI * 2);
    ctx.lineWidth = 1.1;
    ctx.stroke();
  } else {
    // Oriented runway centerline bar matching longest runway heading (defaults to NE/SW 45°).
    const hdg = Number.isFinite(meta?.rwyHdg) ? meta.rwyHdg : 45;
    const rad = (hdg - bearing - 90) * Math.PI / 180;
    const half = r * (major ? 1.25 : 0.85);
    const dx = Math.cos(rad) * half, dy = Math.sin(rad) * half;
    ctx.beginPath();
    ctx.moveTo(x - dx, y - dy);
    ctx.lineTo(x + dx, y + dy);
    ctx.lineWidth = major ? 1.7 : 1.25;
    ctx.stroke();
  }
  ctx.restore();
}

export function drawTocTodMarker(ctx, x, y, kind, color, halo) {
  // Small crisp curved climb/descent arrow beside a dot on the active route.
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 4.2, 0, Math.PI * 2);
  ctx.fillStyle = halo;
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(x, y, 1.7, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();

  // Tiny arrow tick indicating climb (up-right) or descent (down-right)
  ctx.beginPath();
  if (kind === 'TOC') {
    ctx.moveTo(x - 6, y + 4);
    ctx.lineTo(x, y - 2);
    ctx.lineTo(x + 7, y - 2);
  } else {
    ctx.moveTo(x - 7, y - 2);
    ctx.lineTo(x, y - 2);
    ctx.lineTo(x + 6, y + 4);
  }
  ctx.strokeStyle = halo;
  ctx.lineWidth = 3.2;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.restore();
}

// -------------------------------------------------- Phase 2: MORA, Airspace, Airways, Holdings & Hit-Testing

/** Split a Grid MORA value (in hundreds of feet, e.g. 147 -> 14,700 ft) into major/minor display parts. */
export function formatMoraParts(hundredsFt) {
  if (!Number.isFinite(hundredsFt) || hundredsFt <= 0 || hundredsFt >= 1000) return null;
  const rounded = Math.round(hundredsFt);
  const major = Math.floor(rounded / 10);
  const minor = rounded % 10;
  return { major: String(major), minor: String(minor), feet: rounded * 100, high: rounded >= 100 };
}

// Keep the textual limit for the inspector and route drawer. On SID/STAR
// labels, a bar above the number is a ceiling and one below is a floor.
export function procedureAltitudeRows(altitude) {
  if (!altitude) return [];
  const [code, first, second] = altitude;
  const row = (value, qualifier) => {
    const text = String(Math.round(value));
    return { text, limit: text + qualifier + ' ft', overline: qualifier !== 'A', underline: qualifier !== 'B' };
  };
  if (code === 'B' && second > 0) {
    return [row(Math.max(first, second), 'B'), row(Math.min(first, second), 'A')];
  }
  if (code === '+') return [row(first, 'A')];
  if (code === '-') return [row(first, 'B')];
  if (['A', '@', '=', '', ' ', null, undefined].includes(code)) return [row(first, '')];
  // Do not imply an exact altitude for unsupported descriptors.
  return [{ text: Math.round(first) + ' ft', limit: Math.round(first) + ' ft' }];
}

export function procedureSpeedRow(speed) {
  if (!speed || !Number.isFinite(speed[1]) || speed[1] <= 0) return null;
  const [type, value] = speed;
  const knots = Math.round(value);
  const prefix = type === '-' ? 'MAX' : type === '+' ? 'MIN' : 'AT';
  const suffix = type === '-' ? 'B' : type === '+' ? 'A' : '';
  return { text: `${prefix} ${knots} KT`, limit: `${knots}${suffix} kt` };
}

export function drawAltitudeBars(ctx, row, x, y, color, halo) {
  if (!row.overline && !row.underline) return;
  const half = ctx.measureText(row.text).width / 2 + 2;
  ctx.beginPath();
  for (const offset of [row.overline && -7, row.underline && 6]) {
    if (!offset) continue;
    ctx.moveTo(x - half, y + offset);
    ctx.lineTo(x + half, y + offset);
  }
  ctx.strokeStyle = halo;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.3;
  ctx.stroke();
}

export function formatAltitudeLimit(alt, type) {
  const t = String(type ?? '').toUpperCase();
  if (t === 'UL' || t === 'UNL' || (Number.isFinite(alt) && alt >= 99000)) return 'UNL';
  if (!Number.isFinite(alt)) return null;
  const rounded = Math.round(alt);
  if (rounded <= 0) return t === 'AGL' || t === 'SFC' ? 'GND' : 'MSL';
  if (t === 'FL' || (rounded >= 10000 && rounded % 500 === 0 && t !== 'AGL')) {
    return `FL${String(Math.round(rounded / 100)).padStart(3, '0')}`;
  }
  return t === 'AGL' ? `${rounded} AGL` : `${rounded}`;
}

export function formatAirspaceLimits(meta) {
  if (!meta) return null;
  const top = formatAltitudeLimit(meta.maxAlt, meta.maxType);
  const bot = formatAltitudeLimit(meta.minAlt, meta.minType);
  if (!top && !bot) return null;
  if (top && bot) return `${top} / ${bot}`;
  return top || bot;
}

export function formatAirwayMea(minAlt, maxAlt = null) {
  if (!Number.isFinite(minAlt) || minAlt <= 0) return null;
  const lo = minAlt >= 10000 && minAlt % 500 === 0
    ? `FL${String(Math.round(minAlt / 100)).padStart(3, '0')}`
    : `${Math.round(minAlt)}`;
  if (!Number.isFinite(maxAlt) || maxAlt <= 0 || maxAlt >= 99000) return lo;
  const hi = maxAlt >= 10000 && maxAlt % 500 === 0
    ? `FL${String(Math.round(maxAlt / 100)).padStart(3, '0')}`
    : `${Math.round(maxAlt)}`;
  return `${lo}–${hi}`;
}

/**
 * Build secondary label lines for an airway badge on the enroute map.
 * High airways show only the clean airway identifier (no MEA text) to keep enroute charts uncluttered;
 * low airways may still include MEA when zoomed in.
 */
export function airwayLabelDetails(kind, meta, { showMea = false } = {}) {
  if (kind === 'high' || !showMea || !meta?.minAlt) return [];
  const mea = formatAirwayMea(meta.minAlt);
  return mea ? [mea] : [];
}

export function suaCategory(type) {
  const t = String(type ?? '').toUpperCase();
  if (t === 'P') return { code: 'P', label: 'Prohibited', style: 'p' };
  if (t === 'R') return { code: 'R', label: 'Restricted', style: 'r' };
  if (t === 'DA' || t === 'D') return { code: 'D', label: 'Danger', style: 'd' };
  if (t === 'W') return { code: 'W', label: 'Warning', style: 'd' };
  if (t === 'M') return { code: 'MOA', label: 'MOA', style: 'd' };
  if (t === 'AL') return { code: 'A', label: 'Alert', style: 'd' };
  return { code: t || 'SUA', label: 'Special Use', style: 'd' };
}

export function formatCoord(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return '';
  const fmt = (val, pos, neg, padDeg) => {
    const hemi = val >= 0 ? pos : neg;
    const abs = Math.abs(val);
    const deg = Math.floor(abs);
    const min = (abs - deg) * 60;
    return `${String(deg).padStart(padDeg, '0')}°${min.toFixed(1).padStart(4, '0')}'${hemi}`;
  };
  return `${fmt(lat, 'N', 'S', 2)}  ${fmt(lon, 'E', 'W', 3)}`;
}

/** Draw a 1°×1° Grid MORA numeral using large thousands + superscript hundreds typography. */
export function drawMoraCell(ctx, x, y, hundredsFt, normalColor, highColor, halo, fontFamily) {
  const parts = formatMoraParts(hundredsFt);
  if (!parts) return;
  const color = parts.high ? highColor : normalColor;
  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  // Sized for comfortable at-a-glance cockpit readability (20 px major / 13 px superscript).
  const majorFont = `700 20px ${fontFamily}`;
  const minorFont = `700 13px ${fontFamily}`;
  ctx.font = majorFont;
  const majorW = ctx.measureText(parts.major).width;
  ctx.font = minorFont;
  const minorW = ctx.measureText(parts.minor).width;
  const startX = x - (majorW + minorW + 1.2) / 2;

  ctx.textAlign = 'left';
  ctx.globalAlpha = parts.high ? 0.74 : 0.60;
  ctx.strokeStyle = halo;
  ctx.lineWidth = 3.2;
  ctx.font = majorFont;
  ctx.strokeText(parts.major, startX, y);
  ctx.fillStyle = color;
  ctx.fillText(parts.major, startX, y);

  ctx.font = minorFont;
  ctx.strokeText(parts.minor, startX + majorW + 1.2, y - 5.2);
  ctx.fillText(parts.minor, startX + majorW + 1.2, y - 5.2);
  ctx.restore();
}

/** Draw a crisp one-way directional arrowhead along an airway segment ('F': from->to, 'B': to->from). */
export function drawAirwayArrow(ctx, x0, y0, x1, y1, dir, color) {
  if (dir !== 'F' && dir !== 'B') return;
  const dx = dir === 'F' ? x1 - x0 : x0 - x1;
  const dy = dir === 'F' ? y1 - y0 : y0 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 36) return;
  const angle = Math.atan2(dy, dx);
  // Place arrowhead at 30% along the segment so it stays clear of centered airway designator boxes.
  const t = 0.3;
  const ax = x0 + (x1 - x0) * t;
  const ay = y0 + (y1 - y0) * t;
  ctx.save();
  ctx.translate(ax, ay);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.85;
  ctx.beginPath();
  ctx.moveTo(4.5, 0);
  ctx.lineTo(-3.5, -2.8);
  ctx.lineTo(-2.2, 0);
  ctx.lineTo(-3.5, 2.8);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Draw an ICAO racetrack holding pattern anchored at the holding fix (x, y). */
export function drawHoldingPattern(ctx, x, y, { course, magVar = 0, turn = 'R', legPx = 22, bearing = 0 }, color, halo) {
  if (!Number.isFinite(course)) return;
  const trueInbound = (course + (Number.isFinite(magVar) ? magVar : 0)) * Math.PI / 180;
  // Canvas angle for inbound track vector (0° = North = -Y, 90° = East = +X)
  const inboundRad = trueInbound - bearing * Math.PI / 180 - Math.PI / 2;
  const clampedLeg = Math.max(14, Math.min(44, legPx));
  const radius = Math.max(5.5, clampedLeg * 0.32);
  // Standard right-hand holding turns to the right of the inbound track (+Y in local coords where +X is inbound).
  const side = turn === 'L' ? -1 : 1;

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(inboundRad);

  // Racetrack geometry: fix sits at (0, 0), inbound leg runs from (-L, 0) -> (0, 0).
  // After passing fix (0,0), aircraft turns `side` through 180° around (0, side*R) to outbound (0, 2*side*R),
  // flies outbound to (-L, 2*side*R), then turns 180° around (-L, side*R) back to (-L, 0).
  ctx.beginPath();
  ctx.moveTo(-clampedLeg, 0);
  ctx.lineTo(0, 0);
  ctx.arc(0, side * radius, radius, -side * Math.PI / 2, side * Math.PI / 2, side < 0);
  ctx.lineTo(-clampedLeg, 2 * side * radius);
  ctx.arc(-clampedLeg, side * radius, radius, side * Math.PI / 2, -side * Math.PI / 2, side < 0);
  ctx.closePath();

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = halo;
  ctx.lineWidth = 3.2;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.35;
  ctx.stroke();

  // Inbound direction arrowhead on the inbound leg pointing into the fix.
  const arrowX = -clampedLeg * 0.42;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(arrowX + 4, 0);
  ctx.lineTo(arrowX - 3, -2.8);
  ctx.lineTo(arrowX - 3, 2.8);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function pointToSegmentDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function pointInPolygon(px, py, ring) {
  if (!ring || ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    const intersects = ((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Sample an RF (Radius-to-Fix) or AF (DME Arc-to-Fix) circular procedure leg into smooth
 * [lon, lat] polyline points around arc.center in the published turn direction ('L' CCW / 'R' CW).
 */
export function sampleArcLeg(startLonLat, endLonLat, arc) {
  if (!startLonLat || !endLonLat || !arc?.center) return [startLonLat, endLonLat].filter(Boolean);
  const [cLon, cLat] = arc.center;
  if (!Number.isFinite(cLon) || !Number.isFinite(cLat)) return [startLonLat, endLonLat];
  const cosLat = Math.max(0.05, Math.cos(cLat * Math.PI / 180));
  const wrapDeltaLon = (lon, ref) => {
    let d = lon - ref;
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    return d;
  };
  const dx1 = wrapDeltaLon(startLonLat[0], cLon) * cosLat;
  const dy1 = startLonLat[1] - cLat;
  const dx2 = wrapDeltaLon(endLonLat[0], cLon) * cosLat;
  const dy2 = endLonLat[1] - cLat;
  const r1 = Math.hypot(dx1, dy1);
  const r2 = Math.hypot(dx2, dy2);
  if (r1 < 1e-5 || r2 < 1e-5) return [startLonLat, endLonLat];
  const ratio = Math.max(r1, r2) / Math.min(r1, r2);
  if (ratio > 1.35) return [startLonLat, endLonLat];

  const TWO_PI = Math.PI * 2;
  const a1 = Math.atan2(dy1, dx1);
  const a2 = Math.atan2(dy2, dx2);
  let delta;
  if (arc.turn === 'L') {
    delta = ((a2 - a1) % TWO_PI + TWO_PI) % TWO_PI;
  } else if (arc.turn === 'R') {
    delta = -(((a1 - a2) % TWO_PI + TWO_PI) % TWO_PI);
  } else {
    delta = ((a2 - a1 + Math.PI * 3) % TWO_PI) - Math.PI;
  }
  if (Math.abs(delta) < 1e-4 || Math.abs(delta) > TWO_PI - 0.05) return [startLonLat, endLonLat];

  const steps = Math.max(8, Math.min(48, Math.ceil(Math.abs(delta) / (Math.PI / 45))));
  const points = [startLonLat];
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const angle = a1 + delta * t;
    const radius = r1 + (r2 - r1) * t;
    let lon = cLon + (Math.cos(angle) * radius) / cosLat;
    if (lon > 180) lon -= 360;
    else if (lon < -180) lon += 360;
    const lat = cLat + Math.sin(angle) * radius;
    points.push([lon, lat]);
  }
  points.push(endLonLat);
  return points;
}

// -------------------------------------------------- Airport Runway Compatibility & Enroute Density Filter

const SUPER_AIRCRAFT = new Set(['A388', 'A380', '388', 'B748', '748', 'B74F', 'A225']);
const HEAVY_AIRCRAFT = new Set([
  'B77W', 'B77L', 'B772', 'B773', 'B778', 'B779', '77W', '77L', '772', '773',
  'B744', 'B742', 'B743', 'B74S', '744',
  'A359', 'A35K', '359', '35K', 'A346', 'A345', 'A343', 'A342', '346', '343',
  'A332', 'A333', 'A338', 'A339', '332', '333', '339',
  'B788', 'B789', 'B78X', '788', '789', '78X',
  'B763', 'B764', 'B762', '763', '764',
  'MD11', 'DC10', 'A306', 'A310', 'IL96', 'C17',
]);
const MEDIUM_AIRCRAFT = new Set([
  'A320', 'A20N', 'A321', 'A21N', 'A319', 'A19N', 'A318', '320', '321', '319',
  'B738', 'B739', 'B737', 'B736', 'B38M', 'B39M', 'B37M', '738', '739', '73H',
  'B752', 'B753', '752', '753',
  'BCS1', 'BCS3', 'A221', 'A223', 'E190', 'E195', 'E290', 'E295', 'CRJ9', 'CRJX', 'C919', 'MD82', 'MD83', 'MD88', 'B712',
]);

/** Resolve minimum runway compatibility thresholds from active aircraft ICAO or manual filter mode. */
export function aircraftRunwayProfile(aircraftCode, mode = 'auto') {
  const m = String(mode || 'auto').toLowerCase();
  if (m === 'heavy') {
    return { category: 'heavy', label: 'Heavy', minLengthFt: 8000, minWidthFt: 145, requireHard: true, aircraft: null };
  }
  if (m === 'medium') {
    return { category: 'medium', label: 'Medium', minLengthFt: 5500, minWidthFt: 95, requireHard: true, aircraft: null };
  }
  const code = String(aircraftCode ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/gu, '');
  if (SUPER_AIRCRAFT.has(code) || /^(?:A38|B748)/u.test(code)) {
    return { category: 'super', label: code || 'Super', minLengthFt: 9000, minWidthFt: 145, requireHard: true, aircraft: code || null };
  }
  if (HEAVY_AIRCRAFT.has(code) || /^(?:B77|B78|B74|B76|A35|A34|A33|MD11)/u.test(code)) {
    return { category: 'heavy', label: code || 'Heavy', minLengthFt: 8000, minWidthFt: 145, requireHard: true, aircraft: code || null };
  }
  if (MEDIUM_AIRCRAFT.has(code) || /^(?:A31[89]|A32|A20N|A21N|B73|B3[789]M|B75|BCS|E19|C919)/u.test(code)) {
    return { category: 'medium', label: code || 'Medium', minLengthFt: 5500, minWidthFt: 95, requireHard: true, aircraft: code || null };
  }
  // When no OFP aircraft is loaded yet in 'auto' mode, apply sensible airliner default (5,500 ft).
  if (!code) {
    return { category: 'default', label: 'Auto', minLengthFt: 5500, minWidthFt: 95, requireHard: true, aircraft: null };
  }
  return { category: 'regional', label: code, minLengthFt: 3500, minWidthFt: 75, requireHard: false, aircraft: code };
}

/** Decide whether an airport should render at the current zoom, preset, and runway compatibility filter. */
export function airportVisibleForFilter(ident, meta, {
  zoom = 5,
  preset = 'high',
  filterEnabled = true,
  profile = null,
  routeAirports = null,
  alternateAirports = null,
} = {}) {
  if (routeAirports?.has(ident) || alternateAirports?.has(ident)) return true;

  const len = Number.isFinite(meta?.rwyLenFt) ? meta.rwyLenFt : null;
  const wid = Number.isFinite(meta?.rwyWidFt) ? meta.rwyWidFt : null;
  const ils = Boolean(meta?.ils);

  // 1. Aircraft runway compatibility filter (when enabled)
  if (filterEnabled && profile) {
    if (len !== null && len < profile.minLengthFt) return false;
    if (wid !== null && wid > 0 && wid < profile.minWidthFt) return false;
    if (profile.requireHard && meta?.hard === false) return false;
    if (len === 0) return false;
  }

  // 2. Enroute zoom density thinning (keeps enroute maps uncluttered without hiding hubs)
  const isTerminal = preset === 'terminal' || preset === 'vfr';
  if (!isTerminal && zoom < 5.0) {
    // Broad enroute view: major international hubs only
    if (len !== null) return (len >= 9000 && ils) || len >= 10000;
    return ils;
  }
  if (!isTerminal && zoom < 6.4) {
    // Mid-enroute view: primary IFR airports
    if (len !== null) return len >= 7000 || (ils && len >= 5500);
    return ils;
  }
  if (zoom < 5.8) {
    if (len !== null) return len >= 5000 || ils;
  }
  return true;
}

// -------------------------------------------------- ICAO High/Mid-Level SIGWX Vector Symbology

function polygonSignedArea(points) {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    area += x0 * y1 - x1 * y0;
  }
  return area / 2;
}

/**
 * Draw an ICAO cumulonimbus (CB) area using outward-convex scalloped cloud-edge arcs
 * with subtle translucent fill and crisp cloud border.
 */
export function drawScallopedPolygon(ctx, points, color, { fillAlpha = 0.12, scallopSpan = 18 } = {}) {
  if (!Array.isArray(points) || points.length < 3) return;
  // In screen coordinates (+x right, +y down), signed area > 0 is clockwise; outward normal of edge (dx, dy) is (dy, -dx) for CW and (-dy, dx) for CCW.
  const cw = polygonSignedArea(points) >= 0;
  const outSign = cw ? 1 : -1;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 1) continue;
    const count = Math.max(1, Math.round(len / scallopSpan));
    const nx = (dy / len) * outSign;
    const ny = (-dx / len) * outSign;
    const bulge = Math.min(11, Math.max(4.5, (len / count) * 0.46));
    for (let k = 0; k < count; k++) {
      const t0 = k / count, t1 = (k + 1) / count, tm = (t0 + t1) / 2;
      const cx = x0 + dx * tm + nx * bulge;
      const cy = y0 + dy * tm + ny * bulge;
      const ex = x0 + dx * t1;
      const ey = y0 + dy * t1;
      ctx.quadraticCurveTo(cx, cy, ex, ey);
    }
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.globalAlpha = fillAlpha;
  ctx.fill('evenodd');
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = 'round';
  ctx.globalAlpha = 0.9;
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw an ICAO Clear Air Turbulence (CAT) area with crisp dashed perimeter and subtle
 * 45-degree diagonal hatch fill clipped inside the polygon.
 */
export function drawCatHatchPolygon(ctx, points, color, { fillAlpha = 0.06, hatchAlpha = 0.22, hatchStep = 9 } = {}) {
  if (!Array.isArray(points) || points.length < 3) return;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [px, py] of points) {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  const tracePoly = () => {
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
    ctx.closePath();
  };

  ctx.save();
  tracePoly();
  ctx.fillStyle = color;
  ctx.globalAlpha = fillAlpha;
  ctx.fill('evenodd');

  ctx.save();
  tracePoly();
  ctx.clip('evenodd');
  ctx.strokeStyle = color;
  ctx.lineWidth = 0.9;
  ctx.globalAlpha = hatchAlpha;
  ctx.beginPath();
  const h = maxY - minY;
  for (let x = minX - h; x <= maxX + hatchStep; x += hatchStep) {
    ctx.moveTo(x, maxY);
    ctx.lineTo(x + h, minY);
  }
  ctx.stroke();
  ctx.restore();

  tracePoly();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.45;
  ctx.setLineDash([7, 4]);
  ctx.globalAlpha = 0.88;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

/**
 * Draw a standard ICAO stacked CB callout box (e.g. OCNL / CB / 480 / ─── / XXX).
 */
export function drawSigwxCbCallout(ctx, x, y, { coverage = 'OCNL', cloudType = 'CB', topFl = 'XXX', baseFl = 'XXX' }, color, boxBg, font, monoFont) {
  ctx.save();
  const headFont = `700 9.5px ${font}`;
  const numFont = `700 10px ${monoFont}`;
  ctx.font = headFont;
  const w1 = ctx.measureText(coverage).width;
  const w2 = ctx.measureText(cloudType).width;
  ctx.font = numFont;
  const w3 = Math.max(ctx.measureText(topFl).width, ctx.measureText(baseFl).width);
  const bw = Math.ceil(Math.max(w1, w2, w3) + 12);
  const bh = 49;
  const bx = Math.round(x - bw / 2);
  const by = Math.round(y - bh / 2);

  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 3.5);
  else ctx.rect(bx, by, bw, bh);
  ctx.fillStyle = boxBg;
  ctx.globalAlpha = 0.93;
  ctx.fill();
  ctx.globalAlpha = 0.92;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.05;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.font = headFont;
  ctx.fillText(coverage, x, by + 8.5);
  ctx.fillText(cloudType, x, by + 18.5);
  ctx.font = numFont;
  ctx.fillText(topFl, x, by + 29);
  ctx.beginPath();
  ctx.moveTo(bx + 5, by + 35);
  ctx.lineTo(bx + bw - 5, by + 35);
  ctx.lineWidth = 0.9;
  ctx.stroke();
  ctx.fillText(baseFl, x, by + 42.5);
  ctx.restore();
}

/**
 * Draw a standard ICAO CAT callout box with vector turbulence chevron (^ MOD or ^^ SEV)
 * stacked above flight level bounds (topFl / ─── / baseFl).
 */
export function drawSigwxCatCallout(ctx, x, y, { severity = 'moderate', topFl = 'XXX', baseFl = 'XXX' }, color, boxBg, monoFont) {
  ctx.save();
  const numFont = `700 10px ${monoFont}`;
  ctx.font = numFont;
  const numW = Math.max(ctx.measureText(topFl).width, ctx.measureText(baseFl).width, 22);
  const bw = Math.ceil(numW + 14);
  const bh = 42;
  const bx = Math.round(x - bw / 2);
  const by = Math.round(y - bh / 2);

  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 3.5);
  else ctx.rect(bx, by, bw, bh);
  ctx.fillStyle = boxBg;
  ctx.globalAlpha = 0.93;
  ctx.fill();
  ctx.globalAlpha = 0.92;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.05;
  ctx.stroke();

  // Vector ICAO turbulence chevron symbol (^ moderate, ^^ severe).
  const symY = by + 10.5;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x - 7, symY + 2.5);
  ctx.lineTo(x, symY - 3.5);
  ctx.lineTo(x + 7, symY + 2.5);
  if (severity === 'severe') {
    ctx.moveTo(x - 5.5, symY - 1.5);
    ctx.lineTo(x, symY - 6.5);
    ctx.lineTo(x + 5.5, symY - 1.5);
  }
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.font = numFont;
  ctx.fillText(topFl, x, by + 22);
  ctx.beginPath();
  ctx.moveTo(bx + 5, by + 28);
  ctx.lineTo(bx + bw - 5, by + 28);
  ctx.lineWidth = 0.9;
  ctx.stroke();
  ctx.fillText(baseFl, x, by + 35);
  ctx.restore();
}

/**
 * Draw an authentic WMO / ICAO wind barb (50 kt filled triangles, 10 kt full ticks, 5 kt half tick).
 * Staff points into the wind origin (`windFromDeg`).
 */
export function drawIcaoWindBarb(ctx, x, y, windFromDeg, speedKt, color, { southernHemisphere = false, scale = 1 } = {}) {
  if (!Number.isFinite(windFromDeg) || !Number.isFinite(speedKt) || speedKt < 3) return;
  const rounded = Math.round(speedKt / 5) * 5;
  const pennants = Math.floor(rounded / 50);
  const fullBarbs = Math.floor((rounded % 50) / 10);
  const halfBarbs = Math.floor((rounded % 10) / 5);

  ctx.save();
  ctx.translate(x, y);
  // Rotate so -Y points toward `windFromDeg`.
  ctx.rotate((windFromDeg * Math.PI) / 180);
  ctx.scale(scale, scale);

  const side = southernHemisphere ? -1 : 1; // Northern hemisphere: barbs on left (-X when looking downwind = +X looking into wind)
  const staffLen = Math.max(24, 14 + pennants * 6.5 + (fullBarbs + halfBarbs) * 3.8);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Staff from origin (0, 0) outward to (0, -staffLen)
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, -staffLen);
  ctx.stroke();

  let cursor = -staffLen;
  const barbLen = 9.5;
  for (let p = 0; p < pennants; p++) {
    ctx.beginPath();
    ctx.moveTo(0, cursor);
    ctx.lineTo(side * barbLen, cursor - 2.2);
    ctx.lineTo(0, cursor + 4.8);
    ctx.closePath();
    ctx.fill();
    cursor += 6.4;
  }
  if (pennants > 0 && (fullBarbs > 0 || halfBarbs > 0)) cursor += 1.6;
  for (let b = 0; b < fullBarbs; b++) {
    ctx.beginPath();
    ctx.moveTo(0, cursor);
    ctx.lineTo(side * barbLen, cursor - 2.6);
    ctx.stroke();
    cursor += 3.8;
  }
  if (halfBarbs > 0) {
    ctx.beginPath();
    ctx.moveTo(0, cursor);
    ctx.lineTo(side * (barbLen * 0.52), cursor - 1.4);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Draw an ICAO Jet Stream core curve with smooth spline, downwind arrowheads,
 * ICAO wind barbs (50/10/5 kt), and inline flight-level callout tags.
 */
export function drawSigwxJetStream(ctx, points, barbs, { fl = null, maxSpeedKt = null }, color, water, boxBg, monoFont) {
  if (!Array.isArray(points) || points.length < 2) return;
  ctx.save();
  const traceJet = () => {
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    if (points.length === 2) {
      ctx.lineTo(points[1][0], points[1][1]);
    } else {
      for (let i = 1; i < points.length - 1; i++) {
        const mx = (points[i][0] + points[i + 1][0]) / 2;
        const my = (points[i][1] + points[i + 1][1]) / 2;
        ctx.quadraticCurveTo(points[i][0], points[i][1], mx, my);
      }
      const last = points.at(-1);
      ctx.lineTo(last[0], last[1]);
    }
  };

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  traceJet();
  ctx.strokeStyle = water;
  ctx.lineWidth = 4.6;
  ctx.globalAlpha = 0.72;
  ctx.stroke();
  traceJet();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.3;
  ctx.globalAlpha = 0.92;
  ctx.stroke();

  // Draw crisp filled arrowhead at downwind end of jet core.
  const pPrev = points[points.length - 2];
  const pEnd = points[points.length - 1];
  const headAngle = Math.atan2(pEnd[1] - pPrev[1], pEnd[0] - pPrev[0]);
  ctx.save();
  ctx.translate(pEnd[0], pEnd[1]);
  ctx.rotate(headAngle);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(5, 0);
  ctx.lineTo(-7, -4.5);
  ctx.lineTo(-4.5, 0);
  ctx.lineTo(-7, 4.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Draw ICAO wind barbs and FL tag along the jet stream.
  for (const barb of barbs ?? []) {
    drawIcaoWindBarb(ctx, barb.x, barb.y, barb.directionDeg, barb.speedKt, color, {
      southernHemisphere: barb.lat < 0,
      scale: 0.92,
    });
  }

  const midPt = points[Math.floor(points.length / 2)];
  const tagText = fl ? `FL${String(fl).padStart(3, '0')}` : maxSpeedKt ? `${maxSpeedKt}KT` : '';
  if (midPt && tagText) {
    ctx.font = `700 10px ${monoFont}`;
    const tw = ctx.measureText(tagText).width;
    const bw = Math.ceil(tw + 10);
    const bh = 16;
    const bx = Math.round(midPt[0] - bw / 2);
    const by = Math.round(midPt[1] - bh / 2);
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 3);
    else ctx.rect(bx, by, bw, bh);
    ctx.fillStyle = boxBg;
    ctx.globalAlpha = 0.94;
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.05;
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    ctx.fillText(tagText, midPt[0], midPt[1] + 0.5);
  }
  ctx.restore();
}

/**
 * Draw a standard ICAO boxed 3-digit Tropopause height callout (e.g. [440]).
 */
export function drawSigwxTropopauseBox(ctx, x, y, fl, color, boxBg, monoFont) {
  if (!Number.isFinite(fl)) return;
  const text = String(Math.round(fl)).padStart(3, '0');
  ctx.save();
  ctx.font = `700 10px ${monoFont}`;
  const tw = ctx.measureText(text).width;
  const bw = Math.ceil(tw + 10);
  const bh = 16;
  const bx = Math.round(x - bw / 2);
  const by = Math.round(y - bh / 2);
  ctx.fillStyle = boxBg;
  ctx.globalAlpha = 0.92;
  ctx.fillRect(bx, by, bw, bh);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.05;
  ctx.strokeRect(bx, by, bw, bh);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, x, y + 0.5);
  ctx.restore();
}
