// Standalone updater: deliberately uses only Node built-ins so it can repair app modules.
import { promises as fs, createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  coalesceRanges,
  extractEntryFromBuffer,
  extractRemoteEntry,
  readRemoteZipIndex,
} from './zip-range.mjs';

export const REPOSITORY = 'Arknights-M0st1ma/AkiEFB';
export const DEFAULT_MIRRORS = [
  'https://gh-proxy.org/',
  'https://edgeone.gh-proxy.org/',
  'https://gh-proxy.com/',
  'https://hk.gh-proxy.org/',
];
export const API_MIRRORS = [
  'https://gh-proxy.org/',
  'https://gh-proxy.com/',
];
export const JSDELIVR_TAGS_URL = `https://data.jsdelivr.com/v1/packages/gh/${REPOSITORY}`;

const runFile = promisify(execFile);
const archiveReader = fileURLToPath(new URL('./read-update-zip.ps1', import.meta.url));
const roots = ['public/', 'src/', 'scripts/', 'docs/', 'runtime/', 'navdata/little_navmap_db/'];
const files = ['package.json', 'README.md', 'AkiEFBBridge.exe', 'Start-AkiEFB.cmd', 'update-channel.json'];
const PROBE_TIMEOUT_MS = 10000;
const STARTUP_PROBE_MS = 3000;
const DOWNLOAD_TIMEOUT_MS = 60000;
const PROGRESS_INTERVAL_MS = 120;

export function managedPath(name) {
  if (typeof name !== 'string' || name.length > 220 || name.includes('\\') || name.includes(':') || name.startsWith('/')) {
    throw new Error('Invalid update path');
  }
  const parts = name.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /[<>"|?*\x00-\x1f]/.test(p) || /[. ]$/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) {
    throw new Error('Invalid update path');
  }
  if (!files.includes(name) && !roots.some(r => name.startsWith(r))) {
    throw new Error('Update path is outside the application directories');
  }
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

export function validateManifest(m) {
  if (m?.schema !== 1 || m.repository !== REPOSITORY || !/^\d+\.\d+\.\d+$/.test(m.version) || !Array.isArray(m.files) || m.files.length > 10000) {
    throw new Error('Invalid update manifest');
  }
  const seen = new Set();
  for (const f of m.files) {
    managedPath(f.path);
    const key = f.path.toLowerCase();
    if (seen.has(key) || !/^[a-f0-9]{64}$/.test(f.sha256) || !Number.isSafeInteger(f.size) || f.size < 0 || f.size > 2e9) {
      throw new Error('Invalid file entry in the update manifest');
    }
    seen.add(key);
  }
  if (!['package.json', 'AkiEFBBridge.exe', 'scripts/update.mjs', 'scripts/server.mjs', 'runtime/node.exe'].every(f => seen.has(f.toLowerCase()))) {
    throw new Error('The update manifest is missing required files');
  }
  return m;
}

export async function digest(file) {
  const h = createHash('sha256');
  for await (const b of createReadStream(file)) h.update(b);
  return h.digest('hex');
}

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function newer(a, b) {
  const aa = a.split('.').map(Number);
  const bb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i] > bb[i];
  return false;
}

export function normalizeMirror(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  let u;
  try { u = new URL(trimmed); } catch { throw new Error('Invalid mirror URL'); }
  if (u.protocol !== 'https:') throw new Error('Mirror URL must use HTTPS');
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

export function applyMirror(url, mirror) {
  if (!mirror) return url;
  return `${mirror.replace(/\/+$/, '')}/${url}`;
}

export function sourceLabel(mirror, fallback = 'GitHub') {
  if (!mirror) return fallback;
  try { return new URL(mirror).hostname; } catch { return fallback; }
}

export function requestHeaders(url, { binary = false, range = null } = {}) {
  const u = new URL(url);
  const isApi = u.hostname === 'api.github.com' || u.pathname.startsWith('/https://api.github.com/');
  return {
    'User-Agent': 'AkiEFB-Updater',
    Accept: binary ? 'application/octet-stream' : (isApi ? 'application/vnd.github+json' : 'application/json'),
    ...(isApi ? { 'X-GitHub-Api-Version': '2022-11-28' } : {}),
    ...(range ? { Range: range } : {}),
  };
}

export async function fetchResource(url, { binary = false, range = null, timeoutMs = DOWNLOAD_TIMEOUT_MS, redirects = 0, signal } = {}) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || redirects > 5) throw new Error('Invalid download redirect');
  const res = await new Promise((resolve, reject) => {
    const req = https.get(u, { headers: requestHeaders(u, { binary, range }), signal }, resolve);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Connection timed out.')));
    req.on('error', err => reject(new Error(err?.message || 'Network request failed.')));
  });
  if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
    const location = res.headers.location;
    res.resume();
    if (!location) throw new Error('Redirect response missing Location header');
    return fetchResource(new URL(location, u).toString(), { binary, range, timeoutMs, redirects: redirects + 1, signal });
  }
  return {
    statusCode: res.statusCode,
    headers: res.headers,
    stream: res,
    finalUrl: u.toString(),
  };
}

async function readStreamBuffer(stream, maxBytes = 64 * 1024 * 1024, onChunk = null) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += b.length;
    if (size > maxBytes) {
      stream.destroy();
      throw new Error('Response exceeded size limit');
    }
    chunks.push(b);
    if (onChunk) onChunk(b.length);
  }
  return Buffer.concat(chunks, size);
}

async function readJsonResponse(res, maxBytes = 8e6) {
  if (res.statusCode !== 200) {
    res.stream?.resume?.();
    throw new Error(`HTTP ${res.statusCode}`);
  }
  const buf = await readStreamBuffer(res.stream, maxBytes);
  return JSON.parse(buf.toString('utf8'));
}

function parseContentRange(header) {
  if (typeof header !== 'string') return null;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === '*' ? null : Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null;
  return { start, end, total };
}

function uniqueStrings(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

export function buildApiCandidates({ customMirror = '', preferredMirror = '' } = {}) {
  const apiUrl = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
  const mirrors = uniqueStrings([
    ...(customMirror ? [customMirror] : []),
    ...(preferredMirror ? [preferredMirror] : []),
    ...API_MIRRORS,
  ]);
  const candidates = [];
  if (customMirror) {
    candidates.push({ url: applyMirror(apiUrl, customMirror), mirror: customMirror });
    candidates.push({ url: apiUrl, mirror: '' });
    for (const m of mirrors) {
      if (m !== customMirror) candidates.push({ url: applyMirror(apiUrl, m), mirror: m });
    }
  } else if (preferredMirror) {
    candidates.push({ url: applyMirror(apiUrl, preferredMirror), mirror: preferredMirror });
    candidates.push({ url: apiUrl, mirror: '' });
    for (const m of mirrors) {
      if (m !== preferredMirror) candidates.push({ url: applyMirror(apiUrl, m), mirror: m });
    }
  } else {
    candidates.push({ url: apiUrl, mirror: '' });
    for (const m of mirrors) candidates.push({ url: applyMirror(apiUrl, m), mirror: m });
  }
  return candidates;
}

export function buildDownloadCandidates(downloadUrl, { customMirror = '', preferredMirror = '' } = {}) {
  const canMirror = downloadUrl.startsWith('https://github.com/') || downloadUrl.startsWith('https://api.github.com/');
  if (!canMirror) return [{ url: downloadUrl, mirror: '' }];
  const mirrors = uniqueStrings([
    ...(customMirror ? [customMirror] : []),
    ...(preferredMirror ? [preferredMirror] : []),
    ...DEFAULT_MIRRORS,
  ]);
  if (customMirror || preferredMirror) {
    return [
      ...mirrors.map(m => ({ url: applyMirror(downloadUrl, m), mirror: m })),
      { url: downloadUrl, mirror: '' },
    ];
  }
  return [
    { url: downloadUrl, mirror: '' },
    ...mirrors.map(m => ({ url: applyMirror(downloadUrl, m), mirror: m })),
  ];
}

export async function fetchLatestRelease(transport, { customMirror = '', preferredMirror = '', startup = false } = {}) {
  const candidates = buildApiCandidates({ customMirror, preferredMirror });
  // A socket timeout alone doesn't cover DNS, connection setup or multiple redirects.
  const probe = url => transport(url, startup
    ? { binary: false, timeoutMs: STARTUP_PROBE_MS, signal: AbortSignal.timeout(STARTUP_PROBE_MS) }
    : { binary: false, timeoutMs: PROBE_TIMEOUT_MS });
  let lastError = null;

  for (const candidate of candidates) {
    try {
      const res = await probe(candidate.url);
      const release = await readJsonResponse(res);
      if (release && typeof release.tag_name === 'string') {
        return {
          release,
          mirror: candidate.mirror,
          apiSource: sourceLabel(candidate.mirror, 'GitHub'),
        };
      }
    } catch (err) {
      lastError = err;
    }
  }

  // Fallback to jsDelivr GitHub package version index when api.github.com is unreachable or rate-limited.
  try {
    const res = await probe(JSDELIVR_TAGS_URL);
    const data = await readJsonResponse(res);
    const versions = (Array.isArray(data?.versions) ? data.versions : [])
      .map(item => (typeof item === 'string' ? item : item?.version))
      .filter(v => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v));
    if (versions.length > 0) {
      let best = versions[0];
      for (const v of versions.slice(1)) if (newer(v, best)) best = v;
      const name = `AkiEFB-${best}-win64.zip`;
      return {
        release: {
          tag_name: `v${best}`,
          body: '',
          assets: [{
            name,
            size: null,
            browser_download_url: `https://github.com/${REPOSITORY}/releases/download/v${best}/${name}`,
          }],
        },
        mirror: customMirror || preferredMirror || DEFAULT_MIRRORS[0],
        apiSource: 'jsDelivr',
      };
    }
  } catch (err) {
    lastError = err;
  }

  throw new Error(lastError?.message
    ? `Cannot reach GitHub or update mirrors (${lastError.message}). Check your internet connection and try again.`
    : 'Cannot reach GitHub or update mirrors. Check your internet connection and try again.');
}

async function installedManifest(root) {
  try {
    return validateManifest(JSON.parse(await fs.readFile(path.join(root, 'update-manifest.json'), 'utf8')));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('The local update manifest is damaged. Extract the installation ZIP again.');
  }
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

async function prepareJob(root, stage, manifest, changed, removed) {
  await fs.copyFile(path.join(root, 'AkiEFBBridge.exe'), path.join(stage, 'apply-engine.exe'));
  const job = path.join(stage, 'job.json');
  await fs.writeFile(job, JSON.stringify({ root, manifest, changed, removed }));
  return job;
}

async function assertPortable(root) {
  if (await fs.lstat(path.join(root, '.git')).catch(() => null)) {
    throw new Error('This is a development checkout. Run the updater from an extracted installation.');
  }
}

async function readArchive(stage, prefix, list = '') {
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', archiveReader, stage, prefix];
  if (list) args.push(list);
  await runFile(shell, args, { windowsHide: true });
}

function createRangeFetcher(transport, baseUrl, timeoutMs = DOWNLOAD_TIMEOUT_MS) {
  let activeUrl = baseUrl;
  return async function fetchRange(start, end, onChunk = null) {
    const expected = end - start + 1;
    const rangeHeader = `bytes=${start}-${end}`;
    let res;
    try {
      res = await transport(activeUrl, { binary: true, range: rangeHeader, timeoutMs });
      if (activeUrl !== baseUrl && (res.statusCode === 403 || res.statusCode === 404 || res.statusCode === 410)) {
        res.stream?.resume?.();
        activeUrl = baseUrl;
        res = await transport(baseUrl, { binary: true, range: rangeHeader, timeoutMs });
      }
    } catch (err) {
      if (activeUrl !== baseUrl) {
        activeUrl = baseUrl;
        res = await transport(baseUrl, { binary: true, range: rangeHeader, timeoutMs });
      } else {
        throw err;
      }
    }

    if (res.statusCode === 200) {
      res.stream?.destroy?.();
      const err = new Error('Server does not support HTTP Range requests');
      err.code = 'RANGE_UNSUPPORTED';
      throw err;
    }
    if (res.statusCode !== 206) {
      res.stream?.resume?.();
      throw new Error(`Range request failed (HTTP ${res.statusCode})`);
    }
    if (res.finalUrl) activeUrl = res.finalUrl;
    const cr = parseContentRange(res.headers?.['content-range'] || res.headers?.['Content-Range']);
    if (cr && (cr.start !== start || cr.end !== end)) {
      res.stream?.destroy?.();
      throw new Error('Server returned an unexpected byte range');
    }
    const buffer = await readStreamBuffer(res.stream, Math.max(expected + 64, 1024), onChunk);
    if (buffer.length !== expected) {
      throw new Error(`Range length mismatch (expected ${expected}, received ${buffer.length})`);
    }
    return { buffer, totalSize: cr?.total ?? null };
  };
}

async function inspectRemoteManifest(candidates, transport, { version, assetSize }) {
  const prefix = `AkiEFB-${version}`;
  const manifestZipPath = `${prefix}/update-manifest.json`;
  let lastError = null;
  for (const candidate of candidates) {
    try {
      const fetchRange = createRangeFetcher(transport, candidate.url, PROBE_TIMEOUT_MS);
      const index = await readRemoteZipIndex(fetchRange, assetSize);
      const manifestEntry = index.entries.get(manifestZipPath);
      if (!manifestEntry) throw new Error('Release package is missing update-manifest.json');
      const raw = await extractRemoteEntry(fetchRange, manifestEntry);
      const manifest = validateManifest(JSON.parse(raw.toString('utf8')));
      if (manifest.version !== version) throw new Error('The release tag does not match the update manifest');
      return {
        manifest,
        index,
        fetchRange: createRangeFetcher(transport, candidate.url, DOWNLOAD_TIMEOUT_MS),
        candidate,
      };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('Incremental inspection failed');
}

function resolveReleaseZip(release, version) {
  const assetName = `AkiEFB-${version}-win64.zip`;
  const zip = release.assets?.find(a => a.name === assetName);
  if (!zip) return null;
  const downloadUrl = zip.browser_download_url
    || (Number.isSafeInteger(zip.id) ? `https://api.github.com/repos/${REPOSITORY}/releases/assets/${zip.id}` : '');
  if (!downloadUrl) return null;
  const size = Number.isSafeInteger(zip.size) && zip.size > 0 && zip.size <= 2e9 ? zip.size : null;
  return { ...zip, size, downloadUrl };
}

function uniquePayloads(changed) {
  return [...new Map(changed.map(entry => [entry.sha256, entry])).values()];
}

async function clearDirectoryContents(dir) {
  for (const name of await fs.readdir(dir).catch(() => [])) {
    await fs.rm(path.join(dir, name), { recursive: true, force: true }).catch(() => {});
  }
}

async function stageIncremental({ root, stage, emit, transport, candidates, version, asset, local }) {
  const prefix = `AkiEFB-${version}`;
  emit({ type: 'progress', message: 'Reading package index…' });
  const { manifest, index, fetchRange, candidate } = await inspectRemoteManifest(candidates, transport, {
    version,
    assetSize: asset.size,
  });

  emit({ type: 'progress', message: 'Comparing local files…' });
  const { changed, removed } = await compare(root, manifest);
  if (!changed.length && !removed.length) {
    return {
      upToDate: true,
      result: {
        type: 'result',
        current: local,
        version,
        updateAvailable: false,
        count: 0,
        removed: 0,
        incremental: true,
        downloadBytes: 0,
        packageBytes: index.totalSize,
        source: sourceLabel(candidate.mirror),
        mirror: candidate.mirror,
      },
    };
  }

  const payloads = uniquePayloads(changed);
  const byZipPath = new Map();
  const zipEntries = [];
  for (const entry of payloads) {
    const zipPath = `${prefix}/${entry.path}`;
    const ze = index.entries.get(zipPath);
    if (!ze) throw new Error(`Release archive is missing ${entry.path}`);
    byZipPath.set(zipPath, entry);
    zipEntries.push(ze);
  }

  const batches = coalesceRanges(zipEntries);
  const totalBytes = batches.reduce((sum, b) => sum + (b.end - b.start + 1), 0);
  let received = 0;
  let completed = 0;
  let lastEmit = 0;

  const emitProgress = (message, force = false) => {
    const now = Date.now();
    if (!force && now - lastEmit < PROGRESS_INTERVAL_MS) return;
    lastEmit = now;
    emit({
      type: 'progress',
      message,
      received: Math.min(received, totalBytes),
      total: totalBytes,
      completed,
      totalFiles: payloads.length,
    });
  };

  emitProgress(`Downloading ${payloads.length} updated file${payloads.length === 1 ? '' : 's'}…`, true);

  for (const batch of batches) {
    const { buffer } = await fetchRange(batch.start, batch.end, chunkLen => {
      received += chunkLen;
      emitProgress(`Downloading updates (${completed}/${payloads.length} files)…`);
    });
    for (const ze of batch.entries) {
      const manifestEntry = byZipPath.get(ze.name);
      let raw;
      try {
        raw = extractEntryFromBuffer(buffer, batch.start, ze);
      } catch (err) {
        if (err.code === 'ZIP_TRUNCATED_ENTRY') {
          raw = await extractRemoteEntry(fetchRange, ze);
        } else {
          throw err;
        }
      }
      if (raw.length !== manifestEntry.size || sha256Buffer(raw) !== manifestEntry.sha256) {
        throw new Error(`Verification failed for ${manifestEntry.path}. The installation was left intact.`);
      }
      const dest = path.join(stage, manifestEntry.sha256);
      await fs.writeFile(dest, raw, { flag: 'wx' });
      completed += 1;
      emitProgress(`Verified ${completed}/${payloads.length}: ${manifestEntry.path}`, completed === payloads.length);
    }
  }

  const job = await prepareJob(root, stage, manifest, changed, removed);
  return {
    upToDate: false,
    prepared: {
      type: 'prepared',
      current: local,
      version,
      count: changed.length,
      removed: removed.length,
      incremental: true,
      downloadBytes: totalBytes,
      packageBytes: index.totalSize,
      source: sourceLabel(candidate.mirror),
      mirror: candidate.mirror,
      job,
    },
  };
}

async function stageFullZipFallback({ root, stage, emit, transport, candidates, version, asset, local }) {
  const archive = path.join(stage, 'package.zip');
  let usedCandidate = null;
  let downloadedSize = 0;
  let lastError = null;

  for (const candidate of candidates) {
    await fs.rm(archive, { force: true }).catch(() => {});
    try {
      const res = await transport(candidate.url, { binary: true, timeoutMs: DOWNLOAD_TIMEOUT_MS });
      if (res.statusCode !== 200) {
        res.stream?.resume?.();
        throw new Error(`Download failed (HTTP ${res.statusCode})`);
      }
      const headerLen = Number(res.headers?.['content-length'] || res.headers?.['Content-Length']);
      const expectedTotal = asset.size || (Number.isSafeInteger(headerLen) && headerLen > 0 ? headerLen : 0);
      let size = 0;
      let lastEmit = 0;
      emit({
        type: 'progress',
        message: 'Downloading full package…',
        received: 0,
        total: expectedTotal,
      });
      const meter = new Transform({
        transform(chunk, _, callback) {
          size += chunk.length;
          if (asset.size && size > asset.size) {
            return callback(new Error('The ZIP exceeds its published size'));
          }
          if (size > 2e9) return callback(new Error('The ZIP exceeds the maximum allowed size'));
          const now = Date.now();
          if (now - lastEmit >= PROGRESS_INTERVAL_MS) {
            lastEmit = now;
            emit({
              type: 'progress',
              message: 'Downloading full package…',
              received: size,
              total: expectedTotal,
            });
          }
          callback(null, chunk);
        },
      });
      await pipeline(res.stream, meter, createWriteStream(archive, { flags: 'wx' }));
      if ((asset.size && size !== asset.size) || (asset.digest && asset.digest !== `sha256:${await digest(archive)}`)) {
        throw new Error('The portable ZIP did not pass verification');
      }
      usedCandidate = candidate;
      downloadedSize = size;
      emit({
        type: 'progress',
        message: 'Extracting and verifying application files…',
        received: size,
        total: size,
      });
      break;
    } catch (err) {
      lastError = err;
    }
  }

  if (!usedCandidate) {
    throw lastError || new Error('Failed to download the release package from GitHub and mirrors.');
  }

  const prefix = `AkiEFB-${version}`;
  await readArchive(stage, prefix);
  const manifest = await installedManifest(stage);
  if (manifest?.version !== version) throw new Error('The release tag does not match the update manifest');
  const { changed, removed } = await compare(root, manifest);
  if (!changed.length && !removed.length) {
    return {
      upToDate: true,
      result: {
        type: 'result',
        current: local,
        version,
        updateAvailable: false,
        count: 0,
        removed: 0,
        incremental: false,
        downloadBytes: downloadedSize,
        packageBytes: downloadedSize,
        source: sourceLabel(usedCandidate.mirror),
        mirror: usedCandidate.mirror,
      },
    };
  }

  const list = path.join(stage, 'files.json');
  const payloads = uniquePayloads(changed);
  await fs.writeFile(list, JSON.stringify(payloads));
  await readArchive(stage, prefix, list);
  for (const entry of payloads) {
    if (await digest(path.join(stage, entry.sha256)) !== entry.sha256) {
      throw new Error('An extracted file failed verification');
    }
  }
  await Promise.all([archive, list, path.join(stage, 'update-manifest.json')].map(file => fs.unlink(file)));
  const job = await prepareJob(root, stage, manifest, changed, removed);
  return {
    upToDate: false,
    prepared: {
      type: 'prepared',
      current: local,
      version,
      count: changed.length,
      removed: removed.length,
      incremental: false,
      downloadBytes: downloadedSize,
      packageBytes: downloadedSize,
      source: sourceLabel(usedCandidate.mirror),
      mirror: usedCandidate.mirror,
      job,
    },
  };
}

export async function runUpdate(input, emit = () => {}, transport = fetchResource) {
  const root = await fs.realpath(input.root);
  if (!['check', 'prepare'].includes(input.mode)) throw new Error('Invalid update action');
  const customMirror = normalizeMirror(input.customMirror ?? process.env.AKIEFB_UPDATE_MIRROR ?? '');
  const preferredMirror = normalizeMirror(input.mirror ?? '');

  emit({ type: 'progress', message: 'Checking for updates…' });
  const startup = input.mode === 'check' && input.startup === true;
  const { release, mirror: apiMirror, apiSource } = await fetchLatestRelease(transport, { customMirror, preferredMirror, startup });
  const version = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
  const asset = version ? resolveReleaseZip(release, version) : null;
  if (!version || !asset) {
    throw new Error('The latest release has no supported Windows portable package. Download the full installation ZIP from GitHub Releases.');
  }

  const releaseNotes = typeof release.body === 'string' ? release.body.trim() : '';
  const local = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version;
  // Startup only announces newer versions. Manual checks and preparation still verify files.
  const ahead = newer(local, version);
  if (startup || ahead) {
    emit({
      type: 'result',
      current: local,
      version,
      ahead,
      updateAvailable: newer(version, local),
      ...(startup ? { metadataOnly: true, packageBytes: asset.size || 0 } : { count: 0, removed: 0 }),
      releaseNotes,
      source: apiSource,
      mirror: apiMirror,
    });
    return;
  }

  const downloadCandidates = buildDownloadCandidates(asset.downloadUrl, {
    customMirror,
    preferredMirror: preferredMirror || apiMirror,
  });

  if (input.mode === 'check') {
    try {
      emit({ type: 'progress', message: 'Inspecting release changes…' });
      const { manifest, index, candidate } = await inspectRemoteManifest(downloadCandidates, transport, {
        version,
        assetSize: asset.size,
      });
      emit({ type: 'progress', message: 'Comparing local files…' });
      const { changed, removed } = await compare(root, manifest);
      const prefix = `AkiEFB-${version}`;
      const payloads = uniquePayloads(changed);
      let incrementalBytes = 0;
      for (const entry of payloads) {
        const ze = index.entries.get(`${prefix}/${entry.path}`);
        incrementalBytes += ze ? (ze.spanEnd - ze.localHeaderOffset + 1) : entry.size;
      }
      emit({
        type: 'result',
        current: local,
        version,
        updateAvailable: changed.length > 0 || removed.length > 0,
        count: changed.length,
        removed: removed.length,
        incremental: true,
        downloadBytes: incrementalBytes,
        uncompressedBytes: changed.reduce((sum, f) => sum + f.size, 0),
        packageBytes: index.totalSize,
        releaseNotes,
        source: sourceLabel(candidate.mirror),
        mirror: candidate.mirror,
      });
      return;
    } catch {
      // Range inspection not supported or unavailable; fall back cleanly to version/local-manifest comparison.
      let updateAvailable = newer(version, local);
      let count = 0;
      if (!updateAvailable) {
        const manifest = await installedManifest(root);
        if (manifest?.version !== version) {
          updateAvailable = true;
        } else {
          emit({ type: 'progress', message: 'Verifying local files…' });
          const diff = await compare(root, manifest);
          count = diff.changed.length;
          updateAvailable = count > 0;
        }
      }
      emit({
        type: 'result',
        current: local,
        version,
        updateAvailable,
        count,
        removed: 0,
        incremental: false,
        downloadBytes: asset.size || 0,
        packageBytes: asset.size || 0,
        releaseNotes,
        source: apiSource,
        mirror: apiMirror,
      });
      return;
    }
  }

  await assertPortable(root);
  const stage = await fs.mkdtemp(path.join(os.tmpdir(), 'akiefb-update-'));
  try {
    try {
      const outcome = await stageIncremental({
        root,
        stage,
        emit,
        transport,
        candidates: downloadCandidates,
        version,
        asset,
        local,
      });
      if (outcome.upToDate) {
        await fs.rm(stage, { recursive: true, force: true });
        emit({ ...outcome.result, releaseNotes });
        return;
      }
      emit({ ...outcome.prepared, releaseNotes });
      return;
    } catch (incrementalError) {
      // Do not hide a manifest/checkout/verification error unless Range transport failed;
      // clear staging files and fall back to verified full-ZIP download.
      if (incrementalError?.message?.includes('development checkout')) throw incrementalError;
      await clearDirectoryContents(stage);
      emit({
        type: 'progress',
        message: 'Falling back to full package download…',
        received: 0,
        total: asset.size || 0,
      });
    }

    const fallback = await stageFullZipFallback({
      root,
      stage,
      emit,
      transport,
      candidates: downloadCandidates,
      version,
      asset,
      local,
    });
    if (fallback.upToDate) {
      await fs.rm(stage, { recursive: true, force: true });
      emit({ ...fallback.result, releaseNotes });
      return;
    }
    emit({ ...fallback.prepared, releaseNotes });
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    let data = '';
    for await (const b of process.stdin) {
      data += b;
      if (data.length > 16000) throw new Error('Invalid update request');
    }
    await runUpdate(JSON.parse(data), event => process.stdout.write(JSON.stringify(event) + '\n'));
  } catch (e) {
    process.stdout.write(JSON.stringify({ type: 'error', message: e.message }) + '\n');
    process.exitCode = 1;
  }
}
