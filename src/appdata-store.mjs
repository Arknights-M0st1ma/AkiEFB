import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveAirlineIcao } from './simbrief.mjs';

export const MAX_SAVED_OFPS = 5;
export const MAX_ARCHIVED_TRACK_POINTS = 400;

const finite = Number.isFinite;

/**
 * Resolve the persistent OS AppData directory for AkiEFB so saved OPS reports
 * and cached SimBrief OFPs survive app restarts and portable updates.
 */
export function resolveAppDataDir({ env = process.env, platform = process.platform, homeDir = os.homedir() } = {}) {
  const override = env?.AKIEFB_APPDATA_DIR?.trim();
  if (override) return path.resolve(override);
  if (platform === 'win32') {
    const base = env?.LOCALAPPDATA?.trim() || path.join(homeDir, 'AppData', 'Local');
    return path.join(base, 'AkiEFB');
  }
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'AkiEFB');
  }
  const xdg = env?.XDG_DATA_HOME?.trim() || path.join(homeDir, '.local', 'share');
  return path.join(xdg, 'AkiEFB');
}

function safeFileToken(value) {
  return String(value ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/gu, '_')
    .slice(0, 80) || 'item';
}

async function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const temp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`,
  );
  await writeFile(temp, JSON.stringify(data), 'utf8');
  await rename(temp, filePath);
}

async function readJsonSafe(filePath, fallback = null) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * Downsample recorded flight-track segments to a compact budget suitable for
 * fast OPS Conclusion archive storage and lightweight SVG preview rendering.
 */
export function downsampleTrackSegments(segments, maxPoints = MAX_ARCHIVED_TRACK_POINTS) {
  if (!Array.isArray(segments) || !segments.length) return [];
  const clean = [];
  let total = 0;
  for (const seg of segments) {
    if (!Array.isArray(seg)) continue;
    const pts = [];
    for (const pt of seg) {
      if (Array.isArray(pt) && pt.length >= 2 && finite(pt[0]) && finite(pt[1])
          && Math.abs(pt[1]) <= 90 && Math.abs(pt[0]) <= 180) {
        pts.push([Math.round(pt[0] * 1e5) / 1e5, Math.round(pt[1] * 1e5) / 1e5]);
      }
    }
    if (pts.length) {
      clean.push(pts);
      total += pts.length;
    }
  }
  if (total <= maxPoints || maxPoints < 4) return clean;
  const step = total / maxPoints;
  const out = [];
  for (const seg of clean) {
    if (seg.length <= 2) {
      out.push(seg);
      continue;
    }
    const target = Math.max(2, Math.round(seg.length / step));
    if (target >= seg.length) {
      out.push(seg);
      continue;
    }
    const sampled = [seg[0]];
    const stride = (seg.length - 1) / (target - 1);
    for (let i = 1; i < target - 1; i++) {
      sampled.push(seg[Math.round(i * stride)]);
    }
    sampled.push(seg.at(-1));
    out.push(sampled);
  }
  return out;
}

/** Extract a lightweight planned-route polyline ([lon, lat][]) from an active OFP. */
export function compactPlannedRoute(plan) {
  const pts = [];
  const push = (lon, lat) => {
    if (!finite(lon) || !finite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
    const p = [Math.round(lon * 1e4) / 1e4, Math.round(lat * 1e4) / 1e4];
    const prev = pts.at(-1);
    if (!prev || Math.abs(prev[0] - p[0]) > 1e-3 || Math.abs(prev[1] - p[1]) > 1e-3) pts.push(p);
  };
  push(plan?.flight?.originLongitude, plan?.flight?.originLatitude);
  for (const fix of plan?.planned?.navlog ?? []) push(fix?.longitude, fix?.latitude);
  push(plan?.flight?.destinationLongitude, plan?.flight?.destinationLatitude);
  return pts.length >= 2 ? pts : [];
}

/** Build a lightweight summary card object from a full OPS Conclusion report. */
export function summarizeOpsReport(report) {
  if (!report || typeof report !== 'object' || !report.id || !report.flight) return null;
  const f = report.flight;
  const actual = report.actual ?? {};
  const blockSec = finite(actual.out) && finite(actual.in) && actual.in >= actual.out
    ? actual.in - actual.out
    : (finite(report.plannedDurations?.blockSec) ? report.plannedDurations.blockSec : null);
  const airborneSec = finite(actual.off) && finite(actual.on) && actual.on >= actual.off
    ? actual.on - actual.off
    : (finite(report.plannedDurations?.airborneSec) ? report.plannedDurations.airborneSec : null);
  const firstContact = report.landing?.contacts?.[0] ?? null;
  const trackCount = (report.track?.segments ?? []).reduce((sum, seg) => sum + (Array.isArray(seg) ? seg.length : 0), 0);
  return {
    id: String(report.id),
    completedUnix: finite(report.completedUnix) ? report.completedUnix : Math.round(Date.now() / 1000),
    simulator: report.simulator ?? null,
    flight: {
      number: f.number || '',
      airline: typeof f.airline === 'string' ? f.airline : (f.airline?.icao || null),
      origin: f.origin || '',
      destination: f.destination || '',
      originName: f.originName || null,
      destinationName: f.destinationName || null,
      aircraft: f.aircraft || null,
      aircraftName: f.aircraftName || null,
      registration: f.registration || null,
    },
    actual: {
      out: finite(actual.out) ? actual.out : null,
      off: finite(actual.off) ? actual.off : null,
      on: finite(actual.on) ? actual.on : null,
      in: finite(actual.in) ? actual.in : null,
    },
    actualSources: {
      out: report.actualSources?.out ?? (finite(actual.out) ? 'auto' : null),
      off: report.actualSources?.off ?? (finite(actual.off) ? 'auto' : null),
      on: report.actualSources?.on ?? (finite(actual.on) ? 'auto' : null),
      in: report.actualSources?.in ?? (finite(actual.in) ? 'auto' : null),
    },
    blockSec,
    airborneSec,
    landingRateFpm: finite(firstContact?.rateFpm) ? Math.round(firstContact.rateFpm) : null,
    peakG: finite(firstContact?.peakG) ? Math.round(firstContact.peakG * 100) / 100 : null,
    runway: report.landing?.location?.runway ?? null,
    hasTrack: trackCount >= 2,
  };
}

/** Deterministic deduplication key for a SimBrief OFP. */
export function ofpCacheKey(plan) {
  // Separate different releases and pilots even if route and generation time match.
  if (/^[a-f0-9]{64}$/u.test(plan?.originalOfp?.key)) return plan.originalOfp.key;
  const f = plan?.flight ?? {};
  const callsign = f.airline?.callsign || f.number || 'OFP';
  const gen = finite(plan?.generatedUnix) ? plan.generatedUnix : (finite(plan?.planned?.times?.offBlockUnix) ? plan.planned.times.offBlockUnix : 0);
  return safeFileToken(`${callsign}_${f.origin || 'ORIG'}_${f.destination || 'DEST'}_${gen}`);
}

export function summarizeSavedOfp({ key, savedAt, pilotId, plan }) {
  const f = plan?.flight ?? {};
  const times = plan?.planned?.times ?? {};
  const callsign = f.airline?.callsign || f.number || '';
  const airline = resolveAirlineIcao({
    icao: f.airline?.icao,
    callsign: f.airline?.callsign,
    flightNumber: f.number,
    registration: f.registration,
  });
  return {
    key,
    savedAt: finite(savedAt) ? savedAt : Date.now(),
    pilotId: pilotId || '',
    generatedUnix: finite(plan?.generatedUnix) ? plan.generatedUnix : null,
    flight: {
      callsign,
      airline,
      origin: f.origin || '',
      originIata: f.originIata || null,
      originName: f.originName || null,
      destination: f.destination || '',
      destinationIata: f.destinationIata || null,
      destinationName: f.destinationName || null,
      aircraft: f.aircraft || null,
      registration: f.registration || null,
    },
    times: {
      offBlockUnix: finite(times.estimatedOffBlockUnix) ? times.estimatedOffBlockUnix : (finite(times.offBlockUnix) ? times.offBlockUnix : null),
      onBlockUnix: finite(times.estimatedOnBlockUnix) ? times.estimatedOnBlockUnix : (finite(times.onBlockUnix) ? times.onBlockUnix : null),
    },
  };
}

/**
 * Persistent AppData store managing:
 * 1. Archived OPS Conclusion reports (`ops-history/`)
 * 2. Rolling cache of the latest 5 SimBrief OFPs (`ofp-cache/`)
 */
export function createAppDataStore({ dir = resolveAppDataDir(), maxOfps = MAX_SAVED_OFPS } = {}) {
  const opsDir = path.join(dir, 'ops-history');
  const opsIndexFile = path.join(opsDir, 'index.json');
  const ofpDir = path.join(dir, 'ofp-cache');
  const ofpIndexFile = path.join(ofpDir, 'index.json');
  let opsLock = Promise.resolve();
  let ofpLock = Promise.resolve();

  const reportFile = id => path.join(opsDir, `report-${safeFileToken(id)}.json`);
  const ofpFile = key => path.join(ofpDir, `ofp-${safeFileToken(key)}.json`);

  async function readOpsIndex() {
    const raw = await readJsonSafe(opsIndexFile, []);
    return Array.isArray(raw) ? raw.filter(item => item && typeof item.id === 'string') : [];
  }

  async function readOfpIndex() {
    const raw = await readJsonSafe(ofpIndexFile, []);
    return Array.isArray(raw) ? raw.filter(item => item && typeof item.key === 'string') : [];
  }

  return {
    dir,

    // -------- OPS Conclusion History --------
    async listOpsReports() {
      await opsLock;
      const list = await readOpsIndex();
      return list.sort((a, b) => (b.completedUnix ?? 0) - (a.completedUnix ?? 0));
    },

    async getOpsReport(id) {
      if (typeof id !== 'string' || !id.trim()) return null;
      await opsLock;
      const report = await readJsonSafe(reportFile(id), null);
      return report && report.id === id ? report : null;
    },

    async saveOpsReport(report) {
      const summary = summarizeOpsReport(report);
      if (!summary) throw new Error('Invalid OPS conclusion report');
      const task = opsLock.catch(() => {}).then(async () => {
        await writeJsonAtomic(reportFile(summary.id), report);
        const list = await readOpsIndex();
        const next = [summary, ...list.filter(item => item.id !== summary.id)]
          .sort((a, b) => (b.completedUnix ?? 0) - (a.completedUnix ?? 0));
        await writeJsonAtomic(opsIndexFile, next);
        return summary;
      });
      opsLock = task.catch(() => {});
      return task;
    },

    async deleteOpsReport(id) {
      if (typeof id !== 'string' || !id.trim()) return { deleted: false, reports: await this.listOpsReports() };
      const task = opsLock.catch(() => {}).then(async () => {
        const list = await readOpsIndex();
        const exists = list.some(item => item.id === id);
        const next = list.filter(item => item.id !== id);
        await rm(reportFile(id), { force: true });
        await writeJsonAtomic(opsIndexFile, next);
        return { deleted: exists, reports: next };
      });
      opsLock = task.catch(() => {});
      return task;
    },

    // -------- Rolling 5 SimBrief OFP Cache --------
    async listSavedOfps() {
      await ofpLock;
      const list = await readOfpIndex();
      return list
        .map(item => {
          const flight = item?.flight;
          if (!flight) return item;
          const resolved = resolveAirlineIcao({
            icao: flight.airline,
            callsign: flight.callsign,
            registration: flight.registration,
          });
          return resolved && resolved !== flight.airline
            ? { ...item, flight: { ...flight, airline: resolved } }
            : item;
        })
        .sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
    },

    async getSavedOfp(key) {
      if (typeof key !== 'string' || !key.trim()) return null;
      await ofpLock;
      const entry = await readJsonSafe(ofpFile(key), null);
      return entry && entry.key === key && entry.plan?.flight && entry.plan?.planned ? entry : null;
    },

    async saveOfp({ pilotId = '', plan, savedAt = Date.now() }) {
      if (!plan?.flight || !plan?.planned) throw new Error('Invalid SimBrief plan');
      const key = ofpCacheKey(plan);
      const summary = summarizeSavedOfp({ key, savedAt, pilotId, plan });
      const task = ofpLock.catch(() => {}).then(async () => {
        await writeJsonAtomic(ofpFile(key), { key, savedAt: summary.savedAt, pilotId, plan });
        const list = await readOfpIndex();
        const merged = [summary, ...list.filter(item => item.key !== key)]
          .sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
        const kept = merged.slice(0, maxOfps);
        const evicted = merged.slice(maxOfps);
        for (const old of evicted) {
          await rm(ofpFile(old.key), { force: true }).catch(() => {});
        }
        await writeJsonAtomic(ofpIndexFile, kept);
        return { summary, ofps: kept };
      });
      ofpLock = task.catch(() => {});
      return task;
    },
  };
}
