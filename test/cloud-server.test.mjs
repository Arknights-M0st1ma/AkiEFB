import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createCloudServer, issueInvite } from '../cloud/server.mjs';
import { createRecoveryKey, deriveCloudKeys, openBackup, sealBackup } from '../src/cloud-crypto.mjs';
import { createCloudTransport } from '../src/cloud-transport.mjs';

const cli = fileURLToPath(new URL('../cloud/server.mjs', import.meta.url));
const token = () => randomBytes(32).toString('base64url');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function sealed(text = 'synthetic report') {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', randomBytes(32), iv);
  const bytes = Buffer.concat([cipher.update(text), cipher.final()]);
  return Buffer.concat([Buffer.from('AKC1'), iv, cipher.getAuthTag(), bytes]);
}

async function fixture(t, options) {
  const dir = await mkdtemp(join(tmpdir(), 'akiefb-cloud-'));
  let server;
  async function stop() {
    if (!server?.listening) return;
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
  async function restart() {
    await stop();
    server = createCloudServer({ dir, ...options });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  await restart();
  function request(key, path, method = 'GET', body, headers = {}) {
    if (key) headers.authorization = 'Bearer ' + key;
    return fetch('http://127.0.0.1:' + server.address().port + '/v1/' + path, {
      method, headers, body, duplex: 'half', signal: AbortSignal.timeout(5000),
    });
  }
  const activate = (key, code) => request(key, 'activate', 'POST', JSON.stringify({ code }), { 'Content-Type': 'application/json' });
  const put = (key, body, previous = 'none') => request(key, 'backups', 'PUT', body, {
    'Content-Type': 'application/octet-stream', 'X-AkiEFB-Previous': previous,
  });
  const list = async key => {
    const response = await request(key, 'backups');
    assert.equal(response.status, 200);
    return (await response.json()).versions;
  };
  const user = async () => {
    const key = token();
    assert.equal((await activate(key, await issueInvite(dir))).status, 201);
    return key;
  };
  const admin = (action, ...args) => execFileSync(process.execPath, [cli, action, dir, ...args], {
    windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { dir, user, request, activate, put, list, restart, admin, port: server.address().port };
}

test('cloud CLI starts on loopback and requires a credential even for the version list', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'akiefb-cloud-cli-'));
  const child = spawn(process.execPath, [cli, 'serve', dir, '0'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const exit = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await exit;
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const signal = AbortSignal.timeout(5000);
  const [line] = await once(child.stdout, 'data', { signal });
  const match = /^Cloud listening on (127\.0\.0\.1:\d+)$/u.exec(line.toString().trim());
  assert.ok(match);
  assert.equal((await fetch('http://' + match[1] + '/v1/backups', { signal })).status, 401);
});

test('cloud activation binds a token once, stores only digests, and survives restart', async t => {
  const { dir, request, activate, list, restart } = await fixture(t);
  const key = token(), other = token(), code = await issueInvite(dir);
  assert.equal((await request(key, 'backups')).status, 401);
  for (const invalid of [null, 'wrong', '*'.repeat(43), 'b'.repeat(43)]) assert.equal((await activate(invalid, code)).status, 401);
  const results = await Promise.all([activate(key, code), activate(other, code)]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 403]);
  const authorized = results[0].ok ? key : other;
  const unused = await issueInvite(dir);
  assert.equal((await activate(authorized, unused)).status, 403);
  assert.equal((await activate(token(), unused)).status, 201);
  await restart();
  assert.deepEqual(await list(authorized), []);
  assert.equal((await activate(token(), code)).status, 403);
  const db = await readFile(join(dir, 'accounts.sqlite'));
  for (const secret of [key, other, code, unused]) assert.ok(!db.includes(secret));
  assert.ok(db.includes(sha256(authorized)));
});

test('cloud CLI supports expiry and immediate revocation without exposing user secrets', async t => {
  const { dir, request, activate, admin, restart } = await fixture(t);
  const expired = await issueInvite(dir, { ttlMs: 1 });
  await delay(10);
  assert.equal((await activate(token(), expired)).status, 403);
  const pending = JSON.parse(admin('invite', '1'));
  admin('revoke', pending.id);
  assert.equal((await activate(token(), pending.code)).status, 403);
  const key = token(), invite = JSON.parse(admin('invite'));
  assert.equal((await activate(key, invite.code)).status, 201);
  const listing = admin('list');
  assert.ok(JSON.parse(listing).find(row => row.id === invite.id).activatedAt);
  for (const secret of [key, invite.code, sha256(key)]) assert.ok(!listing.includes(secret));
  admin('revoke', invite.id);
  assert.equal((await request(key, 'backups')).status, 401);
  await restart();
  assert.equal((await request(key, 'backups')).status, 401);
});

test('cloud download is owner-scoped and returns the entire immutable AKC1 envelope', async t => {
  const { user, request, put, list, restart } = await fixture(t);
  const a = await user(), b = await user(), bytes = sealed('sample'.repeat(100000));
  const response = await put(a, bytes);
  assert.equal(response.status, 201);
  const version = await response.json();
  assert.equal(version.id, sha256(bytes));
  assert.ok(Number.isSafeInteger(version.createdAt));
  assert.equal(version.size, bytes.length);
  await restart();
  assert.deepEqual(await list(a), [version]);
  assert.deepEqual(await list(b), []);
  const url = 'backups/' + version.id;
  assert.equal((await request(null, url)).status, 401);
  assert.equal((await request(b, url)).status, 404);
  assert.equal((await request(a, url + '?token=bad')).status, 404);
  const download = await request(a, url);
  assert.equal(download.headers.get('content-type'), 'application/octet-stream');
  assert.equal(download.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
});

test('the Bridge transport activates, uploads and decrypts against the loopback storage service', async t => {
  const { dir, port } = await fixture(t);
  const origin = 'https://example.invalid';
  const remote = createCloudTransport(origin, (url, options) =>
    fetch('http://127.0.0.1:' + port + new URL(url).pathname, options));
  const recovery = createRecoveryKey();
  const { token: bearer, key } = deriveCloudKeys(recovery);
  const signal = AbortSignal.timeout(5000);
  await remote.activate(bearer, await issueInvite(dir), signal);
  const text = JSON.stringify({ flight: 'SYNTHETIC-123' });
  const envelope = await sealBackup(text, key);
  const saved = await remote.upload(bearer, envelope, null, signal);
  assert.deepEqual(await remote.versions(bearer, signal), [saved]);
  const downloaded = await remote.download(bearer, saved.id, signal);
  assert.equal((await openBackup(downloaded, key)).toString(), text);
  await assert.rejects(remote.upload(bearer, await sealBackup(text, key), null, signal), { status: 409 });
});

test('cloud upload checks the previous ID at commit and retries identical ciphertext idempotently', async t => {
  const { user, put, list } = await fixture(t);
  const key = await user(), first = sealed();
  const initial = await (await put(key, first)).json();
  const retry = await put(key, first);
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), initial);
  const candidates = [sealed(), sealed()];
  const writes = await Promise.all(candidates.map(bytes => put(key, bytes, initial.id)));
  assert.deepEqual(writes.map(r => r.status).sort(), [201, 409]);
  const winner = await writes.find(r => r.ok).json();
  assert.equal(winner.id, sha256(candidates[writes.findIndex(r => r.ok)]));
  assert.equal((await put(key, first, 'none')).status, 409);
  assert.deepEqual(await list(key), [winner, initial]);
  assert.equal((await put(key, first, winner.id)).status, 201);
  assert.deepEqual((await list(key)).map(v => v.id), [initial.id, winner.id]);
});

test('cloud keeps the latest five only after success, including on disk', async t => {
  const { dir, user, put, list, request, admin } = await fixture(t);
  const key = await user();
  const [owner] = JSON.parse(admin('list'));
  const saved = [];
  for (let i = 0; i < 6; i++) {
    const response = await put(key, sealed(), saved[0]?.id);
    assert.equal(response.status, 201);
    saved.unshift(await response.json());
  }
  assert.ok(saved.every((item, i) => !i || item.createdAt < saved[i - 1].createdAt));
  assert.equal((await request(key, 'backups/' + saved[5].id)).status, 404);
  assert.equal((await put(key, sealed().subarray(0, 32), saved[0].id)).status, 400);
  assert.equal((await put(key, sealed(), saved[2].id)).status, 409);
  assert.deepEqual(await list(key), saved.slice(0, 5));
  assert.equal((await readdir(join(dir, owner.id))).length, 5);
});

test('cloud rejects plaintext, wrong media type, missing prerequisites and oversized fixed or chunked requests', async t => {
  const { user, put, list, request } = await fixture(t, { maxBytes: 128 });
  const key = await user(), bytes = sealed();
  assert.equal((await request(key, 'backups', 'PUT', bytes)).status, 415);
  assert.equal((await request(key, 'backups', 'PUT', bytes, { 'Content-Type': 'application/octet-stream' })).status, 400);
  assert.equal((await put(key, bytes, 'bad')).status, 400);
  assert.equal((await put(key, Buffer.from('{"report":"do not store plaintext"}'))).status, 400);
  assert.equal((await put(key, bytes.subarray(0, 32))).status, 400);
  assert.equal((await put(key, sealed('x'.repeat(97)))).status, 413);
  async function* chunks(value) { yield value.subarray(0, 2); await delay(10); yield value.subarray(2); }
  assert.equal((await put(key, chunks(sealed('x'.repeat(97))))).status, 413);
  assert.deepEqual(await list(key), []);
  const exact = sealed('x'.repeat(96));
  const result = await put(key, chunks(exact));
  assert.equal(result.status, 201);
  assert.equal((await result.json()).id, sha256(exact));
});

test('partial uploads remain invisible, capacity is bounded and revocation blocks an in-flight commit', async t => {
  const { dir, user, admin, put, list, port, activate } = await fixture(t, { maxUploads: 1 });
  const key = token(), other = await user(), bytes = sealed();
  const owner = JSON.parse(admin('invite'));
  assert.equal((await activate(key, owner.code)).status, 201);
  const upload = httpRequest({
    host: '127.0.0.1', port, path: '/v1/backups', method: 'PUT', signal: AbortSignal.timeout(5000),
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/octet-stream', 'X-AkiEFB-Previous': 'none' },
  });
  const uploading = once(upload, 'response');
  upload.write(bytes.subarray(0, 20));
  try {
    const folder = join(dir, owner.id);
    for (let i = 0; i < 100 && !(await readdir(folder).catch(() => [])).length; i++) await delay(10);
    assert.deepEqual(await list(key), []);
    assert.equal((await put(other, sealed())).status, 429);
    admin('revoke', owner.id);
  } finally { upload.end(bytes.subarray(20)); }
  const [reply] = await uploading;
  reply.resume();
  assert.equal(reply.statusCode, 401);
  assert.deepEqual(await readdir(join(dir, owner.id)), []);
  assert.equal((await put(other, sealed())).status, 201);
});
