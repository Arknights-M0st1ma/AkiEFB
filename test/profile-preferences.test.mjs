import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BROWSER_GROUPS,
  applyBrowserPreferences,
  readBrowserPreferences,
  validateBrowserPreferences,
} from '../public/profile-preferences.js';

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    get length() { return data.size; },
    key: i => [...data.keys()][i] ?? null,
    getItem: key => data.get(key) ?? null,
    setItem: (key, raw) => data.set(key, String(raw)),
    removeItem: key => data.delete(key),
    snapshot: () => Object.fromEntries(data),
  };
}

const manual = 'akiefb-docs-bookmarks:CES A350-900 SOP.pdf';
const another = 'akiefb-docs-bookmarks:github:73';
const climb = { page: 110, name: '爬升 🔖' };
const descent = { page: 318, name: 'Descent' };

test('portable preferences preserve the real per-control storage formats including custom layers', () => {
  const profile = {
    appearance: { 'akiefb-airline-theme': '"night"' },
    map: {
      'akiefb-chart-theme': 'day',
      'akiefb-chart-aircraft-symbol': 'arrow',
      'akiefb-chart-heading-up': 'true',
      'akiefb-chart-preset': 'terminal',
      'akiefb-chart-layers': '["high","airports","holdings","sua"]',
      'akiefb-chart-runway-filter': 'false',
      'akiefb-chart-runway-mode': 'heavy',
      'akiefb-chart-track-visible': 'false',
      'akiefb-chart-rings-visible': 'true',
      'akiefb-chart-sigwx': 'true',
      'akiefb-chart-radar': 'false',
      'akiefb-vatsim-traffic': 'true',
      'akiefb-vatsim-detailed': 'true',
      'akiefb-vatsim-ctr': 'false',
      'akiefb-wx-layers': '{"cloud":true,"wind":true,"rain":false,"sigmet":true}',
    },
    reminders: {
      'akiefb-checklist-reminders': 'true',
      'akiefb-icing-popup': 'false',
      'akiefb-arr-wind-v1': 'eta',
      'akiefb-dep-atis-source': 'real',
      'akiefb-arr-atis-source': 'vatsim',
    },
    bookmarks: { [manual]: JSON.stringify([climb]), [another]: '[]' },
  };
  const storage = memoryStorage(Object.assign({}, ...Object.values(profile)));
  assert.deepEqual(BROWSER_GROUPS, Object.keys(profile));
  assert.deepEqual(readBrowserPreferences(storage), profile);
  const target = memoryStorage();
  applyBrowserPreferences(target, JSON.parse(JSON.stringify(profile)));
  assert.deepEqual(target.snapshot(), storage.snapshot());
});

test('display copies and partial exports never enumerate unselected bookmarks', () => {
  const storage = memoryStorage({ 'akiefb-chart-preset': 'high' });
  Object.defineProperty(storage, 'length', { get() { throw new Error('Unexpected storage scan'); } });
  assert.deepEqual(readBrowserPreferences(storage, ['map']), { map: { 'akiefb-chart-preset': 'high' } });
});

test('reading skips flight state, private data, unknown manuals and malformed values', () => {
  const storage = memoryStorage({
    'akiefb-checklist-v1:flight': '{}',
    'akiefb-arrival-v1:flight': '{}',
    'akiefb-clearance-v1:flight': '{}',
    'akiefb-crew': '{}',
    'akiefb-pilot': '"123"',
    'akiefb-note-flight': '"text"',
    'akiefb-docs-bookmarks:../secret.pdf': '[]',
    'akiefb-chart-future': 'false',
    'akiefb-chart-aircraft-symbol': 'retired',
    'akiefb-chart-layers': '[]',
    'akiefb-wx-layers': '{{',
    'akiefb-icing-popup': 'no',
    'pdfjs.history': '{}',
    [manual]: 'null',
  });
  const before = storage.snapshot();
  assert.deepEqual(readBrowserPreferences(storage), {
    appearance: {}, map: { 'akiefb-chart-layers': '[]' }, reminders: {}, bookmarks: {},
  });
  assert.deepEqual(storage.snapshot(), before);
});

test('untrusted groups, wrong types, cross-category keys and unknown values fail before any writes', () => {
  const storage = memoryStorage({ 'akiefb-airline-theme': '"day"' });
  const before = storage.snapshot();
  for (const bad of [
    null, [], { map: null }, { reminders: [] }, { flight: {} },
    JSON.parse('{"__proto__":{}}'), JSON.parse('{"map":{"__proto__":"true"}}'),
    { map: { constructor: 'true' } }, { reminders: { 'akiefb-chart-radar': 'true' } },
    { appearance: { 'akiefb-airline-theme': 'night' } },
    { reminders: { 'akiefb-checklist-reminders': true } },
    { map: { 'akiefb-wx-layers': '{"rain":"false"}' } },
    { map: { 'akiefb-wx-layers': '{"token":true}' } },
    { map: { 'akiefb-chart-layers': '["unknown"]' } },
    { map: { 'akiefb-chart-layers': '["sua","sua"]' } },
    { appearance: {}, map: { 'akiefb-chart-preset': 'arbitrary' } },
    { bookmarks: { 'akiefb-docs-bookmarks:../../A.pdf': '[]' } },
    { bookmarks: { 'akiefb-docs-bookmarks:github:0': '[]' } },
  ]) {
    assert.throws(() => applyBrowserPreferences(storage, bad), /Invalid browser/);
  }
  assert.deepEqual(storage.snapshot(), before);
});

test('manual IDs, bookmark text, pages, counts and combined encoded size are bounded', () => {
  const check = bookmarks => validateBrowserPreferences({ bookmarks });
  for (const item of [
    null, { ...climb, token: 'x' }, { ...climb, name: '\u202eabc' },
    { ...climb, name: 'a\nb' }, { ...climb, name: ' ' }, { ...climb, name: 'a'.repeat(101) },
    { ...climb, page: '2' }, { ...climb, page: 0 }, { ...climb, page: 2.5 }, { ...climb, page: 1e12 },
  ]) assert.throws(() => check({ [manual]: JSON.stringify([item]) }));
  assert.throws(() => check({ [manual]: JSON.stringify(Array(513).fill(climb)) }));
  const many = (count, raw) => Object.fromEntries(Array.from({ length: count },
    (_, i) => ['akiefb-docs-bookmarks:github:' + (i + 1), raw]));
  assert.throws(() => check(many(257, '[]')), /Too many/);
  const large = JSON.stringify(Array(500).fill({ page: 3, name: '航'.repeat(100) }));
  assert.throws(() => check(many(4, large)), /Too many/);
});

test('selected groups replace stale preferences, unselected groups and unrelated data survive', () => {
  const storage = memoryStorage({
    'akiefb-airline-theme': '"system"',
    'akiefb-chart-layers': '["sua"]',
    'akiefb-chart-preset': 'low',
    'akiefb-icing-popup': 'false',
    'akiefb-note-flight': '"note"',
  });
  const before = storage.snapshot();
  const undo = applyBrowserPreferences(storage, { map: { 'akiefb-chart-preset': 'vfr' }, reminders: {} });
  assert.deepEqual(storage.snapshot(), {
    'akiefb-airline-theme': '"system"', 'akiefb-chart-preset': 'vfr', 'akiefb-note-flight': '"note"',
  });
  undo();
  undo();
  assert.deepEqual(storage.snapshot(), before);
});

test('manual bookmarks merge by page and title without replacing other local manuals', () => {
  const storage = memoryStorage({ [manual]: JSON.stringify([climb]), [another]: JSON.stringify([descent]) });
  const before = storage.snapshot();
  const second = { ...descent, page: climb.page };
  const incoming = { bookmarks: { [manual]: JSON.stringify([climb, descent, second]) } };
  const undo = applyBrowserPreferences(storage, incoming);
  applyBrowserPreferences(storage, incoming);
  assert.deepEqual(JSON.parse(storage.getItem(manual)), [climb, descent, second]);
  assert.equal(storage.getItem(another), before[another]);
  undo();
  assert.deepEqual(storage.snapshot(), before);
  storage.setItem(manual, 'broken');
  assert.throws(() => applyBrowserPreferences(storage, incoming), /invalid local bookmarks/);
  assert.equal(storage.getItem(manual), 'broken');
});

test('storage failures roll back changes and delayed rejection preserves later edits', () => {
  const storage = memoryStorage({ 'akiefb-airline-theme': '"original"', 'akiefb-chart-theme': 'day' });
  const before = storage.snapshot();
  const set = storage.setItem;
  storage.setItem = (key, value) => {
    if (key === manual) throw new Error('quota');
    set(key, value);
  };
  const incoming = {
    appearance: { 'akiefb-airline-theme': '"day"' },
    map: { 'akiefb-chart-runway-mode': 'medium' },
    bookmarks: { [manual]: JSON.stringify([climb]) },
  };
  assert.throws(() => applyBrowserPreferences(storage, incoming), /quota/);
  assert.deepEqual(storage.snapshot(), before);
  storage.setItem = set;
  const reject = applyBrowserPreferences(storage, incoming);
  storage.setItem('akiefb-airline-theme', '"night"');
  reject();
  assert.deepEqual(storage.snapshot(), { ...before, 'akiefb-airline-theme': '"night"' });
});
