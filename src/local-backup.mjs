import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  PC_GROUPS, MAX_BACKUP_BYTES, MAX_PROFILES, checkSelection, decodeBackup, encodeBackup,
  isRecord, pickGroups, validateDisplayGroups,
} from '../public/backup-format.js';
import { BROWSER_GROUPS, validateBrowserPreferences } from '../public/profile-preferences.js';
import { CREW_SEATS, normalizeCrew, savedCrew } from './crew.mjs';
import { validCabinVolume } from './cabin.mjs';
import { isLocalAccessRequest } from './github-access.mjs';
import { validateOpsReports } from './ops-backup.mjs';

function assertFields(value, fields) {
  if (!isRecord(value) || Object.keys(value).some(key => !fields.includes(key))) {
    throw new Error('Unexpected settings in the backup.');
  }
}

function validateComputerGroups(groups) {
  const { clock, audio, pilot, bridge } = groups;
  if (clock !== undefined) {
    assertFields(clock, ['timeSource']);
    if (!['simulator', 'real'].includes(clock.timeSource)) throw new Error('Invalid clock source.');
  }
  if (audio !== undefined) {
    assertFields(audio, ['cabinVolume', 'cabinMusicVolume']);
    if (!validCabinVolume(audio.cabinVolume) || !validCabinVolume(audio.cabinMusicVolume)) {
      throw new Error('Invalid cabin volume.');
    }
  }
  if (pilot !== undefined) {
    assertFields(pilot, ['simbriefPilotId', 'vatsimCid', 'crew']);
    for (const key of ['simbriefPilotId', 'vatsimCid']) {
      if (!Object.hasOwn(pilot, key)) continue;
      const pattern = key === 'simbriefPilotId' ? /^\d{1,12}$/u : /^\d{1,10}$/u;
      if (typeof pilot[key] !== 'string' || !pattern.test(pilot[key])) throw new Error('Invalid pilot ID.');
    }
    if (Object.hasOwn(pilot, 'crew')) {
      assertFields(pilot.crew, CREW_SEATS);
      const crew = normalizeCrew(pilot.crew);
      if (CREW_SEATS.some(seat => pilot.crew[seat] !== crew[seat])) throw new Error('Invalid crew names.');
    }
  }
  if (bridge !== undefined) {
    assertFields(bridge, ['night', 'minimizeToTray']);
    if (typeof bridge.night !== 'boolean' || typeof bridge.minimizeToTray !== 'boolean') {
      throw new Error('Invalid launcher preferences.');
    }
  }
}

async function optionalRead(file) {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function parseBridgePrefs(content) {
  const lines = (content ?? '').split(/\r?\n/u).map(s => s.trim().toLowerCase()).filter(Boolean);
  const theme = lines.find((line, i) => /^(?:theme=)(night|light)$/u.test(line) || (!i && ['night', 'light'].includes(line)));
  const tray = lines.find(line => /^minimizetotray=(1|0|true|false)$/u.test(line));
  return { night: !!theme?.endsWith('night'), minimizeToTray: /=(1|true)$/u.test(tray) };
}

async function replaceFile(file, data) {
  if (data === null) return rm(file, { force: true });
  const temp = new URL('./backup-' + randomUUID() + '.tmp', file);
  await mkdir(new URL('.', file), { recursive: true });
  try {
    await writeFile(temp, data, { flag: 'wx' });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
}

// Runs inside the settings and OPS queues. Keep the original bytes until the
// history index commits. Never apply a backup to live controls before commit.
export async function stagePreferences(files) {
  const undo = [];
  async function rollback() {
    const results = await Promise.allSettled(undo.map(({ file, original }) => replaceFile(file, original)));
    if (results.some(item => item.status === 'rejected')) throw new Error('Could not roll back preferences. Check the PC disk.');
  }
  try {
    for (const [file, data] of files) {
      const original = await optionalRead(file);
      await replaceFile(file, data);
      undo.push({ file, original });
    }
  } catch (error) {
    await rollback();
    throw error;
  }
  return rollback;
}

export async function bodyBytes(req, maxSize) {
  const chunks = [];
  let size = 0;
  if (Number(req.headers['content-length']) > maxSize) throw new Error('Backup request too large.');
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxSize) throw new Error('Backup request too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function parseBody(bytes) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new Error('Invalid backup request.'); }
}

export function createLocalBackup({ store, settingsFile, runExclusive, readState, applySettings, reply, changed = () => {} }) {
  const launcherFile = new URL('./bridge-prefs.txt', settingsFile);
  const profilesFile = pathToFileURL(join(store.dir, 'efb-profiles.json'));
  let savingProfile = Promise.resolve();
  let busy = false;

  async function readProfiles() {
    const profiles = JSON.parse((await optionalRead(profilesFile)) ?? '[]');
    if (!Array.isArray(profiles) || profiles.length > MAX_PROFILES) throw new Error('Invalid local display profiles.');
    for (const profile of profiles) validateDisplayGroups(profile.groups);
    return profiles;
  }

  // The tablet can only contribute its own display options. No LAN endpoint
  // enumerates the PC's archive, identities, bookmarks or other devices.
  async function saveProfile(body) {
    assertFields(body, ['id', 'groups']);
    const { id, groups } = body;
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/u.test(id)) throw new Error('Invalid device ID.');
    const profiles = await readProfiles();
    if (groups === null) {
      const remaining = profiles.filter(p => p.id !== id);
      if (remaining.length !== profiles.length) {
        await replaceFile(profilesFile, JSON.stringify(remaining));
        changed(...BROWSER_GROUPS.filter(key => key !== 'bookmarks'));
      }
      return { savedAt: null };
    }
    validateDisplayGroups(groups);
    const last = profiles.find(p => p.id === id);
    if (last && JSON.stringify(last.groups) === JSON.stringify(groups)) return { savedAt: last.savedAt };
    const savedAt = Date.now();
    const next = [{ id, groups, savedAt }, ...profiles.filter(p => p.id !== id)].slice(0, MAX_PROFILES);
    await replaceFile(profilesFile, JSON.stringify(next));
    changed(...Object.keys(groups));
    return { savedAt };
  }

  async function buildSnapshot({ include, browser }) {
    validateBrowserPreferences(browser);
    if (!Array.isArray(include)) throw new Error('Invalid backup categories.');
    if (include.length) checkSelection(include, PC_GROUPS);
    const groups = { ...browser };
    const { settings, clock, audio } = readState();
    if (include.includes('clock')) groups.clock = clock;
    if (include.includes('audio')) groups.audio = audio;
    if (include.includes('pilot')) {
      groups.pilot = {};
      for (const key of ['simbriefPilotId', 'vatsimCid']) {
        if (settings[key]) groups.pilot[key] = settings[key];
      }
      const { crew, custom } = savedCrew(settings);
      if (custom) groups.pilot.crew = crew;
    }
    if (include.includes('bridge')) groups.bridge = parseBridgePrefs(await optionalRead(launcherFile));
    if (include.includes('ops')) groups.ops = await store.exportOpsReports();
    validateComputerGroups(groups);
    const profiles = [];
    if (Object.keys(browser).some(key => key !== 'bookmarks')) {
      await savingProfile;
      for (const profile of await readProfiles()) {
        const selected = pickGroups(profile.groups, Object.keys(browser));
        if (Object.keys(selected).length) profiles.push({ savedAt: profile.savedAt, groups: selected });
      }
    }
    return { groups, profiles };
  }

  // Only the local read is serialized with OPS edits. Compression, encryption
  // and network I/O never hold the flight recorder or settings queue.
  const snapshot = options => runExclusive(() => buildSnapshot(options));

  async function restoreFile(groups) {
    const { clock, pilot, audio, bridge, ops = [] } = groups;
    const state = readState();
    const next = { ...state.settings, ...clock, ...audio, ...pilot };
    const changes = [];
    if (clock || audio || pilot) changes.push([settingsFile, JSON.stringify(next)]);
    if (bridge) changes.push([launcherFile, (bridge.night ? 'night' : 'light')
      + '\nminimizeToTray=' + (bridge.minimizeToTray ? '1' : '0') + '\n']);
    const result = await store.importOpsReports(ops, {
      excludeIds: state.excludeIds,
      beforeCommit: async () => {
        const live = readState();
        if (clock && clock.timeSource !== live.clock.timeSource && live.clockLocked) {
          throw new Error('Leave Record time unchecked while a flight is active or awaiting recovery.');
        }
        return stagePreferences(changes);
      },
    });
    applySettings(next, groups);
    return result;
  }

  async function handle(req, res, action) {
    const profile = action === 'profile';
    const binary = action === 'restore' || action === 'preview';
    const type = binary ? 'application/octet-stream' : 'application/json';
    if (req.method !== 'POST' || req.headers['x-akiefb-backup'] !== '1'
        || req.headers.origin !== 'http://' + req.headers.host
        || req.headers['content-type']?.split(';')[0] !== type
        || (!profile && !isLocalAccessRequest(req))) {
      return reply(res, 403, { error: 'Use Settings on the Bridge PC at localhost.' });
    }
    if (busy && !profile) return reply(res, 409, { error: 'Another backup operation is running.' });
    if (!profile) busy = true;
    try {
      const bytes = await bodyBytes(req, binary ? MAX_BACKUP_BYTES : profile ? 16 * 1024 : 1024 * 1024);
      if (profile) {
        const body = parseBody(bytes);
        const saving = savingProfile.then(() => saveProfile(body));
        savingProfile = saving.catch(() => {});
        return reply(res, 200, await saving);
      }
      if (action === 'export') {
        const { groups, profiles } = await snapshot(parseBody(bytes));
        const contents = encodeBackup(groups, profiles);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff' }).end(contents);
        return;
      }
      if (!binary) return reply(res, 404, { error: 'Unknown backup operation.' });
      const { groups, createdAt, profiles } = decodeBackup(bytes);
      validateComputerGroups(groups);
      if (action === 'preview') {
        const { excludeIds, clockLocked, clock } = readState();
        const { skipped } = Object.hasOwn(groups, 'ops')
          ? await store.previewOpsImport(groups.ops, { excludeIds }) : { skipped: 0 };
        return reply(res, 200, {
          createdAt, profiles, browser: pickGroups(groups, BROWSER_GROUPS),
          available: Object.keys(groups), flights: groups.ops?.length ?? 0,
          skipped,
          clockLocked: Boolean(groups.clock && clockLocked && groups.clock.timeSource !== clock.timeSource),
        });
      }
      const names = (req.headers['x-akiefb-restore'] ?? '').split(',');
      checkSelection(names, PC_GROUPS.filter(key => Object.hasOwn(groups, key)));
      // Selected history is validated inside the OPS lock. Reject corrupt files
      // even when restoring only the PC settings without a prior preview.
      if (Object.hasOwn(groups, 'ops') && !names.includes('ops')) validateOpsReports(groups.ops);
      const result = await runExclusive(() => restoreFile(pickGroups(groups, names)));
      reply(res, 200, result);
    } catch (error) {
      req.resume();
      reply(res, 400, { error: error.code ? 'Check file access and free space on the Bridge PC.' : error.message });
    } finally { if (!profile) busy = false; }
  }
  return { handle, snapshot };
}
