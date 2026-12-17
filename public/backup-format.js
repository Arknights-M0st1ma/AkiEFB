import { BROWSER_GROUPS, validateBrowserPreferences } from './profile-preferences.js';

export const MAX_BACKUP_BYTES = 72 * 1024 * 1024;
export const PC_GROUPS = ['ops', 'clock', 'audio', 'pilot', 'bridge'];
export const DISPLAY_GROUPS = BROWSER_GROUPS.filter(name => name !== 'bookmarks');
export const MAX_PROFILES = 12;
export const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);
export const pickGroups = (data, names) =>
  Object.fromEntries(names.filter(name => Object.hasOwn(data, name)).map(name => [name, data[name]]));

export function checkSelection(names, available) {
  if (!Array.isArray(names) || !names.length || new Set(names).size !== names.length
      || names.some(name => !available.includes(name))) throw new Error('Choose valid backup categories.');
}

// Detect file damage even on a tablet opened over local HTTP, where Web Crypto
// may be unavailable. This is not authentication. Validate each value separately.
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

function checksum(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  if (bytes.length > MAX_BACKUP_BYTES - 64) throw new Error('Backup exceeds 72 MB. Export fewer categories.');
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

export function validateDisplayGroups(groups) {
  validateBrowserPreferences(groups);
  checkSelection(Object.keys(groups), DISPLAY_GROUPS);
}

function validatePayload(payload) {
  if (!isRecord(payload) || payload.format !== 'AkiEFB' || payload.version !== 1) {
    throw new Error('Choose an AkiEFB backup in a supported version.');
  }
  const { groups, profiles, createdAt } = payload;
  if (!isRecord(groups) || !Number.isSafeInteger(createdAt) || !Number.isFinite(new Date(createdAt).getTime())
      || !Array.isArray(profiles) || profiles.length > MAX_PROFILES) throw new Error('Invalid backup header.');
  checkSelection(Object.keys(groups), [...BROWSER_GROUPS, ...PC_GROUPS]);
  validateBrowserPreferences(pickGroups(groups, BROWSER_GROUPS));
  for (const profile of profiles) {
    if (!isRecord(profile) || !Number.isSafeInteger(profile.savedAt)
        || !Number.isFinite(new Date(profile.savedAt).getTime())) throw new Error('Invalid saved display profile.');
    validateDisplayGroups(profile.groups);
    checkSelection(Object.keys(profile.groups), Object.keys(groups));
  }
}

export function encodeBackup(groups, profiles = []) {
  const payload = { format: 'AkiEFB', version: 1, createdAt: Date.now(), groups, profiles };
  validatePayload(payload);
  return JSON.stringify({ payload, crc32: checksum(payload) });
}

export function decodeBackup(bytes) {
  if (!bytes?.byteLength || bytes.byteLength > MAX_BACKUP_BYTES) throw new Error('Choose a backup of up to 72 MB.');
  let file;
  try { file = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new Error('The backup is incomplete or unreadable.'); }
  validatePayload(file?.payload);
  if (file.crc32 !== checksum(file.payload)) throw new Error('Backup checksum mismatch. Use an undamaged copy.');
  return file.payload;
}
