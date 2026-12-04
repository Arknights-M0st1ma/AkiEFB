// Pure cartographic symbology (ICAO Annex 4), chart presets, zoom LOD, and 8-direction label decluttering.

export const CHART_PRESETS = Object.freeze({
  high: {
    label: 'High Enroute',
    layers: ['high', 'airports', 'vor', 'fir', 'acc'],
    vfrLand: false,
  },
  low: {
    label: 'Low Enroute',
    layers: ['low', 'airports', 'vor', 'ndb', 'fixes', 'fir', 'tma', 'ctr'],
    vfrLand: false,
  },
  terminal: {
    label: 'Terminal',
    layers: ['airports', 'vor', 'ndb', 'fixes', 'tma', 'ctr'],
    vfrLand: false,
  },
  vfr: {
    label: 'VFR',
    layers: ['airports', 'fixes', 'vor', 'ndb', 'fir', 'tma', 'ctr'],
    vfrLand: true,
  },
});

export function matchChartPreset(enabledSet) {
  for (const [id, preset] of Object.entries(CHART_PRESETS)) {
    if (enabledSet.size === preset.layers.length && preset.layers.every(layer => enabledSet.has(layer))) {
      return id;
    }
  }
  return 'custom';
}

export function chartLod(zoom, preset = 'high') {
  const terminalBias = preset === 'terminal' || preset === 'low' ? -0.6 : 0;
  return {
    showHighAirways: zoom >= 4.0,
    showLowAirways: zoom >= 5.0 + terminalBias,
    showAirwayLabels: zoom >= 4.8 + terminalBias,
    showAirspaceFill: zoom >= 5.5,
    showAirspaceLabels: zoom >= 4.5,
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
      placed.push({ ...label, x, y });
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

export function drawIcaoAirport(ctx, x, y, meta, color, halo) {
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
    const rad = (hdg - 90) * Math.PI / 180;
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
