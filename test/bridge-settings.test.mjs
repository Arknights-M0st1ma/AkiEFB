import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createInterface } from 'node:readline';

// The launcher owns the SimBrief and Hoppie identifiers, so the service is the one store the
// EFB reads. This pins the route's validation and that the EFB's fetch falls back to it.
test('the bridge stores the account identifiers and refuses bad values', { timeout: 20_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'akiefb-settings-'));
  const settingsFile = join(root, 'settings.json');
  const launcherKey = '1'.repeat(64);
  const child = spawn(process.execPath, ['scripts/server.mjs', '--launcher-auth'], {
    env: { ...process.env, PORT: '0', AKIEFB_SETTINGS_FILE: settingsFile },
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.end(JSON.stringify({ key: launcherKey }));
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill();
    await closed;
    await rm(root, { recursive: true, force: true });
  });
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });
  const readline = createInterface({ input: child.stdout });
  const ready = await Promise.race([
    once(readline, 'line', { signal: AbortSignal.timeout(8000) }),
    closed.then(() => { throw new Error(diagnostics || 'EFB service exited before startup.'); }),
  ]);
  const base = `http://127.0.0.1:${/localhost:(\d+)/u.exec(ready[0])[1]}`;
  const send = (body, method = 'POST') => fetch(base + '/api/bridge-settings', {
    method, headers: { 'X-AkiEFB-Launcher': launcherKey, 'X-AkiEFB-Accounts': '1', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });

  assert.deepEqual(await (await send(null, 'GET')).json(), { simbriefPilotId: '', hoppieAcarsId: '', vatsimCid: '' });

  const rejected = await send({ simbriefPilotId: 'ana-178' });
  assert.equal(rejected.status, 400);
  assert.match((await rejected.json()).error, /SimBrief Pilot ID/u);
  assert.equal((await send({ hoppieAcarsId: 'bad code!' })).status, 400);
  assert.equal((await send({ vatsimCid: 'abc123' })).status, 400);

  const saved = await (await send({ simbriefPilotId: ' 123456 ', hoppieAcarsId: 'aNa178', vatsimCid: ' 1654321 ' })).json();
  assert.deepEqual(saved, { simbriefPilotId: '123456', hoppieAcarsId: 'aNa178', vatsimCid: '1654321' });
  assert.deepEqual(await (await send(null, 'GET')).json(), saved);

  const tablet = await (await fetch(base + '/api/bridge-settings')).json();
  assert.deepEqual(tablet, { simbriefPilotId: '123456', hoppieConfigured: true, vatsimCid: '1654321' });
  const noKey = await fetch(base + '/api/bridge-settings', { headers: { 'X-AkiEFB-Accounts': '1' } });
  assert.deepEqual(await noKey.json(), tablet);
  const browser = await fetch(base + '/api/bridge-settings', { headers: {
    'X-AkiEFB-Accounts': '1', 'X-AkiEFB-Launcher': launcherKey, 'Sec-Fetch-Site': 'same-origin',
  } });
  assert.deepEqual(await browser.json(), tablet);
  const dcl = headers => fetch(base + '/api/dcl', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ action: 'status', flightId: 'stale' }),
  });
  assert.equal((await dcl({ Origin: base })).status, 403);
  assert.equal((await dcl({ Origin: 'https://other.invalid', 'X-AkiEFB-DCL': '1' })).status, 403);
  const stale = await dcl({ Origin: base, 'X-AkiEFB-DCL': '1' });
  assert.equal(stale.status, 400);
  assert.match((await stale.json()).error, /active flight changed/);
  const denied = await fetch(base + '/api/bridge-settings', {
    method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', 'X-AkiEFB-Accounts': '1' },
    body: JSON.stringify({ hoppieAcarsId: 'other' }),
  });
  assert.equal(denied.status, 400);
  const legacyPilotUpdate = await fetch(base + '/api/bridge-settings', {
    method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ simbriefPilotId: '123456' }),
  });
  assert.deepEqual(await legacyPilotUpdate.json(), tablet);

  const onDisk = JSON.parse(await readFile(settingsFile, 'utf8'));
  assert.equal(onDisk.simbriefPilotId, '123456');
  assert.equal(onDisk.hoppieAcarsId, 'aNa178');
  assert.equal(onDisk.vatsimCid, '1654321');

  // Clearing an identifier is allowed and leaves the other alone.
  const cleared = await (await send({ simbriefPilotId: '' })).json();
  assert.deepEqual(cleared, { simbriefPilotId: '', hoppieAcarsId: 'aNa178', vatsimCid: '1654321' });

  // Full-length Hoppie ACARS logon codes (> 12 chars) are stored without truncation.
  const longCode = 'A1B2C3D4E5F6G7H8J9K0LMNOP';
  const savedLong = await (await send({ simbriefPilotId: '654321', hoppieAcarsId: longCode })).json();
  assert.deepEqual(savedLong, { simbriefPilotId: '654321', hoppieAcarsId: longCode, vatsimCid: '1654321' });
});
