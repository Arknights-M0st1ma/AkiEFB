// Both MAP views use CSS pixels. Leave every VATSIM position available for inspection.
import { formatTrafficLabel, isTrafficOnGround } from './vatsim-client.js';
import { placeChartLabels } from './chart-symbology.js';

export const trafficKey = pilot => pilot.cid + ':' + pilot.callsign;

const ICAO_CODE = /^[A-Z0-9]{4}$/u;
const normIcao = value => typeof value === 'string' ? value.trim().toUpperCase() : '';

/**
 * Classify nearby airport traffic into 'departure', 'arrival', or 'other' relative to the
 * active AIRPORT MAP station using flight-plan origin/destination and surface state.
 */
export function classifyAirportTraffic(pilot, airportIcao, { groundElevationFt = null } = {}) {
  const airport = normIcao(airportIcao);
  if (!ICAO_CODE.test(airport) || !pilot) return 'other';
  const dep = normIcao(pilot.departure);
  const arr = normIcao(pilot.arrival);
  if (dep === airport && arr !== airport) return 'departure';
  if (arr === airport && dep !== airport) return 'arrival';
  if (dep === airport && arr === airport) {
    if (isTrafficOnGround(pilot, { groundElevationFt })) return 'departure';
    const vs = Number(pilot.verticalSpeedFpm);
    if (Number.isFinite(vs)) {
      if (vs < -200) return 'arrival';
      if (vs > 200) return 'departure';
    }
    return 'other';
  }
  return 'other';
}

export function trafficColorsFor(role, colors) {
  if (role === 'departure' && colors.trafficDepBody) {
    return {
      body: colors.trafficDepBody,
      outline: colors.trafficDepOutline ?? colors.trafficOutline,
      label: colors.labelTrafficDep ?? colors.labelTraffic,
      fill: colors.labelTrafficDepFill ?? colors.labelTrafficFill,
      edge: colors.labelTrafficDepEdge ?? colors.labelTrafficEdge,
    };
  }
  if (role === 'arrival' && colors.trafficArrBody) {
    return {
      body: colors.trafficArrBody,
      outline: colors.trafficArrOutline ?? colors.trafficOutline,
      label: colors.labelTrafficArr ?? colors.labelTraffic,
      fill: colors.labelTrafficArrFill ?? colors.labelTrafficFill,
      edge: colors.labelTrafficArrEdge ?? colors.labelTrafficEdge,
    };
  }
  if (role === 'other' && colors.trafficOtherBody) {
    return {
      body: colors.trafficOtherBody,
      outline: colors.trafficOtherOutline ?? colors.trafficOutline,
      label: colors.labelTrafficOther ?? colors.labelTraffic,
      fill: colors.labelTrafficOtherFill ?? colors.labelTrafficFill,
      edge: colors.labelTrafficOtherEdge ?? colors.labelTrafficEdge,
    };
  }
  return {
    body: colors.trafficBody,
    outline: colors.trafficOutline,
    label: colors.labelTraffic,
    fill: colors.labelTrafficFill,
    edge: colors.labelTrafficEdge,
  };
}

export function trafficTargets(pilots, { project, width, height, zoom, own, selected, surface, detailed, groundElevationFt, airportIcao }) {
  const targets = [];
  const focus = own && own.x >= 0 && own.x < width && own.y >= 0 && own.y < height ? own : null;
  const activeAirport = surface ? normIcao(airportIcao) : '';
  for (const pilot of pilots) {
    if (!surface && isTrafficOnGround(pilot)) continue;
    const [x, y] = project(pilot.lon, pilot.lat);
    if (!(x >= -14 && y >= -14 && x <= width + 14 && y <= height + 14)) continue;
    const key = trafficKey(pilot);
    const distance = Math.hypot(x - (focus?.x ?? width / 2), y - (focus?.y ?? height / 2));
    const parked = surface && pilot.groundspeed < 3 && isTrafficOnGround(pilot, { groundElevationFt });
    const role = activeAirport ? classifyAirportTraffic(pilot, activeAirport, { groundElevationFt }) : null;
    // Coarse bands keep the order stable between 200 ms position updates.
    const vertical = !surface && Number.isFinite(focus?.altitudeFt) && Number.isFinite(pilot.altitude)
      ? Math.min(4, Math.floor(Math.abs(pilot.altitude - focus.altitudeFt) / 3000)) : 0;
    const rank = Math.floor(distance / 60) + vertical + (parked ? 6 : 0);
    targets.push({ key, x, y, pilot, rank, selected: selected === key, parked, role });
  }
  targets.sort((a, b) => b.selected - a.selected || a.rank - b.rank || a.key.localeCompare(b.key));

  const range = Math.min(1, Math.max(0, (zoom - (surface ? 13 : 4)) / 4));
  const overview = zoom < (surface ? 13.2 : 4.2);
  // Crowd pressure is per viewport area. A busy hub and a quiet sector can share one zoom.
  const density = Math.min(1, Math.max(0, (targets.length * 4000 / (width * height) - .2) / .95));
  const expand = surface && detailed && zoom >= 15;
  const dx = (expand ? 225 : 136) - 52 * range + 72 * density;
  const dy = (expand ? 130 : 114) - 45 * range + 54 * density;
  const labels = [];
  for (const target of targets) {
    const { x, y, selected, parked } = target;
    target.radius = selected ? 9 : overview ? 5 : 7.5 - density * 1.5;
    if (!selected && (overview || (parked && zoom < 15))) continue;
    if (!selected && labels.some(p => Math.abs(p.x - x) < dx && Math.abs(p.y - y) < dy)) continue;
    labels.push(target);
    target.label = surface
      ? formatTrafficLabel(target.pilot, expand || (selected && detailed), { groundElevationFt })
      : { primary: target.pilot.callsign, details: [] };
    target.label.fontSize = selected || zoom >= (surface ? 16 : 9) ? 10 : 9;
  }
  return targets;
}

export function trafficLabels(targets, measure, { width, height, obstacles = [], own, corridor, surface }) {
  const blocked = obstacles.slice();
  if (own) {
    const { x, y, radius: r } = own;
    blocked.push({ x0: x - r, y0: y - r, x1: x + r, y1: y + r });
  }
  const candidates = [];
  for (const target of targets) {
    const { x, y, radius, selected, label } = target;
    const r = radius + (selected ? 4 : 0);
    blocked.push({ x0: x - r, y0: y - r, x1: x + r, y1: y + r });
    if (!label) continue;
    const nameFont = '500 ' + label.fontSize + 'px "EFB Sans", sans-serif';
    const dataFont = '500 ' + label.fontSize + 'px "EFB Mono", monospace';
    const mainWidth = Math.ceil(Math.max(measure(label.primary, nameFont),
      label.aircraft ? measure(label.aircraft, dataFont) : 0, label.altitude ? measure(label.altitude, dataFont) : 0));
    const detailWidth = Math.ceil(Math.max(0, ...label.details.map(line => measure(line, dataFont))));
    const pad = surface ? 6 : 4;
    const tagWidth = mainWidth + 2 * pad + (detailWidth ? detailWidth + 12 : 0);
    const step = label.fontSize + 2;
    const tagHeight = surface ? step * (label.altitude ? 3 : 2) + 7 : label.fontSize + 6;
    const size = { width: tagWidth, height: tagHeight, pad, nameFont, dataFont, mainWidth, detailWidth, step };
    // Try a second ring of anchors around crowded airport signs and the selected target.
    candidates.push({ kind: 'traffic', text: label.primary, target, x, y, size,
      priority: selected || surface ? 0 : 2, pointAnchor: true, anchorPad: r + 6 });
  }
  return candidates.length ? placeChartLabels(candidates, label => label.size,
    { width, height, obstacles: blocked, corridor, corridorPriority: 0 }) : [];
}

// Rotate the symbol relative to the chart, never its data tag.
let arrow;
export function paintTraffic(ctx, targets, options, colors) {
  if (!targets.length) return;
  arrow ??= new Path2D('M0-7.5L5.6 5.8L0 2.6L-5.6 5.8Z');
  ctx.save();
  ctx.setLineDash([]);
  ctx.lineJoin = 'round';
  const labels = trafficLabels(targets, (text, font) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  }, options);

  // Point each tag to its own arrow even if other aircraft are just as close.
  ctx.lineWidth = 1.25;
  for (const { target, x, y, size } of labels) {
    const tone = trafficColorsFor(target.role, colors);
    const endX = Math.max(x - size.width / 2, Math.min(target.x, x + size.width / 2));
    const endY = Math.max(y - size.height / 2, Math.min(target.y, y + size.height / 2));
    const dx = endX - target.x, dy = endY - target.y;
    const dist = Math.hypot(dx, dy);
    if (!dist) continue;
    const start = (target.radius + (target.selected ? 4 : 0)) / dist;
    ctx.strokeStyle = tone.edge;
    ctx.beginPath();
    ctx.moveTo(target.x + start * dx, target.y + start * dy);
    ctx.lineTo(endX, endY);
    ctx.stroke();
  }

  // Paint the selected aircraft last, even when positions coincide.
  for (let i = targets.length - 1; i >= 0; i--) {
    const { x, y, radius, pilot, selected, label, role } = targets[i];
    const tone = trafficColorsFor(role, colors);
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = tone.body;
    ctx.strokeStyle = tone.outline;
    if (selected) {
      ctx.beginPath();
      ctx.arc(0, 0, radius + 4, 0, 2 * Math.PI);
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = tone.body;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.strokeStyle = tone.outline;
    }
    ctx.rotate(((pilot.heading ?? 0) - (options.bearing ?? 0)) * Math.PI / 180);
    ctx.scale(radius / 7.5, radius / 7.5);
    ctx.globalAlpha = label ? 1 : .78;
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 3;
    ctx.lineWidth = 1;
    ctx.fill(arrow);
    ctx.stroke(arrow);
    ctx.restore();
  }
  ctx.textBaseline = 'middle';
  for (const { target, x, y, size } of labels) {
    const { label, selected, role } = target;
    const tone = trafficColorsFor(role, colors);
    const left = Math.round(x - size.width / 2), top = Math.round(y - size.height / 2);
    ctx.fillStyle = tone.fill;
    ctx.strokeStyle = selected ? tone.body : tone.edge;
    ctx.lineWidth = selected ? 2 : 1;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(left, top, size.width, size.height, 4);
    else ctx.rect(left, top, size.width, size.height);
    ctx.fill();
    ctx.stroke();
    const titleY = top + (label.aircraft ? 4 + size.step / 2 : size.height / 2);
    const centerX = left + size.pad + size.mainWidth / 2;
    ctx.textAlign = 'center';
    ctx.fillStyle = tone.label;
    ctx.font = size.nameFont;
    ctx.fillText(label.primary, centerX, titleY);
    if (label.aircraft) {
      ctx.font = size.dataFont;
      ctx.fillText(label.aircraft, centerX, titleY + size.step);
      if (label.altitude) ctx.fillText(label.altitude, centerX, titleY + 2 * size.step);
    }
    if (size.detailWidth) {
      ctx.textAlign = 'left';
      const divider = left + size.mainWidth + 12;
      ctx.globalAlpha = .25;
      ctx.fillRect(divider, top + 5, 1, size.height - 10);
      ctx.globalAlpha = 1;
      label.details.forEach((line, i) => {
        if (line) ctx.fillText(line, divider + 6, titleY + i * size.step);
      });
    }
    target.box = { left, top, right: left + size.width, bottom: top + size.height };
  }
  ctx.restore();
}

export function trafficTagAt(targets, x, y) {
  return targets.find(({ box }) => box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom);
}
