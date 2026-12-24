import { TILE, createFollowCamera, mapRotation, project, unproject, wrapNear } from '/map-projection.js';
import { bindMapGestures } from '/map-gestures.js';
import { createChartBasemap } from '/chart-basemap.js';
import { createChartPointIndex } from '/chart-density.js';
import { routeProgress } from '/route-progress.js';
import { chartProgress } from '/chart-waypoints.js';
import { aircraftZoom, appendTrackDelta, easeAircraftZoom } from '/chart-flight.js';
import { isTrafficOnGround } from '/vatsim-client.js';
import { paintTraffic, trafficKey, trafficTagAt, trafficTargets } from '/traffic-display.js';
import { paletteFor } from '/map-palette.js';
import {
  airwayLabelDetails,
  chartLod,
  drawAltitudeBars,
  drawAirwayArrow,
  drawCatHatchPolygon,
  drawHoldingPattern,
  drawIcaoAirport,
  drawIcaoNdb,
  drawIcaoVor,
  drawIcaoWaypoint,
  drawMoraCell,
  drawScallopedPolygon,
  drawSigwxCatCallout,
  drawSigwxCbCallout,
  drawSigwxJetStream,
  drawSigwxTropopauseBox,
  drawTocTodMarker,
  formatAirspaceLimits,
  placeChartLabels,
  pointInPolygon,
  pointToSegmentDist,
  procedureAltitudeRows,
  procedureSpeedRow,
  rangeRingRadii,
  sampleArcLeg,
  suaCategory,
} from '/chart-symbology.js';
import { formatIcaoFl } from '/sigwx-model.js';

const WORLD = { lat: 29, lon: 120, zoom: 3 };
const MIN_ZOOM = 1, MAX_ZOOM = 12;
const finite = Number.isFinite;
const chartFont = '"Bahnschrift", "DIN Alternate", "Roboto Condensed", "Arial Narrow", "EFB Sans", sans-serif';
const monoFont = '"EFB Mono", "Bahnschrift", ui-monospace, monospace';
const clampZoom = zoom => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
const airspaceDashes = { fir: [10, 5], acc: [5, 4], tma: [], ctr: [2, 3], sua: [5, 3] };
const procedureContinuations = new Set(['sid:transition', 'transition:star', 'approach-transition:approach']);
export const aircraftSymbols = {
  jet: { label: 'Jet', path: 'M0-13C2-13 2.2-10 2.2-7V-3L12 3V6L2.2 3V8L6 11V13L0 11-6 13V11L-2.2 8V3L-12 6V3L-2.2-3V-7C-2.2-10-2-13 0-13Z' },
  arrow: { label: 'Arrow', path: 'M0-13 10.5 10 0 5.5-10.5 10ZM0-5-4.5 5 0 3.1 4.5 5Z' },
  target: { label: 'Target', path: 'M0-14A14 14 0 1 0 0 14 14 14 0 1 0 0-14ZM0-11A11 11 0 1 0 0 11 11 11 0 1 0 0-11ZM0-9 6.5 7 0 4-6.5 7Z' },
};
const aircraftPaths = Object.fromEntries(Object.entries(aircraftSymbols).map(([name, symbol]) => [name, new Path2D(symbol.path)]));

export function procedureLimits(leg, altitudes = procedureAltitudeRows(leg.altitude), speed = procedureSpeedRow(leg.speed)) {
  const lines = altitudes.map(row => row.limit).reverse();
  if (speed) lines.push(speed.limit);
  return lines;
}

function tocTodKind(ident) {
  const s = String(ident ?? '').trim().toUpperCase();
  if (s === 'TOC' || s === 'T/C') return 'TOC';
  if (s === 'TOD' || s === 'T/D') return 'TOD';
  return null;
}

export function createChartMap({ box, base, canvas, panel, scale, onView, onTransform, onSettle, onFollow, onHeading, onInspect,
  onWaypointTap, onWaypointMove, onGestureStart }) {
  const ctx = canvas.getContext('2d');
  let execution, directFix;
  const projectPoint = point => screen(wrapNear(point.lon, view.lon), point.lat);
  const positionWaypoint = () => onWaypointMove?.(projectPoint, width, height, aircraft);
  const skipped = index => index != null && !!execution?.route?.skipped?.[index];
  const replacedLeg = index => index != null && (skipped(index) || execution?.route?.direct?.targetIndex === index);
  const drawBase = createChartBasemap(base);
  let view = { ...WORLD }, route = [], terminals = {}, alternates = [], selected = null, inspected = null, layers = {}, enabled = new Set();
  let preset = 'high';
  let width = 0, height = 0, center, labelCandidates, routeCorridor, hitFeatures, sigwxCallouts;
  let fitOnResize = true;
  let aircraft = null, aircraftStyle = 'jet', lastLayerView;
  const camera = createFollowCamera(onFollow);
  let headingUp = false, headingActive = false, bearing = 0, rotation = mapRotation();
  let zoomFrame = null, zoomTime = 0;
  let trackSegments = [], showTrack = true, showRings = true;
  let airportFilter = { enabled: true, mode: 'auto', aircraft: null };
  let pointIndex = createChartPointIndex(), flightAirports = new Map();
  let trafficList = [];
  let vatsimCtrSectors = [], showVatsimCtr = false;
  let sigwxBundle = null, showSigwx = true;

  const currentView = () => ({ ...view, bearing });

  function trueHeading() {
    const degrees = aircraft?.heading;
    return finite(degrees) && degrees >= 0 && degrees <= 360 ? degrees % 360 : null;
  }

  function updateHeading(modeChanged = false) {
    const heading = trueHeading();
    const active = headingUp && heading != null;
    const next = active ? heading : 0;
    if (modeChanged || active !== headingActive) {
      headingActive = active;
      onHeading?.(headingUp, active);
    }
    if (bearing === next) return false;
    bearing = next;
    rotation = mapRotation(bearing);
    return true;
  }

  // Rotate positions, not the label canvas. Drawing and tap targets share this projection.
  function screen(lon, lat) {
    const at = project(lat, lon, view.zoom);
    const [dx, dy] = rotation.toScreen(at.x - center.x, at.y - center.y);
    return [dx + width / 2, dy + height / 2];
  }
  function sequence(points) {
    let previous = view.lon;
    return points.map(([lon, lat]) => screen(previous = wrapNear(lon, previous), lat));
  }
  function addLine(path, points) {
    for (const [i, [x, y]] of points.entries()) {
      if (i) path.lineTo(x, y);
      else path.moveTo(x, y);
    }
  }
  function addLabel(kind, text, [x, y], color, priority, spacing = 0, options) {
    if (text && (options?.anchors || options?.pointAnchor || (x > 10 && x < width - 10 && y > 8 && y < height - 8))) {
      labelCandidates.push({ kind, text, x, y, color, priority, spacing, ...options });
    }
  }
  function basemap() {
    const zoomScale = 2 ** view.zoom;
    const left = (center.x - width / 2) / zoomScale, top = (center.y - height / 2) / zoomScale;
    drawBase(left, top, width / zoomScale, height / zoomScale, view.zoom, bearing);
  }
  function bounds(padding = 0, viewportWidth = width, viewportHeight = height) {
    const projection = project(view.lat, view.lon, view.zoom);
    const extent = rotation.extent(viewportWidth, viewportHeight);
    const w = extent.width * (1 + padding) / 2, h = extent.height * (1 + padding) / 2;
    const nw = unproject(projection.x - w, projection.y - h, view.zoom);
    const se = unproject(projection.x + w, projection.y + h, view.zoom);
    const span = Math.max(0.001, Math.min(360, se.lon - nw.lon));
    let west = span >= 360 ? -180 : ((nw.lon + 180) % 360 + 360) % 360 - 180;
    if (west >= 180) west = -180;
    const east = span >= 360 ? 180 : Math.min(west + 360, west + span);
    const south = Math.max(-90, Math.min(89.99, se.lat));
    const north = Math.min(90, Math.max(south + 0.001, nw.lat));
    return { west, east, south, north };
  }
  function grid(color) {
    const { west, east, south, north } = bounds();
    const step = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60].find(n => n >= (east - west) * 100 / width) ?? 60;
    const gridPath = new Path2D();
    const start = wrapNear(west, view.lon - (east - west) / 2);
    for (let lon = Math.ceil(start / step) * step; lon < start + east - west; lon += step) {
      addLine(gridPath, [screen(lon, south), screen(lon, north)]);
    }
    for (let lat = Math.ceil(south / step) * step; lat < north; lat += step) {
      addLine(gridPath, [screen(start, lat), screen(start + east - west, lat)]);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 0.65;
    ctx.stroke(gridPath);
  }
  function drawMora(normalColor, highColor, water, lod) {
    if (!lod.showMora) return;
    const cells = layers.mora ?? [];
    for (const [lon, lat, val] of cells) {
      const [x, y] = screen(wrapNear(lon + 0.5, view.lon), lat + 0.5);
      if (x < -16 || x > width + 16 || y < -16 || y > height + 16) continue;
      drawMoraCell(ctx, x, y, val, normalColor, highColor, water, chartFont);
    }
  }
  // A traffic update doesn't change the projection. Keep just the last projection
  // per ring, with the same lifetime as its layer data. Styles remain live.
  const airspacePaths = new WeakMap();
  function airspaceGeometry(points) {
    const cached = airspacePaths.get(points);
    if (cached && cached.lat === view.lat && cached.lon === view.lon && cached.zoom === view.zoom &&
        cached.width === width && cached.height === height && cached.bearing === bearing) return cached;
    const at = sequence(points);
    const outline = new Path2D();
    // Build the hit bounds and label anchor while tracing the path on a cache miss.
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, anchor;
    for (let i = 0; i < at.length; i++) {
      const x = at[i][0], y = at[i][1];
      if (i) outline.lineTo(x, y);
      else outline.moveTo(x, y);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (!anchor && x > 28 && x < width - 28 && y > 54 && y < height - 14) anchor = at[i];
    }
    outline.closePath();
    const bounds = [minX, minY, maxX, maxY];
    const geometry = { lat: view.lat, lon: view.lon, zoom: view.zoom, width, height, bearing, at, outline, bounds, anchor };
    airspacePaths.set(points, geometry);
    return geometry;
  }
  function drawAirspace(kind, colorFn, lod) {
    if (kind === 'sua' && !lod.showSua) return;
    for (const row of layers[kind] ?? []) {
      const [name, type, points, meta] = row;
      const sua = kind === 'sua' ? suaCategory(type) : null;
      const color = sua ? colorFn(`sua-${sua.style}`) : colorFn(kind);
      const { at, outline, bounds, anchor } = airspaceGeometry(points);

      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = kind === 'fir' || kind === 'acc' ? 1.45 : sua?.style === 'p' ? 1.4 : 1.1;
      ctx.setLineDash(sua?.style === 'p' ? [] : airspaceDashes[kind]);

      if ((kind === 'tma' || kind === 'ctr' || kind === 'sua') && lod.showAirspaceFill) {
        ctx.globalAlpha = kind === 'sua' ? (sua?.style === 'p' ? 0.12 : 0.08) : 0.05;
        ctx.fill(outline, 'evenodd');
      }
      ctx.globalAlpha = kind === 'fir' ? .75 : kind === 'sua' ? .88 : .82;
      ctx.stroke(outline);

      // Track polygon for Tap-to-Inspect (with bounding-box area so smaller specific airspaces win over FIRs).
      const [minX, minY, maxX, maxY] = bounds;
      if (maxX >= 0 && minX <= width && maxY >= 0 && minY <= height) {
        hitFeatures.polygons.push({
          ring: at,
          bounds,
          area: Math.max(1, (maxX - minX) * (maxY - minY)),
          feature: { kind: 'airspace', layer: kind, name, type, meta },
        });
      }

      if (lod.showAirspaceLabels && anchor) {
        const displayTitle = sua?.code && meta?.desig
          ? `${sua.code}-${meta.desig}`
          : sua ? `${sua.code} ${name}` : name;
        const details = [];
        if (lod.showAirspaceDetails && meta) {
          const limits = formatAirspaceLimits(meta);
          if (limits) details.push(limits);
          if (meta.comFreq) details.push(meta.comType ? `${meta.comFreq} ${meta.comType}` : meta.comFreq);
        }
        addLabel(kind, displayTitle, [anchor[0], anchor[1] - 8], color, kind === 'sua' ? 2.5 : 2.8, 175, { details });
      }
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }
  function polygonCentroidAndBounds(pts) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, sumX = 0, sumY = 0;
    for (const [px, py] of pts) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      sumX += px;
      sumY += py;
    }
    return { bounds: [minX, minY, maxX, maxY], cx: sumX / pts.length, cy: sumY / pts.length };
  }
  function pickCalloutAnchor(pts, cx, cy, halfW, halfH, usedBoxes) {
    const candidates = [[cx, cy]];
    // Also consider points inset 55% from centroid toward each polygon vertex to step clear of route lines.
    for (const [vx, vy] of pts) {
      candidates.push([cx + (vx - cx) * 0.52, cy + (vy - cy) * 0.52]);
    }
    let best = null, bestScore = -Infinity;
    for (const [ax, ay] of candidates) {
      if (ax < halfW + 12 || ax > width - halfW - 12 || ay < halfH + 46 || ay > height - halfH - 46) continue;
      let minRouteDist = 999;
      for (const [x0, y0, x1, y1] of routeCorridor) {
        const d = pointToSegmentDist(ax, ay, x0, y0, x1, y1);
        if (d < minRouteDist) minRouteDist = d;
      }
      const overlaps = usedBoxes.some(b =>
        ax + halfW + 4 > b.x0 && ax - halfW - 4 < b.x1 && ay + halfH + 4 > b.y0 && ay - halfH - 4 < b.y1);
      const score = Math.min(minRouteDist, 70) - (overlaps ? 120 : 0);
      if (score > bestScore) { bestScore = score; best = [ax, ay]; }
    }
    return best;
  }
  /**
   * Render non-SIGMET upper-air SIGWX forecast overlays on the aeronautical MAP canvas:
   *  - Navlog wind-shear CAT corridors (excluding SIGMET-sourced turbulence polygons)
   *  - Jet stream core curves & ICAO wind barbs
   *  - Tropopause height callouts
   *
   * Separation of responsibility (MAP vs. WX):
   * SIGMET hazard polygons (convective/CB SIGMETs, TURB SIGMETs, ICE/VA/IFR SIGMETs) are
   * intentionally DISABLED on the MAP view so advisory polygons do not obscure airways,
   * navaids, airspace boundaries, or terminal procedures. Active SIGMETs are fetched,
   * filtered, rendered, and inspected exclusively as an overlay on the WX page
   * (`public/wx-ui.js` and `public/wx-map.js`).
   */
  function drawSigwx(colorFn, water, boxBg) {
    if (!showSigwx || !sigwxBundle) return;
    const { catAreas = [], jetStreams = [], tropopause = [] } = sigwxBundle;
    const isSigmetItem = item => /SIGMET/iu.test(item?.source ?? '') || String(item?.id ?? '').startsWith('ofp-sig:');

    // 1. Navlog wind-shear CAT (Clear Air Turbulence) — dashed outline + 45° diagonal hatch.
    //    Any SIGMET-sourced turbulence polygons are explicitly skipped on MAP (rendered in WX).
    const catColor = colorFn('sigwx-cat') || colorFn('sigwx-turb') || '#c8d6e6';
    for (const cat of catAreas) {
      if (isSigmetItem(cat)) continue;
      const at = sequence(cat.ring);
      if (at.length < 3) continue;
      const { bounds: b, cx, cy } = polygonCentroidAndBounds(at);
      if (b[2] < -20 || b[0] > width + 20 || b[3] < -20 || b[1] > height + 20) continue;
      drawCatHatchPolygon(ctx, at, catColor);
      hitFeatures.polygons.push({
        ring: at,
        bounds: b,
        area: Math.max(1, (b[2] - b[0]) * (b[3] - b[1])),
        feature: { kind: 'sigwx', meta: cat },
      });
      if ((b[2] - b[0]) >= 34 && (b[3] - b[1]) >= 24) {
        sigwxCallouts.push({
          type: 'cat', pts: at, cx, cy, halfW: 22, halfH: 22, color: catColor, boxBg,
          meta: cat,
          params: { severity: cat.severity, topFl: formatIcaoFl(cat.topFl), baseFl: formatIcaoFl(cat.baseFl) },
        });
      }
    }

    // 2. SIGMET polygons (CB/TS convective advisories and ICE/VA/IFR hazards) are intentionally
    //    NOT rendered on MAP. They belong exclusively to the WX page overlay (`public/wx-map.js`).

    // 3. Jet Streams — smooth core curves with arrowheads and ICAO wind barbs (50/10/5 kt).
    const jetColor = colorFn('sigwx-jet') || '#7cc7ff';
    for (const jet of jetStreams) {
      const pts = sequence(jet.points);
      if (pts.length < 2) continue;
      const barbs = (jet.barbs ?? []).map(b => {
        const [bx, by] = screen(wrapNear(b.lon, view.lon), b.lat);
        return { ...b, x: bx, y: by, directionDeg: finite(b.directionDeg) ? b.directionDeg - bearing : null };
      }).filter(b => b.x > -30 && b.x < width + 30 && b.y > -30 && b.y < height + 30);
      // Pass fl: null here; FL tag is placed cleanly on the foreground callout pass with collision avoidance.
      drawSigwxJetStream(ctx, pts, barbs, { fl: null, maxSpeedKt: null }, jetColor, water, boxBg, monoFont);
      for (let i = 1; i < pts.length; i++) {
        const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
        if (Math.max(x0, x1) >= 0 && Math.min(x0, x1) <= width && Math.max(y0, y1) >= 0 && Math.min(y0, y1) <= height) {
          hitFeatures.segments.push({ x0, y0, x1, y1, feature: { kind: 'sigwx', meta: { ...jet, kind: 'jet', source: 'SimBrief OFP Jet Stream' } } });
        }
      }
      const tagText = jet.fl ? `FL${String(jet.fl).padStart(3, '0')}` : jet.maxSpeedKt ? `${jet.maxSpeedKt}KT` : '';
      if (tagText) {
        const idx = Math.max(1, Math.min(pts.length - 2, Math.floor(pts.length * 0.35)));
        sigwxCallouts.push({
          type: 'jet', pts, cx: pts[idx][0], cy: pts[idx][1] - 14, halfW: 24, halfH: 10, color: jetColor, boxBg,
          meta: { ...jet, kind: 'jet', source: 'SimBrief OFP Jet Stream' },
          tagText,
        });
      }
    }

    // 5. Tropopause Height Callouts — scheduled on foreground pass with obstacle avoidance.
    const tropoColor = colorFn('sigwx-tropo') || '#b7cbe0';
    for (const tr of tropopause) {
      const [tx, ty] = screen(wrapNear(tr.lon, view.lon), tr.lat);
      if (tx < 26 || tx > width - 26 || ty < 48 || ty > height - 48) continue;
      sigwxCallouts.push({
        type: 'tropo', pts: [[tx, ty]], cx: tx, cy: ty, halfW: 18, halfH: 10, color: tropoColor, boxBg,
        meta: { ...tr, kind: 'tropopause', source: 'SimBrief OFP Tropopause' },
        fl: tr.fl, lon: tr.lon, lat: tr.lat,
      });
    }
  }
  function layoutSigwxCallouts(obstacles) {
    const placed = [];
    for (const item of sigwxCallouts) {
      const anchor = item.type === 'cb' || item.type === 'cat'
        ? pickCalloutAnchor(item.pts, item.cx, item.cy, item.halfW, item.halfH, obstacles)
        : (obstacles.some(b => item.cx + item.halfW + 4 > b.x0 && item.cx - item.halfW - 4 < b.x1 && item.cy + item.halfH + 4 > b.y0 && item.cy - item.halfH - 4 < b.y1)
          ? null : [item.cx, item.cy]);
      if (!anchor) continue;
      const [ax, ay] = anchor;
      obstacles.push({ x0: ax - item.halfW - 3, y0: ay - item.halfH - 3, x1: ax + item.halfW + 3, y1: ay + item.halfH + 3 });
      hitFeatures.points.push({
        x: ax, y: ay, priority: 1.35,
        feature: { kind: 'sigwx', lon: item.lon, lat: item.lat, meta: item.meta },
      });
      placed.push({ ...item, ax, ay });
    }
    return placed;
  }
  function drawSigwxCallouts(placed) {
    for (const item of placed) {
      if (item.type === 'cb') {
        drawSigwxCbCallout(ctx, item.ax, item.ay, item.params, item.color, item.boxBg, chartFont, monoFont);
      } else if (item.type === 'cat') {
        drawSigwxCatCallout(ctx, item.ax, item.ay, item.params, item.color, item.boxBg, monoFont);
      } else if (item.type === 'tropo') {
        drawSigwxTropopauseBox(ctx, item.ax, item.ay, item.fl, item.color, item.boxBg, monoFont);
      } else if (item.type === 'jet') {
        ctx.save();
        ctx.font = `700 10px ${monoFont}`;
        const tw = ctx.measureText(item.tagText).width;
        const bw = Math.ceil(tw + 10), bh = 16;
        const bx = Math.round(item.ax - bw / 2), by = Math.round(item.ay - bh / 2);
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 3);
        else ctx.rect(bx, by, bw, bh);
        ctx.fillStyle = item.boxBg;
        ctx.globalAlpha = 0.94;
        ctx.fill();
        ctx.strokeStyle = item.color;
        ctx.lineWidth = 1.05;
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = item.color;
        ctx.fillText(item.tagText, item.ax, item.ay + 0.5);
        ctx.restore();
      }
    }
  }
  function drawAirways(kind, color, seen, lod) {
    if (kind === 'high' && !lod.showHighAirways) return;
    if (kind === 'low' && !lod.showLowAirways) return;
    const paths = new Path2D();
    const arrows = [];
    for (const row of layers[kind] ?? []) {
      const [ident, a, b, meta] = row;
      if (![...a, ...b].every(finite)) continue;
      const key = [ident, a, b].join(':');
      if (seen.has(key)) continue;
      seen.add(key);
      const at = sequence([a, b]);
      const [[x, y], [nextX, nextY]] = at;
      addLine(paths, at);

      if ((Math.max(x, nextX) >= 0 && Math.min(x, nextX) <= width)
          && (Math.max(y, nextY) >= 0 && Math.min(y, nextY) <= height)) {
        hitFeatures.segments.push({
          x0: x, y0: y, x1: nextX, y1: nextY,
          feature: { kind: 'airway', layer: kind, ident, meta },
        });
      }

      const segLen = Math.hypot(nextX - x, nextY - y);
      if (lod.showAirwayArrows && meta && (meta.dir === 'F' || meta.dir === 'B') && segLen >= 36) {
        arrows.push([x, y, nextX, nextY, meta.dir]);
      }
      if (lod.showAirwayLabels && segLen >= 26) {
        const details = airwayLabelDetails(kind, meta, { showMea: lod.showAirwayMea });
        addLabel(kind, ident, [(x + nextX) / 2, (y + nextY) / 2], color, 4.2, 130, {
          boxed: true, compact: true, details,
        });
      }
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = kind === 'high' ? 0.9 : 0.8;
    ctx.globalAlpha = .68;
    ctx.setLineDash(kind === 'high' ? [6, 3] : []);
    ctx.stroke(paths);
    ctx.setLineDash([]);
    for (const [x0, y0, x1, y1, dir] of arrows) {
      drawAirwayArrow(ctx, x0, y0, x1, y1, dir, color);
    }
    ctx.globalAlpha = 1;
  }
  function drawHoldings(color, water, lod, nmPerPixel) {
    if (!lod.showHoldings) return;
    for (const [ident, [lon, lat], meta] of layers.holdings ?? []) {
      const [x, y] = screen(wrapNear(lon, view.lon), lat);
      if (x < -48 || x > width + 48 || y < -48 || y > height + 48) continue;
      const legNm = meta?.legNm || (meta?.legMin ? meta.legMin * 3.5 : 4.5);
      const legPx = legNm / nmPerPixel;
      drawHoldingPattern(ctx, x, y, {
        course: meta?.course, bearing,
        magVar: meta?.magVar ?? 0,
        turn: meta?.turn ?? 'R',
        legPx,
      }, color, water);
      hitFeatures.points.push({
        x, y, priority: 2.2,
        feature: { kind: 'holding', ident, lon, lat, meta },
      });
      const details = [];
      if (Number.isFinite(meta?.course)) {
        const crs = `${String(meta.course % 360 || 360).padStart(3, '0')}° ${meta.turn || 'R'}`;
        details.push(meta.minAlt ? `${crs} · ${meta.minAlt}+` : crs);
      }
      addLabel('holding', ident, [x, y], color, 3.1, 70, {
        pointAnchor: true, anchorPad: 9, details, compact: true,
      });
    }
  }
  function drawPoints(kind, rows, color, water, lod) {
    if (kind === 'fixes' && !lod.showHighFixes) return;
    for (const row of rows) {
      const [ident, [lon, lat], meta] = row;
      if (kind === 'fixes' && !lod.showAllFixes && meta && !meta.high) continue;

      const [x, y] = screen(wrapNear(lon, view.lon), lat);
      if (x < -12 || x > width + 12 || y < -12 || y > height + 12) continue;

      if (kind === 'vor') {
        drawIcaoVor(ctx, x, y, meta?.kind || 'vor', color, water);
        hitFeatures.points.push({ x, y, priority: 1.4, feature: { kind: 'vor', ident, lon, lat, meta } });
        const details = [];
        if (lod.showVorFreq && meta?.freq) details.push(meta.ch ? `${meta.freq} ${meta.ch}` : meta.freq);
        addLabel(kind, ident, [x, y], color, 3.0, 52, {
          pointAnchor: true, anchorPad: 8, details, navaidBox: details.length > 0,
        });
      } else if (kind === 'ndb') {
        drawIcaoNdb(ctx, x, y, color, water);
        hitFeatures.points.push({ x, y, priority: 1.6, feature: { kind: 'ndb', ident, lon, lat, meta } });
        const details = [];
        if (lod.showNdbFreq && meta?.freq) details.push(meta.freq);
        addLabel(kind, ident, [x, y], color, 3.4, 52, {
          pointAnchor: true, anchorPad: 8, details, navaidBox: details.length > 0,
        });
      } else if (kind === 'airports') {
        drawIcaoAirport(ctx, x, y, meta, color, water, bearing);
        const major = Boolean(meta?.ils || (meta?.rwyLenFt && meta.rwyLenFt >= 7000));
        hitFeatures.points.push({ x, y, priority: major ? 1.0 : 1.8, feature: { kind: 'airport', ident, lon, lat, meta } });
        const pinned = flightAirports.has(ident) || (inspected?.kind === 'airport' && inspected.ident === ident);
        const priority = pinned ? 0.8 : major ? 2.4 : 3.2;
        addLabel(kind, ident, [x, y], color, priority, 46, { pointAnchor: true, anchorPad: 7 });
      } else {
        drawIcaoWaypoint(ctx, x, y, { rnav: meta?.rnav ?? true, radius: 3.3 }, color, water);
        hitFeatures.points.push({ x, y, priority: 2.6, feature: { kind: 'fix', ident, lon, lat, meta } });
        if (lod.showFixLabels) {
          addLabel(kind, ident, [x, y], color, 4.8, 48, { pointAnchor: true, anchorPad: 6 });
        }
      }
    }
  }
  function drawIlsFeather(ils, color, water) {
    if (!ils) return;
    const [o, e1, em, e2] = sequence([ils.origin, ils.end1, ils.endMid, ils.end2]);
    const leftWing = new Path2D();
    addLine(leftWing, [o, e1, em]);
    leftWing.closePath();
    const rightWing = new Path2D();
    addLine(rightWing, [o, e2, em]);
    rightWing.closePath();

    ctx.save();
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.28;
    ctx.fill(leftWing);
    ctx.globalAlpha = 0.85;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.15;
    ctx.stroke(leftWing);
    ctx.stroke(rightWing);

    // Extended localizer centerline
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    ctx.moveTo(o[0], o[1]);
    ctx.lineTo(em[0], em[1]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    const tag = [ils.ident, ils.freqMHz].filter(Boolean).join(' ');
    hitFeatures.points.push({
      x: em[0], y: em[1], priority: 1.5,
      feature: { kind: 'ils', ident: ils.ident || 'ILS', lon: ils.endMid[0], lat: ils.endMid[1], meta: ils },
    });
    if (tag) {
      addLabel('ils', tag, [em[0], em[1]], color, 1.3, 60, {
        pointAnchor: true, anchorPad: 8, navaidBox: true,
      });
    }
  }
  function drawRoute(color, flownColor, ink, water, lod) {
    if (!route.length) return;
    const midpoint = (route[0].lon + route.at(-1).lon) / 2;
    const shift = wrapNear(midpoint, view.lon) - midpoint;
    const positions = route.map(point => screen(point.lon + shift, point.lat));
    const names = route.map(point => point.viaAirway?.trim().toUpperCase() || '');

    // Determine live progress along the route to split flown vs upcoming legs cleanly.
    const progress = !execution?.route?.direct && aircraft && route.length >= 2
      ? chartProgress(route, aircraft.progress) ?? routeProgress(route, { latitude: aircraft.lat, longitude: aircraft.lon })
      : null;

    const upcomingSolid = new Path2D();
    const flownSolid = new Path2D();
    let upcomingDirect, flownDirect;
    const runs = [];

    for (let i = 1; i < positions.length; i++) {
      if (replacedLeg(route[i].logIndex) || skipped(route[i - 1].logIndex)) continue;
      const name = names[i];
      const directLeg = name === 'DCT';
      const [x0, y0] = positions[i - 1], [x1, y1] = positions[i];
      routeCorridor.push([x0, y0, x1, y1]);

      const segIdx = i - 1;
      const addSeg = (isFlown, ax, ay, bx, by) => {
        let p;
        if (directLeg) p = isFlown ? (flownDirect ??= new Path2D()) : (upcomingDirect ??= new Path2D());
        else p = isFlown ? flownSolid : upcomingSolid;
        p.moveTo(ax, ay);
        p.lineTo(bx, by);
      };

      const logIndex = route[i].logIndex;
      if (execution?.route?.direct && logIndex != null && logIndex < execution.targetIndex) {
        addSeg(true, x0, y0, x1, y1);
      } else if (progress == null || progress <= segIdx) {
        addSeg(false, x0, y0, x1, y1);
      } else if (progress >= segIdx + 1) {
        addSeg(true, x0, y0, x1, y1);
      } else {
        const frac = progress - segIdx;
        const mx = x0 + (x1 - x0) * frac;
        const my = y0 + (y1 - y0) * frac;
        addSeg(true, x0, y0, mx, my);
        addSeg(false, mx, my, x1, y1);
      }

      if (!runs.length || name !== names[i - 1]) runs.push({ name, legs: [] });
      const length = Math.hypot(x1 - x0, y1 - y0);
      if (name && length >= Math.max(32, name.length * 7 + 12)) {
        runs.at(-1).legs.push({ length, x: x0, y: y0, endX: x1, endY: y1 });
      }

      // Leg magnetic course & NM distance badge on sufficiently long legs.
      if (lod.showLegBadges && length >= 105) {
        const pt = route[i];
        const parts = [];
        if (finite(pt.trackMagDeg)) parts.push(`${String(Math.round(pt.trackMagDeg) % 360 || 360).padStart(3, '0')}°`);
        if (finite(pt.distanceNm) && pt.distanceNm > 0) parts.push(`${Math.round(pt.distanceNm)} NM`);
        if (parts.length) {
          const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
          const dx = x1 - x0, dy = y1 - y0;
          const nx = -dy / length * 13, ny = dx / length * 13;
          addLabel('leg-info', parts.join(' · '), [mx + nx, my + ny], color, 1.85, 0, {
            anchors: [[mx + nx, my + ny], [mx - nx, my - ny]],
          });
        }
      }
    }

    for (const { name, legs } of runs) {
      const anchors = legs.sort((a, b) => b.length - a.length).flatMap(({ x, y, endX, endY }) =>
        [.5, .3, .7].map(f => [x + (endX - x) * f, y + (endY - y) * f])
          .filter(([px, py]) => px > 24 && px < width - 24 && py > 14 && py < height - 14));
      if (anchors.length) addLabel('planned-airway', name, anchors[0], color, 1.4, 0, { anchors, boxed: true });
    }

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    // Draw flown legs first (subdued), then upcoming legs (vivid) on top.
    for (const [path, dash, stroke, w] of [
      [flownSolid, [], flownColor, 2.4],
      [flownDirect, [7, 5], flownColor, 2.4],
      [upcomingSolid, [], color, 3.2],
      [upcomingDirect, [8, 6], color, 3.2],
    ]) {
      if (!path) continue;
      ctx.setLineDash(dash);
      ctx.strokeStyle = water;
      ctx.lineWidth = w + 3.2;
      ctx.stroke(path);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = w;
      ctx.stroke(path);
    }
    ctx.setLineDash([]);

    for (const [index, [x, y]] of positions.entries()) {
      const point = route[index];
      if (point.connector) continue;
      const next = point.logIndex != null && point.logIndex === execution?.targetIndex;
      const active = next || point.index === selected?.index;
      const tocTod = tocTodKind(point.ident);
      const bypassed = skipped(point.logIndex);
      const isFlown = bypassed || (!next && (execution?.route?.direct
        ? point.logIndex < execution.targetIndex : progress != null && progress > 0.02 && index <= Math.floor(progress)));
      const ptColor = isFlown ? flownColor : color;

      if (bypassed) {
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, 2 * Math.PI);
        ctx.strokeStyle = flownColor;
        ctx.lineWidth = 1.4;
        ctx.stroke();
        if (lod.showFixLabels) addLabel('route', point.ident, [x, y], flownColor, 2.8, 0, { pointAnchor: true });
        continue;
      }
      if (tocTod) {
        drawTocTodMarker(ctx, x, y, tocTod, ptColor, water);
        addLabel('toc-tod', tocTod === 'TOC' ? 'T/C' : 'T/D', [x, y], ptColor, 0.35, 0, {
          pointAnchor: true, anchorPad: 9, boxed: true,
        });
        continue;
      }

      const junction = point.junction || point.index < 0 ||
        (index > 0 && names[index] && names[index + 1] && names[index] !== names[index + 1]);
      if (point.airport) {
        const meta = pointIndex.airportsByIdent.get(point.ident)?.[2] ?? { ils: true, rwyLenFt: 10000 };
        drawIcaoAirport(ctx, x, y, { ...meta, ils: true, rwyLenFt: Math.max(meta.rwyLenFt || 0, 10000) }, ptColor, water, bearing);
      } else if (junction) {
        const r = active ? 7.5 : 5.2;
        ctx.beginPath();
        ctx.moveTo(x, y - r);
        ctx.lineTo(x + r, y);
        ctx.lineTo(x, y + r);
        ctx.lineTo(x - r, y);
        ctx.closePath();
        ctx.fillStyle = water;
        ctx.fill();
        ctx.strokeStyle = ptColor;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      } else {
        drawIcaoWaypoint(ctx, x, y, {
          rnav: true,
          flyover: Boolean(point.flyover),
          filled: !active,
          radius: active ? 6.5 : 4.2,
        }, ptColor, water);
      }

      if (active) {
        ctx.beginPath();
        ctx.arc(x, y, 9, 0, Math.PI * 2);
        ctx.strokeStyle = ptColor;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      addLabel('route', point.ident, [x, y], isFlown ? flownColor : ink, active || point.airport || junction ? 0.1 : 0.9, 0, {
        pointAnchor: true, anchorPad: point.airport ? 9 : 7,
      });
      if (point.ident) {
        hitFeatures.points.push({
          x, y, priority: point.airport ? 0.8 : 1.9,
          feature: point.airport
            ? { kind: 'airport', ident: point.ident, lon: point.lon, lat: point.lat, meta: pointIndex.airportsByIdent.get(point.ident)?.[2] ?? null }
            : { kind: 'route-fix', ident: point.ident, lon: point.lon, lat: point.lat, meta: point },
        });
      }
    }
  }
  function drawDirect(color, water) {
    const direct = execution?.route?.direct;
    if (!direct || !directFix) return;
    const [x, y] = screen(wrapNear(directFix.longitude, view.lon), directFix.latitude);
    const lon = aircraft?.lon ?? direct.longitude;
    const lat = aircraft?.lat ?? direct.latitude;
    const [ax, ay] = screen(wrapNear(lon, wrapNear(directFix.longitude, view.lon)), lat);
    routeCorridor.push([ax, ay, x, y]);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(x, y);
    ctx.strokeStyle = water;
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.setLineDash([10, 5]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(x, y, 10, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.restore();
    if (Math.hypot(x - ax, y - ay) >= 82) {
      addLabel('planned-airway', 'DCT', [(x + ax) / 2, (y + ay) / 2], color, .1, 0, { boxed: true });
    }
  }

  function drawAlternates(color, water) {
    if (!alternates.length) return;
    // Resolve missing coordinates and runway heading metadata from loaded airports layer if available.
    for (const altn of alternates) {
      const row = pointIndex.airportsByIdent.get(altn.icao);
      let lon = altn.lon, lat = altn.lat;
      if (!finite(lon) || !finite(lat)) {
        if (!row) continue;
        [lon, lat] = row[1];
      }
      const [x, y] = screen(wrapNear(lon, view.lon), lat);
      if (x < -16 || x > width + 16 || y < -16 || y > height + 16) continue;
      const meta = row?.[2] ?? { ils: true, rwyLenFt: 9000 };
      drawIcaoAirport(ctx, x, y, { ...meta, ils: true, rwyLenFt: Math.max(meta.rwyLenFt || 0, 9000) }, color, water, bearing);
      hitFeatures.points.push({ x, y, priority: 1,
        feature: { kind: 'airport', ident: altn.icao, lon, lat, meta: row?.[2] ?? null } });
      addLabel('alternate', `ALTN ${altn.icao}`, [x, y], color, 0.75, 0, {
        pointAnchor: true, anchorPad: 9, boxed: true,
      });
    }
  }
  function drawTerminal(side, geometry, color, ilsColor, missedColor, water, lod, nmPerPixel, flownColor) {
    if (!geometry) return;
    if (side === 'arrival' && lod.showIlsFeather && geometry.ils) {
      drawIlsFeather(geometry.ils, ilsColor, water);
    }
    const lines = new Path2D();
    const markers = new Map();
    const runwayIdent = geometry.runway && `RW${geometry.runway.ident}`;
    let hasRunwayFix = false;
    let previous = null, previousLonLat = null, previousKind, lastApproachAt = null, lastApproachLonLat = null;
    for (const path of geometry.paths) {
      if (!procedureContinuations.has(`${previousKind}:${path.kind}`)) {
        previous = null;
        previousLonLat = null;
      }
      previousKind = path.kind;
      for (const leg of path.legs) {
        if (!leg.at) { previous = null; previousLonLat = null; continue; }
        const [lon, lat] = leg.at;
        const at = screen(wrapNear(lon, view.lon), lat);
        if (previous && leg.connect && !replacedLeg(leg.logIndex)) {
          if (leg.arc && previousLonLat) {
            const curve = sampleArcLeg(previousLonLat, leg.at, leg.arc)
              .map(([pLon, pLat]) => screen(wrapNear(pLon, view.lon), pLat));
            addLine(lines, curve);
            for (let i = 1; i < curve.length; i++) {
              routeCorridor.push([curve[i - 1][0], curve[i - 1][1], curve[i][0], curve[i][1]]);
            }
          } else {
            addLine(lines, [previous, at]);
            routeCorridor.push([previous[0], previous[1], at[0], at[1]]);
          }
        }
        previous = skipped(leg.logIndex) ? null : at;
        previousLonLat = leg.at;
        if (path.kind === 'approach') {
          lastApproachAt = at;
          lastApproachLonLat = leg.at;
        }
        if (leg.ident) {
          if (leg.ident === runwayIdent) hasRunwayFix = true;
          const key = leg.ident + ':' + leg.at.map(value => value.toFixed(5)).join(',');
          const marker = markers.get(key) ?? {
            ident: leg.ident, at, lon, lat, logIndex: leg.logIndex, flyover: false, details: new Set(), altitudes: new Map(), speeds: new Map(),
          };
          markers.set(key, marker);
          // A procedure may visit the same fix twice. Keep the dim dot only
          // if every visit was skipped, and never carry skipped limits forward.
          if (skipped(leg.logIndex)) continue;
          marker.logIndex = leg.logIndex;
          if (leg.flyover) marker.flyover = true;
          const rows = procedureAltitudeRows(leg.altitude);
          const speed = procedureSpeedRow(leg.speed);
          for (const limit of procedureLimits(leg, rows, speed)) marker.details.add(limit);
          if (path.kind === 'sid' || path.kind === 'star' || path.kind === 'transition'
            || path.kind === 'approach' || path.kind === 'approach-transition') {
            for (const row of rows) marker.altitudes.set(row.limit, row);
            if (speed) marker.speeds.set(speed.limit, speed.text);
          }
        }
      }
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = water;
    ctx.lineWidth = 5.4;
    ctx.stroke(lines);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.8;
    ctx.stroke(lines);
    for (const { ident, at: [x, y], lon, lat, logIndex, flyover, details: limits, altitudes, speeds } of markers.values()) {
      if (skipped(logIndex)) {
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, 2 * Math.PI);
        ctx.strokeStyle = flownColor;
        ctx.lineWidth = 1.4;
        ctx.stroke();
        continue;
      }
      drawIcaoWaypoint(ctx, x, y, { rnav: true, flyover, filled: true, radius: 3.4 }, color, water);
      const details = [...limits];
      addLabel('terminal-fix', ident, [x, y], color, details.length ? .6 : 1.15, 70, {
        pointAnchor: true, anchorPad: flyover ? 9 : 7,
        // Gate both SID/STAR constraints together. The fix name and tap details stay available.
        ...(lod.showFixLabels ? { altitudes: [...altitudes.values()], speeds: [...speeds.values()] } : {}),
        details: details.filter(limit => !altitudes.has(limit) && !speeds.has(limit)),
      });
      hitFeatures.points.push({
        x, y, priority: 1.7,
        feature: { kind: 'fix', ident, lon, lat, meta: { rnav: true, flyover, limits: details } },
      });
    }
    // Missed approach dashed track & published missed holding pattern.
    if (side === 'arrival' && lod.showMissed && geometry.missed?.length) {
      const missedPath = new Path2D();
      const missedMarkers = new Map();
      let prevMissed = geometry.runway ? sequence(geometry.runway.ends)[0] : lastApproachAt;
      let prevMissedLonLat = geometry.runway ? geometry.runway.ends[0] : lastApproachLonLat;
      let hasMissedLine = false;
      for (const leg of geometry.missed) {
        if (!leg.at) continue;
        const [lon, lat] = leg.at;
        const at = screen(wrapNear(lon, view.lon), lat);
        if (prevMissed) {
          if (leg.arc && prevMissedLonLat) {
            const curve = sampleArcLeg(prevMissedLonLat, leg.at, leg.arc)
              .map(([pLon, pLat]) => screen(wrapNear(pLon, view.lon), pLat));
            addLine(missedPath, curve);
          } else {
            addLine(missedPath, [prevMissed, at]);
          }
          hasMissedLine = true;
        }
        prevMissed = at;
        prevMissedLonLat = leg.at;
        if (leg.type === 'HM' && Number.isFinite(leg.course)) {
          drawHoldingPattern(ctx, at[0], at[1], {
            course: leg.course, bearing,
            turn: leg.turn || 'R',
            legPx: 4 / nmPerPixel,
          }, missedColor, water);
        }
        if (leg.ident) {
          const key = leg.ident + ':' + leg.at.map(v => v.toFixed(4)).join(',');
          const entry = missedMarkers.get(key) ?? { ident: leg.ident, at, lon, lat, flyover: Boolean(leg.flyover), details: new Set() };
          for (const limit of procedureLimits(leg)) entry.details.add(limit);
          missedMarkers.set(key, entry);
        }
      }
      if (hasMissedLine) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash([6, 5]);
        ctx.strokeStyle = water;
        ctx.lineWidth = 4.2;
        ctx.stroke(missedPath);
        ctx.strokeStyle = missedColor;
        ctx.lineWidth = 2.0;
        ctx.stroke(missedPath);
        ctx.setLineDash([]);
        ctx.restore();
      }
      for (const { ident, at: [x, y], lon, lat, flyover, details: limits } of missedMarkers.values()) {
        drawIcaoWaypoint(ctx, x, y, { rnav: true, flyover, filled: false, radius: 3.3 }, missedColor, water);
        const details = ['MAP', ...limits];
        addLabel('terminal-fix', ident, [x, y], missedColor, 1.35, 70, {
          pointAnchor: true, anchorPad: 8, details,
        });
        hitFeatures.points.push({
          x, y, priority: 1.75,
          feature: { kind: 'fix', ident, lon, lat, meta: { rnav: true, flyover, missed: true, limits: [...limits] } },
        });
      }
    }
    if (geometry.runway) {
      const runway = new Path2D(), ends = sequence(geometry.runway.ends);
      addLine(runway, ends);
      ctx.strokeStyle = color;
      ctx.lineWidth = 4.5;
      ctx.stroke(runway);
      if (geometry.runwayLink) {
        const link = new Path2D();
        addLine(link, sequence([geometry.runway.ends[1], geometry.runwayLink.to]));
        ctx.setLineDash(geometry.runwayLink.approximate ? [6, 5] : []);
        ctx.lineWidth = 2.8;
        ctx.stroke(link);
        ctx.setLineDash([]);
      }
      if (!hasRunwayFix) {
        const [x, y] = ends[0];
        addLabel('runway', runwayIdent, [x, y], color, 0.15, 60, { pointAnchor: true, anchorPad: 8 });
      }
    }
    if (selected?.terminalSide === side) {
      const [x, y] = screen(wrapNear(selected.lon, view.lon), selected.lat);
      ctx.beginPath();
      ctx.arc(x, y, 7.5, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }
  function drawTrack(color, water) {
    if (!showTrack || !trackSegments.length) return;
    const trail = new Path2D();
    let hasLine = false;
    for (let s = 0; s < trackSegments.length; s++) {
      const seg = trackSegments[s];
      if (!seg?.length) continue;
      const pts = seg;
      const isLast = s === trackSegments.length - 1;
      let extended = pts;
      if (isLast && aircraft && finite(aircraft.lon) && finite(aircraft.lat)) {
        const tail = pts.at(-1);
        const dLat = Math.abs(aircraft.lat - tail[1]);
        const dLon = Math.abs(wrapNear(aircraft.lon, tail[0]) - tail[0]);
        if ((dLat > 1e-6 || dLon > 1e-6) && dLat < 0.2 && dLon < 0.2) {
          extended = [...pts, [aircraft.lon, aircraft.lat]];
        }
      }
      if (extended.length < 2) continue;
      addLine(trail, sequence(extended));
      hasLine = true;
    }
    if (!hasLine) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash([]);
    ctx.globalAlpha = 0.72;
    ctx.strokeStyle = water;
    ctx.lineWidth = 4.6;
    ctx.stroke(trail);
    ctx.globalAlpha = 0.95;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.6;
    ctx.stroke(trail);
    ctx.restore();
  }
  function drawRangeRings(color, water, nmPerPixel) {
    if (!showRings || !aircraft) return;
    const [ax, ay] = screen(wrapNear(aircraft.lon, view.lon), aircraft.lat);
    if (ax < -width || ax > width * 2 || ay < -height || ay > height * 2) return;
    const rings = rangeRingRadii(nmPerPixel, Math.min(width, height));
    if (!rings.length) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 5]);
    ctx.font = '600 10px ' + monoFont;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const nm of rings) {
      const rPx = nm / nmPerPixel;
      ctx.globalAlpha = 0.42;
      ctx.beginPath();
      ctx.arc(ax, ay, rPx, 0, Math.PI * 2);
      ctx.stroke();

      const labelY = ay - rPx;
      if (ax > 24 && ax < width - 24 && labelY > 14 && labelY < height - 14) {
        const txt = `${nm} NM`;
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 3;
        ctx.strokeStyle = water;
        ctx.strokeText(txt, ax, labelY);
        ctx.fillStyle = color;
        ctx.fillText(txt, ax, labelY);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
      }
    }
    ctx.setLineDash([]);
    ctx.restore();
  }
  function drawTraffic(obstacles) {
    if (!trafficList.length) return;
    // Leave the top controls, mode switch and scale clear of live tags.
    obstacles.push({ x0: 0, y0: 0, x1: width, y1: 50 },
      { x0: 0, y0: height - 68, x1: width, y1: height },
      { x0: width - 66, y0: height - 316, x1: width, y1: height },
      { x0: 0, y0: height - 96, x1: Math.min(width, 410), y1: height });
    const project = (lon, lat) => screen(wrapNear(lon, view.lon), lat);
    const [x, y] = aircraft ? project(aircraft.lon, aircraft.lat) : [];
    const own = aircraft && { x, y, radius: 19, altitudeFt: aircraft.altitudeFt };
    const options = { project, width, height, zoom: view.zoom, own, bearing,
      selected: inspected?.kind === 'traffic' ? trafficKey(inspected.meta) : null,
      obstacles, corridor: routeCorridor };
    const targets = trafficTargets(trafficList, options);
    paintTraffic(ctx, targets, options, paletteFor(panel.dataset.theme));
    hitFeatures.traffic = targets;
    for (const target of targets) {
      const { pilot, x, y } = target;
      target.feature = { kind: 'traffic', ident: pilot.callsign, lon: pilot.lon, lat: pilot.lat, meta: pilot };
      hitFeatures.points.push({ x, y, priority: 0.65, feature: target.feature });
    }
  }
  function drawAircraft(color, water) {
    if (!aircraft) return null;
    const [x, y] = screen(wrapNear(aircraft.lon, view.lon), aircraft.lat);
    if (x < -16 || x > width + 16 || y < -16 || y > height + 16) return null;
    ctx.save();
    ctx.translate(x, y);
    const heading = trueHeading();
    let path = aircraftPaths[aircraftStyle];
    if (heading == null) {
      path = new Path2D();
      path.arc(0, 0, 5, 0, Math.PI * 2);
    } else ctx.rotate((heading - bearing) * Math.PI / 180);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = water;
    ctx.lineWidth = 4;
    ctx.stroke(path);
    ctx.strokeStyle = '#132743';
    ctx.lineWidth = 1.3;
    ctx.stroke(path);
    ctx.fillStyle = color;
    ctx.fill(path, 'evenodd');
    ctx.restore();
    return { x0: x - 18, y0: y - 18, x1: x + 18, y1: y + 18 };
  }
  function drawVatsimCtr(strokeColor, fillColor) {
    if (!vatsimCtrSectors.length) return;
    const stroke = strokeColor || '#0ea5e9';
    const fill = fillColor || 'rgba(14, 165, 233, 0.12)';
    const inspectedId = inspected?.kind === 'vatsim-ctr' ? inspected.id : null;

    ctx.save();
    for (const sector of vatsimCtrSectors) {
      const isSelected = inspectedId && inspectedId === sector.id;
      let anyVisible = false;
      let bestLabelPt = null;
      let bestArea = 0;

      for (const ring of sector.polygons ?? []) {
        if (!Array.isArray(ring) || ring.length < 3) continue;
        const pts = sequence(ring);
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        let sumX = 0, sumY = 0;
        for (const [x, y] of pts) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          sumX += x;
          sumY += y;
        }
        if (maxX < -20 || minX > width + 20 || maxY < -20 || minY > height + 20) continue;
        anyVisible = true;

        const path = new Path2D();
        addLine(path, pts);
        path.closePath();

        ctx.fillStyle = fill;
        ctx.globalAlpha = isSelected ? 1.55 : 1;
        ctx.fill(path);
        ctx.globalAlpha = 1;

        ctx.strokeStyle = stroke;
        ctx.lineWidth = isSelected ? 2.4 : 1.5;
        ctx.setLineDash(sector.oceanic ? [7, 5] : []);
        ctx.stroke(path);
        ctx.setLineDash([]);

        const area = Math.max(1, (maxX - minX) * (maxY - minY));
        hitFeatures.polygons.push({
          bounds: [minX, minY, maxX, maxY],
          ring: pts,
          area: area * 0.5, // Slightly prioritize live VATSIM CTR over static navdata FIR polygons.
          feature: { kind: 'vatsim-ctr', ...sector },
        });
        if (area > bestArea) {
          bestArea = area;
          bestLabelPt = [sumX / pts.length, sumY / pts.length];
        }
      }

      if (!anyVisible) continue;
      let labelPos = bestLabelPt;
      if (Array.isArray(sector.labelAt) && sector.labelAt.length >= 2) {
        const [lx, ly] = screen(wrapNear(sector.labelAt[0], view.lon), sector.labelAt[1]);
        if (lx > 40 && lx < width - 40 && ly > 40 && ly < height - 40) {
          labelPos = [lx, ly];
        }
      }
      if (labelPos) {
        const [lx, ly] = labelPos;
        const clampedX = Math.max(58, Math.min(width - 58, lx));
        const clampedY = Math.max(46, Math.min(height - 46, ly));
        hitFeatures.points.push({
          x: clampedX,
          y: clampedY,
          priority: 1.5,
          feature: { kind: 'vatsim-ctr', ...sector },
        });
        addLabel('vatsim-ctr', sector.callsign, [clampedX, clampedY], stroke, 1.4, 90, {
          boxed: true,
          details: [sector.frequency],
        });
      }
    }
    ctx.restore();
  }

  function draw() {
    width = box.clientWidth;
    height = box.clientHeight;
    if (!width || !height) return;
    center = project(view.lat, view.lon, view.zoom);
    basemap();
    onTransform?.(currentView());
    const pixelRatio = Math.min(devicePixelRatio || 1, 2);
    const w = Math.round(width * pixelRatio), h = Math.round(height * pixelRatio);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineCap = 'butt';
    const style = getComputedStyle(panel);
    const color = name => style.getPropertyValue('--chart-' + name).trim();
    const water = color('water'), ink = color('ink'), boxBg = color('box-bg') || water;
    const lod = chartLod(view.zoom, preset);
    const nmPerPixel = 21600 * Math.cos(view.lat * Math.PI / 180) / (TILE * 2 ** view.zoom);

    labelCandidates = [];
    routeCorridor = [];
    sigwxCallouts = [];
    hitFeatures = { points: [], segments: [], polygons: [] };
    grid(color('grid'));
    if (enabled.has('mora')) drawMora(color('mora'), color('mora-high'), water, lod);
    for (const kind of ['fir', 'acc', 'tma', 'ctr', 'sua']) if (enabled.has(kind)) drawAirspace(kind, color, lod);
    if (showVatsimCtr) drawVatsimCtr(color('vatsim-ctr'), color('vatsim-ctr-fill'));
    drawSigwx(color, water, boxBg);
    const seen = new Set();
    for (const layer of ['high', 'low']) if (enabled.has(layer)) drawAirways(layer, color(layer), seen, lod);
    if (enabled.has('holdings')) drawHoldings(color('holding'), water, lod, nmPerPixel);
    const points = pointIndex.visible({ zoom: view.zoom, preset, filter: airportFilter, flight: flightAirports, inspected, enabled });
    for (const layer of ['airports', 'fixes', 'vor', 'ndb']) {
      if (!enabled.has(layer)) continue;
      if (layer === 'fixes') drawPoints(layer, layers.fixes ?? [], ink, water, lod);
      else drawPoints(layer, points[layer], color(layer), water, lod);
    }
    drawAlternates(color('altn'), water);
    for (const [side, geometry] of Object.entries(terminals)) {
      drawTerminal(side, geometry, color(side), color('ils'), color('missed'), water, lod, nmPerPixel, color('route-flown'));
    }
    drawRoute(color('route'), color('route-flown'), ink, water, lod);
    drawDirect(color('route'), water);
    drawTrack(color('track'), water);
    drawRangeRings(color('rings'), water, nmPerPixel);

    // Highlight inspected point feature with a crisp selection ring.
    if (inspected && inspected.kind !== 'traffic' && finite(inspected.lon) && finite(inspected.lat)) {
      const [ix, iy] = screen(wrapNear(inspected.lon, view.lon), inspected.lat);
      if (ix > -20 && ix < width + 20 && iy > -20 && iy < height + 20) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(ix, iy, 11, 0, Math.PI * 2);
        ctx.strokeStyle = water;
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.strokeStyle = color('aircraft');
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }
    }

    // Reserve aircraft icon box and placed SIGWX callout boxes as obstacles so chart labels never collide with them.
    const obstacles = [];
    if (aircraft) {
      const [ax, ay] = screen(wrapNear(aircraft.lon, view.lon), aircraft.lat);
      if (ax > -20 && ax < width + 20 && ay > -20 && ay < height + 20) {
        obstacles.push({ x0: ax - 18, y0: ay - 18, x1: ax + 18, y1: ay + 18 });
      }
    }
    const placedSigwxCallouts = layoutSigwxCallouts(obstacles);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    const font = label => {
      if (label.kind === 'route') return '700 13px ' + chartFont;
      if (label.kind === 'toc-tod' || label.kind === 'alternate') return '700 10.5px ' + chartFont;
      if (label.kind === 'ils' || label.kind === 'leg-info') return '600 10px ' + monoFont;
      if (label.kind === 'planned-airway' || label.kind === 'high' || label.kind === 'low') return '700 10.5px ' + chartFont;
      if (label.kind === 'airports') return '700 11.5px ' + chartFont;
      if (label.kind === 'vatsim-ctr') return '700 11px ' + monoFont;
      if (label.compact) return '600 10px ' + chartFont;
      return '600 11px ' + chartFont;
    };
    const detailFont = '500 10px ' + monoFont;
    const altitudeFont = '600 11px ' + monoFont;
    const speedFont = '600 10.5px ' + chartFont;
    const speedColor = color('route');
    const altitudeStep = 16;
    const speedStep = 13;
    const lineStep = 11.5;
    const detailGap = label => label.altitudes?.length && (label.speeds?.length || label.details?.length) ? 4 : 0;
    const labelHeight = label => (label.boxed || label.navaidBox ? 15 : 12)
      + (label.altitudes?.length ?? 0) * altitudeStep + detailGap(label)
      + (label.speeds?.length ?? 0) * speedStep + (label.details?.length ?? 0) * lineStep;
    for (const label of placeChartLabels(labelCandidates, label => {
      ctx.font = font(label);
      const mainWidth = ctx.measureText(label.text).width;
      ctx.font = detailFont;
      const detailWidth = Math.max(0, ...(label.details ?? []).map(text => ctx.measureText(text).width));
      let altitudeWidth = 0;
      if (label.altitudes?.length) {
        ctx.font = altitudeFont;
        altitudeWidth = Math.max(...label.altitudes.map(row => ctx.measureText(row.text).width)) + 4;
      }
      let speedWidth = 0;
      if (label.speeds?.length) {
        ctx.font = speedFont;
        speedWidth = Math.max(...label.speeds.map(text => ctx.measureText(text).width));
      }
      const padX = label.boxed || label.navaidBox ? 10 : 0;
      const padY = label.boxed || label.navaidBox ? 5 : 0;
      return {
        width: Math.max(mainWidth, detailWidth, altitudeWidth, speedWidth) + padX,
        height: labelHeight(label) + padY,
      };
    }, { width, height, corridor: routeCorridor, obstacles, corridorPriority: 2 })) {
      const details = label.details ?? [];
      const totalH = labelHeight(label);
      const topY = label.y - totalH / 2 + 7;
      if (trafficList.length) obstacles.push(label.box);

      if (label.boxed || label.navaidBox) {
        const bw = label.size.width;
        const bh = totalH + 3;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(label.x - bw / 2, label.y - bh / 2, bw, bh, label.navaidBox ? 2.5 : 3.5);
        else ctx.rect(label.x - bw / 2, label.y - bh / 2, bw, bh);
        ctx.fillStyle = boxBg;
        ctx.globalAlpha = 0.94;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = label.color;
        ctx.lineWidth = label.navaidBox ? 0.9 : 1.05;
        ctx.stroke();
      } else {
        ctx.font = font(label);
        ctx.strokeStyle = water;
        ctx.lineWidth = 3.2;
        ctx.strokeText(label.text, label.x, topY);
      }

      ctx.font = font(label);
      ctx.fillStyle = label.color;
      ctx.fillText(label.text, label.x, topY);

      let detailY = topY;
      if (label.altitudes?.length) {
        ctx.font = altitudeFont;
        for (const row of label.altitudes) {
          detailY += altitudeStep;
          ctx.strokeStyle = water;
          ctx.lineWidth = 3;
          ctx.strokeText(row.text, label.x, detailY);
          ctx.fillText(row.text, label.x, detailY);
          drawAltitudeBars(ctx, row, label.x, detailY, label.color, water);
        }
      }
      detailY += detailGap(label);
      if (label.speeds?.length) {
        ctx.font = speedFont;
        ctx.strokeStyle = water;
        ctx.lineWidth = 3;
        ctx.fillStyle = speedColor;
        for (const speed of label.speeds) {
          detailY += speedStep;
          ctx.strokeText(speed, label.x, detailY);
          ctx.fillText(speed, label.x, detailY);
        }
      }
      if (details.length) {
        ctx.font = detailFont;
        for (const [index, detail] of details.entries()) {
          const below = detailY + (index + 1) * lineStep;
          if (!label.boxed && !label.navaidBox) {
            ctx.strokeStyle = water;
            ctx.lineWidth = 2.8;
            ctx.strokeText(detail, label.x, below);
          }
          ctx.fillStyle = label.color;
          ctx.fillText(detail, label.x, below);
        }
      }
    }

    drawSigwxCallouts(placedSigwxCallouts);
    drawTraffic(obstacles);
    drawAircraft(color('aircraft'), water);
    positionWaypoint();
    const power = 10 ** Math.floor(Math.log10(nmPerPixel * 70));
    const distance = [5, 2, 1].map(n => n * power).find(n => n <= nmPerPixel * 70) ?? power;
    scale.style.setProperty('--scale', `${distance / nmPerPixel}px`);
    scale.textContent = `${Number(distance.toPrecision(2))} NM`;
  }
  function notifyView() {
    if (!width || !height) return;
    lastLayerView = { ...view, extent: rotation.extent(width, height) };
    onView(bounds(.18));
    onSettle?.(currentView());
  }
  // A turn can expose new corners even if the center hasn't moved. Reuse the
  // padded layer query for small changes instead of restarting it on every sample.
  function needsLayerRefresh() {
    if (!lastLayerView) return true;
    const last = project(lastLayerView.lat, lastLayerView.lon, view.zoom);
    const scale = 2 ** (view.zoom - lastLayerView.zoom);
    const previous = lastLayerView.extent;
    const extent = rotation.extent(width, height);
    const dx = Math.abs(center.x - last.x) + Math.abs(extent.width - previous.width * scale) / 2;
    const dy = Math.abs(center.y - last.y) + Math.abs(extent.height - previous.height * scale) / 2;
    return Math.max(dx, dy) > Math.min(width, height) * .07;
  }
  function refresh() { draw(); notifyView(); }
  function animateFollowZoom(now) {
    zoomFrame = null;
    if (!camera.autoZoom || gestures.active || !aircraft || !box.clientWidth) return;
    const target = aircraftZoom(aircraft);
    if (target == null || target === view.zoom) return;
    if (now - zoomTime >= 32) {
      view.zoom = easeAircraftZoom(view.zoom, target, Math.min(64, now - zoomTime));
      centerOnAircraft();
      zoomTime = now;
      draw();
      if (view.zoom === target || Math.abs(view.zoom - (lastLayerView?.zoom ?? 0)) >= .4) notifyView();
    }
    if (view.zoom !== target) zoomFrame = requestAnimationFrame(animateFollowZoom);
  }
  function queueFollowZoom() {
    if (zoomFrame != null || !camera.autoZoom || gestures.active || !aircraft) return;
    zoomTime = performance.now();
    zoomFrame = requestAnimationFrame(animateFollowZoom);
  }
  function centerOnAircraft() {
    view = camera.center(view, aircraft, box.clientWidth, box.clientHeight, bearing);
  }
  function follow(next = !camera.active) {
    gestures.finish();
    camera.set(next && Boolean(aircraft));
    if (camera.active) {
      fitOnResize = false;
      centerOnAircraft();
      refresh();
      queueFollowZoom();
    }
  }
  function fit() {
    gestures.finish();
    if (!box.clientWidth || !box.clientHeight) return;
    if (camera.active && aircraft) { centerOnAircraft(); refresh(); return; }
    fitOnResize = true;
    fitRoute();
    refresh();
  }
  function fitRoute() {
    view = { ...WORLD };
    const points = route.map(p => [p.lon, p.lat]);
    for (const [side, geometry] of Object.entries(terminals)) {
      const reference = (side === 'departure' ? route[0] : route.at(-1))?.lon ?? points[0]?.[0];
      const coordinates = [...(geometry?.runway?.ends ?? [])];
      for (const path of geometry?.paths ?? []) {
        for (const leg of path.legs) if (leg.at) coordinates.push(leg.at);
      }
      for (const [lon, lat] of coordinates) points.push([wrapNear(lon, reference ?? coordinates[0][0]), lat]);
    }
    if (points.length) {
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const [lon, lat] of points) {
        const p = project(lat, lon, 0);
        const [x, y] = rotation.toScreen(p.x, p.y);
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      const ratio = Math.min(box.clientWidth * .78 / Math.max(.001, right - left),
        box.clientHeight * .72 / Math.max(.001, bottom - top));
      const [x, y] = rotation.fromScreen((left + right) / 2, (top + bottom) / 2);
      view = { ...unproject(x, y, 0), zoom: Math.min(9, clampZoom(Math.log2(ratio))) };
    }
  }
  function inspectAt(x, y) {
    if (!hitFeatures) return null;
    const tag = hitFeatures.traffic && trafficTagAt(hitFeatures.traffic, x, y);
    if (tag) return tag.feature;
    // 1. Point features (airports, VOR, NDB, ILS, holdings, waypoints) within 18px
    let bestPoint = null, bestScore = Infinity;
    for (const pt of hitFeatures.points) {
      const dist = Math.hypot(pt.x - x, pt.y - y);
      if (dist > 18) continue;
      const score = dist + pt.priority * 3;
      if (score < bestScore) {
        bestScore = score;
        bestPoint = pt.feature;
      }
    }
    if (bestPoint) return bestPoint;

    // 2. Airway segments within 9px
    let bestSeg = null, bestSegDist = 9;
    for (const seg of hitFeatures.segments) {
      const dist = pointToSegmentDist(x, y, seg.x0, seg.y0, seg.x1, seg.y1);
      if (dist < bestSegDist) {
        bestSegDist = dist;
        bestSeg = seg.feature;
      }
    }
    if (bestSeg) return bestSeg;

    // 3. Airspace polygons (prefer smallest/most specific airspace first)
    const containing = hitFeatures.polygons
      .filter(({ bounds: [minX, minY, maxX, maxY], ring }) =>
        x >= minX && x <= maxX && y >= minY && y <= maxY && pointInPolygon(x, y, ring))
      .sort((a, b) => a.area - b.area);
    return containing[0]?.feature ?? null;
  }
  const gestures = bindMapGestures(box, {
    getView: () => view, minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM,
    getBearing: () => bearing,
    onStart() { onGestureStart?.(); camera.start(view, aircraft); },
    onTap(x, y) {
      if (onWaypointTap?.(x, y, projectPoint)) {
        inspected = null;
        draw();
        return;
      }
      const feature = inspectAt(x, y);
      if (['fix', 'route-fix', 'vor', 'ndb', 'airport', 'ils'].includes(feature?.kind)) camera.set(false);
      inspected = feature;
      draw();
      onInspect?.(feature);
    },
    drawView(next) { fitOnResize = false; view = next; draw(); },
    settled() {
      // The gesture used the old bearing. Apply any turn received during it
      // only after saving the aircraft's screen-space offset.
      camera.settle(view, box.clientWidth, box.clientHeight, bearing);
      updateHeading();
      centerOnAircraft();
      refresh();
      queueFollowZoom();
    },
  });
  new ResizeObserver(() => {
    if (!box.clientWidth) return;
    if (fitOnResize) fit();
    else {
      if (!gestures.active) centerOnAircraft();
      refresh();
      queueFollowZoom();
    }
  }).observe(box);
  return {
    draw,
    refresh,
    setPreset(next) {
      preset = next || 'high';
      draw();
    },
    setHeadingUp(next) {
      if (headingUp === next) return;
      gestures.finish();
      headingUp = next;
      if (!updateHeading(true)) return;
      if (fitOnResize) fitRoute();
      else centerOnAircraft();
      refresh();
    },
    setAircraft(next) {
      if (aircraft?.lat === next?.lat && aircraft?.lon === next?.lon && aircraft?.heading === next?.heading &&
          aircraft?.progress === next?.progress &&
          aircraft?.altitudeFt === next?.altitudeFt && aircraft?.speedKt === next?.speedKt) return;
      aircraft = next;
      if (!aircraft) camera.set(false);
      if (gestures.active) return;
      const turned = updateHeading();
      if (turned && fitOnResize) fitRoute();
      queueFollowZoom();
      centerOnAircraft();
      draw();
      if ((camera.active || turned) && width && height && needsLayerRefresh()) notifyView();
    },
    setAircraftStyle(style) {
      aircraftStyle = style;
      draw();
    },
    follow,
    recenter: () => follow(true),
    setRoute(points, shapes, altnList = [], endpoints = []) {
      let previous = points[0]?.lon ?? 0;
      route = points.map(point => ({ ...point, lon: previous = wrapNear(point.lon, previous) }));
      terminals = shapes;
      alternates = altnList;
      // SID/STAR connectors can replace one or both airports in the route polyline.
      flightAirports = new Map(endpoints.map(point => [point.ident, point]));
      for (const point of points) {
        if (point.airport) flightAirports.set(point.ident, { ...point, overlay: true });
      }
      for (const altn of alternates) flightAirports.set(altn.icao, { ...altn, overlay: true });
      selected = null;
    },
    setLayers(data, active) {
      if (data !== layers) pointIndex = createChartPointIndex(data);
      layers = data;
      enabled = active;
      draw();
    },
    setTrack(segments) {
      trackSegments = Array.isArray(segments) ? segments.map(seg => seg.slice()) : [];
      draw();
    },
    appendTrackPoint(summary, previousCount) {
      if (appendTrackDelta(trackSegments, summary, previousCount)) draw();
    },
    setShowTrack(visible) {
      const next = Boolean(visible);
      if (next === showTrack) return;
      showTrack = next;
      draw();
    },
    setShowRings(visible) {
      const next = Boolean(visible);
      if (next === showRings) return;
      showRings = next;
      draw();
    },
    setAirportFilter(next) {
      airportFilter = {
        enabled: next?.enabled !== false,
        mode: next?.mode || 'auto',
        aircraft: next?.aircraft || null,
      };
      draw();
    },
    setTraffic(list) {
      trafficList = Array.isArray(list) ? list : [];
      if (inspected?.kind === 'traffic') {
        const key = trafficKey(inspected.meta);
        const pilot = trafficList.find(p => trafficKey(p) === key && !isTrafficOnGround(p));
        if (!pilot) {
          inspected = null;
          onInspect?.(null);
        } else if (pilot.aircraft !== inspected.meta.aircraft || pilot.altitude !== inspected.meta.altitude || pilot.groundspeed !== inspected.meta.groundspeed ||
          Math.round(pilot.heading) !== Math.round(inspected.meta.heading) ||
          Math.abs(pilot.lat - inspected.lat) + Math.abs(pilot.lon - inspected.lon) > .001) {
          inspected = { ...inspected, lon: pilot.lon, lat: pilot.lat, meta: pilot };
          onInspect?.(inspected);
        }
      }
      draw();
    },
    setVatsimCtr(sectors, visible = showVatsimCtr) {
      vatsimCtrSectors = Array.isArray(sectors) ? sectors : [];
      showVatsimCtr = Boolean(visible);
      draw();
    },
    setShowVatsimCtr(visible) {
      const next = Boolean(visible);
      if (next === showVatsimCtr) return;
      showVatsimCtr = next;
      draw();
    },
    setSigwx(bundle) {
      sigwxBundle = bundle && typeof bundle === 'object' ? bundle : null;
      draw();
    },
    setShowSigwx(visible) {
      const next = Boolean(visible);
      if (next === showSigwx) return;
      showSigwx = next;
      draw();
    },
    positionWaypoint,
    setExecution(log, target) {
      execution = log;
      directFix = target;
      if (!panel.hidden) draw();
    },
    getView: currentView,
    getBounds() {
      const w = box.clientWidth || width, h = box.clientHeight || height;
      if (!w || !h) return null;
      // The traffic endpoint expects wrapped longitudes even across the date line.
      const { west, east, south, north } = bounds(0, w, h);
      return {
        west, east: east > 180 ? east - 360 : east,
        south: Math.max(-85, Math.min(85, south)), north: Math.max(-85, Math.min(85, north)),
      };
    },
    fit,
    refit() { if (fitOnResize) fit(); else draw(); },
    clearSelection() { selected = null; inspected = null; draw(); },
    clearInspection() { inspected = null; draw(); },
    zoom(delta) {
      gestures.finish();
      fitOnResize = false;
      camera.lockZoom();
      view.zoom = clampZoom(view.zoom + delta);
      centerOnAircraft();
      refresh();
    },
    focus(point) {
      gestures.finish();
      camera.set(false);
      fitOnResize = false;
      selected = point;
      view = { lat: point.lat, lon: wrapNear(point.lon, view.lon), zoom: Math.max(point.terminalSide ? 8.5 : 5.5, view.zoom) };
      refresh();
    },
  };
}
