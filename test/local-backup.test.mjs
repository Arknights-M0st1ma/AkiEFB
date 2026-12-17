import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { decodeBackup, encodeBackup } from '../public/backup-format.js';
import { createAppDataStore } from '../src/appdata-store.mjs';

// The service also resolves .local files relative to its script. Run a copy
// without the developer's cached navlog, manuals, credentials or navigation DB.
async function start(t, settings = {}, bridge, session) {
  const dir = await mkdtemp(join(tmpdir(), 'akiefb-backup-'));
  let child;
  t.after(async () => {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const settingsFile = join(dir, 'settings.json');
  const bridgeFile = join(dir, 'bridge-prefs.txt');
  const sessionFile = join(dir, 'session.json');
  const dataDir = join(dir, 'appdata');
  await Promise.all([
    cp(new URL('../package.json', import.meta.url), join(dir, 'package.json')),
    cp(new URL('../scripts/server.mjs', import.meta.url), join(dir, 'scripts/server.mjs')),
    cp(new URL('../src/', import.meta.url), join(dir, 'src'), { recursive: true }),
    cp(new URL('../public/', import.meta.url), join(dir, 'public'), {
      recursive: true, filter: path => basename(path) === 'public' || path.endsWith('.js'),
    }),
    writeFile(settingsFile, JSON.stringify(settings)),
    bridge === undefined ? null : writeFile(bridgeFile, bridge),
    session && writeFile(sessionFile, JSON.stringify(session)),
  ]);
  child = spawn(process.execPath, ['scripts/server.mjs'], {
    cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PORT: '0', XPLANE_HOST: '127.0.0.1', XPLANE_PORT: '1',
      AKIEFB_SETTINGS_FILE: settingsFile, AKIEFB_SESSION_FILE: sessionFile,
      AKIEFB_APPDATA_DIR: dataDir, AKIEFB_NAVDATA_PATH: join(dir, 'missing.sqlite'),
    },
  });
  const base = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Server startup timed out: ' + output)), 10000);
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = /http:\/\/localhost:(\d+)/u.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve('http://127.0.0.1:' + match[1]);
      }
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', () => { clearTimeout(timer); reject(new Error(output)); });
  });
  function post(action, data, headers = {}) {
    const binary = action === 'preview' || action === 'restore';
    return fetch(base + '/api/backup/' + action, {
      method: 'POST', signal: AbortSignal.timeout(10000),
      headers: {
        Origin: base, 'X-AkiEFB-Backup': '1',
        'Content-Type': binary ? 'application/octet-stream' : 'application/json', ...headers,
      },
      body: binary ? data : JSON.stringify(data),
    });
  }
  return {
    base, post, bridgeFile, sessionFile, store: createAppDataStore({ dir: dataDir }),
    readSettings: async () => JSON.parse(await readFile(settingsFile, 'utf8')),
    restore: (bytes, keys) => post('restore', bytes, { 'X-AkiEFB-Restore': keys }),
    async exportFile(browser, include) {
      const response = await post('export', { browser, include });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('content-type'), 'application/octet-stream');
      return response.arrayBuffer();
    },
  };
}

const pilot = {
  simbriefPilotId: '123456789012', vatsimCid: '7654321',
  crew: { captain: '机长', firstOfficer: 'Test FO', relief: '' },
};
const audio = { cabinVolume: 35, cabinMusicVolume: 0 };
const clock = { timeSource: 'real' };
const flight = {
  id: 'flight-1', version: 1, completedUnix: 1765100000,
  flight: { origin: 'RJTT', destination: 'RJAA', number: 'TEST1' },
  planned: { out: 1765090000 }, actual: { out: 1765090123, in: 1765100000 },
  track: { segments: [[[139.8, 35.5], [140.4, 35.7]]] },
};
const tablet = {
  id: '0123456789abcdef'.repeat(2),
  groups: { appearance: { 'akiefb-airline-theme': '"night"' }, map: { 'akiefb-chart-layers': '[]' }, reminders: {} },
};

test('PC export includes selected settings, OPS and tablet preferences without credentials or device IDs', async t => {
  const pc = await start(t, { ...pilot, ...audio, ...clock, hoppieAcarsId: 'PRIVATE_CODE', other: 'PRIVATE_OTHER' },
    '\uFEFFnight\r\nminimizeToTray=1\r\n');
  await pc.store.saveOpsReport(flight);
  await pc.store.saveOfp({ pilotId: '0000', plan: { flight: { number: 'PRIVATE_OFP' }, planned: {} } });
  assert.equal((await pc.post('profile', { ...tablet, groups: { map: {} } })).status, 200);
  const { savedAt } = await (await pc.post('profile', tablet)).json();
  assert.ok(Number.isSafeInteger(savedAt));
  const browser = {
    appearance: { 'akiefb-airline-theme': '"original"' }, map: {}, reminders: {},
    bookmarks: { 'akiefb-docs-bookmarks:CES A350 SOP.pdf': '[{"name":"起飞","page":4}]' },
  };
  const bytes = await pc.exportFile(browser, ['bridge', 'clock', 'audio', 'pilot', 'ops']);
  const backup = decodeBackup(bytes);
  assert.deepEqual(backup.groups, {
    ...browser, pilot, audio, clock, bridge: { night: true, minimizeToTray: true }, ops: [flight],
  });
  assert.deepEqual(backup.profiles, [{ savedAt, groups: tablet.groups }]);
  assert.doesNotMatch(new TextDecoder().decode(bytes), /PRIVATE_|hoppieAcarsId|0123456789abcdef/u);
  const partial = decodeBackup(await pc.exportFile({ appearance: {} }, []));
  assert.deepEqual(partial.groups, { appearance: {} });
  assert.deepEqual(partial.profiles, [{ savedAt, groups: { appearance: tablet.groups.appearance } }]);
  assert.equal((await pc.post('profile', { id: tablet.id, groups: null })).status, 200);
  assert.deepEqual(decodeBackup(await pc.exportFile({ map: {} }, [])).profiles, []);
  assert.equal(decodeBackup(bytes).profiles.length, 1, 'opting out never edits an existing backup');

  const original = { timeSource: 'simulator', simbriefPilotId: '500', hoppieAcarsId: 'LOCAL_ONLY' };
  const target = await start(t, original, 'light\nminimizeToTray=0\n');
  const preview = await (await target.post('preview', bytes)).json();
  assert.deepEqual(preview.browser, browser);
  assert.deepEqual(preview.profiles, backup.profiles);
  assert.equal(preview.flights, 1);
  assert.equal(preview.skipped, 0);
  assert.deepEqual(await target.readSettings(), original);
  assert.deepEqual(await target.store.listOpsReports(), []);

  assert.deepEqual(await (await target.restore(bytes, 'ops,audio')).json(), { imported: 1, skipped: 0 });
  assert.deepEqual(await target.readSettings(), { ...original, ...audio });
  assert.equal(await readFile(target.bridgeFile, 'utf8'), 'light\nminimizeToTray=0\n');
  const cabin = await (await fetch(target.base + '/api/cabin')).json();
  assert.equal(cabin.volume, audio.cabinVolume);
  assert.equal(cabin.musicVolume, 0);
  assert.deepEqual(await target.store.getOpsReport(flight.id), flight);

  const edited = { ...flight, actual: { ...flight.actual, out: 1765090200 } };
  await target.store.saveOpsReport(edited);
  assert.equal((await (await target.post('preview', bytes)).json()).skipped, 1);
  assert.deepEqual(await (await target.restore(bytes, 'pilot,clock,bridge,ops')).json(), { imported: 0, skipped: 1 });
  assert.deepEqual(await target.store.getOpsReport(flight.id), edited);
  assert.deepEqual(await target.readSettings(), { ...original, ...pilot, ...audio, ...clock });
  assert.equal(await readFile(target.bridgeFile, 'utf8'), 'night\nminimizeToTray=1\n');
  const repeat = decodeBackup(await target.exportFile({}, ['bridge', 'clock', 'audio', 'pilot']));
  assert.deepEqual(repeat.groups, { bridge: backup.groups.bridge, clock, audio, pilot });
  assert.deepEqual(repeat.profiles, []);
});

test('backup endpoints reject cross-site requests, unsafe tablet fields and tampered files without writes', async t => {
  const pc = await start(t);
  const body = { browser: {}, include: ['ops'] };
  const file = encodeBackup({ audio, ops: [flight] });
  const foreign = { Origin: 'https://other.invalid' };
  for (const [action, data] of [['profile', tablet], ['export', body], ['preview', file], ['restore', file]]) {
    assert.equal((await pc.post(action, data, foreign)).status, 403);
  }
  assert.equal((await pc.post('export', body, { 'X-AkiEFB-Backup': '0' })).status, 403);
  assert.equal((await pc.post('restore', file, { 'Content-Type': 'text/plain' })).status, 403);
  for (const value of [
    { ...tablet, id: '../file' }, { ...tablet, other: 'extra' },
    { ...tablet, groups: { bookmarks: {} } }, { ...tablet, groups: { pilot } },
    { ...tablet, groups: { map: { 'akiefb-crew': '{}' } } },
  ]) assert.equal((await pc.post('profile', value)).status, 400);
  assert.deepEqual(decodeBackup(await pc.exportFile({ map: {} }, [])).profiles, []);
  for (const [reason, invalid, selection = 'audio'] of [
    ['changed payload', file.replace('TEST1', 'TEST2')], ['truncated file', file.slice(0, -5)],
    ['credential', encodeBackup({ audio, pilot: { hoppieAcarsId: 'FORBIDDEN' } })],
    ['invalid report', encodeBackup({ audio, ops: [flight, { ...flight, id: '../invalid' }] }), 'audio,ops'],
    ['invalid unselected report', encodeBackup({ audio, ops: [null] })],
    ['unknown format', file.replace('"version":1', '"version":2')],
    ['invalid volume', encodeBackup({ audio: { ...audio, cabinVolume: 101 } })],
  ]) {
    assert.equal((await pc.post('preview', invalid)).status, 400, reason);
    assert.equal((await pc.restore(invalid, selection)).status, 400, reason);
  }
  assert.equal((await pc.post('restore', file)).status, 400);
  assert.equal((await pc.restore(file, 'audio,pilot')).status, 400);
  assert.deepEqual(await pc.readSettings(), {});
  assert.deepEqual(await pc.store.listOpsReports(), []);
});

test('cloud control is PC only, stays off without a host and does not echo secrets in errors', async t => {
  const pc = await start(t);
  const send = (action, data = '{}', headers = {}) => fetch(pc.base + '/api/cloud/' + action, {
    method: 'POST', body: data,
    headers: { 'Content-Type': 'application/json', Origin: pc.base, 'X-AkiEFB-Backup': '1', ...headers },
  });
  const status = await (await send('status')).json();
  assert.equal(status.configured, false);
  assert.equal(status.connected, false);
  assert.equal(status.mode, 'off');
  assert.equal((await send('generate')).status, 400);
  assert.equal((await send('status', '{}', { Origin: 'http://other.invalid' })).status, 403);
  assert.equal((await send('activate', '{}', { 'X-AkiEFB-Backup': '' })).status, 403);
  const malformed = await send('connect', '{"recoveryKey":"TEST-SECRET"');
  assert.equal(malformed.status, 400);
  assert.doesNotMatch(await malformed.text(), /TEST-SECRET/u);
  assert.equal(status.host, '');
});

test('a tablet can restore a standalone display file with no desktop fields', async t => {
  const file = encodeBackup(tablet.groups);
  const encoded = new TextEncoder().encode(file);
  assert.deepEqual(decodeBackup(encoded).groups, tablet.groups);
  const pc = await start(t);
  const preview = await (await pc.post('preview', encoded)).json();
  assert.deepEqual(preview.browser, tablet.groups);
  assert.deepEqual(preview.available, ['appearance', 'map', 'reminders']);
  assert.equal((await pc.restore(encoded, 'ops')).status, 400);
  assert.throws(() => decodeBackup(new Uint8Array()), /backup/u);
  assert.throws(() => encodeBackup({}), /categories/u);
  assert.throws(() => encodeBackup({ map: {} }, [{ savedAt: 1, groups: { bookmarks: {} } }]), /categories/u);
});

test('a failed launcher write rolls back staged settings and OPS files for a clean retry', async t => {
  const original = { cabinVolume: 95, cabinMusicVolume: 34 };
  const pc = await start(t, original);
  await mkdir(pc.bridgeFile);
  const file = encodeBackup({ audio, ops: [flight], bridge: { night: true, minimizeToTray: true } });
  assert.equal((await pc.restore(file, 'ops,audio,bridge')).status, 400);
  assert.deepEqual(await pc.readSettings(), original);
  assert.deepEqual(await pc.store.listOpsReports(), []);
  assert.equal(await pc.store.getOpsReport(flight.id), null);
  assert.deepEqual(decodeBackup(await pc.exportFile({}, ['audio'])).groups.audio, original);
  assert.deepEqual(await (await pc.restore(file, 'ops,audio')).json(), { imported: 1, skipped: 0 });
});

test('a recoverable flight keeps its session and clock when importing other history', async t => {
  const session = {
    version: 1, savedAt: Date.now(),
    activeFlight: { id: flight.id.toUpperCase(), pilotId: '101', plan: { flight: flight.flight, planned: {} } },
  };
  const original = { timeSource: 'simulator' };
  const pc = await start(t, original, undefined, session);
  const file = encodeBackup({ clock, ops: [flight, { ...flight, id: 'another' }] });
  const preview = await (await pc.post('preview', file)).json();
  assert.equal(preview.skipped, 1);
  assert.equal(preview.clockLocked, true);
  assert.equal((await pc.restore(file, 'clock,ops')).status, 400);
  assert.deepEqual(await pc.store.listOpsReports(), []);
  assert.deepEqual(await (await pc.restore(file, 'ops')).json(), { imported: 1, skipped: 1 });
  assert.deepEqual((await pc.store.listOpsReports()).map(report => report.id), ['another']);
  assert.deepEqual(await pc.readSettings(), original);
  assert.deepEqual(JSON.parse(await readFile(pc.sessionFile, 'utf8')), session);
});
