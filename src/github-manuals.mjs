import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { byteRange, manualFromFilename, serveManualFile } from './manuals.mjs';
import { createGitHubRelease } from './github-release.mjs';

const pilotName = 'AkiEFB-PDF-Range-Test.pdf';
const pilotTag = 'pdf-range-test';
const manualsTag = 'manuals';

export function createGitHubManuals({ token, tag, cacheDirectory, fetcher = fetch, now = Date.now }) {
  const github = createGitHubRelease(token, fetcher);
  let catalog, expires = 0, pending;
  let downloadTail = Promise.resolve();
  const downloads = new Map();
  const jobs = new Map();

  async function readCatalog() {
    if (catalog && now() < expires) return catalog;
    pending ??= (async () => {
      let release, releaseTag;
      for (const candidate of tag ? [tag] : [manualsTag, pilotTag]) {
        const response = await github.release(candidate);
        if (response.status === 404) continue;
        if (!response.ok) throw new Error('Unable to load GitHub manual catalog.');
        release = await response.json();
        releaseTag = candidate;
        break;
      }
      const assets = new Map();
      for (const asset of release?.assets ?? []) {
        if (asset.state !== 'uploaded' || typeof asset.name !== 'string' || !/\.pdf$/iu.test(asset.name)
          || !Number.isSafeInteger(asset.id) || asset.id < 1
          || !Number.isSafeInteger(asset.size) || asset.size < 1) continue;
        const manual = releaseTag === pilotTag && asset.name === pilotName
          ? { title: 'AkiEFB PDF Range Test', airline: '', aircraft: 'Test', type: 'PDF' }
          : manualFromFilename(asset.label) ?? manualFromFilename(asset.name);
        if (!manual) continue;
        const id = `github:${asset.id}`;
        const entry = { ...manual, id };
        if (manual.id) entry.bookmarkId = manual.id;
        const digest = /^sha256:([0-9a-f]{64})$/iu.exec(asset.digest ?? '')?.[1].toLowerCase();
        assets.set(id, { manual: entry, size: asset.size, digest });
      }
      catalog = assets;
      expires = now() + 30_000;
      return assets;
    })().finally(() => { pending = null; });
    return pending;
  }

  async function list() {
    return [...(await readCatalog()).values()].map(({ manual }) => manual);
  }

  const fetchAsset = (id, range, signal) => github.asset(id.slice('github:'.length), range, signal);

  function validateAsset(response, size, range) {
    const length = range ? range.end - range.start + 1 : size;
    const contentRange = range ? `bytes ${range.start}-${range.end}/${size}` : null;
    const type = response.headers.get('content-type') ?? '';
    const encoding = response.headers.get('content-encoding');
    const contentLength = response.headers.get('content-length');
    if (!response.body || response.status !== (range ? 206 : 200)
      || (contentLength !== null && Number(contentLength) !== length)
      || (range && response.headers.get('content-range') !== contentRange)
      || (encoding && encoding !== 'identity') || /json|text\/html/iu.test(type)) {
      throw new Error('GitHub did not return the requested PDF bytes.');
    }
    return { length, contentRange };
  }

  function cachePath(asset) {
    return cacheDirectory && asset.digest ? join(cacheDirectory, `${asset.digest}.pdf`) : null;
  }

  async function download(asset, path, job) {
    const existing = await lstat(path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (existing?.isFile() && existing.size === asset.size) {
      if (job) job.received = asset.size;
      return;
    }
    await mkdir(cacheDirectory, { recursive: true });
    const temporary = `${path}.${randomUUID()}.part`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15 * 60_000).unref();
    let response;
    try {
      response = await fetchAsset(asset.manual.id, undefined, controller.signal);
      validateAsset(response, asset.size);
      const hash = createHash('sha256');
      let bytes = 0;
      const verify = new Transform({
        transform(chunk, _encoding, callback) {
          bytes += chunk.length;
          if (bytes > asset.size) {
            callback(new Error('PDF download exceeds the expected size.'));
            return;
          }
          if (job) job.received = bytes;
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      await pipeline(response.body, verify, createWriteStream(temporary, { flags: 'wx' }), { signal: controller.signal });
      if (bytes !== asset.size || hash.digest('hex') !== asset.digest) {
        throw new Error('PDF download failed checksum verification.');
      }
      await rename(temporary, path);
    } finally {
      clearTimeout(timeout);
      controller.abort();
      if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {});
      await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }

  async function cache(id) {
    if (!cacheDirectory) return;
    const asset = (await readCatalog()).get(id);
    const path = asset && cachePath(asset);
    if (!path) return;
    if (!downloads.has(path)) {
      const job = downloadTail.then(() => download(asset, path)).finally(() => downloads.delete(path));
      downloads.set(path, job);
      downloadTail = job.catch(() => {});
    }
    await downloads.get(path);
  }

  async function isCached(asset) {
    const path = cachePath(asset);
    if (!path) return false;
    const info = await lstat(path).catch(() => null);
    return Boolean(info?.isFile() && info.size === asset.size);
  }

  async function startDownload(id) {
    if (!cacheDirectory) throw new Error('Manual cache folder is unavailable.');
    const asset = (await readCatalog()).get(id);
    if (!asset) throw new Error('Unknown manual.');
    const path = cachePath(asset);
    if (!path) throw new Error('This manual does not publish a checksum for offline caching.');
    if (jobs.get(id)?.phase) return;
    if (await isCached(asset)) return;
    const job = { phase: 'downloading', received: 0, total: asset.size, error: '' };
    jobs.set(id, job);
    const promise = downloadTail
      .then(() => download(asset, path, job))
      .then(() => { jobs.delete(id); }, error => {
        job.error = error.code ? 'Manual download failed. Try again.' : error.message;
        job.phase = '';
      })
      .finally(() => downloads.delete(path));
    downloads.set(path, promise);
    downloadTail = promise.catch(() => {});
  }

  async function listDetailed(localDirectory) {
    const entries = new Map();
    if (localDirectory) {
      let files = [];
      try { files = await readdir(localDirectory, { withFileTypes: true }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      for (const file of files) {
        const manual = file.isFile() && manualFromFilename(file.name);
        if (!manual) continue;
        const stat = await lstat(join(localDirectory, file.name)).catch(() => null);
        entries.set(manual.id, {
          id: manual.id,
          airline: manual.airline || '',
          aircraft: manual.aircraft || '',
          type: manual.type || '',
          title: manual.title || '',
          size: stat?.size ?? 0,
          source: 'local',
          cached: true,
          action: '',
          phase: '',
          received: 0,
          total: 0,
          error: '',
        });
      }
    }
    let assets, catalogAvailable = false;
    try {
      assets = await readCatalog();
      catalogAvailable = true;
    } catch { /* Local manuals remain visible if GitHub is temporarily unreachable. */ }
    if (assets) {
      for (const [id, asset] of assets.entries()) {
        const manual = asset.manual;
        const cached = await isCached(asset);
        const canCache = Boolean(cachePath(asset));
        const job = jobs.get(id);
        const key = manual.bookmarkId ?? id;
        entries.set(key, {
          id,
          airline: manual.airline || '',
          aircraft: manual.aircraft || '',
          type: manual.type || '',
          title: manual.title || '',
          size: asset.size,
          source: 'cloud',
          cached,
          action: !cached && canCache ? 'Download' : '',
          phase: job?.phase ?? '',
          received: job?.received ?? 0,
          total: job?.total ?? 0,
          error: job?.error ?? '',
        });
      }
    }
    const manuals = [...entries.values()];
    manuals.sort((a, b) => a.aircraft.localeCompare(b.aircraft)
      || a.airline.localeCompare(b.airline)
      || a.type.localeCompare(b.type)
      || a.title.localeCompare(b.title));
    return { manuals, catalogAvailable };
  }

  async function serve(req, res, id, headers) {
    const asset = (await readCatalog()).get(id);
    if (!asset) { res.writeHead(404, headers).end(); return; }
    const path = cachePath(asset);
    if (path && await serveManualFile(req, res, path, { ...headers, 'X-AkiEFB-PDF-Cache': 'hit' }, asset.size)) return;
    const { size } = asset;
    const pdfHeaders = { ...headers, 'Content-Type': 'application/pdf', 'Accept-Ranges': 'bytes' };
    if (req.method === 'HEAD') {
      res.writeHead(200, { ...pdfHeaders, 'Content-Length': size }).end();
      return;
    }
    const range = req.headers.range && !req.headers['if-range'] ? byteRange(req.headers.range, size) : undefined;
    if (range === null) {
      res.writeHead(416, { ...pdfHeaders, 'Content-Range': `bytes */${size}` }).end();
      return;
    }
    const abort = new AbortController();
    const onClose = () => abort.abort();
    res.once('close', onClose);
    const timeout = setTimeout(onClose, 20_000);
    let upstream;
    try {
      upstream = await fetchAsset(id, range, abort.signal);
      clearTimeout(timeout);
      if ([401, 403, 404].includes(upstream.status)) {
        res.writeHead(upstream.status, headers).end();
        return;
      }
      const { length, contentRange } = validateAsset(upstream, size, range);
      if (contentRange) pdfHeaders['Content-Range'] = contentRange;
      pdfHeaders['Content-Length'] = length;
      res.strictContentLength = true;
      res.writeHead(upstream.status, pdfHeaders);
      await pipeline(upstream.body, res);
    } catch {
      if (!res.destroyed && !res.headersSent) res.writeHead(502, headers).end();
    } finally {
      clearTimeout(timeout);
      res.off('close', onClose);
      abort.abort();
      if (upstream?.body && !upstream.body.locked) await upstream.body.cancel().catch(() => {});
    }
  }

  function clearCatalog() {
    catalog = null;
    expires = 0;
  }

  return { list, listDetailed, serve, cache, startDownload, clearCatalog };
}
