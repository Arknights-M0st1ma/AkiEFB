// Discovery, validation and AIRAC freshness of the Little Navmap navdata database.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { cycleFromDate, cycleWindow } from './navdata-cycle.mjs';

const DAY_MS = 86400000;
const EXPIRING_DAYS = 7;
const cyclePattern = /^\d{4}$/u;
const sourcePattern = /^(?:NAVIGRAPH|NG|JEPPESEN)$/u;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/u;
const filename = 'little_navmap_navigraph.sqlite';
const projectPath = fileURLToPath(new URL(`../navdata/little_navmap_db/${filename}`, import.meta.url));
const localPath = fileURLToPath(new URL(`../.local/${filename}`, import.meta.url));

function installedPath() {
  return process.env.APPDATA && join(process.env.APPDATA, 'ABarthel', 'little_navmap_db', filename);
}

/**
 * Same search order as src/navdata.mjs. An explicit path is authoritative: when it does not
 * exist the caller gets undefined instead of a database from another location.
 */
export function navdataPath(explicit) {
  if (explicit) return existsSync(explicit) ? explicit : undefined;
  return [process.env.AKIEFB_NAVDATA_PATH, projectPath, localPath, installedPath()].find(file => file && existsSync(file));
}

const dayNumber = text => {
  const [year, month, day] = text.split('-').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
};

function fileSize(file) {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

// Little Navmap ships cycle.json beside the database with the revision and the published window.
function cycleInfo(file) {
  const empty = { revision: null, validFrom: null, validTo: null };
  try {
    const info = JSON.parse(readFileSync(join(dirname(file), 'cycle.json'), 'utf8'));
    const [from, to] = String(info?.validityPeriod ?? '').split('/');
    const revision = info?.revision == null ? '' : String(info.revision).trim();
    return {
      revision: revision || null,
      validFrom: dayPattern.test(from ?? '') ? from : null,
      validTo: dayPattern.test(to ?? '') ? to : null,
    };
  } catch {
    return empty;
  }
}

/** Reads the AIRAC metadata of a database file; never throws, so callers can report the reason. */
export function verifyDatabase(file) {
  try {
    const bytes = statSync(file).size;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const meta = db.prepare('SELECT airac_cycle, data_source FROM metadata').get();
      const cycle = String(meta?.airac_cycle ?? '');
      const source = String(meta?.data_source ?? '').trim().toUpperCase();
      if (!cyclePattern.test(cycle) || !sourcePattern.test(source)) {
        return { ok: false, error: 'Expected a Little Navmap Navigraph database with AIRAC metadata' };
      }
      const info = cycleInfo(file);
      const window = cycleWindow(cycle) ?? { validFrom: null, validTo: null };
      return {
        ok: true, cycle, revision: info.revision, source,
        validFrom: info.validFrom ?? window.validFrom,
        validTo: info.validTo ?? window.validTo,
        bytes,
      };
    } finally {
      db.close();
    }
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}

function stateFor(cycle, validTo, latest, today) {
  if (cycle !== latest) return cycle < latest ? 'expired' : 'ok';
  if (!validTo) return 'ok';
  return dayNumber(validTo) - today <= EXPIRING_DAYS ? 'expiring' : 'ok';
}

/** Freshness of the installed navdata relative to the cycle containing `now`. */
export function navdataStatus(options = {}) {
  const now = options.now instanceof Date ? options.now : new Date(options.now ?? Date.now());
  const current = cycleFromDate(now);
  const today = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / DAY_MS);
  const file = navdataPath(options.path);
  let loaded = { cycle: null, revision: null, source: null, validFrom: null, validTo: null, bytes: 0, state: 'missing', error: null };
  if (file) {
    const verified = verifyDatabase(file);
    loaded = verified.ok
      ? {
        cycle: verified.cycle, revision: verified.revision, source: verified.source,
        validFrom: verified.validFrom, validTo: verified.validTo, bytes: verified.bytes,
        state: stateFor(verified.cycle, verified.validTo, current.cycle, today), error: null,
      }
      : {
        cycle: null, revision: null, source: null, validFrom: null, validTo: null,
        bytes: fileSize(file), state: 'invalid', error: verified.error,
      };
  }
  return {
    state: loaded.state,
    path: file ?? null,
    cycle: loaded.cycle,
    revision: loaded.revision,
    source: loaded.source,
    validFrom: loaded.validFrom,
    validTo: loaded.validTo,
    bytes: loaded.bytes,
    latest: current.cycle,
    latestValidFrom: current.validFrom,
    latestValidTo: current.validTo,
    next: current.next,
    nextValidFrom: current.nextValidFrom,
    error: loaded.error,
  };
}
