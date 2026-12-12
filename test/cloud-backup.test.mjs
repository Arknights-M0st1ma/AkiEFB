import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createCloudServer, issueInvite } from '../cloud/server.mjs';
import { decodeBackup, pickGroups } from '../public/backup-format.js';
import { createCloudBackup } from '../src/cloud-backup.mjs';
import { cloudOrigin } from '../src/cloud-transport.mjs';
import { createRecoveryKey, deriveCloudKeys, sealBackup, openBackup } from '../src/cloud-crypto.mjs';

const appearance = { 'akiefb-airline-theme': '"night"' };
const browser = { appearance, map: {}, reminders: {} };
const categories = ['audio', 'appearance'];
const automatic = { mode: 'auto', categories, browser: { appearance } };
const host = 'https://backup.invalid';
const useStatus = client => client.dispatch('status');
const upload = client => client.dispatch('upload', { browser });

async function waitUntil(check) {
  for (let i = 0; i < 300; i++) {
    const result = await check();
    if (result) return result;
    await delay(15);
  }
  assert.fail('Timed out waiting for cloud state');
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'aki-cloud-e2e-'));
  const service = join(dir, 'service');
  const server = createCloudServer({ dir: service });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  // Only this transport adapter can use plain HTTP. The app has no insecure
  // configuration flag. Exercise the real HTTP handlers on an ephemeral port.
  const requests = [];
  const env = {
    dir, requests, volume: 0, intercept: null,
    invite: () => issueInvite(service),
  };
  const fetcher = async (url, options) => {
    assert.equal(new URL(url).origin, host);
    assert.equal(options.redirect, 'error');
    const forward = () => fetch(base + new URL(url).pathname, options);
    requests.push({ path: new URL(url).pathname, ...options });
    return env.intercept ? env.intercept(options, forward) : forward();
  };
  const wrappingKey = randomBytes(32);
  env.client = (name = 'pc', overrides = {}) => {
    const client = createCloudBackup({
      dir: join(dir, name), endpoint: host, debounceMs: 25, retryMs: 55,
      fetcher, protect: obj => sealBackup(JSON.stringify(obj), wrappingKey),
      unprotect: async bytes => JSON.parse(await openBackup(bytes, wrappingKey)),
      snapshot: async ({ include, browser }) => ({
        profiles: [],
        groups: { ...browser, ...pickGroups({
          audio: { cabinVolume: env.volume, cabinMusicVolume: 55 },
          ops: [], clock: { timeSource: 'real' }, pilot: { simbriefPilotId: '1234' },
        }, include) },
      }), ...overrides,
    });
    clients.push(client);
    return client;
  };
  env.activate = async client => {
    const { recoveryKey } = await client.dispatch('generate');
    const status = await client.dispatch('activate', { code: await env.invite(), recoveryKey });
    assert.equal(status.mode, 'manual');
    assert.equal(status.connected, true);
    assert.equal(status.lastBackupAt, null);
    return recoveryKey;
  };
  return env;
}

test('cloud is inert without an operator HTTPS address and rejects untrusted paths', async t => {
  const env = await fixture(t);
  for (const endpoint of ['', 'http://example.org', 'https://example.org/path', 'https://user:pw@example.org', 'https://example.org/?key=x']) {
    const client = env.client('pc', { endpoint });
    assert.equal((await useStatus(client)).configured, false);
    await assert.rejects(client.dispatch('generate'));
    client.changed('ops');
  }
  assert.equal(cloudOrigin(host + '/'), host);
  assert.deepEqual(env.requests, []);
});

test('manual backup sends only ciphertext and verifies an independent PC recovery without writing local flights', async t => {
  const env = await fixture(t);
  const pc = env.client();
  const key = await env.activate(pc);
  pc.changed('ops');
  await delay(60);
  assert.equal(env.requests.length, 1);
  const status = await upload(pc);
  assert.ok(status.lastBackupAt);
  assert.ok(!status.pending && !status.busy);
  const request = env.requests.at(-1);
  assert.equal(request.method, 'PUT');
  assert.equal(request.body.subarray(0, 4).toString(), 'AKC1');
  const saved = await readFile(join(env.dir, 'pc', 'cloud-account.bin'));
  for (const value of [key, deriveCloudKeys(key).token, 'akiefb-airline-theme', 'cabinVolume']) {
    assert.equal(saved.includes(value), false);
    assert.equal(request.body.includes(value), false);
    assert.equal(JSON.stringify(status).includes(value), false);
  }
  assert.ok(!JSON.stringify(env.requests).includes(key));
  assert.ok(!JSON.stringify(env.requests).includes('night'));
  const newPC = env.client('other');
  await assert.rejects(newPC.dispatch('connect', { recoveryKey: createRecoveryKey() }), /denied/u);
  assert.equal((await newPC.dispatch('connect', { recoveryKey: key })).mode, 'manual');
  const { versions } = await newPC.dispatch('versions');
  assert.equal(versions.length, 1);
  const bytes = await newPC.dispatch('download', { id: versions[0].id });
  const { groups } = decodeBackup(bytes);
  assert.deepEqual(groups.appearance, appearance);
  assert.equal(groups.audio.cabinVolume, 0);
  assert.ok(!Object.hasOwn(groups, 'pilot'));
  await assert.rejects(newPC.dispatch('download', { id: '../unknown' }));
  const disconnected = await newPC.dispatch('disconnect');
  assert.equal(disconnected.connected, false);
  await assert.rejects(readFile(join(env.dir, 'other', 'cloud-account.bin')), { code: 'ENOENT' });
  assert.equal((await pc.dispatch('versions')).versions.length, 1);
});

test('auto coalesces changes, retries a lost receipt and survives restart without duplicate versions', async t => {
  const env = await fixture(t);
  const pc = env.client();
  await env.activate(pc);
  let loseReceipt = true;
  env.intercept = async (options, forward) => {
    const response = await forward();
    if (loseReceipt && options.method === 'PUT') {
      loseReceipt = false;
      await response.text();
      throw new Error('private transport details');
    }
    return response;
  };
  await pc.dispatch('configure', automatic);
  await waitUntil(async () => (await useStatus(pc)).error);
  const first = await waitUntil(async () => (await useStatus(pc)).lastBackupAt);
  assert.equal(env.requests.filter(item => item.method === 'PUT').length, 1);
  env.volume = 66;
  pc.changed('pilot');
  await delay(60);
  assert.equal((await useStatus(pc)).lastBackupAt, first);
  pc.changed('audio');
  pc.changed('audio');
  await pc.dispatch('preferences', { browser: { appearance: { 'akiefb-airline-theme': '"day"' } } });
  await waitUntil(async () => (await useStatus(pc)).lastBackupAt > first);
  const { versions } = await pc.dispatch('versions');
  assert.equal(versions.length, 2);
  const { groups } = decodeBackup(await pc.dispatch('download', { id: versions[0].id }));
  assert.deepEqual(Object.keys(groups).sort(), categories.slice().sort());
  assert.equal(groups.audio.cabinVolume, 66);
  assert.deepEqual(groups.appearance, { 'akiefb-airline-theme': '"day"' });
  pc.close();
  const again = env.client();
  assert.equal((await useStatus(again)).mode, 'auto');
  await waitUntil(async () => !(await useStatus(again)).pending);
  assert.equal(env.requests.filter(item => item.method === 'PUT').length, 2);
  await again.dispatch('configure', { mode: 'off', categories, browser: {} });
  const count = env.requests.length;
  env.volume++;
  again.changed('audio');
  await assert.rejects(again.dispatch('versions'));
  await delay(80);
  assert.equal(env.requests.length, count);
});

test('manual retries reconcile a lost response and never report a false success', async t => {
  const env = await fixture(t);
  const pc = env.client();
  await env.activate(pc);
  env.intercept = async (options, forward) => {
    const response = await forward();
    const data = await response.json();
    return Response.json({ ...data, id: '0'.repeat(64) });
  };
  await assert.rejects(upload(pc), /did not confirm/u);
  assert.equal((await useStatus(pc)).lastBackupAt, null);
  assert.ok((await useStatus(pc)).pending);
  env.intercept = null;
  const receipt = await upload(pc);
  assert.ok(receipt.lastBackupAt);
  assert.equal(env.requests.filter(request => request.method === 'PUT').length, 1);
  const { versions } = await pc.dispatch('versions');
  env.intercept = async () => new Response('damaged download');
  await assert.rejects(pc.dispatch('download', { id: versions[0].id }), /does not match/u);
});

test('a newer PC wins conflicts and the stale automatic client pauses without overwriting it', async t => {
  const env = await fixture(t);
  const first = env.client();
  const recoveryKey = await env.activate(first);
  await upload(first);
  const second = env.client('pc2');
  await second.dispatch('connect', { recoveryKey });
  env.volume++;
  await upload(second);
  await first.dispatch('configure', automatic);
  await waitUntil(async () => (await useStatus(first)).mode === 'manual');
  assert.match((await useStatus(first)).error, /newer version/u);
  assert.equal((await second.dispatch('versions')).versions.length, 2);
});

test('off cancels an in-flight request and a failed transfer never advances the timestamp', async t => {
  const env = await fixture(t);
  const pc = env.client();
  await env.activate(pc);
  env.intercept = async ({ signal }) => {
    await once(signal, 'abort');
    throw new Error('cancelled');
  };
  await pc.dispatch('configure', automatic);
  await waitUntil(() => env.requests.at(-1).method === 'PUT');
  const status = await pc.dispatch('configure', { mode: 'off', categories, browser: {} });
  assert.equal(status.mode, 'off');
  assert.equal(status.pending, false);
  assert.equal(status.lastBackupAt, null);
  pc.close();
  const restarted = env.client();
  assert.equal((await useStatus(restarted)).pending, false);
  restarted.changed('audio');
  await delay(90);
  assert.equal(env.requests.length, 2);
});

test('changing hosts or corrupting the local key never silently uploads to a new destination', async t => {
  const env = await fixture(t);
  const pc = env.client();
  await env.activate(pc);
  pc.close();
  const other = env.client('pc', { endpoint: 'https://new.invalid' });
  assert.match((await useStatus(other)).error, /host changed/iu);
  await assert.rejects(other.dispatch('versions'));
  const broken = env.client('pc', { unprotect: async () => { throw new Error('secret'); } });
  assert.match((await useStatus(broken)).error, /cannot unlock/iu);
  assert.equal(env.requests.length, 1);
});
