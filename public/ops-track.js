// Lightweight offline SVG Flight Track preview map for OPS Conclusion reports.
// Reuses /otp-basemap.svg#world and /map-projection.js with zero external SDK dependencies.
import { TILE, project, wrapNear } from './map-projection.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const W = 600;
const H = 230;
const PAD_X = 44;
const PAD_Y = 30;
const finite = Number.isFinite;

function svgEl(tag, attrs = {}, text = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (text != null) node.textContent = text;
  return node;
}

function validPair(pt) {
  return Array.isArray(pt) && pt.length >= 2 && finite(pt[0]) && finite(pt[1])
    && Math.abs(pt[1]) <= 85 && Math.abs(pt[0]) <= 180;
}

/**
 * Compute fitted Mercator view and wrapped screen coordinates for an OPS report's track + route.
 * Exported pure helper so geometry & antimeridian wrapping can be unit-tested directly.
 */
export function buildOpsTrackGeometry(report) {
  const f = report?.flight ?? {};
  const rawSegments = (report?.track?.segments ?? [])
    .map(seg => Array.isArray(seg) ? seg.filter(validPair) : [])
    .filter(seg => seg.length >= 2);
  const rawPlan = Array.isArray(report?.track?.plannedRoute)
    ? report.track.plannedRoute.filter(validPair)
    : [];

  const dep = finite(f.originLatitude) && finite(f.originLongitude)
    ? { icao: f.origin || 'DEP', lat: f.originLatitude, lon: f.originLongitude }
    : rawPlan.length ? { icao: f.origin || 'DEP', lat: rawPlan[0][1], lon: rawPlan[0][0] }
      : rawSegments.length ? { icao: f.origin || 'DEP', lat: rawSegments[0][0][1], lon: rawSegments[0][0][0] } : null;

  const arr = finite(f.destinationLatitude) && finite(f.destinationLongitude)
    ? { icao: f.destination || 'ARR', lat: f.destinationLatitude, lon: f.destinationLongitude }
    : rawPlan.length >= 2 ? { icao: f.destination || 'ARR', lat: rawPlan.at(-1)[1], lon: rawPlan.at(-1)[0] }
      : rawSegments.length ? { icao: f.destination || 'ARR', lat: rawSegments.at(-1).at(-1)[1], lon: rawSegments.at(-1).at(-1)[0] } : null;

  const allRaw = [
    ...rawSegments.flat(),
    ...rawPlan,
    ...(dep ? [[dep.lon, dep.lat]] : []),
    ...(arr ? [[arr.lon, arr.lat]] : []),
  ];
  if (allRaw.length < 2) return null;

  // Unwrap longitudes continuously starting from the first point to handle Pacific/antimeridian crossings.
  let refLon = allRaw[0][0];
  const unwrap = (lon, lat) => {
    const w = wrapNear(lon, refLon);
    return project(Math.max(-83, Math.min(83, lat)), w, 0);
  };

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const grow = p => {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  };

  const segmentsWorld = rawSegments.map(seg => {
    let prev = refLon;
    return seg.map(([lon, lat]) => {
      prev = wrapNear(lon, prev);
      const p = project(Math.max(-83, Math.min(83, lat)), prev, 0);
      grow(p);
      return p;
    });
  });
  const planWorld = (() => {
    let prev = refLon;
    return rawPlan.map(([lon, lat]) => {
      prev = wrapNear(lon, prev);
      const p = project(Math.max(-83, Math.min(83, lat)), prev, 0);
      grow(p);
      return p;
    });
  })();
  const depWorld = dep ? unwrap(dep.lon, dep.lat) : null;
  if (depWorld) grow(depWorld);
  const arrWorld = arr ? (() => {
    const anchor = segmentsWorld.length ? segmentsWorld.at(-1).at(-1) : depWorld;
    const targetLon = anchor ? (anchor.x / TILE) * 360 - 180 : refLon;
    const p = project(Math.max(-83, Math.min(83, arr.lat)), wrapNear(arr.lon, targetLon), 0);
    grow(p);
    return p;
  })() : null;

  const spanX = Math.max(0.8, maxX - minX);
  const spanY = Math.max(0.4, maxY - minY);
  const scale = Math.min((W - PAD_X * 2) / spanX, (H - PAD_Y * 2) / spanY);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const left = cx - (W / 2) / scale;
  const top = cy - (H / 2) / scale;
  const viewW = W / scale;
  const viewH = H / scale;

  const toScreen = p => [
    Math.round(((p.x - left) * scale) * 10) / 10,
    Math.round(((p.y - top) * scale) * 10) / 10,
  ];

  return {
    baseViewBox: `${left.toFixed(4)} ${top.toFixed(4)} ${viewW.toFixed(4)} ${viewH.toFixed(4)}`,
    firstTile: Math.floor(left / TILE),
    lastTile: Math.floor((left + viewW) / TILE),
    segments: segmentsWorld.map(seg => seg.map(toScreen)),
    planned: planWorld.map(toScreen),
    dep: dep && depWorld ? { icao: dep.icao, at: toScreen(depWorld) } : null,
    arr: arr && arrWorld ? { icao: arr.icao, at: toScreen(arrWorld) } : null,
    hasFlownTrack: segmentsWorld.length > 0,
  };
}

function polylinePath(points) {
  return points.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
}

export function renderOpsTrackMap(baseSvg, overlaySvg, report) {
  const geom = buildOpsTrackGeometry(report);
  if (!geom) {
    baseSvg.replaceChildren();
    overlaySvg.replaceChildren();
    return null;
  }

  baseSvg.setAttribute('viewBox', geom.baseViewBox);
  baseSvg.replaceChildren(
    ...Array.from({ length: geom.lastTile - geom.firstTile + 1 }, (_, i) =>
      svgEl('use', { href: '/otp-basemap.svg#world', x: (geom.firstTile + i) * TILE })),
  );

  overlaySvg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const nodes = [];

  if (geom.planned.length >= 2) {
    nodes.push(svgEl('path', {
      d: polylinePath(geom.planned),
      class: 'ops-track-plan',
    }));
  }

  for (const seg of geom.segments) {
    const d = polylinePath(seg);
    nodes.push(svgEl('path', { d, class: 'ops-track-casing' }));
    nodes.push(svgEl('path', { d, class: 'ops-track-flown' }));
  }

  // Fallback subtle great-circle connector when no track or planned route waypoints exist (only DEP + ARR).
  if (!geom.segments.length && geom.planned.length < 2 && geom.dep && geom.arr) {
    nodes.push(svgEl('path', {
      d: polylinePath([geom.dep.at, geom.arr.at]),
      class: 'ops-track-plan',
    }));
  }

  const drawMarker = (marker, role) => {
    if (!marker) return;
    const [x, y] = marker.at;
    const alignRight = x > W - 78;
    const lx = alignRight ? x - 10 : x + 10;
    const ly = y < 24 ? y + 14 : y - 8;
    const g = svgEl('g', { class: `ops-track-apt ops-track-${role}` });
    g.append(
      svgEl('circle', { cx: x, cy: y, r: 5.5, class: 'ops-track-dot-halo' }),
      svgEl('circle', { cx: x, cy: y, r: 3.6, class: 'ops-track-dot' }),
      svgEl('text', {
        x: lx,
        y: ly,
        'text-anchor': alignRight ? 'end' : 'start',
        class: 'ops-track-label-halo',
      }, marker.icao),
      svgEl('text', {
        x: lx,
        y: ly,
        'text-anchor': alignRight ? 'end' : 'start',
        class: 'ops-track-label',
      }, marker.icao),
    );
    nodes.push(g);
  };

  drawMarker(geom.dep, 'dep');
  drawMarker(geom.arr, 'arr');
  overlaySvg.replaceChildren(...nodes);
  return geom;
}
