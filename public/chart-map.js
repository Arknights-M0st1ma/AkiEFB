import { TILE, project, unproject, wrapNear } from '/map-projection.js';
import { bindMapGestures } from '/map-gestures.js';
import { placeLabels } from '/ground-model.js';
import { createChartBasemap } from '/chart-basemap.js';

const WORLD = { lat: 29, lon: 120, zoom: 3 };
const MIN_ZOOM = 1, MAX_ZOOM = 12;
const finite = Number.isFinite;
const chartFont = 'Bahnschrift, "EFB Sans", sans-serif';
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

export function createChartMap({ box, base, canvas, panel, scale, onView, onFollow }) {
  const ctx = canvas.getContext('2d');
  const drawBase = createChartBasemap(base);
  let view = { ...WORLD }, route = [], terminals = {}, selected = null, layers = {}, enabled = new Set();
  let width = 0, height = 0, center, labelCandidates;
  let fitOnResize = true;
  let aircraft = null, aircraftStyle = 'jet', following = false, lastLayerView;
  let trackSegments = [], showTrack = true;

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
    if (text && (options?.anchors || (x > 10 && x < width - 10 && y > 8 && y < height - 8))) {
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
  function drawAirspace(kind, color) {
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = kind === 'fir' || kind === 'acc' ? 1.6 : 1.15;
    ctx.setLineDash(airspaceDashes[kind]);
    for (const [name, , points] of layers[kind] ?? []) {
      const at = sequence(points);
      const outline = new Path2D();
      addLine(outline, at);
      outline.closePath();
      if (kind === 'tma' || kind === 'ctr') {
        ctx.globalAlpha = .055;
        ctx.fill(outline, 'evenodd');
      }
      ctx.globalAlpha = .85;
      ctx.stroke(outline);
      const anchor = at.find(([x, y]) => x > 25 && x < width - 25 && y > 50 && y < height - 10);
      if (anchor) addLabel(kind, name, [anchor[0], anchor[1] - 8], color, 2, 180);
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }
  function drawAirways(kind, color, seen) {
    const paths = new Path2D();
    for (const [ident, a, b] of layers[kind] ?? []) {
      if (![...a, ...b].every(finite)) continue;
      const key = [ident, a, b].join(':');
      if (seen.has(key)) continue;
      seen.add(key);
      const at = sequence([a, b]);
      addLine(paths, at);
      const [[x, y], [nextX, nextY]] = at;
      if (Math.hypot(nextX - x, nextY - y) >= 19) {
        addLabel(kind, ident, [(x + nextX) / 2, (y + nextY) / 2 - 8], color, 4, 120);
      }
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = .85;
    ctx.globalAlpha = .73;
    ctx.setLineDash(kind === 'high' ? [5, 3] : []);
    ctx.stroke(paths);
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }
  function drawPoints(kind, color, water) {
    for (const [ident, [lon, lat]] of layers[kind] ?? []) {
      const [x, y] = screen(wrapNear(lon, view.lon), lat);
      if (x < 0 || x > width || y < 0 || y > height) continue;
      const symbol = new Path2D(), sides = kind === 'vor' ? 6 : 4, radius = kind === 'fixes' ? 3 : 4.5;
      if (kind === 'ndb' || kind === 'airports') symbol.arc(x, y, radius, 0, Math.PI * 2);
      else {
        addLine(symbol, Array.from({ length: sides }, (_, index) => {
          const angle = index * 2 * Math.PI / sides - Math.PI / 2;
          return [x + Math.cos(angle) * radius, y + Math.sin(angle) * radius];
        }));
        symbol.closePath();
      }
      ctx.fillStyle = water;
      ctx.fill(symbol);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.setLineDash(kind === 'ndb' ? [1, 1.5] : []);
      ctx.stroke(symbol);
      ctx.setLineDash([]);
      if (kind === 'airports') {
        ctx.beginPath();
        ctx.moveTo(x - 2, y + 2);
        ctx.lineTo(x + 2, y - 2);
        ctx.stroke();
      }
      addLabel(kind, ident, [x, y + 11], color, kind === 'fixes' ? 5 : 3, 48);
    }
  }
  function drawRoute(color, ink, water) {
    if (!route.length) return;
    const midpoint = (route[0].lon + route.at(-1).lon) / 2;
    const shift = wrapNear(midpoint, view.lon) - midpoint;
    const positions = route.map(point => screen(point.lon + shift, point.lat));
    const names = route.map(point => point.viaAirway?.trim().toUpperCase() || '');
    const solid = new Path2D();
    let direct, previousPath;
    const runs = [];
    for (let i = 1; i < positions.length; i++) {
      const name = names[i];
      const path = name === 'DCT' ? (direct ??= new Path2D()) : solid;
      const [x, y] = positions[i - 1], [endX, endY] = positions[i];
      if (path !== previousPath) path.moveTo(x, y);
      path.lineTo(endX, endY);
      previousPath = path;
      if (i === 1 || name !== names[i - 1]) runs.push({ name, legs: [] });
      const length = Math.hypot(endX - x, endY - y);
      if (name && length >= Math.max(30, name.length * 7 + 10)) {
        runs.at(-1).legs.push({ length, x, y, endX, endY });
      }
    }
    for (const { name, legs } of runs) {
      const anchors = legs.sort((a, b) => b.length - a.length).flatMap(({ x, y, endX, endY }) =>
        [.5, .28, .72].map(f => [x + (endX - x) * f, y + (endY - y) * f])
          .filter(([px, py]) => px > 20 && px < width - 20 && py > 12 && py < height - 12));
      if (anchors.length) addLabel('planned-airway', name, anchors[0], color, 1.5, 0, { anchors, boxed: true });
    }
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const [path, dash] of [[solid, []], [direct, [8, 6]]]) {
      if (!path) continue;
      ctx.setLineDash(dash);
      ctx.strokeStyle = water;
      ctx.lineWidth = 6.5;
      ctx.stroke(path);
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.stroke(path);
    }
    ctx.setLineDash([]);
    for (const [index, [x, y]] of positions.entries()) {
      const point = route[index];
      const active = point.index === selected?.index;
      const junction = point.junction || point.index < 0 ||
        (index > 0 && names[index] && names[index + 1] && names[index] !== names[index + 1]);
      ctx.beginPath();
      if (junction) {
        const r = active ? 8 : 5.5;
        ctx.moveTo(x, y - r);
        ctx.lineTo(x + r, y);
        ctx.lineTo(x, y + r);
        ctx.lineTo(x - r, y);
        ctx.closePath();
      } else ctx.arc(x, y, active ? 7 : point.airport ? 4.5 : 2.5, 0, Math.PI * 2);
      ctx.fillStyle = active || point.airport || junction ? water : color;
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.stroke();
      addLabel('route', point.ident, [x, y + 13], ink, active || point.airport || junction ? 0 : 1);
    }
  }
  function drawTerminal(side, geometry, color, water) {
    if (!geometry) return;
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
        if (previous && leg.connect) addLine(lines, [previous, at]);
        previous = at;
        if (leg.ident) {
          if (leg.ident === runwayIdent) hasRunwayFix = true;
          const key = leg.ident + ':' + leg.at.map(value => value.toFixed(5)).join(',');
          const marker = markers.get(key) ?? { ident: leg.ident, at, details: new Set() };
          for (const limit of procedureLimits(leg)) marker.details.add(limit);
          markers.set(key, marker);
        }
      }
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = water;
    ctx.lineWidth = 5.5;
    ctx.stroke(lines);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.9;
    ctx.stroke(lines);
    for (const { ident, at: [x, y], details: limits } of markers.values()) {
      ctx.beginPath();
      ctx.arc(x, y, 2.7, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      const details = [...limits];
      const offset = 13 + 6 * details.length;
      const anchors = [[x, y + offset], [x, y - offset]];
      addLabel('terminal-fix', ident, anchors[0], color, details.length ? .65 : 1.25, 70, { anchors, details });
    }
    if (geometry.runway) {
      const runway = new Path2D(), ends = sequence(geometry.runway.ends);
      addLine(runway, ends);
      ctx.lineWidth = 4.5;
      ctx.stroke(runway);
      if (geometry.runwayLink) {
        const link = new Path2D();
        addLine(link, sequence([geometry.runway.ends[1], geometry.runwayLink.to]));
        ctx.setLineDash(geometry.runwayLink.approximate ? [6, 5] : []);
        ctx.lineWidth = 2.9;
        ctx.stroke(link);
        ctx.setLineDash([]);
      }
      if (!hasRunwayFix) {
        const [x, y] = ends[0];
        addLabel('runway', runwayIdent, [x, y - 12], color, 0, 60);
      }
    }
    if (selected?.terminalSide === side) {
      const [x, y] = screen(wrapNear(selected.lon, view.lon), selected.lat);
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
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
  function drawAircraft(color, water) {
    if (!aircraft) return;
    const [x, y] = screen(wrapNear(aircraft.lon, view.lon), aircraft.lat);
    if (x < -16 || x > width + 16 || y < -16 || y > height + 16) return;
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
    const water = color('water'), ink = color('ink');
    labelCandidates = [];
    grid(color('grid'));
    for (const kind of ['fir', 'acc', 'tma', 'ctr']) if (enabled.has(kind)) drawAirspace(kind, color(kind));
    const seen = new Set();
    for (const layer of ['high', 'low']) if (enabled.has(layer)) drawAirways(layer, color(layer), seen);
    for (const layer of ['airports', 'fixes', 'vor', 'ndb']) {
      if (enabled.has(layer)) drawPoints(layer, layer === 'fixes' ? ink : color(layer), water);
    }
    for (const [side, geometry] of Object.entries(terminals)) drawTerminal(side, geometry, color(side), water);
    drawRoute(color('route'), ink, water);
    drawTrack(color('track'), water);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    const font = label => (label.kind === 'route' ? '600 13px ' : '600 11px ') + chartFont;
    const detailFont = '500 11px ' + chartFont;
    for (const label of placeLabels(labelCandidates, label => {
      ctx.font = font(label);
      const mainWidth = ctx.measureText(label.text).width;
      ctx.font = detailFont;
      return { width: Math.max(mainWidth, ...(label.details ?? []).map(text => ctx.measureText(text).width)) + (label.boxed ? 10 : 0),
        height: (label.boxed ? 16 : 12) + (label.details?.length ?? 0) * 12 };
    }, { width, height })) {
      const details = label.details ?? [];
      const y = label.y - details.length * 6;
      ctx.font = font(label);
      if (label.boxed) {
        const w = ctx.measureText(label.text).width + 10;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(label.x - w / 2, y - 8, w, 16, 3);
        else ctx.rect(label.x - w / 2, y - 8, w, 16);
        ctx.fillStyle = water;
        ctx.fill();
        ctx.strokeStyle = label.color;
        ctx.lineWidth = 1;
        ctx.stroke();
      } else {
        ctx.strokeStyle = water;
        ctx.lineWidth = 3;
        ctx.strokeText(label.text, label.x, y);
      }
      ctx.fillStyle = label.color;
      ctx.fillText(label.text, label.x, y);
      ctx.font = detailFont;
      for (const [index, detail] of details.entries()) {
        const below = y + (index + 1) * 12;
        ctx.strokeText(detail, label.x, below);
        ctx.fillText(detail, label.x, below);
      }
    }
    drawAircraft(color('aircraft'), water);
    const nmPerPixel = 21600 * Math.cos(view.lat * Math.PI / 180) / (TILE * 2 ** view.zoom);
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
    setRoute(points, shapes) {
      let previous = points[0]?.lon ?? 0;
      route = points.map(point => ({ ...point, lon: previous = wrapNear(point.lon, previous) }));
      terminals = shapes;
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
