// Canvas airport map with local geometry, runways, stands and own aircraft.
import { bindMapGestures } from '/map-gestures.js';
import { paletteFor } from '/map-palette.js';
import { formatTrafficLabel } from '/vatsim-client.js';
import {
  REF_ZOOM, alongLine, createFrame, findStand, fitView, metersPerPixel, placeLabels, ringCenter, runwayOutline, standIdent, taxiwayName,
} from '/ground-model.js';

const FONT = '"EFB Sans", Arial, sans-serif';
// The airline theme publishes [data-theme-tone]; "day" switches to the pale chart palette.
const paletteNow = () => paletteFor(document.documentElement.dataset.themeTone);
// Layer styles store palette keys, so a tone change repaints without recompiling geometry.
const textStyles = colors => ({
  runway: { font: `700 13px ${FONT}`, color: colors.labelRunway },
  taxiway: { font: `700 12px ${FONT}`, color: colors.labelTaxiway },
  terminal: { font: `700 11px ${FONT}`, color: colors.labelTerminal },
  apron: { font: `500 10px ${FONT}`, color: colors.labelApron },
  deicing: { font: `700 11px ${FONT}`, color: colors.labelDeicing },
  hotspot: { font: `700 11px ${FONT}`, color: colors.labelHotspot },
  stand: { font: `400 11px ${FONT}`, color: colors.labelStand, fill: colors.labelStandFill, edge: colors.labelStandEdge },
  selected: { font: `700 13px ${FONT}`, color: colors.labelSelected, fill: colors.labelSelectedFill, edge: colors.labelSelectedEdge },
  aircraft: { font: `700 12px ${FONT}`, color: colors.labelAircraft },
});
const MIN_ZOOM = { runway: 11.5, taxiway: 14.25, terminal: 14.4, hotspot: 14.4, apron: 15.4, deicing: 15.4, stand: 14.6, standDot: 13.8 };
// Unit airliner, nose up, one aircraft length tall.
const AIRCRAFT = new Path2D('M0 -.5L.06 -.38L.06 -.1L.5 .08L.5 .15L.06 .06L.05 .32L.18 .42L.18 .47L0 .43L-.18 .47L-.18 .42L-.05 .32L-.06 .06L-.5 .15L-.5 .08L-.06 -.1L-.06 -.38Z');
// Minimalist directional chevron arrow for VATSIM traffic targets.
const TRAFFIC_ARROW = new Path2D('M0 -.5L.38 .42L0 .18L-.38 .42Z');

export function createGroundMap({ box, canvas, onUserMove, onInspect }) {
  const context = canvas.getContext('2d');
  let view = null, frame = null, data = null, groups = [], labels = [], bounds = null;
  let selectedStand = null, touchdown = null, aircraft = null, following = false, needsFit = false;
  let trackSegments = [], showTrack = true;
  let trafficList = [], trafficDetailed = false, trafficHits = [], inspectedTrafficKey = null;
  let width = 0, height = 0, ratio = 1;
  const measured = new Map();

  function resize() {
    const rect = box.getBoundingClientRect();
    ratio = Math.min(2, window.devicePixelRatio || 1);
    width = Math.round(rect.width); height = Math.round(rect.height);
    const w = Math.max(1, Math.round(width * ratio)), h = Math.max(1, Math.round(height * ratio));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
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
      fillLayer('runwayelement', 'runway', { fill: 'runway', stroke: 'runwayEdge', width: 1 });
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
      strokeLayer('runwayexitline', () => ['exitline', { stroke: 'exitLine', width: 1, minZoom: 14 }]);
      strokeLayer('taxiwayguidanceline', item => {
        const color = item.p?.color, dashed = item.p?.style === 1;
        if (color === 1) return ['guidance-orange', { stroke: 'guidanceOrange', width: 1.5 }];
        if (color === 2) return ['guidance-blue', { stroke: 'guidanceBlue', width: 1.5 }];
        if (dashed) return ['guidance-white', { stroke: 'guidanceWhite', width: 1, dash: [4, 4] }];
        return ['guidance', { stroke: 'guidance', width: 1.15, round: true }];
      });
      strokeLayer('taxiwayintersectionmarking', () => ['intersection', { stroke: 'intersection', width: 1, dash: [3, 4], minZoom: 15 }]);
      strokeLayer('taxiwayholdingposition', item => item.p?.catstop === 2
        ? ['holding-lowvis', { stroke: 'holdingLowVis', width: 1.4, minZoom: 14 }]
        : ['holding', { stroke: 'holding', width: 1.4, minZoom: 14 }]);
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
        if (Number.isFinite(center.x)) labels.push({ kind: 'apron', text: item.p.idapron, x: center.x, y: center.y, priority: 3, spacing: 420 });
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
    const runwayStyle = { fill: 'runway', stroke: 'runwayEdge', width: 1 };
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
        const centerline = group('lnm-centerline', { stroke: 'marking', width: .55, widthM: .9, dashM: [30, 20], minZoom: 13 });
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
    const key = style.font + '|' + label.text;
    if (!measured.has(key)) {
      context.font = style.font;
      measured.set(key, { width: context.measureText(label.text).width + 6, height: parseFloat(style.font.split(' ')[1]) + 4 });
    }
    return measured.get(key);
  }

  function draw() {
    resize();
    const colors = paletteNow(), styles = textStyles(colors);
    const paint = key => colors[key] ?? key;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.fillStyle = colors.background;
    context.fillRect(0, 0, canvas.width, canvas.height);
    if (!data || !frame || width < 2 || height < 2) return;
    if (needsFit || !view) { view = fitView(frame, bounds, width, height); needsFit = false; }
    const scale = 2 ** (view.zoom - REF_ZOOM);
    const [cx, cy] = frame.toLocal(view.lat, view.lon);
    const screen = (x, y) => [(x - cx) * scale + width / 2, (y - cy) * scale + height / 2];
    context.setTransform(ratio * scale, 0, 0, ratio * scale, ratio * (width / 2 - cx * scale), ratio * (height / 2 - cy * scale));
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
      }
    }

    const candidates = [];
    for (const label of labels) {
      const selected = label.stand && label.stand === selectedStand;
      if (!selected && view.zoom < (MIN_ZOOM[label.kind] ?? 0)) continue;
      let [x, y] = screen(label.x, label.y);
      if (label.outward) { x += label.outward[0] * 16; y += label.outward[1] * 16; }
      if (selected) y -= 20;
      else if (label.kind === 'stand' && pointStands) y -= 10;
      candidates.push({
        ...label, x, y,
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
    for (const label of placeLabels(candidates, measure, { width, height, margin: 2 })) {
      const { style, text, x, y, outward } = label;
      context.save();
      context.translate(x, y);
      if (outward) {
        const angle = Math.atan2(outward[0], -outward[1]);
        context.rotate(angle > Math.PI / 2 ? angle - Math.PI : angle < -Math.PI / 2 ? angle + Math.PI : angle);
      }
      context.font = style.font;
      if (style.fill) {
        const { width: w, height: h } = measure(label);
        context.fillStyle = style.fill;
        context.fillRect(-w / 2, -h / 2, w, h);
        context.strokeStyle = style.edge;
        context.lineWidth = 1;
        context.strokeRect(-w / 2, -h / 2, w, h);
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
    drawTraffic(screen, colors);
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

  function drawTraffic(screen, colors) {
    trafficHits = [];
    if (!trafficList.length) return;
    const labelFont = `700 10.5px ${FONT}`;
    const detailFont = `500 9.5px "EFB Mono", monospace`;
    for (const pilot of trafficList) {
      const [x, y] = screen(...frame.toLocal(pilot.lat, pilot.lon));
      if (x < -70 || y < -70 || x > width + 70 || y > height + 70) continue;
      const size = Math.max(16, Math.min(34, 30 / metersPerPixel(pilot.lat, view.zoom)));
      const key = `${pilot.cid}:${pilot.callsign}`;
      if (inspectedTrafficKey === key) {
        context.save();
        context.beginPath();
        context.arc(x, y, Math.max(13, size * 0.62), 0, Math.PI * 2);
        context.strokeStyle = colors.trafficBody;
        context.lineWidth = 1.8;
        context.stroke();
        context.restore();
      }
      context.save();
      context.translate(x, y);
      context.rotate((pilot.heading ?? 0) * Math.PI / 180);
      context.scale(size, size);
      context.lineJoin = 'miter';
      context.miterLimit = 3;
      context.fillStyle = colors.trafficBody;
      context.fill(TRAFFIC_ARROW);
      context.strokeStyle = colors.trafficOutline;
      context.lineWidth = 0.9 / size;
      context.stroke(TRAFFIC_ARROW);
      context.restore();

      trafficHits.push({ x, y, radius: Math.max(16, size * 0.65), key, pilot });

      if (view.zoom >= 13.2) {
        const { primary, details } = formatTrafficLabel(pilot, trafficDetailed, { surface: true });
        context.save();
        context.font = labelFont;
        let boxW = context.measureText(primary).width;
        if (details.length) {
          context.font = detailFont;
          for (const line of details) boxW = Math.max(boxW, context.measureText(line).width);
        }
        const padX = 5, padY = 3, lineH = 11.5;
        const totalW = Math.ceil(boxW + padX * 2);
        const totalH = Math.ceil(12.5 + details.length * lineH + padY * 2);
        const bx = Math.round(x + size * 0.42 + 5);
        const by = Math.round(y - totalH / 2);
        context.fillStyle = colors.labelTrafficFill;
        context.strokeStyle = colors.labelTrafficEdge;
        context.lineWidth = 1;
        context.fillRect(bx, by, totalW, totalH);
        context.strokeRect(bx, by, totalW, totalH);
        context.textAlign = 'left';
        context.textBaseline = 'top';
        context.fillStyle = colors.labelTraffic;
        context.font = labelFont;
        context.fillText(primary, bx + padX, by + padY);
        if (details.length) {
          context.font = detailFont;
          details.forEach((line, idx) => {
            context.fillText(line, bx + padX, by + padY + 12.5 + idx * lineH);
          });
        }
        context.restore();
      }
    }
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
    context.rotate((aircraft.headingTrue ?? 0) * Math.PI / 180);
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
    drawView(next) { view = next; following = false; draw(); onUserMove?.(); },
    onTap(x, y) {
      let best = null, bestDist = Infinity;
      for (const hit of trafficHits) {
        const d = Math.hypot(x - hit.x, y - hit.y);
        if (d <= hit.radius && d < bestDist) { bestDist = d; best = hit; }
      }
      inspectedTrafficKey = best?.key ?? null;
      draw();
      onInspect?.(best?.pilot ?? null);
    },
  });

  function setView(next) { gestures.finish(); view = next; needsFit = false; draw(); }

  new ResizeObserver(() => { if (data) draw(); }).observe(box);
  document.fonts.ready.then(() => { measured.clear(); if (data) draw(); });
  // The airline theme switches palettes; repaint so the map follows the day tone.
  document.addEventListener('akiefb-theme', () => { if (data) draw(); });

  return {
    setData(next) {
      gestures.finish();
      data = next;
      selectedStand = null;
      touchdown = null;
      following = false;
      frame = next?.airport ? createFrame(next.airport.lat, next.airport.lon) : null;
      if (frame) compile();
      view = null;
      needsFit = true;
      draw();
    },
    fit() { if (frame) { gestures.finish(); needsFit = true; following = false; draw(); } },
    zoomBy(delta) {
      if (!view) return;
      setView({ ...view, zoom: Math.max(11, Math.min(21.5, view.zoom + delta)) });
    },
    setAircraft(next) {
      if (!next && !aircraft) return;
      aircraft = next;
      if (aircraft && following && frame && !gestures.active) view = { lat: aircraft.lat, lon: aircraft.lon, zoom: Math.max(view?.zoom ?? 16, 15.5) };
      if (!gestures.active) draw();
    },
    setTrack(segments) {
      trackSegments = Array.isArray(segments) ? segments.map(seg => seg.slice()) : [];
      if (data && !gestures.active) draw();
    },
    appendTrackPoint(point, segmentBreak = false) {
      if (!Array.isArray(point) || point.length < 2) return;
      if (segmentBreak || !trackSegments.length) trackSegments.push([point]);
      else trackSegments.at(-1).push(point);
      if (data && !gestures.active) draw();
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
      if (data && !gestures.active) draw();
    },
    clearInspection() {
      if (inspectedTrafficKey === null) return;
      inspectedTrafficKey = null;
      if (data) draw();
    },
    follow(on) {
      following = Boolean(on && aircraft);
      if (following) setView({ lat: aircraft.lat, lon: aircraft.lon, zoom: Math.max(view?.zoom ?? 16, 16.5) });
      return following;
    },
    get following() { return following; },
    focusStand(query, options) {
      selectedStand = findStand(data?.stands ?? [], query, options);
      if (selectedStand) {
        setView({ lat: selectedStand.lat, lon: selectedStand.lon, zoom: Math.max(view?.zoom ?? 17, 17.2) });
        following = false;
      } else draw();
      return selectedStand;
    },
    focusTouchdown(point) {
      if (!point && !touchdown) return;
      touchdown = point;
      if (point && frame) {
        selectedStand = null;
        following = false;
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
