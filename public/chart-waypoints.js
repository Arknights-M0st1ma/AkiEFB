import { canDirectTo, validPosition } from './navlog-model.js';
import { sameWaypoint } from './navlog-procedures.js';

// Map-only airports, procedure connectors and anonymous vector legs have no
// log row. Identify occurrences in route order, including repeated fixes.
export function linkWaypoints(linked, shapes, fixes) {
  const byName = new Map();
  for (const [i, fix] of fixes.entries()) {
    if (!fix.ident || !validPosition(fix)) continue;
    const name = fix.ident.toUpperCase();
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(i);
  }
  let next = 0;
  const targets = [];
  for (const point of linked.route) {
    if (point.synthetic || !point.located || !point.ident) continue;
    const candidates = byName.get(point.ident.toUpperCase());
    const index = candidates?.find(i => i >= next && sameWaypoint(fixes[i],
      { ident: point.ident, latitude: point.lat, longitude: point.lon }));
    if (index === undefined) continue;
    point.logIndex = index;
    next = index + 1;
    if (!point.airport && !/^(?:T\/?O[CD]|T\/[CD])$/i.test(point.ident)) targets.push(point);
  }
  const endpoint = side => side === 'departure' ? linked.route.findLast(p => p.terminalSide === side)
    : linked.route.find(p => p.terminalSide === side);
  for (const point of linked.located) {
    const mapped = point.connector ? endpoint(point.terminalSide) : linked.route[point.index];
    point.logIndex = mapped?.logIndex;
  }
  // Annotate copies only. A repeated IF at the start of the next section
  // refers to the same visible marker, not the next occurrence on a loop.
  for (const [side, geometry] of Object.entries(shapes)) {
    if (!geometry?.paths) continue;
    const terminal = linked.route.filter(p => p.terminalSide === side);
    const edge = side === 'departure' ? linked.route[terminal.length] : linked.route.at(-terminal.length - 1);
    if (edge) side === 'departure' ? terminal.push(edge) : terminal.unshift(edge);
    let previous, cursor = 0;
    shapes[side] = { ...geometry, paths: geometry.paths.map(path => ({ ...path, legs: path.legs.map(leg => {
      if (!leg.at || !leg.ident) return leg;
      const match = p => p?.ident === leg.ident && p.lat === leg.at[1] && p.lon === leg.at[0];
      if (!match(previous)) {
        const index = terminal.findIndex((p, i) => i >= cursor && match(p));
        if (index < 0) return leg;
        previous = terminal[index];
        cursor = index + 1;
      }
      return { ...leg, logIndex: previous.logIndex };
    }) })) };
  }
  return targets;
}

// Translate recorder progress to the visible enroute polyline. Route order
// disambiguates a rejoin fix at the exact position of an earlier passage.
export function chartProgress(points, progress) {
  if (!Number.isFinite(progress)) return null;
  let previous;
  for (const [index, point] of points.entries()) {
    const fix = point.synthetic && index === 0 ? -1 : point.logIndex;
    if (fix == null) continue;
    if (progress <= fix) {
      if (!previous) return index;
      const fraction = (progress - previous.fix) / (fix - previous.fix);
      return previous.index + fraction * (index - previous.index);
    }
    previous = { index, fix };
  }
  return previous?.index ?? null;
}

export function waypointHits(points, project, x, y, fixes, log) {
  const hits = [];
  for (const p of points) {
    const [px, py] = project(p);
    const distance = Math.hypot(px - x, py - y);
    if (distance <= 17 && canDirectTo(fixes, p.logIndex, log?.records, log?.route, log?.progress)) {
      hits.push({ p, distance });
    }
  }
  hits.sort((a,b) => a.distance - b.distance || a.p.logIndex - b.p.logIndex);
  return hits.filter(hit => hit.distance <= hits[0].distance + 6).map(hit => hit.p);
}

export function waypointPlacement([x,y], width, height, menuWidth, menuHeight, aircraft) {
  if (x < 0 || y < 0 || x > width || y > height) return null;
  const clamp = (value, max) => Math.max(6, Math.min(max - 6, value));
  // When both sides fit, open away from ownship while following a close fix.
  const spaceLeft = x >= menuWidth + 22, spaceAbove = y >= menuHeight + 22;
  const right = x + menuWidth + 22 <= width && !(spaceLeft && aircraft && aircraft[0] > x);
  const below = y + menuHeight + 22 <= height && !(spaceAbove && aircraft && aircraft[1] > y);
  const left = right ? x + 16 : x - menuWidth - 16;
  const top = below ? y + 12 : y - menuHeight - 12;
  return [Math.round(clamp(left, width - menuWidth)), Math.round(clamp(top, height - menuHeight))];
}
