// Standalone updater: deliberately uses only Node built-ins so it can repair app modules.
import { promises as fs, createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const REPOSITORY = 'Arknights-M0st1ma/AkiEFB';
const runFile = promisify(execFile);
const archiveReader = fileURLToPath(new URL('./read-update-zip.ps1', import.meta.url));
const roots = ['public/', 'src/', 'scripts/', 'docs/', 'runtime/', 'navdata/little_navmap_db/'];
const files = ['package.json', 'README.md', 'AkiEFBBridge.exe', 'Start-AkiEFB.cmd', 'update-channel.json'];
export function managedPath(name) {
  if (typeof name !== 'string' || name.length > 220 || name.includes('\\') || name.includes(':') || name.startsWith('/')) throw new Error('Invalid update path');
  const parts = name.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /[<>"|?*\x00-\x1f]/.test(p) || /[. ]$/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) throw new Error('Invalid update path');
  if (!files.includes(name) && !roots.some(r => name.startsWith(r))) throw new Error('Update path is outside the application directories');
  return name;
}
export async function safeFile(root, name) {
  managedPath(name);
  let p = root;
  for (const part of name.split('/')) {
    p = path.join(p, part);
    const stat = await fs.lstat(p).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (stat?.isSymbolicLink()) throw new Error('Update path contains a symbolic link or junction');
  }
  return p;
}
export function validateManifest(m, { legacy = false } = {}) {
  if (m?.schema !== 1 || m.repository !== REPOSITORY || !/^\d+\.\d+\.\d+$/.test(m.version) || !Array.isArray(m.files) || m.files.length > 10000) throw new Error('Invalid update manifest');
  const seen = new Set();
  for (const f of m.files) {
    managedPath(f.path);
    const key = f.path.toLowerCase();
    if (seen.has(key) || !/^[a-f0-9]{64}$/.test(f.sha256) || !Number.isSafeInteger(f.size) || f.size < 0 || f.size > 2e9) throw new Error('Invalid file entry in the update manifest');
    if ((legacy || f.asset != null || f.tag != null) &&
      (f.asset !== `file-${f.sha256}.gz` || !/^v\d+\.\d+\.\d+$/.test(f.tag))) throw new Error('Invalid legacy update asset');
    seen.add(key);
  }
  if (!['package.json', 'AkiEFBBridge.exe', 'scripts/update.mjs', 'scripts/server.mjs', 'runtime/node.exe'].every(f => seen.has(f.toLowerCase()))) throw new Error('The update manifest is missing required files');
  return m;
}
export async function digest(file) {
  const h = createHash('sha256');
  for await (const b of createReadStream(file)) h.update(b);
  return h.digest('hex');
}
export function newer(a, b) {
  const aa = a.split('.').map(Number), bb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i] > bb[i];
  return false;
}
export function requestHeaders(url, token, binary) {
  const u = new URL(url);
  return {
    'User-Agent': 'AkiEFB-Updater',
    Accept: binary ? 'application/octet-stream' : 'application/vnd.github+json',
    ...(u.hostname === 'api.github.com' ? { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'X-GitHub-Api-Version': '2022-11-28' } : {}),
  };
}
export async function githubStream(url, token, binary = false, redirects = 0) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || redirects > 5) throw new Error('Invalid download redirect');
  const res = await new Promise((resolve, reject) => {
    const req = https.get(u, { headers: requestHeaders(u, token, binary) }, resolve);
    req.setTimeout(60000, () => req.destroy(new Error('Connection to GitHub timed out. Try again shortly.')));
    req.on('error', () => reject(new Error('Cannot connect to GitHub. Check your connection and try again.')));
  });
  if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
    res.resume();
    return githubStream(new URL(res.headers.location, u), token, binary, redirects + 1);
  }
  if (res.statusCode !== 200) {
    res.resume();
    throw new Error(res.statusCode === 401 ? 'GitHub rejected the token. Clear it for public releases or enter a valid token.'
      : res.statusCode === 404 ? (token ? 'Cannot access the release. Check the token, repository access and release availability.' : 'Release not found. If this repository is private, enter an optional GitHub token.')
      : res.statusCode === 403 || res.statusCode === 429 ? (token ? 'GitHub denied access. Check token permissions or retry after the rate limit resets.' : 'GitHub rate limit reached or access denied. Retry later or enter an optional GitHub token.')
      : `GitHub request failed (${res.statusCode})`);
  }
  return res;
}
async function readJson(stream) {
  const chunks = []; let size = 0;
  for await (const chunk of stream) { const b = Buffer.from(chunk); size += b.length; if (size > 8e6) { stream.destroy(); throw new Error('The update manifest is too large'); } chunks.push(b); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function installedManifest(root) {
  try { return validateManifest(JSON.parse(await fs.readFile(path.join(root, 'update-manifest.json'), 'utf8'))); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('The local update manifest is damaged. Extract the installation ZIP again.'); }
  return null;
}
export async function compare(root, manifest) {
  const changed = [];
  for (const f of manifest.files) {
    const file = await safeFile(root, f.path);
    const st = await fs.stat(file).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (!st || st.size !== f.size || await digest(file) !== f.sha256) changed.push(f);
  }
  const previous = await installedManifest(root);
  const next = new Set(manifest.files.map(f => f.path.toLowerCase()));
  const removed = (previous?.files || []).filter(f => !next.has(f.path.toLowerCase())).map(f => f.path);
  for (const f of removed) await safeFile(root, f);
  return { changed, removed };
}
export async function unpackVerified(stream, destination, entry) {
  let size = 0;
  const hash = createHash('sha256');
  const meter = new Transform({ transform(b, _, cb) { size += b.length; if (size > entry.size) return cb(new Error('Downloaded file size does not match the manifest')); hash.update(b); cb(null, b); } });
  await pipeline(stream, createGunzip(), meter, createWriteStream(destination, { flags: 'wx' }));
  if (size !== entry.size || hash.digest('hex') !== entry.sha256) throw new Error('Downloaded file verification failed. The installation was left intact.');
}
async function prepareJob(root, stage, manifest, changed, removed) {
  await fs.copyFile(path.join(root, 'AkiEFBBridge.exe'), path.join(stage, 'apply-engine.exe'));
  const job = path.join(stage, 'job.json');
  await fs.writeFile(job, JSON.stringify({ root, manifest, changed, removed }));
  return job;
}
async function assertPortable(root) {
  if (await fs.lstat(path.join(root, '.git')).catch(() => null)) throw new Error('This is a development checkout. Run the updater from an extracted installation.');
}
async function readArchive(stage, prefix, list = '') {
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', archiveReader, stage, prefix];
  if (list) args.push(list);
  await runFile(shell, args, { windowsHide: true });
}
async function updateFromZip({ root, input, emit, getStream, api, asset, version, local }) {
  const result = { type: 'result', current: local, version, count: 0, updateAvailable: false, packageBytes: asset.size };
  if (input.mode === 'check') {
    if (newer(version, local)) { emit({ ...result, updateAvailable: true }); return; }
    const manifest = await installedManifest(root);
    if (manifest?.version !== version) { emit({ ...result, updateAvailable: true }); return; }
    emit({ type: 'progress', message: 'Verifying local files…' });
    const { changed } = await compare(root, manifest);
    emit({ ...result, count: changed.length, updateAvailable: changed.length > 0 });
    return;
  }
  await assertPortable(root);
  const stage = await fs.mkdtemp(path.join(os.tmpdir(), 'akiefb-update-'));
  try {
    emit({ type: 'progress', message: 'Downloading the Windows portable ZIP…' });
    const archive = path.join(stage, 'package.zip');
    const stream = await getStream(`${api}/releases/assets/${asset.id}`, input.token, true);
    let size = 0;
    const meter = new Transform({ transform(chunk, _, callback) {
      size += chunk.length;
      callback(size <= asset.size ? null : new Error('The ZIP exceeds its published size'), chunk);
    } });
    await pipeline(stream, meter, createWriteStream(archive, { flags: 'wx' }));
    if (size !== asset.size || (asset.digest && asset.digest !== `sha256:${await digest(archive)}`)) {
      throw new Error('The portable ZIP did not pass verification');
    }
    const prefix = `AkiEFB-${version}`;
    await readArchive(stage, prefix);
    const manifest = await installedManifest(stage);
    if (manifest?.version !== version) throw new Error('The release tag does not match the update manifest');
    const { changed, removed } = await compare(root, manifest);
    if (!changed.length && !removed.length) {
      await fs.rm(stage, { recursive: true, force: true });
      emit(result);
      return;
    }
    emit({ type: 'progress', message: 'Extracting and verifying application files…' });
    const list = path.join(stage, 'files.json');
    const payloads = [...new Map(changed.map(entry => [entry.sha256, entry])).values()];
    await fs.writeFile(list, JSON.stringify(payloads));
    await readArchive(stage, prefix, list);
    for (const entry of payloads) {
      if (await digest(path.join(stage, entry.sha256)) !== entry.sha256) throw new Error('An extracted file failed verification');
    }
    await Promise.all([archive, list, path.join(stage, 'update-manifest.json')].map(file => fs.unlink(file)));
    const job = await prepareJob(root, stage, manifest, changed, removed);
    emit({ ...result, type: 'prepared', count: changed.length, removed: removed.length, job });
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
export async function runUpdate(input, emit = () => {}, getStream = githubStream) {
  const root = await fs.realpath(input.root);
  const token = typeof input.token === 'string' ? input.token.trim() : '';
  if (/[\r\n]/.test(token)) throw new Error('Invalid GitHub token');
  if (!['check', 'prepare'].includes(input.mode)) throw new Error('Invalid update action');
  const api = `https://api.github.com/repos/${REPOSITORY}`;
  const release = await readJson(await getStream(`${api}/releases/latest`, token));
  const asset = release.assets?.find(a => a.name === 'update-manifest.json');
  const version = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
  const zip = version && release.assets?.find(a => a.name === `AkiEFB-${version}-win64.zip`);
  if (!asset && (!zip || !Number.isSafeInteger(zip.id) || !Number.isSafeInteger(zip.size) || zip.size <= 0 || zip.size > 2e9)) {
    throw new Error('The latest release has no supported update. Download the full installation ZIP.');
  }
  const local = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version;
  if (version && newer(local, version)) { emit({ type: 'result', current: local, version, ahead: true, count: 0 }); return; }
  if (!asset) return updateFromZip({ root, input: { ...input, token }, emit, getStream, api, asset: zip, version, local });
  const manifest = validateManifest(await readJson(await getStream(`${api}/releases/assets/${asset.id}`, token, true)), { legacy: true });
  if (version !== manifest.version) throw new Error('The release tag does not match the update manifest');
  emit({ type: 'progress', message: 'Verifying local files…' });
  const { changed, removed } = await compare(root, manifest);
  const result = { type: 'result', current: local, version: manifest.version, count: changed.length, removed: removed.length, bytes: changed.reduce((s, f) => s + f.size, 0) };
  if (input.mode === 'check' || (!changed.length && !removed.length)) { emit(result); return; }
  await assertPortable(root);
  const stage = await fs.mkdtemp(path.join(os.tmpdir(), 'akiefb-update-'));
  const releases = new Map([[release.tag_name, release]]);
  try {
    let done = 0;
    for (const entry of changed) {
      emit({ type: 'progress', message: `Downloading ${++done}/${changed.length}: ${entry.path}` });
      if (!releases.has(entry.tag)) releases.set(entry.tag, await readJson(await getStream(`${api}/releases/tags/${entry.tag}`, token)));
      const a = releases.get(entry.tag).assets?.find(a => a.name === entry.asset);
      if (!a || !Number.isSafeInteger(a.id)) throw new Error(`The release is missing a file: ${entry.path}`);
      const dest = path.join(stage, entry.sha256);
      if (!await fs.stat(dest).catch(() => null)) await unpackVerified(await getStream(`${api}/releases/assets/${a.id}`, token, true), dest, entry);
    }
    const job = await prepareJob(root, stage, manifest, changed, removed);
    emit({ ...result, type: 'prepared', job });
  } catch (e) {
    // Remove only files created in this unique staging directory; never recurse.
    for (const name of await fs.readdir(stage)) await fs.unlink(path.join(stage, name)).catch(() => {});
    await fs.rmdir(stage).catch(() => {});
    throw e;
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    let data = ''; for await (const b of process.stdin) { data += b; if (data.length > 16000) throw new Error('Invalid update request'); }
    await runUpdate(JSON.parse(data), event => process.stdout.write(JSON.stringify(event) + '\n'));
  } catch (e) { process.stdout.write(JSON.stringify({ type: 'error', message: e.message }) + '\n'); process.exitCode = 1; }
}
