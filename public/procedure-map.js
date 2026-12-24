// Interactive procedure comparison map reusing AkiEFB's Web Mercator projection,
// offline Natural Earth 10m basemap, and ICAO Annex 4 MAP symbology.
import { TILE, project, unproject, wrapNear } from './map-projection.js';
import { createChartBasemap } from './chart-basemap.js';
import {
  drawIcaoWaypoint,
  drawIcaoAirport,
  drawHoldingPattern,
  procedureAltitudeRows,
  procedureSpeedRow,
  drawAltitudeBars,
  sampleArcLeg,
  rangeRingRadii,
} from './chart-symbology.js';

const DEG = Math.PI / 180;
const EARTH_NM = 3440.065;
const MIN_ZOOM = 4.2;
const MAX_ZOOM = 13.5;
const FIT_MIN_ZOOM = 4.5;
const FIT_MAX_ZOOM_APP = 11.4;
const FIT_MAX_ZOOM_PROC = 10.6;
const FIT_ANIM_MS = 240;

/** Initial great-circle true bearing in degrees (1–360) from [lon, lat] a to b. */
export function bearingDeg(a, b) {
  if (!a || !b) return null;
  const [lon1, lat1] = a, [lon2, lat2] = b;
  if (![lon1, lat1, lon2, lat2].every(Number.isFinite)) return null;
  if (Math.abs(lon2 - lon1) < 1e-6 && Math.abs(lat2 - lat1) < 1e-6) return null;
  const phi1 = lat1 * DEG, phi2 = lat2 * DEG;
  const dLon = (lon2 - lon1) * DEG;
  const y = Math.sin(dLon) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
  const raw = ((Math.atan2(y, x) / DEG) + 360) % 360;
  return Math.round(raw) || 360;
}

/** Great-circle distance in nautical miles between [lon, lat] points. */
export function haversineNm(a, b) {
  if (!a || !b) return 0;
  const [lon1, lat1] = a, [lon2, lat2] = b;
  if (![lon1, lat1, lon2, lat2].every(Number.isFinite)) return 0;
  const dLat = (lat2 - lat1) * DEG;
  let dLon = (lon2 - lon1) * DEG;
  if (dLon > Math.PI) dLon -= 2 * Math.PI;
  else if (dLon < -Math.PI) dLon += 2 * Math.PI;
  const s1 = Math.sin(dLat / 2), s2 = Math.sin(dLon / 2);
  const h = s1 * s1 + Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * s2 * s2;
  return 2 * EARTH_NM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function fmtAltNum(ft, transitionAltFt = 18000) {
  const n = Math.round(ft);
  if (transitionAltFt > 0 && n >= transitionAltFt && n % 100 === 0) {
    return 'FL' + String(Math.round(n / 100)).padStart(3, '0');
  }
  return String(n);
}

/** Format ARINC altitude tuple [descriptor, alt1, alt2] into compact text. */
export function formatAltitudeConstraint(altitude, transitionAltFt = 18000) {
  if (!Array.isArray(altitude) || !Number.isFinite(altitude[1]) || altitude[1] <= 0) return '';
  const [descRaw, alt1, alt2] = altitude;
  const desc = String(descRaw ?? '').trim().toUpperCase();
  const a1 = fmtAltNum(alt1, transitionAltFt);
  if (desc === 'B' && Number.isFinite(alt2) && alt2 > 0) {
    const low = Math.min(alt1, alt2), high = Math.max(alt1, alt2);
    return `${fmtAltNum(low, transitionAltFt)}–${fmtAltNum(high, transitionAltFt)}`;
  }
  if (desc === '+' || desc === 'G' || desc === 'H') return `${a1}A`;
  if (desc === '-') return `${a1}B`;
  return a1;
}

/** Format ARINC speed tuple [type, kts] using the unified MAP STAR/SID speed style. */
export function formatSpeedConstraint(speed) {
  return procedureSpeedRow(speed)?.text ?? '';
}

/** Sample smooth polyline points along an RF/AF arc using MAP's shared sampler. */
export function sampleArcPoints(prevAt, endAt, arc) {
  return sampleArcLeg(prevAt, endAt, arc);
}

const fixedTypes = new Set(['IF', 'TF', 'DF', 'CF', 'RF', 'AF']);
const validPoint = at => Array.isArray(at) && at.length === 2 && at.every(Number.isFinite);
const samePoint = (a, b, tolerance = .001) => validPoint(a) && validPoint(b) &&
  a.every((v, i) => Math.abs(v - b[i]) < tolerance);
const canDrawLeg = leg => leg.connect && leg.type !== 'IF' &&
  (!['RF', 'AF'].includes(leg.type) || validPoint(leg.arc?.center));

/** Match the automatic VIA rule in readChartProcedures. A suggestion alone cannot add a track. */
export function exactApproachVia(starEntry, approachEntry, transitionName = '') {
  const end = (starEntry?.branchPaths?.[transitionName] ?? starEntry)?.legs?.at(-1);
  if (!end?.ident || !fixedTypes.has(end.type)) return '';
  const start = approachEntry?.vias?.[end.ident]?.[0];
  return start?.ident === end.ident && fixedTypes.has(start.type) && samePoint(end.at, start.at)
    ? end.ident : '';
}

/** REVIEW retains independent published paths. Never bridge a STAR and an approach by proximity. */
export function combineProcedureGeometry(parts) {
  const tracks = parts.filter(part => part?.hasGeometry);
  const distance = tracks.reduce((total, track) => total + (track.distanceNm ?? 0), 0);
  const discontinuous = tracks.some((track, i) => track.discontinuous ||
    (i > 0 && !samePoint(tracks[i - 1].endAt, track.startAt)));
  // A VIA often restates the STAR exit as its initial fix. Drop only the
  // redundant row, preserving distinct fixes and restrictions on either side.
  const repeated = tracks.map((track, i) => {
    const prev = tracks[i - 1]?.fixes.at(-1);
    const next = track.fixes[0];
    return prev && next && prev.ident === next.ident && samePoint(prev.at, next.at, 1e-5) &&
      samePoint(tracks[i - 1].endAt, track.startAt, 1e-5) &&
      (!next.altText || next.altText === prev.altText) && (!next.spdText || next.spdText === prev.spdText) &&
      (!next.flyover || prev.flyover);
  });
  return {
    segments: tracks.flatMap(track => track.segments),
    missedSegments: tracks.flatMap(track => track.missedSegments),
    missedHoldings: tracks.flatMap(track => track.missedHoldings),
    missedFixes: tracks.flatMap(track => track.missedFixes),
    fixes: tracks.flatMap((track, i) => repeated[i] ? track.fixes.slice(1) : track.fixes),
    legRows: tracks.flatMap((track, i) => repeated[i] ? track.legRows.slice(1) : track.legRows),
    constraints: tracks.flatMap(track => track.constraints),
    endpointIdent: tracks[0]?.endpointIdent ?? '',
    distanceNm: distance > 0 ? Math.round(distance * 10) / 10 : null,
    hasGeometry: tracks.length > 0,
    discontinuous,
  };
}

/** Assemble ordered geometry segments, fixes, constraints, and Haversine distance for a procedure. */
export function collectProcedureGeometry(entry, {
  side = 'departure',
  kind = 'sid',
  transitionName = '',
  viaName = '',
  runwayObj = null,
  transitionAltFt = 18000,
} = {}) {
  if (!entry) return combineProcedureGeometry([]);
  const isApproach = kind === 'approach';
  const name = String((isApproach ? viaName : transitionName) ?? '').trim().toUpperCase();
  const selected = name && name !== 'NONE';
  const branch = selected ? (isApproach ? entry.vias : entry.transitions)?.[name] : null;
  // Secondary variants own their runway link and missed legs as well as their main path.
  if (selected && entry.branchPaths?.[name]) entry = entry.branchPaths[name];
  const sections = side === 'departure' && !isApproach ? [entry.legs, branch] : [branch, entry.legs];
  let discontinuous = Boolean((selected && !branch?.length) || !entry.legs?.length);

  const segments = [];
  const fixes = [];
  const legRows = [];
  const seenFixKey = new Set();
  const constraints = [];
  let totalNm = 0;
  let lastPt = null;
  let startAt = null;
  const depEnd = kind === 'sid' && side === 'departure' ? runwayObj?.ends?.[1] : null;

  for (const section of sections) {
    if (!Array.isArray(section)) continue;
    for (const leg of section) {
      if (!validPoint(leg?.at) || (leg.type && !fixedTypes.has(leg.type))) {
        lastPt = null;
        discontinuous = true;
        continue;
      }
      // The catalog explicitly identifies the few SIDs with a valid runway-to-fix link.
      const runwayLink = !startAt && section === entry.legs && validPoint(depEnd) &&
        samePoint(leg.at, entry.runwayLink?.to);
      const previous = runwayLink ? depEnd : lastPt;
      let segDist = null;
      let segTrack = null;
      if (previous && !samePoint(previous, leg.at, 1e-5)) {
        if (runwayLink || canDrawLeg(leg)) {
          const pts = leg.arc ? sampleArcLeg(previous, leg.at, leg.arc) : [previous, leg.at];
          segments.push({ pts, approximate: Boolean(runwayLink && entry.runwayLink.approximate) });
          let d = 0;
          for (let j = 1; j < pts.length; j++) d += haversineNm(pts[j - 1], pts[j]);
          totalNm += d;
          segDist = d;
          segTrack = bearingDeg(previous, leg.at);
        } else discontinuous = true;
      }
      startAt ??= leg.at;
      lastPt = leg.at;
      const ident = String(leg.ident || '').trim().toUpperCase();
      const altText = formatAltitudeConstraint(leg.altitude, transitionAltFt);
      const spdText = formatSpeedConstraint(leg.speed);
      const altRows = procedureAltitudeRows(leg.altitude);
      const speedRow = procedureSpeedRow(leg.speed);
      if (ident) {
        const key = `${ident}@${leg.at[0].toFixed(3)},${leg.at[1].toFixed(3)}`;
        if (!seenFixKey.has(key)) {
          seenFixKey.add(key);
          fixes.push({
            ident, at: leg.at, flyover: Boolean(leg.flyover),
            altText, spdText, altRows, speedRow,
          });
          legRows.push({
            ident,
            type: String(leg.type || '').trim().toUpperCase(),
            flyover: Boolean(leg.flyover),
            curved: Boolean(leg.arc),
            distNm: segDist != null && segDist >= 0.05 ? Math.round(segDist * 10) / 10 : null,
            trackDeg: segTrack,
            altText,
            spdText,
          });
        }
        if (altText || spdText) constraints.push({ ident, altText, spdText });
      }
    }
  }

  // Missed approach segments, holdings, and fixes (approaches only).
  const missedSegments = [];
  const missedHoldings = [];
  const missedFixes = [];
  if (kind === 'approach' && entry.missed?.length) {
    let mPrev = runwayObj?.ends?.[0] ?? lastPt;
    for (const leg of entry.missed) {
      if (!validPoint(leg?.at) || (leg.type !== 'HM' && !fixedTypes.has(leg.type))) {
        mPrev = null;
        continue;
      }
      if (validPoint(mPrev) && canDrawLeg(leg) && leg.type !== 'HM') {
        const pts = leg.arc ? sampleArcLeg(mPrev, leg.at, leg.arc) : [mPrev, leg.at];
        missedSegments.push({ pts });
      }
      if (leg.type === 'HM' && Number.isFinite(leg.course)) {
        missedHoldings.push({ at: leg.at, course: leg.course, turn: leg.turn || 'R' });
      }
      if (leg.ident) {
        missedFixes.push({ ident: String(leg.ident).trim().toUpperCase(), at: leg.at, flyover: Boolean(leg.flyover) });
      }
      mPrev = leg.at;
    }
  }

  const hasGeometry = segments.length > 0 || fixes.length > 0;
  const endpointIdent = side === 'departure'
    ? (fixes.at(-1)?.ident ?? '')
    : (fixes[0]?.ident ?? '');

  return {
    segments,
    missedSegments,
    missedHoldings,
    missedFixes,
    fixes,
    legRows,
    distanceNm: hasGeometry && totalNm > 0 ? Math.round(totalNm * 10) / 10 : null,
    constraints,
    endpointIdent,
    hasGeometry,
    startAt,
    endAt: lastPt,
    discontinuous,
  };
}

/** Summarize altitude & speed constraints compactly for the comparison bar. */
export function summarizeConstraints(constraints, limit = 3) {
  if (!constraints?.length) return 'No published restrictions';
  const parts = [];
  const seen = new Set();
  for (const c of constraints) {
    const text = [c.altText, c.spdText].filter(Boolean).join('/');
    if (!text) continue;
    const item = `${c.ident} ${text}`;
    if (seen.has(item)) continue;
    seen.add(item);
    parts.push(item);
    if (parts.length >= limit) break;
  }
  if (!parts.length) return 'No published restrictions';
  const more = constraints.length > parts.length ? ` +${constraints.length - parts.length}` : '';
  return parts.join(' · ') + more;
}

/**
 * Compute vertical row positions and total box height for a procedure fix callout card
 * so fix names, ICAO altitude overline/underline bars (y-7 / y+6), speed rows, and box
 * borders maintain clear breathing room with zero touching or clipping.
 */
export function computeFixLabelLayout(altCount = 0, hasSpeed = false) {
  const padX = 7;
  const padY = 5;
  const identY = padY + 6;
  const altYs = [];
  let cursorY = identY;
  if (altCount > 0) {
    cursorY += 17; // leaves >= 4px between fix glyph bottom (+5.5) and altitude overline (-7)
    for (let i = 0; i < altCount; i++) {
      altYs.push(cursorY);
      if (i + 1 < altCount) cursorY += 17;
    }
  }
  let speedY = null;
  if (hasSpeed) {
    cursorY += altCount > 0 ? 17 : 15; // leaves 6px between altitude underline (+6) and speed glyph top (-5)
    speedY = cursorY;
  }
  const contentBottom = hasSpeed
    ? speedY + 5
    : altCount > 0
      ? cursorY + 8 // accounts for altitude underline (+6) + stroke/halo clearance
      : identY + 6;
  const height = Math.ceil(contentBottom + padY);
  return { padX, padY, identY, altYs, speedY, height };
}

/**
 * 2D collision-free label placer checking radial candidate slots around each point
 * and rejecting overlaps with placed boxes or UI overlay safe zones.
 */
export function createLabelPlacer(width, height, safeZones = []) {
  const placed = safeZones.map(z => ({ ...z }));
  const pad = 4;

  function overlaps(box) {
    if (box.x < pad || box.y < pad || box.x + box.w > width - pad || box.y + box.h > height - pad) return true;
    for (const o of placed) {
      if (box.x < o.x + o.w + 3 && box.x + box.w + 3 > o.x &&
          box.y < o.y + o.h + 3 && box.y + box.h + 3 > o.y) {
        return true;
      }
    }
    return false;
  }

  return {
    place(ax, ay, w, h, { force = false } = {}) {
      const slots = [
        [10, -h / 2],
        [10, -h - 6],
        [10, 8],
        [-w - 10, -h / 2],
        [-w / 2, -h - 10],
        [-w / 2, 10],
        [-w - 10, -h - 6],
        [-w - 10, 8],
        [18, -h - 14],
        [-w - 18, 14],
      ];
      for (let i = 0; i < slots.length; i++) {
        const [dx, dy] = slots[i];
        const box = { x: ax + dx, y: ay + dy, w, h };
        if (!overlaps(box)) {
          placed.push(box);
          return { ...box, displaced: i >= 4, leaderTo: [ax, ay] };
        }
      }
      if (force) {
        const box = {
          x: Math.max(pad, Math.min(width - w - pad, ax + 10)),
          y: Math.max(pad, Math.min(height - h - pad, ay - h / 2)),
          w,
          h,
        };
        placed.push(box);
        return { ...box, displaced: true, leaderTo: [ax, ay] };
      }
      return null;
    },
  };
}

/** Resolve MAP-aligned cartographic palette for Original, Airline Day, and Airline Night. */
function readMapPalette() {
  const root = document.documentElement;
  const hasAirline = Boolean(root.dataset.airlineTheme);
  const isDay = hasAirline && root.dataset.themeTone === 'day';
  const style = getComputedStyle(root);
  const accent = style.getPropertyValue('--brand-accent').trim() || (isDay ? '#0f6880' : '#4ade80');
  const fontSans = "'Bahnschrift','DIN Alternate','Roboto Condensed','Arial Narrow','EFB Sans',sans-serif";
  const fontNum = "'EFB Mono','Bahnschrift',ui-monospace,monospace";

  if (isDay) {
    return {
      isDay: true,
      fontSans,
      fontNum,
      water: '#d7e6ee',
      land: '#f3efe4',
      halo: '#fbf9f3',
      grid: 'rgba(110, 136, 150, 0.22)',
      rings: 'rgba(30, 75, 122, 0.24)',
      ringText: 'rgba(30, 75, 122, 0.65)',
      ink: '#1e2e42',
      ofpRoute: '#8b1e78',
      speed: '#8b1e78',
      runway: '#526273',
      runwayActive: '#102030',
      runwayEdge: '#ffffff',
      runwayBadgeFill: '#18263a',
      runwayBadgeText: '#ffffff',
      ghost: 'rgba(61, 93, 133, 0.30)',
      ghostLabel: 'rgba(61, 93, 133, 0.72)',
      // Active follows MAP's crisp departure/track teal; Preview uses unmistakable high-contrast amber-orange.
      active: '#0f6880',
      activeBoxFill: 'rgba(251, 249, 243, 0.94)',
      activeBoxEdge: '#0f6880',
      activeText: '#0b4b5c',
      preview: '#c2590c',
      previewGlow: 'rgba(194, 89, 12, 0.20)',
      previewBoxFill: 'rgba(255, 250, 240, 0.96)',
      previewBoxEdge: '#c2590c',
      previewText: '#7c2d12',
      missed: '#b8384c',
      ils: '#1b6587',
      anchorFill: accent,
      anchorText: '#ffffff',
      leader: 'rgba(30, 46, 66, 0.45)',
    };
  }
  return {
    isDay: false,
    fontSans,
    fontNum,
    water: '#0f1823',
    land: '#212a33',
    halo: '#17222e',
    grid: 'rgba(109, 136, 155, 0.18)',
    rings: 'rgba(132, 180, 223, 0.22)',
    ringText: 'rgba(132, 180, 223, 0.60)',
    ink: '#dde7f2',
    ofpRoute: '#ec8ce0',
    speed: '#ec8ce0',
    runway: '#64798c',
    runwayActive: '#eef6ff',
    runwayEdge: '#0c141d',
    runwayBadgeFill: '#152335',
    runwayBadgeText: '#eef6ff',
    ghost: 'rgba(132, 168, 209, 0.30)',
    ghostLabel: 'rgba(169, 201, 236, 0.68)',
    active: '#7ad0eb',
    activeBoxFill: 'rgba(15, 24, 35, 0.92)',
    activeBoxEdge: '#7ad0eb',
    activeText: '#e0f6ff',
    preview: '#ffba42',
    previewGlow: 'rgba(255, 186, 66, 0.24)',
    previewBoxFill: 'rgba(38, 26, 8, 0.95)',
    previewBoxEdge: '#ffba42',
    previewText: '#fef3c7',
    missed: '#ff8aa0',
    ils: '#74c9e8',
    anchorFill: accent,
    anchorText: '#0b141e',
    leader: 'rgba(221, 231, 242, 0.45)',
  };
}

function geomSignature(geom) {
  if (!geom?.hasGeometry) return '';
  const segs = geom.segments ?? [];
  const fixes = geom.fixes ?? [];
  const firstPt = segs[0]?.pts?.[0] ?? fixes[0]?.at ?? null;
  const lastSeg = segs.at(-1);
  const lastPt = lastSeg?.pts?.at(-1) ?? fixes.at(-1)?.at ?? null;
  const fmt = p => (p ? `${p[0].toFixed(3)},${p[1].toFixed(3)}` : '');
  return `${segs.length}:${fixes.length}:${Math.round((geom.distanceNm ?? 0) * 10)}:${fmt(firstPt)}:${fmt(lastPt)}`;
}

/**
 * Compute camera { lat, lon, zoom } that fits the currently previewed procedure
 * (or active/overview procedure when no preview is active) inside safe chrome margins,
 * excluding inactive ghost routes and clamping short/long spans sensibly.
 */
export function computeProcedureFitView(state, { width, height }) {
  if (!width || !height) return null;
  const pts = [];
  const add = pt => {
    if (pt && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) pts.push(pt);
  };
  const rwy = (state.runways ?? []).find(r => r.ident === state.selectedRunway);
  if (rwy?.ends) { add(rwy.ends[0]); add(rwy.ends[1]); }
  else if (state.airport && Number.isFinite(state.airport.lon) && Number.isFinite(state.airport.lat)) {
    add([state.airport.lon, state.airport.lat]);
  }

  const addGeom = g => {
    if (!g) return;
    for (const seg of g.segments ?? []) for (const p of seg.pts) add(p);
    for (const fix of g.fixes ?? []) add(fix.at);
  };

  const isApp = state.stage === 'app' || state.stage === 'via';
  const hasPreview = Boolean(state.previewGeom?.hasGeometry);

  if (hasPreview) {
    // Frame the full previewed procedure + runway/ILS context without zooming out for inactive/ghost tracks.
    addGeom(state.previewGeom);
    if (isApp && state.ilsFeather) {
      add(state.ilsFeather.origin);
      add(state.ilsFeather.end1);
      add(state.ilsFeather.end2);
    }
  } else {
    // Active / overview framing when no distinct preview is active.
    addGeom(state.activeGeom);
    if (isApp && state.ilsFeather) {
      add(state.ilsFeather.origin);
      add(state.ilsFeather.end1);
      add(state.ilsFeather.end2);
    }
    if (!isApp && state.anchor && Number.isFinite(state.anchor.lon) && Number.isFinite(state.anchor.lat)) {
      add([state.anchor.lon, state.anchor.lat]);
    }
    if (pts.length < 2 && state.ofpRoute?.length) {
      const originPt = state.airport ? [state.airport.lon, state.airport.lat] : null;
      const nearby = originPt
        ? state.ofpRoute.filter(p => haversineNm([p.lon, p.lat], originPt) <= 120)
        : state.ofpRoute.slice(0, 6);
      for (const p of nearby) add([p.lon, p.lat]);
    }
  }
  if (!pts.length) return null;

  const refLon = pts[0][0];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [rawLon, lat] of pts) {
    const lon = wrapNear(rawLon, refLon);
    const p = project(lat, lon, 0);
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const mid = unproject(midX, midY, 0);

  // Edge safe padding clears top legend/tools, side waypoint callouts, and desktop bottom compare dock.
  const padLeft = Math.max(44, width * 0.11);
  const padRight = Math.max(48, width * 0.12);
  const padTop = 58;
  const padBottom = state.showCompareDock ? 98 : 52;
  const availW = Math.max(100, width - padLeft - padRight);
  const availH = Math.max(90, height - padTop - padBottom);

  // Prevent very short transitions / runway-only views from over-zooming into blank space.
  const minSpanNm = isApp ? 14 : 24;
  const minSpanWorld = (minSpanNm / (360 * 60 * Math.max(0.15, Math.cos(mid.lat * DEG)))) * TILE;
  const spanX = Math.max(maxX - minX, minSpanWorld);
  const spanY = Math.max(maxY - minY, minSpanWorld);

  const zoomX = Math.log2(availW / spanX);
  const zoomY = Math.log2(availH / spanY);
  const maxFitZoom = isApp ? FIT_MAX_ZOOM_APP : FIT_MAX_ZOOM_PROC;
  const zoom = Math.max(FIT_MIN_ZOOM, Math.min(maxFitZoom, Math.min(zoomX, zoomY) - 0.12));

  const biasX = (padRight - padLeft) / 2;
  const biasY = (padBottom - padTop) / 2;
  const cAt = project(mid.lat, mid.lon, zoom);
  const shifted = unproject(cAt.x + biasX, cAt.y + biasY, zoom);
  return { lat: Math.max(-85, Math.min(85, shifted.lat)), lon: shifted.lon, zoom };
}

/**
 * Interactive procedure comparison map backed by the offline Natural Earth 10m SVG basemap
 * (`createChartBasemap`) and transparent Canvas 2D overlay using MAP Web Mercator & ICAO symbology.
 */
export function createProcedureMap(canvas, { baseSvg = null, container = null, onUserTransform } = {}) {
  const ctx = canvas.getContext('2d');
  const drawBase = baseSvg ? createChartBasemap(baseSvg) : null;
  let state = {
    side: 'departure',
    stage: 'sid',
    airport: null,
    runways: [],
    selectedRunway: '',
    ofpRoute: [],
    anchor: null,
    activeGeom: null,
    previewGeom: null,
    ghostGeoms: [],
    showGhosts: false,
    ilsFeather: null,
    showCompareDock: false,
  };
  let view = { lat: 35.55, lon: 139.78, zoom: 8.5 };
  let center = project(view.lat, view.lon, view.zoom);
  let userTransformed = false;
  let hasInitialFit = false;
  let width = 0, height = 0, dpr = 1;
  let raf = 0;
  let animRaf = 0;

  const pointers = new Map();
  let lastPinchDist = null;
  let lastDragPos = null;

  function cancelAnimation() {
    if (animRaf) {
      cancelAnimationFrame(animRaf);
      animRaf = 0;
    }
  }

  function screen(lon, lat) {
    const at = project(lat, wrapNear(lon, view.lon), view.zoom);
    return [at.x - center.x + width / 2, at.y - center.y + height / 2];
  }

  function sequence(points) {
    let prev = view.lon;
    return points.map(([lon, lat]) => screen(prev = wrapNear(lon, prev), lat));
  }

  function nmPerPixelAt(lat, zoom) {
    // 1 px at equator at zoom z = 360 / (TILE * 2^z) deg; * 60 NM/deg * cos(lat)
    return (360 * 60 * Math.cos(lat * DEG)) / (TILE * 2 ** zoom);
  }

  function computeFitView() {
    return computeProcedureFitView(state, { width, height });
  }

  function animateTo(target, { animate = true } = {}) {
    cancelAnimation();
    const reduceMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const targetLon = wrapNear(target.lon, view.lon);
    const closeEnough = Math.abs(target.lat - view.lat) < 1e-4
      && Math.abs(targetLon - view.lon) < 1e-4
      && Math.abs(target.zoom - view.zoom) < 0.01;
    if (!animate || !hasInitialFit || reduceMotion || closeEnough) {
      view = target;
      hasInitialFit = true;
      scheduleDraw();
      return;
    }
    const start = { lat: view.lat, lon: view.lon, zoom: view.zoom };
    const startTime = performance.now();
    const step = now => {
      const t = Math.min(1, (now - startTime) / FIT_ANIM_MS);
      const ease = 1 - (1 - t) ** 3;
      view = {
        lat: start.lat + (target.lat - start.lat) * ease,
        lon: start.lon + (targetLon - start.lon) * ease,
        zoom: start.zoom + (target.zoom - start.zoom) * ease,
      };
      draw();
      if (t < 1) {
        animRaf = requestAnimationFrame(step);
      } else {
        animRaf = 0;
        view = target;
        draw();
      }
    };
    animRaf = requestAnimationFrame(step);
  }

  function fit(force = true, { animate = true } = {}) {
    if (!force && userTransformed) return;
    const next = computeFitView();
    if (!next) return;
    if (force) userTransformed = false;
    animateTo(next, { animate });
  }

  function zoomBy(deltaZoom, cx = width / 2, cy = height / 2) {
    cancelAnimation();
    const before = unproject(center.x - width / 2 + cx, center.y - height / 2 + cy, view.zoom);
    const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, view.zoom + deltaZoom));
    if (Math.abs(nextZoom - view.zoom) < 1e-4) return;
    const afterAt = project(before.lat, before.lon, nextZoom);
    const nextCenter = unproject(afterAt.x - cx + width / 2, afterAt.y - cy + height / 2, nextZoom);
    view = { lat: Math.max(-85, Math.min(85, nextCenter.lat)), lon: nextCenter.lon, zoom: nextZoom };
    userTransformed = true;
    onUserTransform?.();
    scheduleDraw();
  }

  function syncThemeContainer() {
    if (!container) return;
    const root = document.documentElement;
    const isDay = Boolean(root.dataset.airlineTheme) && root.dataset.themeTone === 'day';
    container.dataset.chartTheme = isDay ? 'day' : 'night';
  }

  function updateBasemap() {
    if (!drawBase || !width || !height) return;
    const zoomScale = 2 ** view.zoom;
    const left = (center.x - width / 2) / zoomScale;
    const top = (center.y - height / 2) / zoomScale;
    drawBase(left, top, width / zoomScale, height / zoomScale, view.zoom);
  }

  function strokePolyline(pts, color, lineWidth, { dash = [], halo = null, haloWidth = 0 } = {}) {
    if (!pts || pts.length < 2) return;
    const screenPts = sequence(pts);
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (halo) {
      ctx.beginPath();
      ctx.moveTo(screenPts[0][0], screenPts[0][1]);
      for (let i = 1; i < screenPts.length; i++) ctx.lineTo(screenPts[i][0], screenPts[i][1]);
      ctx.strokeStyle = halo;
      ctx.lineWidth = lineWidth + (haloWidth || 2.8);
      ctx.setLineDash(dash);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(screenPts[0][0], screenPts[0][1]);
    for (let i = 1; i < screenPts.length; i++) ctx.lineTo(screenPts[i][0], screenPts[i][1]);
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(dash);
    ctx.stroke();
    ctx.restore();
  }

  function drawDirectionArrow(pts, color, halo) {
    if (!pts || pts.length < 2) return;
    const screenPts = sequence(pts);
    const midIdx = Math.floor(screenPts.length / 2);
    const a = screenPts[Math.max(0, midIdx - 1)];
    const b = screenPts[midIdx];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    if (Math.hypot(dx, dy) < 28) return;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(Math.atan2(dy, dx));
    ctx.beginPath();
    ctx.moveTo(5.5, 0);
    ctx.lineTo(-4.2, -3.6);
    ctx.lineTo(-2.2, 0);
    ctx.lineTo(-4.2, 3.6);
    ctx.closePath();
    ctx.strokeStyle = halo;
    ctx.lineWidth = 2.0;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }

  function drawIlsFeather(ils, color, placer, pal) {
    if (!ils) return;
    const [o, e1, em, e2] = sequence([ils.origin, ils.end1, ils.endMid, ils.end2]);
    const leftWing = new Path2D();
    leftWing.moveTo(o[0], o[1]); leftWing.lineTo(e1[0], e1[1]); leftWing.lineTo(em[0], em[1]); leftWing.closePath();
    const rightWing = new Path2D();
    rightWing.moveTo(o[0], o[1]); rightWing.lineTo(e2[0], e2[1]); rightWing.lineTo(em[0], em[1]); rightWing.closePath();

    ctx.save();
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.28;
    ctx.fill(leftWing);
    ctx.globalAlpha = 0.85;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.15;
    ctx.stroke(leftWing);
    ctx.stroke(rightWing);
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
      drawBoxLabel(placer, em[0], em[1], tag, {
        fill: pal.halo, edge: color, textColor: color, pal,
      });
    }
  }

  function drawBoxLabel(placer, sx, sy, title, {
    fill, edge, textColor, subText = '', pal, force = false,
  }) {
    ctx.save();
    const titleFont = `700 11px ${pal.fontNum}`;
    const subFont = `600 9.5px ${pal.fontSans}`;
    ctx.font = titleFont;
    const tw = ctx.measureText(title).width;
    let sw = 0;
    if (subText) {
      ctx.font = subFont;
      sw = ctx.measureText(subText).width;
    }
    const padX = 6, padY = 3;
    const w = Math.ceil(Math.max(tw, sw) + padX * 2);
    const h = subText ? 26 : 17;
    const placed = placer.place(sx, sy, w, h, { force });
    if (!placed) { ctx.restore(); return; }
    if (placed.displaced) {
      const cx = Math.max(placed.x, Math.min(placed.x + placed.w, sx));
      const cy = Math.max(placed.y, Math.min(placed.y + placed.h, sy));
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(cx, cy);
      ctx.strokeStyle = pal.leader;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.roundRect(placed.x, placed.y, placed.w, placed.h, 3.5);
    ctx.fillStyle = fill;
    ctx.fill();
    if (edge) {
      ctx.strokeStyle = edge;
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }
    ctx.font = titleFont;
    ctx.fillStyle = textColor;
    ctx.textBaseline = 'top';
    ctx.fillText(title, placed.x + padX, placed.y + padY);
    if (subText) {
      ctx.font = subFont;
      ctx.fillStyle = textColor;
      ctx.globalAlpha = 0.88;
      ctx.fillText(subText, placed.x + padX, placed.y + padY + 12);
    }
    ctx.restore();
  }

  /** Draw a MAP-authentic fix label with ICAO overline/underline altitude bars and speed limit. */
  function drawChartFixLabel(placer, sx, sy, fix, { color, textColor, boxFill, boxEdge, pal }) {
    const altRows = fix.altRows ?? [];
    const speedRow = fix.speedRow ?? null;
    const layout = computeFixLabelLayout(altRows.length, Boolean(speedRow));
    ctx.save();
    const identFont = `700 11px ${pal.fontSans}`;
    const limitFont = `600 10.5px ${pal.fontNum}`;
    const speedFont = `600 10.5px ${pal.fontSans}`;
    ctx.font = identFont;
    let maxW = ctx.measureText(fix.ident).width;
    ctx.font = limitFont;
    for (const r of altRows) maxW = Math.max(maxW, ctx.measureText(r.text).width + 6);
    if (speedRow) {
      ctx.font = speedFont;
      if ('letterSpacing' in ctx) ctx.letterSpacing = '0.4px';
      maxW = Math.max(maxW, ctx.measureText(speedRow.text).width + 2);
      if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    }

    const w = Math.ceil(maxW + layout.padX * 2);
    const h = layout.height;
    const placed = placer.place(sx, sy, w, h);
    if (!placed) { ctx.restore(); return; }

    if (placed.displaced) {
      const cx = Math.max(placed.x, Math.min(placed.x + placed.w, sx));
      const cy = Math.max(placed.y, Math.min(placed.y + placed.h, sy));
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(cx, cy);
      ctx.strokeStyle = pal.leader;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.roundRect(placed.x, placed.y, placed.w, placed.h, 4);
    ctx.fillStyle = boxFill;
    ctx.fill();
    ctx.strokeStyle = boxEdge;
    ctx.lineWidth = 1.05;
    ctx.stroke();

    const cx = placed.x + placed.w / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = identFont;
    ctx.fillStyle = textColor;
    ctx.fillText(fix.ident, cx, placed.y + layout.identY);

    ctx.font = limitFont;
    for (let i = 0; i < altRows.length; i++) {
      const row = altRows[i];
      const ay = placed.y + layout.altYs[i];
      drawAltitudeBars(ctx, row, cx, ay, color, boxFill);
      ctx.fillStyle = color;
      ctx.fillText(row.text, cx, ay);
    }
    if (speedRow && layout.speedY != null) {
      ctx.font = speedFont;
      if ('letterSpacing' in ctx) ctx.letterSpacing = '0.4px';
      ctx.fillStyle = pal.speed;
      ctx.fillText(speedRow.text, cx, placed.y + layout.speedY);
      if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    }
    ctx.restore();
  }

  function drawGrid(pal) {
    const nw = unproject(center.x - width / 2, center.y - height / 2, view.zoom);
    const se = unproject(center.x + width / 2, center.y + height / 2, view.zoom);
    const lonSpan = Math.max(0.01, se.lon - nw.lon);
    const step = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10].find(n => n >= (lonSpan * 110) / Math.max(1, width)) ?? 10;
    const gridPath = new Path2D();
    for (let lon = Math.ceil(nw.lon / step) * step; lon <= se.lon; lon += step) {
      const [x1, y1] = screen(lon, nw.lat);
      const [x2, y2] = screen(lon, se.lat);
      gridPath.moveTo(x1, y1);
      gridPath.lineTo(x2, y2);
    }
    for (let lat = Math.ceil(se.lat / step) * step; lat <= nw.lat; lat += step) {
      const [x1, y1] = screen(nw.lon, lat);
      const [x2, y2] = screen(se.lon, lat);
      gridPath.moveTo(x1, y1);
      gridPath.lineTo(x2, y2);
    }
    ctx.save();
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 0.7;
    ctx.stroke(gridPath);
    ctx.restore();
  }

  function draw() {
    raf = 0;
    if (!width || !height) return;
    syncThemeContainer();
    center = project(view.lat, view.lon, view.zoom);
    updateBasemap();

    const pal = readMapPalette();
    const nmPerPx = nmPerPixelAt(view.lat, view.zoom);
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Transparent canvas so the Natural Earth 10m SVG basemap shows cleanly underneath.
    ctx.clearRect(0, 0, width, height);

    // 1. Subtle geographic graticule matching MAP.
    drawGrid(pal);

    // 2. Concentric NM range rings around airport using MAP's rangeRingRadii helper.
    if (state.airport && Number.isFinite(state.airport.lon) && Number.isFinite(state.airport.lat)) {
      const [ax, ay] = screen(state.airport.lon, state.airport.lat);
      const rings = rangeRingRadii(nmPerPx, Math.min(width, height));
      ctx.save();
      ctx.font = `600 10px ${pal.fontNum}`;
      ctx.fillStyle = pal.ringText;
      ctx.strokeStyle = pal.rings;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      for (const nm of rings) {
        const rPx = nm / nmPerPx;
        ctx.beginPath();
        ctx.arc(ax, ay, rPx, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillText(`${nm} NM`, ax + 4, ay - rPx + 11);
      }
      ctx.restore();
    }

    // 3. Filed OFP route context line (MAP's signature magenta, subtle dashed).
    if (state.ofpRoute.length >= 2) {
      const routePts = state.ofpRoute.map(p => [p.lon, p.lat]);
      ctx.save();
      ctx.globalAlpha = 0.56;
      strokePolyline(routePts, pal.ofpRoute, 2.0, { dash: [5, 5], halo: pal.water, haloWidth: 2.0 });
      ctx.restore();
    }

    // 4. Ghost route-matched candidates (only when toggled ON).
    if (state.showGhosts && state.ghostGeoms.length) {
      for (const ghost of state.ghostGeoms) {
        for (const seg of ghost.segments) {
          strokePolyline(seg.pts, pal.ghost, 1.6, { dash: seg.approximate ? [3, 4] : [] });
        }
      }
    }

    // 5. Airport runways (selected runway highlighted, or ICAO airport symbol if no runway geometry).
    const drawnPairs = new Set();
    for (const rwy of state.runways) {
      const pairKey = [
        `${rwy.ends[0][0].toFixed(4)},${rwy.ends[0][1].toFixed(4)}`,
        `${rwy.ends[1][0].toFixed(4)},${rwy.ends[1][1].toFixed(4)}`,
      ].sort().join('|');
      const isSelected = rwy.ident === state.selectedRunway;
      if (!isSelected && drawnPairs.has(pairKey)) continue;
      drawnPairs.add(pairKey);
      const [p1, p2] = sequence(rwy.ends);
      const dx = p2[0] - p1[0], dy = p2[1] - p1[1];
      const len = Math.hypot(dx, dy);
      let s1 = p1, s2 = p2;
      if (len < 16 && len > 0.01) {
        const mx = (p1[0] + p2[0]) / 2, my = (p1[1] + p2[1]) / 2;
        const ux = dx / len, uy = dy / len;
        s1 = [mx - ux * 8, my - uy * 8];
        s2 = [mx + ux * 8, my + uy * 8];
      }
      ctx.save();
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(s1[0], s1[1]);
      ctx.lineTo(s2[0], s2[1]);
      ctx.strokeStyle = pal.runwayEdge;
      ctx.lineWidth = isSelected ? 6.8 : 4.2;
      ctx.stroke();
      ctx.strokeStyle = isSelected ? pal.runwayActive : pal.runway;
      ctx.lineWidth = isSelected ? 4.2 : 2.3;
      ctx.stroke();
      ctx.restore();
    }
    if (!state.runways.length && state.airport && Number.isFinite(state.airport.lon) && Number.isFinite(state.airport.lat)) {
      const [ax, ay] = screen(state.airport.lon, state.airport.lat);
      drawIcaoAirport(ctx, ax, ay, { ils: true, rwyLenFt: 10000 }, pal.runwayActive, pal.halo);
    }

    // Build collision-free label placer respecting UI overlay safe zones.
    const safeZones = [
      { x: 6, y: 6, w: Math.min(285, width * 0.6), h: 32 },
      { x: width - 134, y: 6, w: 128, h: 40 },
    ];
    if (state.showCompareDock) {
      safeZones.push({ x: 8, y: height - 82, w: width - 16, h: 78 });
    }
    const placer = createLabelPlacer(width, height, safeZones);

    // 6. Arrival ILS localizer feather matching MAP's exact 2-wing localizer cone.
    if (state.ilsFeather && state.side === 'arrival') {
      drawIlsFeather(state.ilsFeather, pal.ils, placer, pal);
    }

    // 7. Active procedure (solid halo-cased + ICAO 4-point RNAV waypoints).
    if (state.activeGeom) {
      for (const seg of state.activeGeom.missedSegments ?? []) {
        strokePolyline(seg.pts, pal.missed, 1.8, { dash: [6, 5], halo: pal.water, haloWidth: 2.2 });
      }
      for (const hold of state.activeGeom.missedHoldings ?? []) {
        const [hx, hy] = screen(hold.at[0], hold.at[1]);
        drawHoldingPattern(ctx, hx, hy, { course: hold.course, turn: hold.turn, legPx: 4 / nmPerPx }, pal.missed, pal.water);
      }
      for (const seg of state.activeGeom.segments) {
        strokePolyline(seg.pts, pal.active, 3.0, {
          dash: seg.approximate ? [6, 4] : [],
          halo: pal.water,
          haloWidth: 2.8,
        });
        drawDirectionArrow(seg.pts, pal.active, pal.water);
      }
      for (const fix of state.activeGeom.fixes) {
        const [sx, sy] = screen(fix.at[0], fix.at[1]);
        drawIcaoWaypoint(ctx, sx, sy, { rnav: true, flyover: fix.flyover, filled: true, radius: 4.1 }, pal.active, pal.water);
      }
    }

    // 8. Hover / Preview procedure (elevated dashed + glow halo + ICAO RNAV waypoints).
    if (state.previewGeom) {
      for (const seg of state.previewGeom.missedSegments ?? []) {
        strokePolyline(seg.pts, pal.missed, 1.9, { dash: [6, 5], halo: pal.water, haloWidth: 2.2 });
      }
      for (const hold of state.previewGeom.missedHoldings ?? []) {
        const [hx, hy] = screen(hold.at[0], hold.at[1]);
        drawHoldingPattern(ctx, hx, hy, { course: hold.course, turn: hold.turn, legPx: 4 / nmPerPx }, pal.missed, pal.water);
      }
      for (const seg of state.previewGeom.segments) {
        strokePolyline(seg.pts, pal.previewGlow, 9.5);
        strokePolyline(seg.pts, pal.preview, 3.2, {
          dash: [8, 5],
          halo: pal.water,
          haloWidth: 3.0,
        });
        drawDirectionArrow(seg.pts, pal.preview, pal.water);
      }
      for (const fix of state.previewGeom.fixes) {
        const [sx, sy] = screen(fix.at[0], fix.at[1]);
        drawIcaoWaypoint(ctx, sx, sy, { rnav: true, flyover: fix.flyover, filled: true, radius: 4.8 }, pal.preview, pal.water);
      }
    }

    // 9. Prominent OFP En-route Anchor Fix marker.
    const anchorScreen = state.anchor && Number.isFinite(state.anchor.lon) && Number.isFinite(state.anchor.lat)
      ? screen(state.anchor.lon, state.anchor.lat) : null;
    if (anchorScreen) {
      const [ax, ay] = anchorScreen;
      ctx.save();
      ctx.beginPath();
      ctx.arc(ax, ay, 8.5, 0, Math.PI * 2);
      ctx.fillStyle = pal.halo;
      ctx.fill();
      ctx.strokeStyle = pal.anchorFill;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.restore();
      drawIcaoWaypoint(ctx, ax, ay, { rnav: true, filled: true, radius: 4.4 }, pal.anchorFill, pal.halo);
    }

    // 10. Collision-free labels in strict priority order.
    const labeled = new Set();

    // Priority 1: OFP Anchor badge.
    if (anchorScreen && state.anchor?.ident) {
      labeled.add(state.anchor.ident);
      drawBoxLabel(placer, anchorScreen[0], anchorScreen[1], state.anchor.ident, {
        fill: pal.anchorFill,
        edge: pal.halo,
        textColor: pal.anchorText,
        subText: state.anchor.role === 'exit' ? 'OFP EXIT' : 'OFP ENTRY',
        pal,
        force: true,
      });
    }

    // Priority 2: Selected runway badge.
    const selRwy = state.runways.find(r => r.ident === state.selectedRunway);
    if (selRwy?.ends) {
      const [p1, p2] = sequence(selRwy.ends);
      drawBoxLabel(placer, (p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2, `RWY ${selRwy.ident}`, {
        fill: pal.runwayBadgeFill,
        edge: pal.runwayActive,
        textColor: pal.runwayBadgeText,
        pal,
        force: true,
      });
    }

    // Priority 3: Preview fixes + MAP-style altitude bar & speed constraints.
    if (state.previewGeom) {
      for (const fix of state.previewGeom.fixes) {
        if (!fix.ident || labeled.has('P:' + fix.ident)) continue;
        labeled.add('P:' + fix.ident);
        labeled.add(fix.ident);
        const [sx, sy] = screen(fix.at[0], fix.at[1]);
        drawChartFixLabel(placer, sx, sy, fix, {
          color: pal.preview, textColor: pal.previewText,
          boxFill: pal.previewBoxFill, boxEdge: pal.previewBoxEdge, pal,
        });
      }
    }

    // Priority 4: Active fixes + MAP-style altitude bar & speed constraints.
    if (state.activeGeom) {
      for (const fix of state.activeGeom.fixes) {
        if (!fix.ident || labeled.has(fix.ident)) continue;
        labeled.add(fix.ident);
        const [sx, sy] = screen(fix.at[0], fix.at[1]);
        drawChartFixLabel(placer, sx, sy, fix, {
          color: pal.active, textColor: pal.activeText,
          boxFill: pal.activeBoxFill, boxEdge: pal.activeBoxEdge, pal,
        });
      }
    }

    // Priority 5: Ghost procedure endpoint labels (only if ghosts enabled).
    if (state.showGhosts && state.ghostGeoms.length) {
      for (const g of state.ghostGeoms) {
        const endFix = state.side === 'departure' ? g.fixes.at(-1) : g.fixes[0];
        if (!endFix?.at || !g.label || labeled.has('G:' + g.label)) continue;
        labeled.add('G:' + g.label);
        const [sx, sy] = screen(endFix.at[0], endFix.at[1]);
        drawBoxLabel(placer, sx, sy, g.label, {
          fill: pal.halo, edge: pal.ghost, textColor: pal.ghostLabel, pal,
        });
      }
    }

    ctx.restore();
  }

  function scheduleDraw() {
    if (!raf) raf = requestAnimationFrame(draw);
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    cancelAnimation();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.round(rect.width);
    height = Math.round(rect.height);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    if (!userTransformed) {
      const next = computeFitView();
      if (next) {
        view = next;
        hasInitialFit = true;
      }
    }
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    draw();
  }

  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  const themeObserver = new MutationObserver(scheduleDraw);
  themeObserver.observe(document.documentElement, {
    attributes: true, attributeFilter: ['data-airline-theme', 'data-theme-tone'],
  });

  // Pointer & wheel interaction (drag pan + cursor-anchored wheel zoom + 2-finger pinch zoom).
  function onPointerDown(e) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    cancelAnimation();
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      lastDragPos = { x: e.clientX, y: e.clientY };
      lastPinchDist = null;
    } else if (pointers.size === 2) {
      const pts = [...pointers.values()];
      lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }
  }

  function onPointerMove(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1 && lastDragPos) {
      const dx = e.clientX - lastDragPos.x;
      const dy = e.clientY - lastDragPos.y;
      lastDragPos = { x: e.clientX, y: e.clientY };
      if (Math.abs(dx) + Math.abs(dy) < 0.5) return;
      center = project(view.lat, view.lon, view.zoom);
      const next = unproject(center.x - dx, center.y - dy, view.zoom);
      view = { lat: Math.max(-85, Math.min(85, next.lat)), lon: next.lon, zoom: view.zoom };
      userTransformed = true;
      onUserTransform?.();
      scheduleDraw();
    } else if (pointers.size === 2) {
      const pts = [...pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (lastPinchDist && dist > 10) {
        const rect = canvas.getBoundingClientRect();
        const cx = (pts[0].x + pts[1].x) / 2 - rect.left;
        const cy = (pts[0].y + pts[1].y) / 2 - rect.top;
        zoomBy(Math.log2(dist / lastPinchDist), cx, cy);
      }
      lastPinchDist = dist;
    }
  }

  function onPointerUp(e) {
    pointers.delete(e.pointerId);
    if (pointers.size === 1) {
      const only = [...pointers.values()][0];
      lastDragPos = { x: only.x, y: only.y };
      lastPinchDist = null;
    } else {
      lastDragPos = null;
      lastPinchDist = null;
    }
  }

  function onWheel(e) {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    zoomBy(e.deltaY > 0 ? -0.35 : 0.35, e.clientX - rect.left, e.clientY - rect.top);
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  return {
    setData(next, { autoFit = false, forceFit = false, animate = true } = {}) {
      const prevRunway = state.selectedRunway;
      const prevStage = state.stage;
      const prevAirport = state.airport?.icao;
      const prevTargetSig = `${geomSignature(state.activeGeom)}|${geomSignature(state.previewGeom)}|${state.showCompareDock ? 1 : 0}`;
      state = { ...state, ...next };
      const nextTargetSig = `${geomSignature(state.activeGeom)}|${geomSignature(state.previewGeom)}|${state.showCompareDock ? 1 : 0}`;
      const contextChanged = prevRunway !== state.selectedRunway || prevAirport !== state.airport?.icao;
      const stageChanged = prevStage !== state.stage;
      const geomChanged = prevTargetSig !== nextTargetSig;
      if (contextChanged) {
        userTransformed = false;
        fit(true, { animate: false });
      } else if (forceFit) {
        fit(true, { animate });
      } else if ((autoFit || stageChanged || geomChanged) && !userTransformed) {
        fit(false, { animate });
      } else {
        scheduleDraw();
      }
    },
    fit(force = true, opts) { fit(force, opts); },
    zoomBy(deltaZoom) { zoomBy(deltaZoom); },
    isUserTransformed() { return userTransformed; },
    destroy() {
      cancelAnimation();
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      themeObserver.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
    },
  };
}
