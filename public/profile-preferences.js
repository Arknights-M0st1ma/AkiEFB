import { CHART_PRESETS } from './chart-symbology.js';

// These are the exact strings used by the EFB's localStorage readers. Never
// copy a whole origin: flight state, logins and PDF.js data share this store.
const oneOf = (...choices) => value => choices.includes(value);
const flag = oneOf('true', 'false');
const layer = oneOf('high', 'low', 'airports', 'fixes', 'vor', 'ndb', 'holdings', 'mora', 'fir', 'acc', 'tma', 'ctr', 'sua');
const weatherLayer = oneOf('sigmet', 'cloud', 'rain', 'wind');
const record = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const json = check => raw => {
  try { return check(JSON.parse(raw)); } catch { return false; }
};

const fields = {
  appearance: {
    'akiefb-airline-theme': oneOf('"system"', '"day"', '"night"', '"original"'),
  },
  map: {
    'akiefb-chart-theme': oneOf('day', 'night'),
    'akiefb-chart-preset': oneOf(...Object.keys(CHART_PRESETS)),
    'akiefb-chart-layers': json(list => Array.isArray(list) && list.every(layer) && new Set(list).size === list.length),
    'akiefb-chart-aircraft-symbol': oneOf('jet', 'arrow', 'target'),
    'akiefb-chart-heading-up': flag,
    'akiefb-chart-runway-filter': flag,
    'akiefb-chart-runway-mode': oneOf('auto', 'heavy', 'medium'),
    'akiefb-chart-track-visible': flag,
    'akiefb-chart-rings-visible': flag,
    'akiefb-chart-sigwx': flag,
    'akiefb-chart-radar': flag,
    'akiefb-vatsim-traffic': flag,
    'akiefb-vatsim-detailed': flag,
    'akiefb-vatsim-ctr': flag,
    'akiefb-wx-layers': json(layers => record(layers)
      && Object.entries(layers).every(([key, enabled]) => weatherLayer(key) && typeof enabled === 'boolean')),
  },
  reminders: {
    'akiefb-checklist-reminders': flag,
    'akiefb-icing-popup': flag,
    'akiefb-arr-wind-v1': oneOf('metar', 'eta'),
    'akiefb-dep-atis-source': oneOf('auto', 'vatsim', 'real'),
    'akiefb-arr-atis-source': oneOf('auto', 'vatsim', 'real'),
  },
};
export const BROWSER_GROUPS = Object.freeze([...Object.keys(fields), 'bookmarks']);

// Match the manual IDs accepted by src/manuals.mjs, never arbitrary filenames.
const bookmarkPrefix = 'akiefb-docs-bookmarks:';
function bookmarkKey(key) {
  if (!key?.startsWith(bookmarkPrefix)) return false;
  const id = key.slice(bookmarkPrefix.length);
  return id.length <= 255 && (/^[A-Z]{3} [A-Z0-9]+(?:-[A-Z0-9]+)* [A-Z][A-Z0-9]{1,11}\.pdf$/iu.test(id)
    || (/^github:[1-9]\d{0,15}$/u.test(id) && Number.isSafeInteger(Number(id.slice(7)))));
}

const validBookmarks = json(list => Array.isArray(list) && list.length <= 512 && list.every(item =>
  record(item) && Object.keys(item).length === 2
  && Number.isSafeInteger(item.page) && item.page > 0 && item.page <= 1_000_000
  && typeof item.name === 'string' && item.name.length <= 100 && item.name.trim()
  && !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(item.name)));

function valid(group, key, raw) {
  if (typeof raw !== 'string') return false;
  if (group === 'bookmarks') return bookmarkKey(key) && raw.length <= 128 * 1024 && validBookmarks(raw);
  return Object.hasOwn(fields[group], key) && raw.length <= 512 && fields[group][key](raw);
}

function checkSize(bookmarks) {
  if (Object.keys(bookmarks).length > 256 || new TextEncoder().encode(JSON.stringify(bookmarks)).length > 512 * 1024) {
    throw new Error('Too many manual bookmarks for one profile.');
  }
}

export function readBrowserPreferences(storage, selected = BROWSER_GROUPS) {
  const groups = {};
  for (const [group, keys] of Object.entries(fields)) {
    if (!selected.includes(group)) continue;
    groups[group] = {};
    for (const key of Object.keys(keys)) {
      const raw = storage.getItem(key);
      if (valid(group, key, raw)) groups[group][key] = raw;
    }
  }
  if (!selected.includes('bookmarks')) return groups;
  groups.bookmarks = {};
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!bookmarkKey(key)) continue;
    const raw = storage.getItem(key);
    if (valid('bookmarks', key, raw)) groups.bookmarks[key] = raw;
  }
  checkSize(groups.bookmarks);
  return groups;
}

export function validateBrowserPreferences(groups) {
  if (!record(groups)) throw new Error('Invalid browser preferences.');
  for (const [group, entries] of Object.entries(groups)) {
    if (!BROWSER_GROUPS.includes(group) || !record(entries)) throw new Error('Invalid browser preference group.');
    for (const [key, raw] of Object.entries(entries)) {
      if (!valid(group, key, raw)) throw new Error('Invalid browser preference.');
    }
    if (group === 'bookmarks') checkSize(entries);
  }
  return groups;
}

function mergeBookmarks(before, raw) {
  if (before === null || before === raw) return raw;
  if (before.length > 128 * 1024 || !validBookmarks(before)) throw new Error('Cannot merge invalid local bookmarks.');
  const local = JSON.parse(before);
  const identity = item => item.page + ':' + item.name;
  const seen = new Set(local.map(identity));
  for (const item of JSON.parse(raw)) {
    const id = identity(item);
    if (seen.has(id)) continue;
    seen.add(id);
    local.push(item);
  }
  const merged = JSON.stringify(local);
  if (merged.length > 128 * 1024 || !validBookmarks(merged)) throw new Error('Too many bookmarks for one manual.');
  return merged;
}

export function applyBrowserPreferences(storage, groups) {
  validateBrowserPreferences(groups);
  const changes = [];
  for (const [group, entries] of Object.entries(groups)) {
    // A missing saved key means "use the default" only in a selected settings group.
    const keys = group === 'bookmarks' ? Object.keys(entries) : Object.keys(fields[group]);
    for (const key of keys) {
      const before = storage.getItem(key);
      const after = group === 'bookmarks' ? mergeBookmarks(before, entries[key]) : entries[key] ?? null;
      if (before !== after) changes.push({ key, before, after });
    }
  }
  const write = (key, value) => value === null ? storage.removeItem(key) : storage.setItem(key, value);
  const applied = [];
  function rollback() {
    let failed;
    while (applied.length) {
      const { key, before, after } = applied.pop();
      try {
        // A user may have changed this setting while waiting for the server.
        if (storage.getItem(key) === after) write(key, before);
      } catch (error) { failed ??= error; }
    }
    if (failed) throw failed;
  }
  try {
    for (const change of changes) {
      write(change.key, change.after);
      applied.push(change);
    }
  } catch (error) {
    rollback();
    throw error;
  }
  return rollback;
}
