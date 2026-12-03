import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compare, managedPath, requestHeaders, runUpdate, unpackVerified, validateManifest, REPOSITORY } from '../scripts/update.mjs';

const hash = b => createHash('sha256').update(b).digest('hex');
function entry(name, content) { const sha256 = hash(content); return { path: name, sha256, size: Buffer.byteLength(content), asset: `file-${sha256}.gz`, tag: 'v0.2.0' }; }
function manifest(content = 'new') { return { schema: 1, repository: REPOSITORY, version: '0.2.0', files: ['package.json', 'AkiEFBBridge.exe', 'scripts/update.mjs', 'scripts/server.mjs', 'runtime/node.exe'].map(n => entry(n, n === 'package.json' ? '{"version":"0.2.0"}' : content)) }; }
async function temp(t) { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'akiefb-updater-test-')); t.after(() => fs.rm(dir, { recursive: true, force: true })); return dir; }
async function install(root, m, text = 'new') { for (const e of m.files) { const file = path.join(root, e.path); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, e.path === 'package.json' ? '{"version":"0.2.0"}' : text); } await fs.writeFile(path.join(root, 'update-manifest.json'), JSON.stringify(m)); }

test('updater refuses traversal, device paths, local data and duplicate entries', () => {
  for (const p of ['../foo', 'public/../a', '.local/credential.bin', 'C:/x', 'public/x:y', 'public/a\\b', 'public/NUL.txt', 'public/a.', '/public/a', 'public//a']) assert.throws(() => managedPath(p));
  assert.equal(managedPath('public/météo.js'), 'public/météo.js');
  const m = manifest(); m.files.push({ ...m.files[0], path: 'PACKAGE.json' }); assert.throws(() => validateManifest(m));
});
test('updater strips credentials on signed CDN redirects and omits Authorization without a token', () => {
  assert.equal(requestHeaders('https://api.github.com/a', 'secret').Authorization, 'Bearer secret');
  assert.equal(requestHeaders('https://api.github.com/a', '').Authorization, undefined);
  assert.equal(requestHeaders('https://api.github.com/a', undefined)['X-GitHub-Api-Version'], '2022-11-28');
  assert.equal(requestHeaders('https://release-assets.githubusercontent.com/a', 'secret').Authorization, undefined);
});
test('same-version file comparison detects corruption, absence and obsolete managed files, preserves personal files', async t => {
  const root = await temp(t), m = manifest(); await install(root, m);
  const old = { ...m, files: [...m.files, entry('public/obsolete.js', 'old')] };
  await fs.writeFile(path.join(root, 'update-manifest.json'), JSON.stringify(old));
  await fs.writeFile(path.join(root, 'scripts/server.mjs'), 'bad'); await fs.unlink(path.join(root, 'runtime/node.exe'));
  await fs.mkdir(path.join(root, '.local')); await fs.writeFile(path.join(root, '.local/settings.json'), 'personal');
  const result = await compare(root, m);
  assert.deepEqual(result.changed.map(f => f.path), ['scripts/server.mjs', 'runtime/node.exe']);
  assert.deepEqual(result.removed, ['public/obsolete.js']);
  assert.equal(await fs.readFile(path.join(root, '.local/settings.json'), 'utf8'), 'personal');
});
test('download verifies decompressed size and SHA256', async t => {
  const root = await temp(t), e = entry('public/a', 'correct');
  await unpackVerified(Readable.from(gzipSync('correct')), path.join(root, 'good'), e);
  await assert.rejects(unpackVerified(Readable.from(gzipSync('corrupt')), path.join(root, 'bad'), e), /verification failed/);
  await assert.rejects(unpackVerified(Readable.from(gzipSync('too much data')), path.join(root, 'large'), e), /size does not match/);
});
test('end-to-end preparation downloads only changed content and keeps old installation intact', async t => {
  const root = await temp(t), m = manifest(); await install(root, m);
  await fs.writeFile(path.join(root, 'scripts/server.mjs'), 'old');
  const changed = m.files.find(f => f.path === 'scripts/server.mjs');
  const release = { tag_name: 'v0.2.0', assets: [{ id: 1, name: 'update-manifest.json' }, { id: 2, name: changed.asset }] };
  const requests = [], events = [];
  const get = async url => {
    requests.push(url);
    return Readable.from(url.endsWith('/latest') ? JSON.stringify(release) : url.endsWith('/1') ? JSON.stringify(m) : gzipSync('new'));
  };
  await runUpdate({ root, token: 'test-token', mode: 'prepare' }, e => events.push(e), get);
  const prepared = events.find(e => e.type === 'prepared');
  assert.ok(prepared); t.after(() => fs.rm(path.dirname(prepared.job), { recursive: true, force: true }));
  assert.equal(prepared.count, 1); assert.equal(requests.length, 3);
  assert.equal(await fs.readFile(path.join(root, 'scripts/server.mjs'), 'utf8'), 'old');
  assert.equal(await fs.readFile(path.join(path.dirname(prepared.job), changed.sha256), 'utf8'), 'new');
  assert.ok(!(await fs.readFile(prepared.job, 'utf8')).includes('test-token'));
});
test('development checkout never applies a release and newer local version never downgrades', async t => {
  const root = await temp(t), m = manifest(); await install(root, m);
  await fs.mkdir(path.join(root, '.git')); await fs.writeFile(path.join(root, 'scripts/server.mjs'), 'old');
  const get = async url => Readable.from(JSON.stringify(url.endsWith('/latest') ? { tag_name: 'v0.2.0', assets: [{ id: 1, name: 'update-manifest.json' }] } : m));
  await assert.rejects(runUpdate({ root, token: 't', mode: 'prepare' }, () => {}, get), /development checkout/);
  await fs.writeFile(path.join(root, 'package.json'), '{"version":"0.3.0"}');
  const events = []; await runUpdate({ root, token: 't', mode: 'prepare' }, e => events.push(e), get);
  assert.equal(events[0].ahead, true);
});
test('legacy releases report missing incremental manifest', async t => {
  const root = await temp(t);
  await assert.rejects(runUpdate({ root, token: 't', mode: 'check' }, () => {}, async () => Readable.from('{"assets":[]}')), /full installation ZIP/);
});
test('network or checksum failure during preparation never changes installed files and emits no ready job', async t => {
  const root = await temp(t), m = manifest(); await install(root, m);
  await fs.writeFile(path.join(root, 'scripts/server.mjs'), 'old');
  const changed = m.files.find(f => f.path === 'scripts/server.mjs');
  const release = { tag_name: 'v0.2.0', assets: [{ id: 1, name: 'update-manifest.json' }, { id: 2, name: changed.asset }] };
  const events = [];
  const get = async url => Readable.from(url.endsWith('/latest') ? JSON.stringify(release) : url.endsWith('/1') ? JSON.stringify(m) : gzipSync('bad'));
  await assert.rejects(runUpdate({ root, token: 't', mode: 'prepare' }, e => events.push(e), get), /verification failed/);
  assert.ok(!events.some(e => e.type === 'prepared'));
  assert.equal(await fs.readFile(path.join(root, 'scripts/server.mjs'), 'utf8'), 'old');
});
const manifestBuilder = fileURLToPath(new URL('../tools/release/build-update-manifest.mjs', import.meta.url));
test('portable builder writes an internal manifest with no detached gzip assets', async t => {
  const root = await temp(t), stage = path.join(root, 'stage');
  await fs.mkdir(stage); await install(stage, manifest());
  execFileSync(process.execPath, [manifestBuilder, stage]);
  const result = validateManifest(JSON.parse(await fs.readFile(path.join(stage, 'update-manifest.json'), 'utf8')));
  assert.deepEqual(result.files.find(file => file.path === 'runtime/node.exe'), {
    path: 'runtime/node.exe', sha256: hash('new'), size: 3,
  });
  assert.deepEqual(await fs.readdir(root), ['stage']);
});

test('ZIP-only release checks metadata and stages verified files for an existing Windows install', { skip: process.platform !== 'win32' }, async t => {
  const root = await temp(t), installRoot = path.join(root, 'install'), next = path.join(root, 'AkiEFB-0.2.1');
  await fs.mkdir(installRoot); await fs.mkdir(next);
  await install(installRoot, manifest('old'), 'old');
  await install(next, manifest('new'), 'new');
  await fs.writeFile(path.join(next, 'package.json'), '{"version":"0.2.1"}');
  execFileSync(process.execPath, [manifestBuilder, next]);
  const archive = path.join(root, 'AkiEFB-0.2.1-win64.zip');
  const windowsTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(windowsTar, ['-a', '-cf', archive, '-C', root, path.basename(next)]);
  const zip = await fs.readFile(archive);
  const release = { tag_name: 'v0.2.1', assets: [{ id: 1, name: path.basename(archive), size: zip.length, digest: 'sha256:' + hash(zip) }] };
  const events = [], requests = [];
  const get = async url => {
    requests.push(url);
    return Readable.from(url.endsWith('/latest') ? JSON.stringify(release) : zip);
  };
  await runUpdate({ root: installRoot, token: 't', mode: 'check' }, event => events.push(event), get);
  assert.equal(events.at(-1).updateAvailable, true);
  assert.equal(requests.length, 1);
  await runUpdate({ root: installRoot, token: 't', mode: 'prepare' }, event => events.push(event), get);
  const prepared = events.at(-1);
  assert.equal(prepared.type, 'prepared');
  t.after(() => fs.rm(path.dirname(prepared.job), { recursive: true, force: true }));
  const job = JSON.parse(await fs.readFile(prepared.job, 'utf8'));
  assert.equal(job.manifest.version, '0.2.1');
  assert.equal(await fs.readFile(path.join(path.dirname(prepared.job), hash('new')), 'utf8'), 'new');
  assert.equal(await fs.readFile(path.join(installRoot, 'scripts/server.mjs'), 'utf8'), 'old');
  assert.deepEqual((await fs.readdir(path.dirname(prepared.job))).sort(), [
    ...new Set(job.changed.map(file => file.sha256)), 'apply-engine.exe', 'job.json',
  ].sort());

  release.assets[0].digest = 'sha256:' + hash('bad ZIP');
  await assert.rejects(runUpdate({ root: installRoot, token: 't', mode: 'prepare' }, () => {}, get), /ZIP did not pass verification/);
});

test('public ZIP release checks and prepares updates without a GitHub token', { skip: process.platform !== 'win32' }, async t => {
  const root = await temp(t), installRoot = path.join(root, 'install'), next = path.join(root, 'AkiEFB-0.7.6');
  await fs.mkdir(installRoot); await fs.mkdir(next);
  await install(installRoot, manifest('old'), 'old');
  await fs.writeFile(path.join(installRoot, 'package.json'), '{"version":"0.7.5"}');
  await install(next, manifest('new'), 'new');
  await fs.writeFile(path.join(next, 'package.json'), '{"version":"0.7.6"}');
  execFileSync(process.execPath, [manifestBuilder, next]);
  const archive = path.join(root, 'AkiEFB-0.7.6-win64.zip');
  const windowsTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(windowsTar, ['-a', '-cf', archive, '-C', root, path.basename(next)]);
  const zip = await fs.readFile(archive);
  const release = { tag_name: 'v0.7.6', assets: [{ id: 1, name: path.basename(archive), size: zip.length, digest: 'sha256:' + hash(zip) }] };
  const tokens = [], events = [];
  const get = async (url, token) => {
    tokens.push(token);
    return Readable.from(url.endsWith('/latest') ? JSON.stringify(release) : zip);
  };
  await runUpdate({ root: installRoot, mode: 'check' }, event => events.push(event), get);
  assert.equal(events.at(-1).updateAvailable, true);
  assert.equal(events.at(-1).version, '0.7.6');
  await runUpdate({ root: installRoot, token: '   ', mode: 'prepare' }, event => events.push(event), get);
  const prepared = events.at(-1);
  assert.equal(prepared.type, 'prepared');
  t.after(() => fs.rm(path.dirname(prepared.job), { recursive: true, force: true }));
  assert.deepEqual(tokens, ['', '', '']);
  await assert.rejects(runUpdate({ root: installRoot, token: 'bad\ntoken', mode: 'check' }, () => {}, get), /Invalid GitHub token/);
});
