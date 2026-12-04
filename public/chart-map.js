import { TILE, project, unproject, wrapNear } from '/map-projection.js';
import { bindMapGestures } from '/map-gestures.js';
import { createChartBasemap } from '/chart-basemap.js';
import { routeProgress } from '/route-progress.js';
import {
  chartLod,
  drawIcaoAirport,
  drawIcaoNdb,
  drawIcaoVor,
  drawIcaoWaypoint,
  drawTocTodMarker,
  placeChartLabels,
  rangeRingRadii,
} from '/chart-symbology.js';

const WORLD = { lat: 29, lon: 120, zoom: 3 };
const MIN_ZOOM = 1, MAX_ZOOM = 12;
const finite = Number.isFinite;
const chartFont = '"Bahnschrift", "DIN Alternate", "Roboto Condensed", "Arial Narrow", "EFB Sans", sans-serif';
const monoFont = '"EFB Mono", "Bahnschrift", ui-monospace, monospace';
const clampZoom = zoom => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
const airspaceDashes = { fir: [10, 5], acc: [5, 4], tma: [], ctr: [2, 3] };
const procedureContinuations = new Set(['sid:transition', 'transition:star', 'approach-transition:approach']);
export const aircraftSymbols = {
  jet: { label: 'Jet', path: 'M0-13C2-13 2.2-10 2.2-7V-3L12 3V6L2.2 3V8L6 11V13L0 11-6 13V11L-2.2 8V3L-12 6V3L-2.2-3V-7C-2.2-10-2-13 0-13Z' },
  arrow: { label: 'Arrow', path: 'M0-13 10.5 10 0 5.5-10.5 10ZM0-5-4.5 5 0 3.1 4.5 5Z' },
  target: { label: 'Target', path: 'M0-14A14 14 0 1 0 0 14 14 14 0 1 0 0-14ZM0-11A11 11 0 1 0 0 11 11 11 0 1 0 0-11ZM0-9 6.5 7 0 4-6.5 7Z' },
};
const aircraftPaths = Object.fromEntries(Object.entries(aircraftSymbols).map(([name, symbol]) => [name, new Path2D(symbol.path)]));

export function procedureLimits(leg) {
  const lines = [];
  const qualifier = value => value === '+' ? 'A' : value === '-' ? 'B' : '';
  if (leg.altitude) {
    const [code, first, second] = leg.altitude;
    const range = code === 'B' && second > 0;
    if (range) {
      lines.push(`${Math.round(Math.min(first, second))}A ft`, `${Math.round(Math.max(first, second))}B ft`);
    } else lines.push(`${Math.round(first)}${qualifier(code)} ft`);
  }
  if (leg.speed) lines.push(`${Math.round(leg.speed[1])}${qualifier(leg.speed[0])} kt`);
  return lines;
}

function tocTodKind(ident) {
  const s = String(ident ?? '').trim().toUpperCase();
  if (s === 'TOC' || s === 'T/C') return 'TOC';
  if (s === 'TOD' || s === 'T/D') return 'TOD';
  return null;
}

export function createChartMap({ box, base, canvas, panel, scale, onView, onFollow }) {
  const ctx = canvas.getContext('2d');
  const drawBase = createChartBasemap(base);
  let view = { ...WORLD }, route = [], terminals = {}, alternates = [], selected = null, layers = {}, enabled = new Set();
  let preset = 'high';
  let width = 0, height = 0, center, labelCandidates, routeCorridor;
  let fitOnResize = true;
  let aircraft = null, aircraftStyle = 'jet', following = false, lastLayerView;
  let trackSegments = [], showTrack = true, showRings = true;

  function screen(lon, lat) {
    const at = project(lat, lon, view.zoom);
    return [at.x - center.x + width / 2, at.y - center.y + height / 2];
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
    drawBase(left, top, width / zoomScale, height / zoomScale, view.zoom);
  }
  function bounds(padding = 0) {
    const projection = project(view.lat, view.lon, view.zoom);
    const w = width * (1 + padding) / 2, h = height * (1 + padding) / 2;
    const nw = unproject(projection.x - w, projection.y - h, view.zoom);
    const se = unproject(projection.x + w, projection.y + h, view.zoom);
    const span = Math.min(360, se.lon - nw.lon);
    const west = span === 360 ? -180 : ((nw.lon + 180) % 360 + 360) % 360 - 180;
    return { west, east: west + span, south: se.lat, north: nw.lat };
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
  function drawAirspace(kind, color, lod) {
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = kind === 'fir' || kind === 'acc' ? 1.45 : 1.1;
    ctx.setLineDash(airspaceDashes[kind]);
    for (const [name, , points] of layers[kind] ?? []) {
      const at = sequence(points);
      const outline = new Path2D();
      addLine(outline, at);
      outline.closePath();
      if ((kind === 'tma' || kind === 'ctr') && lod.showAirspaceFill) {
        ctx.globalAlpha = .05;
        ctx.fill(outline, 'evenodd');
      }
      ctx.globalAlpha = kind === 'fir' ? .75 : .82;
      ctx.stroke(outline);
      if (lod.showAirspaceLabels) {
        const anchor = at.find(([x, y]) => x > 28 && x < width - 28 && y > 54 && y < height - 14);
        if (anchor) addLabel(kind, name, [anchor[0], anchor[1] - 8], color, 2.8, 190);
      }
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }
  function drawAirways(kind, color, seen, lod) {
    if (kind === 'high' && !lod.showHighAirways) return;
    if (kind === 'low' && !lod.showLowAirways) return;
    const paths = new Path2D();
    for (const [ident, a, b] of layers[kind] ?? []) {
      if (![...a, ...b].every(finite)) continue;
      const key = [ident, a, b].join(':');
      if (seen.has(key)) continue;
      seen.add(key);
      const at = sequence([a, b]);
      addLine(paths, at);
      if (lod.showAirwayLabels) {
        const [[x, y], [nextX, nextY]] = at;
        if (Math.hypot(nextX - x, nextY - y) >= 26) {
          addLabel(kind, ident, [(x + nextX) / 2, (y + nextY) / 2], color, 4.2, 130, { boxed: true, compact: true });
        }
      }
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = kind === 'high' ? 0.9 : 0.8;
    ctx.globalAlpha = .68;
    ctx.setLineDash(kind === 'high' ? [6, 3] : []);
    ctx.stroke(paths);
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }
  function drawPoints(kind, color, water, lod) {
    if (kind === 'vor' && !lod.showVor) return;
    if (kind === 'ndb' && !lod.showNdb) return;
    if (kind === 'fixes' && !lod.showHighFixes) return;
    if (kind === 'airports' && !lod.showMajorAirports) return;

    const routeAirports = new Set(route.filter(p => p.airport).map(p => p.ident));
    for (const row of layers[kind] ?? []) {
      const [ident, [lon, lat], meta] = row;
      if (kind === 'airports') {
        const major = Boolean(meta?.ils || (meta?.rwyLenFt && meta.rwyLenFt >= 6000) || routeAirports.has(ident));
        if (!major && !lod.showMinorAirports) continue;
      }
      if (kind === 'fixes' && !lod.showAllFixes && meta && !meta.high) continue;

      const [x, y] = screen(wrapNear(lon, view.lon), lat);
      if (x < -12 || x > width + 12 || y < -12 || y > height + 12) continue;

      if (kind === 'vor') {
        drawIcaoVor(ctx, x, y, meta?.kind || 'vor', color, water);
        const details = [];
        if (lod.showVorFreq && meta?.freq) details.push(meta.ch ? `${meta.freq} ${meta.ch}` : meta.freq);
        addLabel(kind, ident, [x, y], color, 3.0, 52, {
          pointAnchor: true, anchorPad: 8, details, navaidBox: details.length > 0,
        });
      } else if (kind === 'ndb') {
        drawIcaoNdb(ctx, x, y, color, water);
        const details = [];
        if (lod.showNdbFreq && meta?.freq) details.push(meta.freq);
        addLabel(kind, ident, [x, y], color, 3.4, 52, {
          pointAnchor: true, anchorPad: 8, details, navaidBox: details.length > 0,
        });
      } else if (kind === 'airports') {
        drawIcaoAirport(ctx, x, y, meta, color, water);
        const major = Boolean(meta?.ils || (meta?.rwyLenFt && meta.rwyLenFt >= 7000));
        addLabel(kind, ident, [x, y], color, major ? 2.4 : 3.2, 46, { pointAnchor: true, anchorPad: 7 });
      } else {
        drawIcaoWaypoint(ctx, x, y, { rnav: meta?.rnav ?? true, radius: 3.3 }, color, water);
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
    const progress = aircraft && route.length >= 2
      ? routeProgress(route, { latitude: aircraft.lat, longitude: aircraft.lon })
      : null;

    const upcomingSolid = new Path2D();
    const flownSolid = new Path2D();
    let upcomingDirect, flownDirect;
    const runs = [];

    for (let i = 1; i < positions.length; i++) {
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

      if (progress == null || progress <= segIdx) {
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

      if (i === 1 || name !== names[i - 1]) runs.push({ name, legs: [] });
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

    const airportMeta = new Map();
    for (const row of layers.airports ?? []) airportMeta.set(row[0], row[2]);

    for (const [index, [x, y]] of positions.entries()) {
      const point = route[index];
      const active = point.index === selected?.index;
      const tocTod = tocTodKind(point.ident);
      const isFlown = progress != null && progress > 0.02 && index <= Math.floor(progress);
      const ptColor = isFlown ? flownColor : color;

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
        const meta = airportMeta.get(point.ident) ?? { ils: true, rwyLenFt: 10000 };
        drawIcaoAirport(ctx, x, y, { ...meta, ils: true, rwyLenFt: Math.max(meta.rwyLenFt || 0, 10000) }, ptColor, water);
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
    }
  }
  function drawAlternates(color, water) {
    if (!alternates.length) return;
    // Resolve missing coordinates and runway heading metadata from loaded airports layer if available.
    const byIdent = new Map();
    for (const row of layers.airports ?? []) byIdent.set(row[0], row);
    for (const altn of alternates) {
      const row = byIdent.get(altn.icao);
      let lon = altn.lon, lat = altn.lat;
      if (!finite(lon) || !finite(lat)) {
        if (!row) continue;
        [lon, lat] = row[1];
      }
      const [x, y] = screen(wrapNear(lon, view.lon), lat);
      if (x < -16 || x > width + 16 || y < -16 || y > height + 16) continue;
      const meta = row?.[2] ?? { ils: true, rwyLenFt: 9000 };
      drawIcaoAirport(ctx, x, y, { ...meta, ils: true, rwyLenFt: Math.max(meta.rwyLenFt || 0, 9000) }, color, water);
      addLabel('alternate', `ALTN ${altn.icao}`, [x, y], color, 0.75, 0, {
        pointAnchor: true, anchorPad: 9, boxed: true,
      });
    }
  }
  function drawTerminal(side, geometry, color, ilsColor, water, lod) {
    if (!geometry) return;
    if (side === 'arrival' && lod.showIlsFeather && geometry.ils) {
      drawIlsFeather(geometry.ils, ilsColor, water);
    }
    const lines = new Path2D();
    const markers = new Map();
    const runwayIdent = geometry.runway && `RW${geometry.runway.ident}`;
    let hasRunwayFix = false;
    let previous = null, previousKind;
    for (const path of geometry.paths) {
      if (!procedureContinuations.has(`${previousKind}:${path.kind}`)) previous = null;
      previousKind = path.kind;
      for (const leg of path.legs) {
        if (!leg.at) { previous = null; continue; }
        const [lon, lat] = leg.at;
        const at = screen(wrapNear(lon, view.lon), lat);
        if (previous && leg.connect) {
          addLine(lines, [previous, at]);
          routeCorridor.push([previous[0], previous[1], at[0], at[1]]);
        }
        previous = at;
        if (leg.ident) {
          if (leg.ident === runwayIdent) hasRunwayFix = true;
          const key = leg.ident + ':' + leg.at.map(value => value.toFixed(5)).join(',');
          const marker = markers.get(key) ?? { ident: leg.ident, at, flyover: Boolean(leg.flyover), details: new Set() };
          if (leg.flyover) marker.flyover = true;
          for (const limit of procedureLimits(leg)) marker.details.add(limit);
          markers.set(key, marker);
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
    for (const { ident, at: [x, y], flyover, details: limits } of markers.values()) {
      drawIcaoWaypoint(ctx, x, y, { rnav: true, flyover, filled: true, radius: 3.4 }, color, water);
      const details = [...limits];
      addLabel('terminal-fix', ident, [x, y], color, details.length ? .6 : 1.15, 70, {
        pointAnchor: true, anchorPad: flyover ? 9 : 7, details,
      });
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
        if ((dLat > 1e-5 || dLon > 1e-5) && dLat < 0.2 && dLon < 0.2) {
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
  function drawAircraft(color, water) {
    if (!aircraft) return null;
    const [x, y] = screen(wrapNear(aircraft.lon, view.lon), aircraft.lat);
    if (x < -16 || x > width + 16 || y < -16 || y > height + 16) return null;
    ctx.save();
    ctx.translate(x, y);
    const heading = aircraft.heading;
    let path = aircraftPaths[aircraftStyle];
    if (heading == null) {
      path = new Path2D();
      path.arc(0, 0, 5, 0, Math.PI * 2);
    } else ctx.rotate(heading * Math.PI / 180);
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
  function draw() {
    width = box.clientWidth;
    height = box.clientHeight;
    if (!width || !height) return;
    center = project(view.lat, view.lon, view.zoom);
    basemap();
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
    grid(color('grid'));
    for (const kind of ['fir', 'acc', 'tma', 'ctr']) if (enabled.has(kind)) drawAirspace(kind, color(kind), lod);
    const seen = new Set();
    for (const layer of ['high', 'low']) if (enabled.has(layer)) drawAirways(layer, color(layer), seen, lod);
    for (const layer of ['airports', 'fixes', 'vor', 'ndb']) {
      if (enabled.has(layer)) drawPoints(layer, layer === 'fixes' ? ink : color(layer), water, lod);
    }
    drawAlternates(color('altn'), water);
    for (const [side, geometry] of Object.entries(terminals)) {
      drawTerminal(side, geometry, color(side), color('ils'), water, lod);
    }
    drawRoute(color('route'), color('route-flown'), ink, water, lod);
    drawTrack(color('track'), water);
    drawRangeRings(color('rings'), water, nmPerPixel);

    // Reserve aircraft icon box as an obstacle so labels never cover the aircraft.
    const obstacles = [];
    if (aircraft) {
      const [ax, ay] = screen(wrapNear(aircraft.lon, view.lon), aircraft.lat);
      if (ax > -20 && ax < width + 20 && ay > -20 && ay < height + 20) {
        obstacles.push({ x0: ax - 18, y0: ay - 18, x1: ax + 18, y1: ay + 18 });
      }
    }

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
      if (label.compact) return '600 10px ' + chartFont;
      return '600 11px ' + chartFont;
    };
    const detailFont = '500 10px ' + monoFont;
    for (const label of placeChartLabels(labelCandidates, label => {
      ctx.font = font(label);
      const mainWidth = ctx.measureText(label.text).width;
      ctx.font = detailFont;
      const detailWidth = Math.max(0, ...(label.details ?? []).map(text => ctx.measureText(text).width));
      const padX = label.boxed || label.navaidBox ? 10 : 0;
      const padY = label.boxed || label.navaidBox ? 5 : 0;
      return {
        width: Math.max(mainWidth, detailWidth) + padX,
        height: (label.boxed || label.navaidBox ? 15 : 12) + (label.details?.length ?? 0) * 11.5 + padY,
      };
    }, { width, height, corridor: routeCorridor, obstacles, corridorPriority: 2 })) {
      const details = label.details ?? [];
      const lineStep = 11.5;
      const totalH = (label.boxed || label.navaidBox ? 15 : 12) + details.length * lineStep;
      const topY = label.y - totalH / 2 + 7;
      ctx.font = font(label);
      const mainW = ctx.measureText(label.text).width;
      ctx.font = detailFont;
      const maxW = Math.max(mainW, ...details.map(text => ctx.measureText(text).width));

      if (label.boxed || label.navaidBox) {
        const bw = maxW + 10;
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

      if (details.length) {
        ctx.font = detailFont;
        for (const [index, detail] of details.entries()) {
          const below = topY + (index + 1) * lineStep;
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

    drawAircraft(color('aircraft'), water);
    const power = 10 ** Math.floor(Math.log10(nmPerPixel * 70));
    const distance = [5, 2, 1].map(n => n * power).find(n => n <= nmPerPixel * 70) ?? power;
    scale.style.setProperty('--scale', `${distance / nmPerPixel}px`);
    scale.textContent = `${Number(distance.toPrecision(2))} NM`;
  }
  function notifyView() {
    if (!width || !height) return;
    lastLayerView = { ...view };
    onView(bounds(.18));
  }
  function refresh() { draw(); notifyView(); }
  function setFollowing(next) {
    if (next === following) return;
    following = next;
    onFollow(next);
  }
  function centerOnAircraft() {
    view = { ...view, lat: Math.max(-85, Math.min(85, aircraft.lat)), lon: wrapNear(aircraft.lon, view.lon) };
  }
  function fit() {
    gestures.finish();
    if (!box.clientWidth || !box.clientHeight) return;
    if (following && aircraft) { centerOnAircraft(); refresh(); return; }
    fitOnResize = true;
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
      const lons = points.map(p => p[0]), lats = points.map(p => p[1]);
      const a = project(Math.max(...lats), Math.min(...lons), 0);
      const b = project(Math.min(...lats), Math.max(...lons), 0);
      const ratio = Math.min(box.clientWidth * .78 / Math.max(.001, b.x - a.x),
        box.clientHeight * .72 / Math.max(.001, b.y - a.y));
      view = { ...unproject((a.x + b.x) / 2, (a.y + b.y) / 2, 0), zoom: Math.min(9, clampZoom(Math.log2(ratio))) };
    }
    refresh();
  }
  const gestures = bindMapGestures(box, {
    getView: () => view, minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM,
    onStart: () => setFollowing(false),
    drawView(next) { fitOnResize = false; view = next; draw(); },
    settled: refresh,
  });
  new ResizeObserver(() => {
    if (!box.clientWidth) return;
    if (fitOnResize) fit();
    else refresh();
  }).observe(box);
  return {
    draw,
    refresh,
    setPreset(next) {
      preset = next || 'high';
      draw();
    },
    setAircraft(next) {
      if (aircraft?.lat === next?.lat && aircraft?.lon === next?.lon && aircraft?.heading === next?.heading) return;
      aircraft = next;
      if (!aircraft) setFollowing(false);
      if (following) centerOnAircraft();
      draw();
      if (!following) return;
      const center = project(view.lat, view.lon, view.zoom);
      const last = lastLayerView && project(lastLayerView.lat, lastLayerView.lon, view.zoom);
      if (!last || Math.hypot(center.x - last.x, center.y - last.y) > Math.min(width, height) * .07) notifyView();
    },
    setAircraftStyle(style) {
      aircraftStyle = style;
      draw();
    },
    follow(next = !following) {
      gestures.finish();
      setFollowing(next && Boolean(aircraft));
      if (following) {
        fitOnResize = false;
        centerOnAircraft();
        refresh();
      }
    },
    setRoute(points, shapes, altnList = []) {
      let previous = points[0]?.lon ?? 0;
      route = points.map(point => ({ ...point, lon: previous = wrapNear(point.lon, previous) }));
      terminals = shapes;
      alternates = altnList;
      selected = null;
    },
    setLayers(data, active) { layers = data; enabled = active; draw(); },
    setTrack(segments) {
      trackSegments = Array.isArray(segments) ? segments.map(seg => seg.slice()) : [];
      draw();
    },
    appendTrackPoint(point, segmentBreak = false) {
      if (!Array.isArray(point) || point.length < 2) return;
      if (segmentBreak || !trackSegments.length) trackSegments.push([point]);
      else trackSegments.at(-1).push(point);
      draw();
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
    fit,
    refit() { if (fitOnResize) fit(); else draw(); },
    clearSelection() { selected = null; },
    zoom(delta) {
      gestures.finish();
      fitOnResize = false;
      view.zoom = clampZoom(view.zoom + delta);
      refresh();
    },
    focus(point) {
      gestures.finish();
      setFollowing(false);
      fitOnResize = false;
      selected = point;
      view = { lat: point.lat, lon: wrapNear(point.lon, view.lon), zoom: Math.max(point.terminalSide ? 8.5 : 5.5, view.zoom) };
      refresh();
    },
  };
}
