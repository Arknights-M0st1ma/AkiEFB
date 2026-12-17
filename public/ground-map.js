// Canvas airport map with local geometry, runways, stands and own aircraft.
import { bindMapGestures } from '/map-gestures.js';
import { createFollowCamera, mapRotation } from '/map-projection.js';
import { appendTrackDelta } from '/chart-flight.js';
import { paletteFor } from '/map-palette.js';
import { paintTraffic, trafficKey, trafficTagAt, trafficTargets } from '/traffic-display.js';
import {
  REF_ZOOM, alongLine, createFrame, findStand, fitView, metersPerPixel, placeLabels, ringCenter, runwayOutline, standIdent, supplementStandAprons, taxiwayName,
} from '/ground-model.js';

const FONT = '"EFB Sans", Arial, sans-serif';
const paletteNow = () => paletteFor(document.documentElement.dataset.themeTone);
// Layer styles store palette keys, so a tone change repaints without recompiling geometry.
const textStyles = colors => ({
  runway: { font: `700 14px ${FONT}`, color: colors.labelRunway, fill: colors.labelRunwayFill, edge: colors.labelRunwayEdge, pad: 6 },
  taxiway: { font: `700 12px ${FONT}`, color: colors.labelTaxiway, fill: colors.labelTaxiwayFill, edge: colors.labelTaxiwayEdge, pad: 4 },
  terminal: { font: `700 12px ${FONT}`, color: colors.labelTerminal },
  apron: { font: `500 11px ${FONT}`, color: colors.labelApron },
  deicing: { font: `700 11px ${FONT}`, color: colors.labelDeicing },
  hotspot: { font: `700 11px ${FONT}`, color: colors.labelHotspot },
  stand: { font: `500 11px ${FONT}`, color: colors.labelStand, fill: colors.labelStandFill, edge: colors.labelStandEdge },
  selected: { font: `700 14px ${FONT}`, color: colors.labelSelected, fill: colors.labelSelectedFill, edge: colors.labelSelectedEdge, pad: 6 },
  aircraft: { font: `700 12px ${FONT}`, color: colors.labelAircraft },
});
const MIN_ZOOM = { runway: 11.5, taxiway: 14.25, terminal: 14.4, hotspot: 14.4, apron: 15.4, deicing: 15.4, stand: 14.6, standDot: 13.8 };
// Unit airliner, nose up, one aircraft length tall.
const AIRCRAFT = new Path2D('M0 -.5L.06 -.38L.06 -.1L.5 .08L.5 .15L.06 .06L.05 .32L.18 .42L.18 .47L0 .43L-.18 .47L-.18 .42L-.05 .32L-.06 .06L-.5 .15L-.5 .08L-.06 -.1L-.06 -.38Z');

export function createGroundMap({ box, canvas, onUserMove, onInspect, onFollow, onHeading, onStand }) {
  const context = canvas.getContext('2d');
  const camera = createFollowCamera(onFollow);
  let view = null, frame = null, data = null, groups = [], labels = [], bounds = null;
  let selectedStand = null, standHits = [], touchdown = null, aircraft = null, fitAirport = false;
  let headingUp = false, headingActive = false, bearing = 0, targetBearing = 0;
  let turnFrame = null, turnTime = 0;
  let trackSegments = [], showTrack = true;
  let trafficList = [], trafficDetailed = false, trafficHits = [], inspectedTrafficKey = null;
  let width = 0, height = 0, ratio = 1;
  const measured = new Map();
  let surface = null, lastSurface = null;

  function trueHeading() {
    const degrees = aircraft?.headingTrue;
    return Number.isFinite(degrees) && degrees >= 0 && degrees <= 360 ? degrees % 360 : null;
  }

  function turn(now) {
    turnFrame = null;
    if (gestures.active || !width || !height || !frame) return;
    // Interpolate the shortest arc, including the 359° to 0° crossing.
    const delta = (targetBearing - bearing + 540) % 360 - 180;
    if (now - turnTime >= 32) {
      bearing = Math.abs(delta) < .08 ? targetBearing
        : (bearing + delta * (1 - Math.exp(-(now - turnTime) / 90)) + 360) % 360;
      turnTime = now;
      centerOnAircraft();
      draw();
    }
    if (bearing !== targetBearing) turnFrame = requestAnimationFrame(turn);
  }

  function updateHeading(modeChanged = false) {
    const heading = trueHeading();
    const active = headingUp && heading != null;
    targetBearing = active ? heading : 0;
    if (modeChanged || active !== headingActive) {
      headingActive = active;
      if (turnFrame != null) cancelAnimationFrame(turnFrame);
      turnFrame = null;
      bearing = targetBearing;
      onHeading?.(headingUp, active);
    } else if (turnFrame == null && bearing !== targetBearing) {
      if (!width || !height || !frame) bearing = targetBearing;
      else {
        turnTime = performance.now();
        turnFrame = requestAnimationFrame(turn);
      }
    }
  }

  function releaseSurface() {
    if (surface) surface.width = 0;
    surface = lastSurface = null;
  }

  function resize() {
    const rect = box.getBoundingClientRect();
    ratio = Math.min(2, window.devicePixelRatio || 1);
    width = Math.round(rect.width); height = Math.round(rect.height);
    const w = Math.max(1, Math.round(width * ratio)), h = Math.max(1, Math.round(height * ratio));
    if (canvas.width !== w || canvas.height !== h) {
      releaseSurface();
      canvas.width = w; canvas.height = h;
    }
  }

  function grow(x, y) {
    bounds.minX = Math.min(bounds.minX, x); bounds.maxX = Math.max(bounds.maxX, x);
    bounds.minY = Math.min(bounds.minY, y); bounds.maxY = Math.max(bounds.maxY, y);
  }
  const local = ([lon, lat]) => frame.toLocal(lat, lon);
  function addRing(path, ring, grows = true) {
    ring.forEach((coordinate, index) => {
      const [x, y] = local(coordinate);
      if (grows) grow(x, y);
      index ? path.lineTo(x, y) : path.moveTo(x, y);
    });
    path.closePath();
  }
  function addLine(path, line) {
    line.forEach((coordinate, index) => {
      const [x, y] = local(coordinate);
      index ? path.lineTo(x, y) : path.moveTo(x, y);
    });
  }
  const polygons = geometry => geometry.type === 'Polygon' ? [geometry.coordinates]
    : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
  const lines = geometry => geometry.type === 'LineString' ? [geometry.coordinates]
    : geometry.type === 'MultiLineString' ? geometry.coordinates : [];

  function compile() {
    groups = []; labels = [];
    bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    const byKey = new Map();
    const group = (key, style) => {
      if (!byKey.has(key)) { const entry = { path: new Path2D(), ...style }; byKey.set(key, entry); groups.push(entry); }
      return byKey.get(key).path;
    };
    const layout = data.layout;
    const fillLayer = (layer, key, style, extendBounds = true) => {
      for (const item of layout?.[layer] ?? []) for (const polygon of polygons(item.g)) {
        for (const ring of polygon) addRing(group(key, style), ring, extendBounds);
      }
    };
    const strokeLayer = (layer, keyOf) => {
      for (const item of layout?.[layer] ?? []) {
        const [key, style] = keyOf(item);
        for (const line of lines(item.g)) addLine(group(key, style), line);
      }
    };

    if (layout) {
      fillLayer('water', 'water', { fill: 'water' }, false);
      fillLayer('land', 'land', { fill: 'land' }, false);
      fillLayer('runwayshoulder', 'shoulder', { fill: 'shoulder' });
      fillLayer('taxiwayshoulder', 'shoulder', { fill: 'shoulder' });
      fillLayer('apronelement', 'apron', { fill: 'apron', stroke: 'apronEdge', width: 1 });
      if (data.layoutSource === 'osm' && !layout.parkingstandarea && data.stands?.length) {
        const apronPath = group('apron', { fill: 'apron', stroke: 'apronEdge', width: 1 });
        for (const ring of supplementStandAprons(frame, layout, data.stands)) {
          ring.forEach(([x, y], index) => {
            grow(x, y);
            index ? apronPath.lineTo(x, y) : apronPath.moveTo(x, y);
          });
          apronPath.closePath();
        }
      }
      fillLayer('serviceroad', 'serviceroad', { fill: 'serviceRoad' });
      fillLayer('constructionarea', 'construction', { fill: 'construction' });
      fillLayer('deicingarea', 'deicing', { fill: 'deicing', stroke: 'deicingLine', width: 1 });
      fillLayer('parkingstandarea', 'stand', { fill: 'stand', stroke: 'standEdge', width: 1 });
      fillLayer('taxiwayelement', 'taxiway', { fill: 'taxiway', stroke: 'taxiwayEdge', width: 1 });
      // A mapped centerline supplies a schematic pavement edge when surveyed polygons are unavailable.
      if (data.layoutSource === 'osm' && !layout.taxiwayelement) {
        strokeLayer('taxiwayguidanceline', () => ['taxiway-pavement', { stroke: 'taxiway', casing: 'taxiwayEdge', widthM: 23, round: true }]);
      }
      fillLayer('blastpad', 'blastpad', { fill: 'blastPad' });
      fillLayer('stopway', 'blastpad', { fill: 'blastPad' });
      fillLayer('runwaydisplacedarea', 'displaced', { fill: 'displaced' });
      fillLayer('runwayelement', 'runway', { fill: 'runway', stroke: 'runwayEdge', width: 1.3 });
      fillLayer('runwayintersection', 'runway-intersection', { fill: 'runway' });
      fillLayer('runwaymarking', 'marking', { fill: 'marking', minZoom: 13.5 });
      fillLayer('finalapproachandtakeoffarea', 'fato', { fill: 'fato', stroke: 'fatoLine', width: 1 });
      for (const item of layout.verticalpolygonalstructure ?? []) {
        const type = item.p?.plysttyp;
        if (Number.isFinite(type) && type > 4) continue;
        const terminal = type === 1;
        for (const polygon of polygons(item.g)) {
          for (const ring of polygon) {
            addRing(group(terminal ? 'terminal' : 'building', terminal
              ? { fill: 'terminal', stroke: 'terminalEdge', width: 1 }
              : { fill: 'building', stroke: 'buildingEdge', width: 1 }), ring, false);
          }
          if (item.p?.ident && terminal) {
            const center = item.a ? { x: local(item.a)[0], y: local(item.a)[1] } : ringCenter(polygon[0].map(local));
            labels.push({ kind: 'terminal', text: item.p.ident, x: center.x, y: center.y, priority: 2.5, spacing: 400 });
          }
        }
      }
      strokeLayer('standguidanceline', () => ['standline', { stroke: 'standLine', width: 1, minZoom: 15 }]);
      strokeLayer('runwayexitline', () => ['exitline', { stroke: 'exitLine', width: 1.4, minZoom: 14 }]);
      strokeLayer('taxiwayguidanceline', item => {
        const color = item.p?.color, dashed = item.p?.style === 1;
        if (color === 1) return ['guidance-orange', { stroke: 'guidanceOrange', width: 1.5 }];
        if (color === 2) return ['guidance-blue', { stroke: 'guidanceBlue', width: 1.5 }];
        if (dashed) return ['guidance-white', { stroke: 'guidanceWhite', width: 1, dash: [4, 4] }];
        return ['guidance', { stroke: 'guidance', width: 1.45, round: true }];
      });
      strokeLayer('taxiwayintersectionmarking', () => ['intersection', { stroke: 'intersection', width: 1, dash: [3, 4], minZoom: 15 }]);
      strokeLayer('taxiwayholdingposition', item => item.p?.catstop === 2
        ? ['holding-lowvis', { stroke: 'holdingLowVis', width: 2.2, minZoom: 14 }]
        : ['holding', { stroke: 'holding', width: 2.2, minZoom: 14 }]);
      fillLayer('hotspot', 'hotspot', { fill: 'hotspotFill', stroke: 'hotspot', width: 1.2, dash: [5, 4] }, false);

      for (const item of layout.taxiwayguidanceline ?? []) {
        const text = taxiwayName(item.p?.idlin);
        if (!text) continue;
        for (const line of lines(item.g)) {
          const at = alongLine(line.map(local));
          if (at) labels.push({ kind: 'taxiway', text, x: at.x, y: at.y, priority: 1 + 1 / (1 + at.length), spacing: 150 });
        }
      }
      for (const item of layout.apronelement ?? []) {
        if (!item.p?.idapron) continue;
        const center = item.a ? { x: local(item.a)[0], y: local(item.a)[1] } : ringCenter(polygons(item.g)[0]?.[0]?.map(local) ?? []);
        if (Number.isFinite(center.x)) labels.push({ kind: 'apron', text: item.p.idapron, x: center.x, y: center.y, priority: 4.5, spacing: 420 });
      }
      for (const item of layout.deicingarea ?? []) {
        if (!item.p?.ident) continue;
        const center = item.a ? { x: local(item.a)[0], y: local(item.a)[1] } : ringCenter(polygons(item.g)[0]?.[0]?.map(local) ?? []);
        if (Number.isFinite(center.x)) labels.push({ kind: 'deicing', text: item.p.ident, x: center.x, y: center.y, priority: 3, spacing: 300 });
      }
      for (const item of layout.hotspot ?? []) {
        if (!item.p?.idhot) continue;
        const center = item.a ? { x: local(item.a)[0], y: local(item.a)[1] } : ringCenter(polygons(item.g)[0]?.[0]?.map(local) ?? []);
        if (Number.isFinite(center.x)) labels.push({ kind: 'hotspot', text: item.p.idhot, x: center.x, y: center.y, priority: 2, spacing: 200 });
      }
    }

    // Little Navmap runways: the base map without Navigraph, and runway idents in both modes.
    const runwayStyle = { fill: 'runway', stroke: 'runwayEdge', width: 1.3 };
    for (const runway of data.runways ?? []) {
      const outline = runwayOutline(frame, runway);
      if (!outline) continue;
      if (!layout?.runwayelement) {
        const path = group('lnm-runway', runwayStyle);
        outline.corners.forEach(([x, y], index) => { grow(x, y); index ? path.lineTo(x, y) : path.moveTo(x, y); });
        path.closePath();
        const [a, b] = outline.ends;
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const dx = (b[0] - a[0]) / length, dy = (b[1] - a[1]) / length;
        const widthM = runway.widthM || 45;
        const unit = frame.unitsPerMeter;
        const halfWidth = widthM / 2 * unit;
        const crossRunway = (x, y, cross) => [x - dy * cross * halfWidth, y + dx * cross * halfWidth];
        const displaced = group('lnm-displaced', { fill: 'displaced' });
        const thresholds = runway.ends.map((end, index) => {
          const [x, y] = outline.ends[index];
          const offset = (end.displacedM ?? 0) * unit * (index ? -1 : 1);
          const threshold = [x + dx * offset, y + dy * offset];
          if (offset) {
            displaced.moveTo(...crossRunway(x, y, 1));
            displaced.lineTo(...crossRunway(...threshold, 1));
            displaced.lineTo(...crossRunway(...threshold, -1));
            displaced.lineTo(...crossRunway(x, y, -1));
            displaced.closePath();

            const at = (along, across = 0) => crossRunway(x + dx * along, y + dy * along, across);
            const arrows = group('lnm-displaced-arrows', { stroke: 'thresholdPaint', width: .8, widthM: 1.2, minZoom: 13.5 });
            const count = Math.max(1, Math.round(Math.abs(offset) / (80 * unit)));
            const step = offset / count;
            const wingWidth = Math.min(.31, .23 * Math.abs(step) / halfWidth);
            for (let i = 0; i < count; i++) {
              const tip = (i + .85) * step, wing = tip - .2 * step;
              arrows.moveTo(...at((i + .14) * step));
              arrows.lineTo(...at(tip));
              arrows.moveTo(...at(wing, -wingWidth));
              arrows.lineTo(...at(tip));
              arrows.lineTo(...at(wing, wingWidth));
            }
            const bar = group('lnm-displaced-bar', { stroke: 'thresholdPaint', width: .8, widthM: 3, minZoom: 13.5 });
            bar.moveTo(...at(offset, -.95));
            bar.lineTo(...at(offset, .95));
          }
          return threshold;
        });
        const centerline = group('lnm-centerline', { stroke: 'marking', width: .9, widthM: .9, dashM: [30, 20], minZoom: 13 });
        const inset = Math.min(38 * unit, Math.hypot(thresholds[1][0] - thresholds[0][0], thresholds[1][1] - thresholds[0][1]) / 3);
        centerline.moveTo(thresholds[0][0] + dx * inset, thresholds[0][1] + dy * inset);
        centerline.lineTo(thresholds[1][0] - dx * inset, thresholds[1][1] - dy * inset);
        const marks = group('lnm-thresholds', { stroke: 'marking', width: .5, widthM: 1.7, minZoom: 14 });
        const stripePairs = widthM >= 60 ? 6 : widthM >= 45 ? 4 : widthM >= 30 ? 3 : 2;
        thresholds.forEach(([x, y], index) => {
          const direction = index ? -1 : 1;
          const start = 5 * unit * direction, end = 30 * unit * direction;
          for (const side of [-1, 1]) for (let i = 0; i < stripePairs; i++) {
            const cross = side * (.14 + .68 * (i + .5) / stripePairs);
            marks.moveTo(...crossRunway(x + dx * start, y + dy * start, cross));
            marks.lineTo(...crossRunway(x + dx * end, y + dy * end, cross));
          }
        });
      } else {
        outline.corners.forEach(([x, y]) => grow(x, y));
      }
      runway.ends.forEach((end, index) => {
        if (!end.ident) return;
        const [x, y] = outline.ends[index];
        const angle = (outline.bearing + (index ? 0 : 180)) * Math.PI / 180;
        labels.push({ kind: 'runway', text: end.ident, x, y, priority: 0, outward: [Math.sin(angle), -Math.cos(angle)] });
      });
    }
    if (!data.runways?.length) {
      for (const item of layout?.runwaythreshold ?? []) {
        if (!item.p?.idthr || item.g.type !== 'Point' || (Number.isFinite(item.p.thrtype) && item.p.thrtype !== 0)) continue;
        const [x, y] = local(item.g.coordinates);
        const angle = ((item.p.brngtrue ?? 0) + 180) * Math.PI / 180;
        labels.push({ kind: 'runway', text: item.p.idthr, x, y, priority: 0, outward: [Math.sin(angle), -Math.cos(angle)] });
      }
    }
    for (const stand of data.stands ?? []) {
      const [x, y] = frame.toLocal(stand.lat, stand.lon);
      grow(x, y);
      labels.push({ kind: 'stand', text: standIdent(stand.name) || stand.name, x, y, priority: 4, stand });
    }
    if (!Number.isFinite(bounds.minX)) bounds = { minX: -2000, minY: -2000, maxX: 2000, maxY: 2000 };
  }

  function measure(label) {
    const style = label.style;
    const pad = style.pad ?? 3;
    const key = style.font + '|' + pad + '|' + label.text;
    if (!measured.has(key)) {
      context.font = style.font;
      measured.set(key, { width: Math.ceil(context.measureText(label.text).width) + pad * 2, height: parseFloat(style.font.split(' ')[1]) + pad + 2 });
    }
    return measured.get(key);
  }

  function drawSurface(colors, scale, cx, cy, rotation) {
    // After a repeat draw, reuse the raster for traffic and telemetry. Moving views skip the copy.
    const same = lastSurface && lastSurface.colors === colors && lastSurface.ratio === ratio
      && lastSurface.width === width && lastSurface.height === height
      && lastSurface.scale === scale && lastSurface.cx === cx && lastSurface.cy === cy && lastSurface.bearing === bearing;
    if (same && lastSurface.ready) {
      context.drawImage(surface, 0, 0);
      return;
    }
    const paint = key => colors[key] ?? key;
    const [tx, ty] = rotation.toScreen(-cx * scale, -cy * scale);
    const a = ratio * scale * rotation.cos, b = ratio * scale * rotation.sin;
    context.setTransform(a, -b, b, a, ratio * (width / 2 + tx), ratio * (height / 2 + ty));
    context.lineJoin = 'round';
    for (const entry of groups) {
      if (entry.minZoom && view.zoom < entry.minZoom) continue;
      if (entry.fill) { context.fillStyle = paint(entry.fill); context.fill(entry.path); }
      if (entry.stroke) {
        const lineWidth = Math.max((entry.width ?? 0) / scale, (entry.widthM ?? 0) * frame.unitsPerMeter);
        context.lineCap = entry.round ? 'round' : 'butt';
        context.setLineDash(entry.dashM?.map(m => m * frame.unitsPerMeter) ?? entry.dash?.map(px => px / scale) ?? []);
        if (entry.casing) {
          context.strokeStyle = paint(entry.casing);
          context.lineWidth = lineWidth + 1.8 / scale;
          context.stroke(entry.path);
        }
        context.strokeStyle = paint(entry.stroke);
        context.lineWidth = lineWidth;
        context.stroke(entry.path);
      }
    }
    lastSurface = { colors, ratio, width, height, scale, cx, cy, bearing };
    // Keep one viewport (at most 16 MiB of RGBA) and leave plain airport maps uncached.
    if (same && data.layout && canvas.width * canvas.height <= 4 * 1024 * 1024) {
      if (!surface) {
        surface = document.createElement('canvas');
        surface.width = canvas.width; surface.height = canvas.height;
        surface.addEventListener('contextlost', releaseSurface);
      }
      const buffer = surface.getContext('2d');
      if (buffer) {
        buffer.drawImage(canvas, 0, 0);
        lastSurface.ready = true;
      }
    }
  }

  function draw() {
    resize();
    standHits = [];
    const colors = paletteNow(), styles = textStyles(colors);
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.fillStyle = colors.background;
    context.fillRect(0, 0, canvas.width, canvas.height);
    if (!data || !frame || width < 2 || height < 2) return;
    // Leave room for a horizontal runway designator beyond either threshold.
    if (fitAirport || !view) view = fitView(frame, bounds, width, height, { padding: 44, bearing });
    const scale = 2 ** (view.zoom - REF_ZOOM);
    const [cx, cy] = frame.toLocal(view.lat, view.lon);
    const rotation = mapRotation(bearing);
    const screen = (x, y) => {
      const [dx, dy] = rotation.toScreen((x - cx) * scale, (y - cy) * scale);
      return [dx + width / 2, dy + height / 2];
    };
    drawSurface(colors, scale, cx, cy, rotation);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.setLineDash([]);

    const pointStands = data.standSource !== 'navigraph';
    if (pointStands && view.zoom >= MIN_ZOOM.standDot) {
      context.fillStyle = colors.standDot;
      for (const label of labels) {
        if (label.kind !== 'stand') continue;
        const [x, y] = screen(label.x, label.y);
        if (x < -5 || y < -5 || x > width + 5 || y > height + 5) continue;
        context.beginPath(); context.arc(x, y, 1.8, 0, Math.PI * 2); context.fill();
        standHits.push({ x, y, stand: label.stand });
      }
    }

    const candidates = [];
    for (const label of labels) {
      const selected = label.stand && label.stand === selectedStand;
      if (!selected && view.zoom < (MIN_ZOOM[label.kind] ?? 0)) continue;
      let [x, y] = screen(label.x, label.y);
      if (label.outward) {
        const [dx, dy] = rotation.toScreen(...label.outward);
        x += dx * 22; y += dy * 17;
      }
      if (selected) y -= 24;
      else if (label.kind === 'stand' && pointStands) y -= 11;
      if (x < 0 || x > width || y < 0 || y > height) continue;
      // Anchors require the whole sign to fit. A clipped identifier can look like a different taxiway.
      candidates.push({
        ...label, anchors: [[x, y]],
        style: selected ? styles.selected : styles[label.kind],
        priority: selected ? -1 : label.priority,
      });
    }
    if (selectedStand) {
      const [x, y] = screen(...frame.toLocal(selectedStand.lat, selectedStand.lon));
      context.strokeStyle = colors.selected; context.lineWidth = 1.5;
      context.fillStyle = colors.selectedHalo;
      context.beginPath(); context.arc(x, y, 7, 0, Math.PI * 2); context.fill(); context.stroke();
      context.beginPath(); context.moveTo(x, y - 7); context.lineTo(x, y - 13); context.stroke();
    }
    if (touchdown) {
      const [x, y] = screen(...frame.toLocal(touchdown.lat, touchdown.lon));
      context.fillStyle = colors.touchdownFill; context.strokeStyle = colors.selected; context.lineWidth = 2;
      context.beginPath(); context.arc(x, y, 7, 0, Math.PI * 2); context.fill(); context.stroke();
      context.font = styles.aircraft.font; context.textAlign = 'left'; context.textBaseline = 'middle';
      context.strokeStyle = colors.halo; context.lineWidth = 3;
      context.strokeText('TD', x + 11, y); context.fillStyle = colors.selected; context.fillText('TD', x + 11, y);
    }
    // Draw historical flight track above taxiway/runway surfaces and beneath labels/traffic/ownship.
    drawTrack(screen, colors);
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    const placed = [];
    for (const label of placeLabels(candidates, measure, { width, height, margin: 2 })) {
      const { style, text, x, y } = label;
      const { width: w, height: h } = measure(label);
      if (trafficList.length || label.stand) {
        const box = {
          kind: style === styles.selected ? 'selected' : label.kind,
          x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2,
        };
        if (trafficList.length) placed.push(box);
        if (label.stand) standHits.push({ ...box, stand: label.stand });
      }
      context.save();
      context.translate(x, y);
      context.font = style.font;
      if (style.fill) {
        context.beginPath();
        if (context.roundRect) context.roundRect(-w / 2, -h / 2, w, h, style === styles.stand ? 5 : 3);
        else context.rect(-w / 2, -h / 2, w, h);
        context.fillStyle = style.fill;
        context.fill();
        context.strokeStyle = style.edge;
        context.lineWidth = 1;
        context.stroke();
      } else {
        context.lineWidth = 3;
        context.strokeStyle = colors.halo;
        context.strokeText(text, 0, 0);
      }
      context.fillStyle = style.color;
      context.fillText(text, 0, 0);
      context.restore();
    }
    // Draw live VATSIM traffic above airport labels and beneath ownship.
    drawTraffic(screen, colors, placed);
    // Draw ownship above airport labels and traffic so nothing obscures the user's aircraft.
    if (aircraft) drawAircraft(screen, colors, styles);
  }

  function drawTrack(screen, colors) {
    if (!showTrack || !trackSegments.length) return;
    const trail = new Path2D();
    let hasLine = false;
    for (let s = 0; s < trackSegments.length; s++) {
      const seg = trackSegments[s];
      if (!seg?.length) continue;
      let pts = seg;
      const isLast = s === trackSegments.length - 1;
      if (isLast && aircraft && Number.isFinite(aircraft.lon) && Number.isFinite(aircraft.lat)) {
        const tail = seg.at(-1);
        const dLat = Math.abs(aircraft.lat - tail[1]);
        const dLon = Math.abs(aircraft.lon - tail[0]);
        if ((dLat > 1e-6 || dLon > 1e-6) && dLat < 0.2 && dLon < 0.2) {
          pts = [...seg, [aircraft.lon, aircraft.lat]];
        }
      }
      if (pts.length < 2) continue;
      let started = false;
      for (const [lon, lat] of pts) {
        const [x, y] = screen(...frame.toLocal(lat, lon));
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (!started) { trail.moveTo(x, y); started = true; }
        else trail.lineTo(x, y);
      }
      if (started) hasLine = true;
    }
    if (!hasLine) return;
    context.save();
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.setLineDash([]);
    context.strokeStyle = colors.trackCasing;
    context.lineWidth = 5.4;
    context.stroke(trail);
    context.strokeStyle = colors.track;
    context.lineWidth = 2.8;
    context.stroke(trail);
    context.restore();
  }

  function drawTraffic(screen, colors, obstacles) {
    trafficHits = [];
    if (!trafficList.length) return;
    const project = (lon, lat) => screen(...frame.toLocal(lat, lon));
    const [x, y] = aircraft ? project(aircraft.lon, aircraft.lat) : [];
    const own = aircraft && { x, y, radius: Math.max(21, 35 / metersPerPixel(aircraft.lat, view.zoom)) };
    obstacles.push({ x0: 0, y0: 0, x1: Math.min(width, 380), y1: 105 },
      { x0: 0, y0: height - 68, x1: width, y1: height },
      { x0: width - 66, y0: height - 196, x1: width, y1: height });
    const options = { project, width, height, zoom: view.zoom, own, surface: true, bearing,
      airportIcao: data.icao ?? data.airport?.icao, groundElevationFt: data.airport.elevationFt,
      detailed: trafficDetailed, selected: inspectedTrafficKey, obstacles };
    trafficHits = trafficTargets(trafficList, options);
    paintTraffic(context, trafficHits, options, colors);
  }

  function drawAircraft(screen, colors, styles) {
    const [x, y] = screen(...frame.toLocal(aircraft.lat, aircraft.lon));
    if (x < -90 || y < -90 || x > width + 90 || y > height + 90) return;
    // True to scale when zoomed in (~52 m airliner), with a prominent 30 px minimum floor.
    const size = Math.max(30, 52 / metersPerPixel(aircraft.lat, view.zoom));
    const haloRadius = Math.max(20, size * 0.66);

    // Subtle locator halo ring so ownship stands out immediately against runways and aprons.
    context.save();
    context.fillStyle = colors.aircraftHalo;
    context.beginPath();
    context.arc(x, y, haloRadius, 0, Math.PI * 2);
    context.fill();
    context.strokeStyle = colors.aircraftBody;
    context.globalAlpha = 0.55;
    context.lineWidth = 1.5;
    context.stroke();
    context.restore();

    context.save();
    context.translate(x, y);
    if (!headingActive) context.rotate((trueHeading() ?? 0) * Math.PI / 180);
    context.scale(size, size);
    context.lineJoin = 'round';
    context.lineCap = 'round';
    // High-contrast outer casing separates ownship cleanly from dark runways and white markings.
    context.strokeStyle = colors.aircraftCasing;
    context.lineWidth = 4.4 / size;
    context.stroke(AIRCRAFT);
    context.fillStyle = colors.aircraftBody;
    context.fill(AIRCRAFT);
    context.strokeStyle = colors.aircraftOutline;
    context.lineWidth = 1.5 / size;
    context.stroke(AIRCRAFT);
    context.restore();

    if (aircraft.label) {
      context.font = styles.aircraft.font;
      context.textAlign = 'left';
      context.textBaseline = 'middle';
      context.lineWidth = 3.5;
      context.strokeStyle = colors.halo;
      const lx = x + haloRadius * 0.72 + 6;
      const ly = y + haloRadius * 0.72;
      context.strokeText(aircraft.label, lx, ly);
      context.fillStyle = styles.aircraft.color;
      context.fillText(aircraft.label, lx, ly);
    }
  }

  const gestures = bindMapGestures(box, {
    minZoom: 11, maxZoom: 21.5,
    getView: () => data && view ? view : null,
    getBearing: () => bearing,
    onStart() {
      camera.start(view, aircraft);
      onUserMove?.();
    },
    drawView(next) { fitAirport = false; view = next; draw(); },
    settled() {
      camera.settle(view, width, height, bearing);
      updateHeading();
      centerOnAircraft();
      draw();
    },
    onTap(x, y) {
      let best = trafficTagAt(trafficHits, x, y), bestDist = best ? 0 : Infinity;
      for (const hit of trafficHits) {
        const d = Math.hypot(x - hit.x, y - hit.y);
        if (d <= 16 && d < bestDist) { bestDist = d; best = hit; }
      }
      inspectedTrafficKey = best?.key ?? null;
      onInspect?.(best?.pilot ?? null);
      if (!best) {
        let stand = null, nearest = 11;
        for (const hit of standHits) {
          if (hit.x0 != null) {
            if (x >= hit.x0 && x <= hit.x1 && y >= hit.y0 && y <= hit.y1) { stand = hit.stand; break; }
          } else {
            const distance = Math.hypot(x - hit.x, y - hit.y);
            if (distance < nearest) { nearest = distance; stand = hit.stand; }
          }
        }
        if (stand) {
          selectStand(stand);
          onStand?.(stand);
          return;
        }
      }
      draw();
    },
  });

  function setView(next) { gestures.finish(); view = next; fitAirport = false; draw(); }

  function selectStand(stand, focus = true) {
    const previous = selectedStand;
    selectedStand = stand;
    if (stand && focus) {
      camera.set(false);
      setView({ lat: stand.lat, lon: stand.lon, zoom: Math.max(view?.zoom ?? 17, 17.2) });
    } else if (stand || previous) draw();
    return stand;
  }

  function centerOnAircraft() {
    view = camera.center(view, aircraft, width, height, bearing);
  }
  function follow(on, zoom = Math.max(view?.zoom ?? 16, 16.5)) {
    gestures.finish();
    camera.set(Boolean(on && aircraft && frame));
    if (camera.active) setView({ lat: aircraft.lat, lon: aircraft.lon, zoom });
    return camera.active;
  }
  new ResizeObserver(() => {
    if (!data) return;
    if (camera.active && !gestures.active) { resize(); centerOnAircraft(); }
    draw();
  }).observe(box);
  document.fonts.ready.then(() => { measured.clear(); if (data) draw(); });
  document.addEventListener('akiefb-theme', () => { if (data) draw(); });

  return {
    setData(next, { preserveView = false } = {}) {
      gestures.finish();
      releaseSurface();
      measured.clear();
      // An asynchronous detail layer may arrive after the pilot has moved or focused the map.
      const icao = data?.icao ?? data?.airport?.icao;
      const keep = preserveView && frame && next?.airport && icao && icao === (next.icao ?? next.airport.icao);
      if (!keep) {
        trafficHits = [];
        trafficList = [];
        inspectedTrafficKey = null;
        selectedStand = null;
        touchdown = null;
        camera.set(false);
        view = null;
        fitAirport = true;
      } else if (selectedStand) {
        const { name, lat, lon } = selectedStand;
        selectedStand = next.stands?.find(s => s.name === name && s.lat === lat && s.lon === lon)
          ?? findStand(next.stands ?? [], name, { partial: false });
      }
      data = next;
      frame = next?.airport ? createFrame(next.airport.lat, next.airport.lon) : null;
      if (frame) compile();
      else { groups = []; labels = []; }
      draw();
    },
    fit() { if (frame) { gestures.finish(); fitAirport = true; camera.set(false); draw(); } },
    setHeadingUp(on) {
      if (headingUp === on) return;
      gestures.finish();
      headingUp = on;
      updateHeading(true);
      centerOnAircraft();
      draw();
    },
    zoomBy(delta) {
      if (!view) return;
      gestures.finish();
      fitAirport = false;
      camera.lockZoom();
      view.zoom = Math.max(11, Math.min(21.5, view.zoom + delta));
      centerOnAircraft();
      draw();
    },
    setAircraft(next) {
      if (!next && !aircraft) return;
      aircraft = next;
      if (!gestures.active) { updateHeading(); centerOnAircraft(); draw(); }
    },
    setTrack(segments) {
      trackSegments = Array.isArray(segments) ? segments.map(seg => seg.slice()) : [];
      if (data && !gestures.active) draw();
    },
    appendTrackPoint(summary, previousCount) {
      if (appendTrackDelta(trackSegments, summary, previousCount) && data && !gestures.active) draw();
    },
    setShowTrack(visible) {
      const next = Boolean(visible);
      if (next === showTrack) return;
      showTrack = next;
      if (data && !gestures.active) draw();
    },
    setTraffic(list, detailed = trafficDetailed) {
      trafficList = Array.isArray(list) ? list : [];
      trafficDetailed = Boolean(detailed);
      if (inspectedTrafficKey) {
        const pilot = trafficList.find(p => trafficKey(p) === inspectedTrafficKey);
        const old = trafficHits.find(hit => hit.key === inspectedTrafficKey)?.pilot;
        if (!pilot) inspectedTrafficKey = null;
        if (!pilot || !old || old.onGround !== pilot.onGround || old.aircraft !== pilot.aircraft ||
            old.altitude !== pilot.altitude || old.groundspeed !== pilot.groundspeed ||
            Math.round(old.heading) !== Math.round(pilot.heading)) onInspect?.(pilot ?? null);
      }
      if (!trafficList.length) trafficHits = [];
      if (data && !gestures.active) draw();
    },
    clearInspection() {
      if (inspectedTrafficKey === null) return;
      inspectedTrafficKey = null;
      if (data) draw();
    },
    follow,
    recenter: () => follow(true, 16.5),
    get following() { return camera.active; },
    focusStand(query, options) {
      return selectStand(findStand(data?.stands ?? [], query, options), options?.focus);
    },
    focusTouchdown(point) {
      if (!point && !touchdown) return;
      touchdown = point;
      if (point && frame) {
        selectedStand = null;
        camera.set(false);
        setView({ lat: point.lat, lon: point.lon, zoom: 17.5 });
      } else draw();
    },
    contains(lat, lon) {
      if (!frame || !bounds) return false;
      const [x, y] = frame.toLocal(lat, lon), pad = 1500 * frame.unitsPerMeter;
      return x > bounds.minX - pad && x < bounds.maxX + pad && y > bounds.minY - pad && y < bounds.maxY + pad;
    },
    redraw: draw,
  };
}
