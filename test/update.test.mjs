import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { Readable } from 'node:stream';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MIRRORS,
  JSDELIVR_TAGS_URL,
  REPOSITORY,
  applyMirror,
  compare,
  fetchResource,
  managedPath,
  normalizeMirror,
  requestHeaders,
  runUpdate,
  validateManifest,
} from '../scripts/update.mjs';
import {
  coalesceRanges,
  extractEntryFromBuffer,
  parseCentralDirectory,
  parseEndOfCentralDirectory,
  readRemoteZipIndex,
} from '../scripts/zip-range.mjs';

const hash = b => createHash('sha256').update(b).digest('hex');

function entry(name, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
  return { path: name, sha256: hash(buf), size: buf.length };
}

function makeManifest(version = '0.2.0', overrides = {}) {
  const defaults = {
    'package.json': JSON.stringify({ version }),
    'AkiEFBBridge.exe': 'bridge-v' + version,
    'scripts/update.mjs': 'updater-v' + version,
    'scripts/server.mjs': 'server-v' + version,
    'runtime/node.exe': 'node-runtime-shared',
  };
  const files = { ...defaults, ...overrides };
  return {
    schema: 1,
    repository: REPOSITORY,
    version,
    files: Object.entries(files).map(([name, data]) => entry(name, data)),
  };
}

async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'akiefb-updater-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function installFiles(root, filesMap, manifestObj) {
  for (const [rel, data] of Object.entries(filesMap)) {
    const file = path.join(root, rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, data);
  }
  if (manifestObj) {
    await fs.writeFile(path.join(root, 'update-manifest.json'), JSON.stringify(manifestObj));
  }
}

// Build a deterministic ZIP buffer in pure JS (supports both stored and deflated entries, plus Windows backslashes).
function buildTestZip(entries, { useBackslashes = false } = {}) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const item of entries) {
    const rawName = useBackslashes ? item.name.replace(/\//g, '\\') : item.name;
    const nameBuf = Buffer.from(rawName, 'utf8');
    const dataBuf = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data);
    const method = item.method ?? 8;
    const compressed = method === 0 ? dataBuf : deflateRawSync(dataBuf);
    const extraBuf = item.localExtra ? Buffer.from(item.localExtra) : Buffer.alloc(0);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(0, 14); // CRC not required by SHA-256 verified reader
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(extraBuf.length, 28);

    localParts.push(lfh, nameBuf, extraBuf, compressed);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(0, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt32LE(offset, 42);

    cdParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + extraBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeRangeZipPackage(version, filesMap, { useBackslashes = true } = {}) {
  const manifestObj = {
    schema: 1,
    repository: REPOSITORY,
    version,
    files: Object.entries(filesMap).map(([name, data]) => entry(name, data)),
  };
  const prefix = `AkiEFB-${version}`;
  const zipEntries = [
    ...Object.entries(filesMap).map(([name, data]) => ({
      name: `${prefix}/${name}`,
      data,
      method: name.endsWith('.exe') ? 0 : 8,
    })),
    { name: `${prefix}/update-manifest.json`, data: JSON.stringify(manifestObj), method: 8 },
  ];
  const zip = buildTestZip(zipEntries, { useBackslashes });
  return { zip, manifest: manifestObj };
}

function serveBuffer(buf, rangeHeader, { allowRange = true } = {}) {
  if (rangeHeader && allowRange) {
    const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
    assert.ok(match, `unexpected Range header: ${rangeHeader}`);
    const start = Number(match[1]);
    const end = Math.min(Number(match[2]), buf.length - 1);
    const slice = buf.subarray(start, end + 1);
    return {
      statusCode: 206,
      headers: {
        'content-range': `bytes ${start}-${end}/${buf.length}`,
        'content-length': String(slice.length),
      },
      stream: Readable.from([slice]),
      bytesTransferred: slice.length,
    };
  }
  return {
    statusCode: 200,
    headers: { 'content-length': String(buf.length) },
    stream: Readable.from([buf]),
    bytesTransferred: buf.length,
  };
}

test('updater refuses traversal, device paths, local data and duplicate entries', () => {
  for (const p of ['../foo', 'public/../a', '.local/credential.bin', 'C:/x', 'public/x:y', 'public/a\\b', 'public/NUL.txt', 'public/a.', '/public/a', 'public//a']) {
    assert.throws(() => managedPath(p));
  }
  assert.equal(managedPath('public/météo.js'), 'public/météo.js');
  const m = makeManifest();
  m.files.push({ ...m.files[0], path: 'PACKAGE.json' });
  assert.throws(() => validateManifest(m));
});

test('request headers never include Authorization and normalize mirror URLs safely', () => {
  const apiHeaders = requestHeaders('https://api.github.com/repos/a/b/releases/latest');
  assert.equal(apiHeaders.Authorization, undefined);
  assert.equal(apiHeaders['X-GitHub-Api-Version'], '2022-11-28');

  const mirroredApiHeaders = requestHeaders('https://gh-proxy.org/https://api.github.com/repos/a/b/releases/latest');
  assert.equal(mirroredApiHeaders['X-GitHub-Api-Version'], '2022-11-28');

  const rangeHeaders = requestHeaders('https://github.com/a/b.zip', { binary: true, range: 'bytes=0-10' });
  assert.equal(rangeHeaders.Range, 'bytes=0-10');
  assert.equal(rangeHeaders.Accept, 'application/octet-stream');

  assert.equal(normalizeMirror('https://gh-proxy.org'), 'https://gh-proxy.org/');
  assert.equal(applyMirror('https://github.com/x/y.zip', 'https://gh-proxy.org/'), 'https://gh-proxy.org/https://github.com/x/y.zip');
  assert.throws(() => normalizeMirror('http://insecure.example.com/'), /HTTPS/);
  assert.throws(() => normalizeMirror('not-a-url'), /Invalid mirror/);
});

test('zip-range parses Windows backslash entries, coalesces ranges and extracts stored & deflated files', async () => {
  const zip = buildTestZip([
    { name: 'AkiEFB-0.8.0/a.txt', data: 'alpha-content', method: 8, localExtra: Buffer.from([1, 2, 3, 4]) },
    { name: 'AkiEFB-0.8.0/b.bin', data: Buffer.alloc(40000, 0x42), method: 0 },
    { name: 'AkiEFB-0.8.0/c.txt', data: 'gamma-content', method: 8 },
  ], { useBackslashes: true });

  const eocd = parseEndOfCentralDirectory(zip, zip.length);
  assert.equal(eocd.cdCount, 3);
  const cd = parseCentralDirectory(zip.subarray(eocd.cdOffset, eocd.cdOffset + eocd.cdSize), eocd.cdOffset);
  assert.ok(cd.has('AkiEFB-0.8.0/a.txt'));
  assert.ok(cd.has('AkiEFB-0.8.0/b.bin'));
  assert.ok(cd.has('AkiEFB-0.8.0/c.txt'));

  const index = await readRemoteZipIndex(async (start, end) => ({
    buffer: zip.subarray(start, end + 1),
    totalSize: zip.length,
  }), null);
  assert.equal(index.totalSize, zip.length);

  // Selecting only a.txt and c.txt skips the 40 KB b.bin gap (> 16 KB default maxGap).
  const batches = coalesceRanges([index.entries.get('AkiEFB-0.8.0/a.txt'), index.entries.get('AkiEFB-0.8.0/c.txt')]);
  assert.equal(batches.length, 2);
  assert.equal(
    extractEntryFromBuffer(zip.subarray(batches[0].start, batches[0].end + 1), batches[0].start, index.entries.get('AkiEFB-0.8.0/a.txt')).toString('utf8'),
    'alpha-content',
  );
  assert.equal(
    extractEntryFromBuffer(zip.subarray(batches[1].start, batches[1].end + 1), batches[1].start, index.entries.get('AkiEFB-0.8.0/c.txt')).toString('utf8'),
    'gamma-content',
  );
});

test('startup compares release versions without reading ZIP ranges or the local manifest', async t => {
  const root = await temp(t);
  await installFiles(root, { 'package.json': '{"version":"0.9.0"}', 'update-manifest.json': 'damaged' });
  const requests = [];
  for (const [version, available, ahead] of [['0.10.0', true, false], ['0.9.0', false, false], ['0.8.9', false, true]]) {
    const release = {
      tag_name: 'v' + version, body: 'Release notes',
      assets: [{ name: 'AkiEFB-' + version + '-win64.zip', size: 500000, id: 1 }],
    };
    const events = [];
    await runUpdate({ root, mode: 'check', startup: true, customMirror: '' }, e => events.push(e), async (url, options) => {
      requests.push({ url, ...options });
      return serveBuffer(Buffer.from(JSON.stringify(release)));
    });
    const result = events.at(-1);
    assert.equal(result.type, 'result');
    assert.equal(result.metadataOnly, true);
    assert.equal(result.updateAvailable, available);
    assert.equal(result.ahead, ahead);
    assert.equal(result.version, version);
    assert.equal(result.packageBytes, 500000);
    assert.equal(result.downloadBytes, undefined);
    assert.equal(result.releaseNotes, 'Release notes');
  }
  assert.equal(requests.length, 3);
  assert.ok(requests.every(r => r.url === 'https://api.github.com/repos/' + REPOSITORY + '/releases/latest' && !r.binary));
});

test('startup uses independent short source deadlines and retains preferred mirror and jsDelivr fallback', async t => {
  const root = await temp(t);
  await installFiles(root, { 'package.json': '{"version":"0.2.0"}' });
  const requests = [];
  const events = [];
  await runUpdate({ root, mode: 'check', startup: true, customMirror: 'https://custom.example/' }, e => events.push(e), async (url, options) => {
    requests.push({ url, ...options });
    if (url !== JSDELIVR_TAGS_URL) throw new Error('unreachable');
    return serveBuffer(Buffer.from('{"versions":["0.2.1","0.3.0"]}'));
  });
  assert.equal(requests.length, 5);
  assert.match(requests[0].url, /^https:\/\/custom\.example\//);
  assert.ok(requests.every(r => r.timeoutMs === 3000 && r.signal instanceof AbortSignal));
  assert.equal(new Set(requests.map(r => r.signal)).size, requests.length);
  assert.equal(events.at(-1).source, 'jsDelivr');
  assert.equal(events.at(-1).version, '0.3.0');
  assert.equal(events.at(-1).mirror, 'https://custom.example/');
});

test('a metadata probe keeps its original deadline when HTTPS redirects', async t => {
  const controller = new AbortController();
  const signals = [];
  t.mock.method(https, 'get', (url, options, respond) => {
    signals.push(options.signal);
    const response = Readable.from([]);
    response.statusCode = url.pathname === '/' ? 302 : 200;
    response.headers = { location: '/latest' };
    respond(response);
    return { setTimeout() {}, on() {} };
  });
  const response = await fetchResource('https://example.test/', { signal: controller.signal });
  assert.equal(response.statusCode, 200);
  assert.equal(signals.length, 2);
  assert.ok(signals.every(signal => signal === controller.signal));
});

test('same-version file comparison detects corruption, absence and obsolete managed files, preserves personal files', async t => {
  const root = await temp(t);
  const files = {
    'package.json': '{"version":"0.2.0"}',
    'AkiEFBBridge.exe': 'new',
    'scripts/update.mjs': 'new',
    'scripts/server.mjs': 'new',
    'runtime/node.exe': 'new',
  };
  const m = makeManifest('0.2.0', files);
  await installFiles(root, files, { ...m, files: [...m.files, entry('public/obsolete.js', 'old')] });
  await fs.writeFile(path.join(root, 'scripts/server.mjs'), 'bad');
  await fs.unlink(path.join(root, 'runtime/node.exe'));
  await fs.mkdir(path.join(root, '.local'));
  await fs.writeFile(path.join(root, '.local/settings.json'), 'personal');

  const result = await compare(root, m);
  assert.deepEqual(result.changed.map(f => f.path), ['scripts/server.mjs', 'runtime/node.exe']);
  assert.deepEqual(result.removed, ['public/obsolete.js']);
  assert.equal(await fs.readFile(path.join(root, '.local/settings.json'), 'utf8'), 'personal');
});

test('incremental Range update downloads only changed files across multiple versions and preserves .local', async t => {
  const root = await temp(t);
  const sharedRuntime = Buffer.alloc(400000, 0x5a);
  const oldFiles = {
    'package.json': '{"version":"0.7.5"}',
    'AkiEFBBridge.exe': 'bridge-0.7.5',
    'scripts/update.mjs': 'updater-shared',
    'scripts/server.mjs': 'server-0.7.5',
    'public/obsolete.js': 'remove-me',
    'runtime/node.exe': sharedRuntime,
  };
  const oldManifest = makeManifest('0.7.5', oldFiles);
  await installFiles(root, oldFiles, oldManifest);
  await fs.mkdir(path.join(root, '.local'), { recursive: true });
  await fs.writeFile(path.join(root, '.local/settings.json'), '{"simbriefPilotId":"12345"}');

  const newFiles = {
    'package.json': '{"version":"0.7.8"}',
    'AkiEFBBridge.exe': 'bridge-0.7.8',
    'scripts/update.mjs': 'updater-shared',
    'scripts/server.mjs': 'server-0.7.8',
    'runtime/node.exe': sharedRuntime,
  };
  const { zip } = makeRangeZipPackage('0.7.8', newFiles);
  const downloadUrl = `https://github.com/${REPOSITORY}/releases/download/v0.7.8/AkiEFB-0.7.8-win64.zip`;
  const release = {
    tag_name: 'v0.7.8',
    body: '## Highlights\n- True incremental updates\n- Mainland China mirrors',
    assets: [{ id: 1, name: 'AkiEFB-0.7.8-win64.zip', size: zip.length, browser_download_url: downloadUrl }],
  };

  let bytesTransferred = 0;
  const transport = async (url, { range } = {}) => {
    if (url.endsWith('/releases/latest')) {
      return { statusCode: 200, headers: {}, stream: Readable.from([JSON.stringify(release)]) };
    }
    if (url === downloadUrl) {
      const res = serveBuffer(zip, range, { allowRange: true });
      bytesTransferred += res.bytesTransferred;
      return res;
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const checkEvents = [];
  await runUpdate({ root, mode: 'check' }, e => checkEvents.push(e), transport);
  const checkResult = checkEvents.at(-1);
  assert.equal(checkResult.type, 'result');
  assert.equal(checkResult.current, '0.7.5');
  assert.equal(checkResult.version, '0.7.8');
  assert.equal(checkResult.updateAvailable, true);
  assert.equal(checkResult.incremental, true);
  assert.equal(checkResult.count, 3);
  assert.equal(checkResult.removed, 1);
  assert.ok(checkResult.downloadBytes < 10000, `expected small incremental bytes, got ${checkResult.downloadBytes}`);
  assert.ok(checkResult.packageBytes > 400000);
  assert.match(checkResult.releaseNotes, /True incremental updates/);
  assert.equal(checkResult.source, 'GitHub');

  bytesTransferred = 0;
  const prepareEvents = [];
  await runUpdate({ root, mode: 'prepare' }, e => prepareEvents.push(e), transport);
  const prepared = prepareEvents.at(-1);
  assert.equal(prepared.type, 'prepared');
  t.after(() => fs.rm(path.dirname(prepared.job), { recursive: true, force: true }));
  assert.equal(prepared.incremental, true);
  assert.equal(prepared.count, 3);
  assert.equal(prepared.removed, 1);
  // Transferred bytes (128 KB tail index + changed files) must be far smaller than the 400 KB ZIP.
  assert.ok(bytesTransferred < 145000, `expected Range transfer to skip unchanged runtime, got ${bytesTransferred}`);

  const job = JSON.parse(await fs.readFile(prepared.job, 'utf8'));
  assert.deepEqual(job.changed.map(f => f.path).sort(), ['AkiEFBBridge.exe', 'package.json', 'scripts/server.mjs']);
  assert.deepEqual(job.removed, ['public/obsolete.js']);
  // Local installation and .local/ remain untouched until UpdateInstaller runs.
  assert.equal(await fs.readFile(path.join(root, 'scripts/server.mjs'), 'utf8'), 'server-0.7.5');
  assert.equal(await fs.readFile(path.join(root, '.local/settings.json'), 'utf8'), '{"simbriefPilotId":"12345"}');
});

test('Mainland China fallback switches to mirror when direct GitHub fails and falls back to jsDelivr when API is blocked', async t => {
  const root = await temp(t);
  const oldFiles = {
    'package.json': '{"version":"0.7.6"}',
    'AkiEFBBridge.exe': 'old-bridge',
    'scripts/update.mjs': 'same',
    'scripts/server.mjs': 'same',
    'runtime/node.exe': Buffer.alloc(60000, 0x33),
  };
  await installFiles(root, oldFiles, makeManifest('0.7.6', oldFiles));

  const newFiles = { ...oldFiles, 'package.json': '{"version":"0.7.7"}', 'AkiEFBBridge.exe': 'new-bridge' };
  const { zip } = makeRangeZipPackage('0.7.7', newFiles);
  const directZipUrl = `https://github.com/${REPOSITORY}/releases/download/v0.7.7/AkiEFB-0.7.7-win64.zip`;
  const mirrorZipUrl = applyMirror(directZipUrl, DEFAULT_MIRRORS[0]);

  const seenUrls = [];
  const transport = async (url, { range } = {}) => {
    seenUrls.push(url);
    // Simulate direct GitHub API and API mirrors all unreachable, while jsDelivr and release mirror succeed.
    if (url.includes('api.github.com')) throw new Error('Connection timed out.');
    if (url === JSDELIVR_TAGS_URL) {
      return {
        statusCode: 200,
        headers: {},
        stream: Readable.from([JSON.stringify({ versions: [{ version: '0.7.6' }, { version: '0.7.7' }] })]),
      };
    }
    if (url === mirrorZipUrl) return serveBuffer(zip, range, { allowRange: true });
    throw new Error('Blocked direct GitHub');
  };

  const events = [];
  await runUpdate({ root, mode: 'check' }, e => events.push(e), transport);
  const res = events.at(-1);
  assert.equal(res.type, 'result');
  assert.equal(res.version, '0.7.7');
  assert.equal(res.updateAvailable, true);
  assert.equal(res.incremental, true);
  assert.equal(res.count, 2);
  assert.equal(res.mirror, DEFAULT_MIRRORS[0]);
  assert.equal(res.source, 'gh-proxy.org');
  assert.ok(seenUrls.includes(JSDELIVR_TAGS_URL));
  assert.ok(seenUrls.includes(mirrorZipUrl));
});

test('falls back cleanly to verified full-ZIP download when server ignores Range (HTTP 200)', { skip: process.platform !== 'win32' }, async t => {
  const root = await temp(t);
  const installRoot = path.join(root, 'install');
  const next = path.join(root, 'AkiEFB-0.7.8');
  await fs.mkdir(installRoot);
  await fs.mkdir(next);

  const oldFiles = {
    'package.json': '{"version":"0.7.7"}',
    'AkiEFBBridge.exe': 'old',
    'scripts/update.mjs': 'old',
    'scripts/server.mjs': 'old',
    'runtime/node.exe': 'same',
  };
  await installFiles(installRoot, oldFiles, makeManifest('0.7.7', oldFiles));

  const newFiles = {
    'package.json': '{"version":"0.7.8"}',
    'AkiEFBBridge.exe': 'new',
    'scripts/update.mjs': 'new',
    'scripts/server.mjs': 'new',
    'runtime/node.exe': 'same',
  };
  await installFiles(next, newFiles);
  const manifestBuilder = fileURLToPath(new URL('../tools/release/build-update-manifest.mjs', import.meta.url));
  execFileSync(process.execPath, [manifestBuilder, next]);

  const archive = path.join(root, 'AkiEFB-0.7.8-win64.zip');
  const windowsTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(windowsTar, ['-a', '-cf', archive, '-C', root, path.basename(next)]);
  const zip = await fs.readFile(archive);
  const downloadUrl = `https://github.com/${REPOSITORY}/releases/download/v0.7.8/AkiEFB-0.7.8-win64.zip`;
  const release = {
    tag_name: 'v0.7.8',
    assets: [{ id: 1, name: path.basename(archive), size: zip.length, digest: 'sha256:' + hash(zip), browser_download_url: downloadUrl }],
  };

  const transport = async (url, { range } = {}) => {
    if (url.endsWith('/releases/latest')) {
      return { statusCode: 200, headers: {}, stream: Readable.from([JSON.stringify(release)]) };
    }
    if (url.endsWith(path.basename(archive))) {
      // Always return 200 (no Range support) to force full-ZIP fallback.
      return serveBuffer(zip, range, { allowRange: false });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const checkEvents = [];
  await runUpdate({ root: installRoot, mode: 'check' }, e => checkEvents.push(e), transport);
  assert.equal(checkEvents.at(-1).updateAvailable, true);
  assert.equal(checkEvents.at(-1).incremental, false);
  assert.equal(checkEvents.at(-1).packageBytes, zip.length);

  const prepareEvents = [];
  await runUpdate({ root: installRoot, mode: 'prepare' }, e => prepareEvents.push(e), transport);
  const prepared = prepareEvents.at(-1);
  assert.equal(prepared.type, 'prepared');
  assert.equal(prepared.incremental, false);
  t.after(() => fs.rm(path.dirname(prepared.job), { recursive: true, force: true }));
  const job = JSON.parse(await fs.readFile(prepared.job, 'utf8'));
  assert.equal(job.manifest.version, '0.7.8');
  assert.equal(await fs.readFile(path.join(path.dirname(prepared.job), hash('new')), 'utf8'), 'new');

  // Bad digest must fail verification and leave installation untouched.
  release.assets[0].digest = 'sha256:' + hash('corrupt');
  await assert.rejects(
    runUpdate({ root: installRoot, mode: 'prepare' }, () => {}, transport),
    /ZIP did not pass verification/,
  );
  assert.equal(await fs.readFile(path.join(installRoot, 'scripts/server.mjs'), 'utf8'), 'old');
});

test('development checkout never applies a release and newer local version never downgrades', async t => {
  const root = await temp(t);
  const files = {
    'package.json': '{"version":"0.2.0"}',
    'AkiEFBBridge.exe': 'old',
    'scripts/update.mjs': 'old',
    'scripts/server.mjs': 'old',
    'runtime/node.exe': 'old',
  };
  await installFiles(root, files, makeManifest('0.2.0', files));
  await fs.mkdir(path.join(root, '.git'));

  const release = {
    tag_name: 'v0.2.0',
    assets: [{ id: 1, name: 'AkiEFB-0.2.0-win64.zip', size: 100, browser_download_url: `https://github.com/${REPOSITORY}/releases/download/v0.2.0/AkiEFB-0.2.0-win64.zip` }],
  };
  const transport = async url => {
    if (url.endsWith('/releases/latest')) return { statusCode: 200, headers: {}, stream: Readable.from([JSON.stringify(release)]) };
    throw new Error('should not download');
  };

  await assert.rejects(runUpdate({ root, mode: 'prepare' }, () => {}, transport), /development checkout/);
  await assert.rejects(runUpdate({ root, mode: 'prepare', startup: true }, () => {}, transport), /development checkout/);

  await fs.writeFile(path.join(root, 'package.json'), '{"version":"0.3.0"}');
  const events = [];
  await runUpdate({ root, mode: 'prepare' }, e => events.push(e), transport);
  assert.equal(events.at(-1).ahead, true);
});

test('releases without a supported portable ZIP report a clear error', async t => {
  const root = await temp(t);
  await installFiles(root, { 'package.json': '{"version":"0.2.0"}' });
  const transport = async () => ({ statusCode: 200, headers: {}, stream: Readable.from(['{"tag_name":"v0.2.1","assets":[]}']) });
  await assert.rejects(runUpdate({ root, mode: 'check' }, () => {}, transport), /full installation ZIP/);
  await assert.rejects(runUpdate({ root, mode: 'check', startup: true }, () => {}, transport), /full installation ZIP/);
});

const manifestBuilder = fileURLToPath(new URL('../tools/release/build-update-manifest.mjs', import.meta.url));
test('portable builder writes an internal manifest with no detached gzip assets', async t => {
  const root = await temp(t);
  const stage = path.join(root, 'stage');
  await fs.mkdir(stage);
  const files = {
    'package.json': '{"version":"0.2.0"}',
    'AkiEFBBridge.exe': 'new',
    'scripts/update.mjs': 'new',
    'scripts/server.mjs': 'new',
    'runtime/node.exe': 'new',
  };
  await installFiles(stage, files, makeManifest('0.2.0', files));
  execFileSync(process.execPath, [manifestBuilder, stage]);
  const result = validateManifest(JSON.parse(await fs.readFile(path.join(stage, 'update-manifest.json'), 'utf8')));
  assert.deepEqual(result.files.find(file => file.path === 'runtime/node.exe'), {
    path: 'runtime/node.exe', sha256: hash('new'), size: 3,
  });
  assert.deepEqual(await fs.readdir(root), ['stage']);
});
