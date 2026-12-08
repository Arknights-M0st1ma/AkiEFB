import { TILE, WAYPOINT_LABEL_ZOOM, project, unproject, wrapNear } from '/map-projection.js';
import { bindMapGestures } from '/map-gestures.js';
import { weatherFrame } from '/wx-model.js';

const ns = 'http://www.w3.org/2000/svg';
const finite = Number.isFinite;
function svgNode(tag, attrs, text) {
  const node = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text != null) node.textContent = text;
  return node;
}

function blend(a, b, t) {
  return finite(a) && finite(b) ? a + (b - a) * t : null;
}

function gridValue(grid, lon, lat, field, frame) {
  const b = grid.bounds;
  lon = wrapNear(lon, (b.west + b.east) / 2);
  const x = (lon - b.west) / (b.east - b.west) * (grid.cols - 1);
  const y = (lat - b.south) / (b.north - b.south) * (grid.rows - 1);
  if (x < 0 || y < 0 || x > grid.cols - 1 || y > grid.rows - 1) return null;
  const i = Math.min(grid.cols - 2, Math.floor(x)), j = Math.min(grid.rows - 2, Math.floor(y));
  const get = (dx, dy) => grid.points[(j + dy) * grid.cols + i + dx]?.[field]?.[frame];
  return blend(blend(get(0, 0), get(1, 0), x - i), blend(get(0, 1), get(1, 1), x - i), y - j);
}

const cloudColor = value => value > 0 ? [221, 233, 243, Math.min(90, value * .9)] : null;
const rainColor = value => value >= 8 ? [243, 134, 71, 172] : value >= 3 ? [224, 196, 72, 161]
  : value >= 1 ? [64, 199, 165, 153] : value >= .1 ? [73, 145, 234, 130] : null;

function shade(canvas, grid, frame, field, color, geoAt, width, height) {
  canvas.width = 180;
  canvas.height = Math.max(1, Math.min(160, Math.round(canvas.width * height / width)));
  const context = canvas.getContext('2d');
  const pixels = context.createImageData(canvas.width, canvas.height);
  const lons = Array.from({ length: canvas.width }, (_, i) => geoAt((i + .5) / canvas.width * width, 0).lon);
  for (let y = 0; y < canvas.height; y++) {
    const lat = geoAt(0, (y + .5) / canvas.height * height).lat;
    for (let x = 0; x < canvas.width; x++) {
      const fill = color(gridValue(grid, lons[x], lat, field, frame));
      if (fill) pixels.data.set(fill, (y * canvas.width + x) * 4);
    }
  }
  context.putImageData(pixels, 0, 0);
}

export function createWxMap({ box, base, overlay, cloud, rain, onView, onAirport, onSigmet }) {
  let view = { lat: 29, lon: 120, zoom: 4 };
  let width = 0, height = 0, center, frame = null, pending = null;
  let route = [], data = { stations: [], layers: {}, features: [], time: 0 };

  function point(lat, lon) {
    const p = project(lat, lon, view.zoom);
    return { x: p.x - center.x + width / 2, y: p.y - center.y + height / 2 };
  }
  function geoAt(x, y) {
    return unproject(center.x - width / 2 + x, center.y - height / 2 + y, view.zoom);
  }
  function drawBase() {
    const scale = 2 ** view.zoom;
    const left = (center.x - width / 2) / scale, top = (center.y - height / 2) / scale;
    const w = width / scale, h = height / scale;
    base.setAttribute('viewBox', `${left} ${top} ${w} ${h}`);
    const first = Math.floor(left / TILE), last = Math.floor((left + w) / TILE);
    const range = first + ':' + last;
    if (base.dataset.range === range) return;
    base.dataset.range = range;
    base.replaceChildren(...Array.from({ length: last - first + 1 }, (_, i) =>
      svgNode('use', { href: '/otp-basemap.svg#world', x: (i + first) * TILE })));
  }
  function ring(coords) {
    let previous = view.lon;
    const valid = coords.filter(p => finite(p?.[0]) && finite(p?.[1]));
    return valid.map(([lon, lat], i) => {
      previous = wrapNear(lon, previous);
      const at = point(lat, previous);
      return `${i ? 'L' : 'M'}${at.x.toFixed(1)} ${at.y.toFixed(1)}`;
    }).join(' ');
  }
  function action(node, label, callback) {
    node.setAttribute('role', 'button');
    node.setAttribute('tabindex', '0');
    node.setAttribute('aria-label', label);
    node.addEventListener('click', callback);
    node.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); callback(); }
    });
    return node;
  }
  function draw() {
    width = box.clientWidth;
    height = box.clientHeight;
    if (!width || !height) return;
    center = project(view.lat, view.lon, view.zoom);
    drawBase();
    const { grid, layers, time, stations, features, selected } = data;
    frame = grid ? weatherFrame(grid.times, time) : -1;
    cloud.hidden = !layers.cloud || frame < 0;
    rain.hidden = !layers.rain || frame < 0;
    if (!cloud.hidden) shade(cloud, grid, frame, 'cloud', cloudColor, geoAt, width, height);
    if (!rain.hidden) shade(rain, grid, frame, 'rain', rainColor, geoAt, width, height);
    overlay.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const nodes = [];
    // SIGMET overlay (exclusive to the WX view):
    // Active SIGMET hazard polygons are rendered ONLY here on the WX map and are
    // intentionally excluded from the aeronautical MAP view (`public/chart-map.js`)
    // so advisory polygons never clutter enroute airways, fixes, or procedures.
    // Each GeoJSON Polygon/MultiPolygon is filtered to the selected forecast/current
    // validity window (`validTimeFrom` <= `time` < `validTimeTo` when timestamps are
    // present) and bound to `onSigmet(p)` so crew can inspect the raw ICAO advisory.
    if (layers.sigmet) for (const feature of features) {
      const { geometry, properties: p } = feature;
      const from = Date.parse(p?.validTimeFrom) / 1000, to = Date.parse(p?.validTimeTo) / 1000;
      const hasWindow = finite(from) && finite(to);
      if (hasWindow && (time < from || time >= to)) continue;
      if (!hasWindow && p?.source !== 'SimBrief OFP') continue;
      const polygons = geometry?.type === 'Polygon' ? [geometry.coordinates] : geometry?.type === 'MultiPolygon' ? geometry.coordinates : [];
      if (!polygons.length) continue;
      const d = polygons.flat().filter(Array.isArray).map(coords => ring(coords) + ' Z').join(' ');
      if (!d) continue;
      nodes.push(action(svgNode('path', { d, class: 'wx-sigmet', 'fill-rule': 'evenodd' }),
        `SIGMET ${p.firId ?? ''} ${p.hazard ?? ''}`, () => onSigmet(p)));
    }
    let routePoints = [];
    if (route.length > 1) {
      const midpoint = (route[0].lon + route.at(-1).lon) / 2;
      const shift = wrapNear(midpoint, view.lon) - midpoint;
      routePoints = route.map(p => ({ ...point(p.lat, p.lon + shift), ident: p.ident }));
      const d = routePoints.map(({ x, y }, i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
      nodes.push(svgNode('path', { d, class: 'wx-route-line' }));
    }
    if (layers.wind && frame >= 0) {
      for (const p of grid.points) {
        const speed = p.speed?.[frame], direction = p.direction?.[frame];
        if (!finite(speed) || !finite(direction)) continue;
        const at = point(p.latitude, wrapNear(p.longitude, view.lon));
        if (at.x < 12 || at.x > width - 20 || at.y < 15 || at.y > height - 15) continue;
        nodes.push(svgNode('path', { d: 'M0 7 V-7 M-3 -3 L0 -7 L3 -3', class: 'wx-wind-mark',
          transform: `translate(${at.x} ${at.y}) rotate(${direction + 180})` }));
        nodes.push(svgNode('text', { x: at.x + 8, y: at.y + 4, class: 'wx-wind-number' }, Math.round(speed)));
      }
    }
    const labelBounds = [];
    const stationStart = nodes.length;
    for (const station of stations) {
      if (!finite(station.lat) || !finite(station.lon)) continue;
      const at = point(station.lat, wrapNear(station.lon, view.lon));
      if (at.x < -10 || at.x > width + 10 || at.y < -10 || at.y > height + 10) continue;
      const g = svgNode('g', { class: 'wx-station-marker', transform: `translate(${at.x} ${at.y})` });
      const left = at.x > width - 55;
      g.append(svgNode('circle', { r: 14, fill: 'transparent' }),
        svgNode('circle', { r: selected === station.icao ? 6 : 4, class: 'wx-station-dot' }),
        svgNode('text', { x: left ? -9 : 9, y: -7, 'text-anchor': left ? 'end' : 'start' }, station.icao));
      nodes.push(action(g, station.icao, () => onAirport(station.icao)));
      labelBounds.push({ left: at.x - (left ? 44 : 7), right: at.x + (left ? 7 : 44), y: at.y - 7 });
    }
    if (view.zoom >= WAYPOINT_LABEL_ZOOM) {
      const waypoints = svgNode('g', { class: 'wx-waypoints' });
      for (const { x, y, ident } of routePoints) {
        if (!ident || ident === '—' || x < 0 || x > width || y < 0 || y > height) continue;
        const labelWidth = ident.length * 7.5;
        const labelX = x + 9 + labelWidth <= width ? x + 9 : x - 9 - labelWidth;
        const labelY = y + 4;
        waypoints.append(svgNode('circle', { cx: x, cy: y, r: 3.2, class: 'wx-waypoint-dot' }));
        if (labelX < 0 || labelY < 13 || labelY > height - 2 ||
            labelBounds.some(b => labelX < b.right && labelX + labelWidth > b.left && Math.abs(labelY - b.y) < 15)) continue;
        waypoints.append(svgNode('text', { x: labelX, y: labelY, class: 'wx-waypoint-label' }, ident));
        labelBounds.push({ left: labelX, right: labelX + labelWidth + 4, y: labelY });
      }
      nodes.splice(stationStart, 0, waypoints);
    }
    overlay.replaceChildren(...nodes);
  }
  function render() {
    pending ??= requestAnimationFrame(() => {
      pending = null;
      if (!gestures.active) draw();
    });
  }
  function bounds() {
    if (!box.clientWidth || !box.clientHeight) return null;
    width = box.clientWidth;
    height = box.clientHeight;
    center = project(view.lat, view.lon, view.zoom);
    const nw = geoAt(0, 0), se = geoAt(width, height);
    const span = Math.min(360, se.lon - nw.lon);
    const west = span === 360 ? -180 : ((nw.lon + 180) % 360 + 360) % 360 - 180;
    return { south: Math.max(-85, se.lat), north: Math.min(85, nw.lat), west, east: west + span };
  }
  function moved() { render(); onView(bounds()); }
  function fit() {
    gestures.finish();
    if (route.length < 2 || !box.clientWidth) { moved(); return; }
    const lats = route.map(p => p.lat), lons = route.map(p => p.lon);
    const a = project(Math.max(...lats), Math.min(...lons), 0), b = project(Math.min(...lats), Math.max(...lons), 0);
    const ratio = Math.min(box.clientWidth * .8 / Math.max(.001, b.x - a.x), box.clientHeight * .8 / Math.max(.001, b.y - a.y));
    view = { ...unproject((a.x + b.x) / 2, (a.y + b.y) / 2, 0), zoom: Math.max(1, Math.min(9, Math.log2(ratio))) };
    moved();
  }
  function zoom(delta) {
    gestures.finish();
    view.zoom = Math.max(1, Math.min(10, view.zoom + delta));
    moved();
  }
  const gestures = bindMapGestures(box, {
    minZoom: 1, maxZoom: 10,
    getView: () => view,
    drawView(next) { view = next; draw(); },
    settled() { onView(bounds()); },
  });
  new ResizeObserver(() => {
    if (!box.clientWidth) return;
    gestures.finish();
    moved();
  }).observe(box);
  return {
    setRoute(points) {
      let previous = points[0]?.lon ?? 0;
      route = points.map(p => ({ ...p, lon: previous = wrapNear(p.lon, previous) }));
    },
    update(next) { data = { ...data, ...next }; render(); },
    fit, zoom, bounds,
    focus(lat, lon) { gestures.finish(); view = { lat, lon, zoom: 6 }; moved(); },
  };
}
