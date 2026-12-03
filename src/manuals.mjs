import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const filenamePattern = /^([A-Z]{3}) ([A-Z0-9]+(?:-[A-Z0-9]+)*) ([A-Z][A-Z0-9]{1,11})\.pdf$/iu;

export function manualFromFilename(filename) {
  if (typeof filename !== 'string') return null;
  const match = filenamePattern.exec(filename);
  if (!match) return null;
  const [, airline, aircraft, type] = match;
  return { id: filename, airline: airline.toUpperCase(), aircraft: aircraft.toUpperCase(), type: type.toUpperCase() };
}

export function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header);
  if (!match || (!match[1] && !match[2]) || !size) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? { start, end } : null;
}

export async function serveManuals(req, res, pathname, directory, cloud, cloudStatus) {
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const localPath = pathname.slice('/api/manuals/'.length);
  const cacheRequest = /^github(?::|%3A)(\d+)\/cache$/iu.exec(localPath);
  if (req.method === 'POST' && cloud && cacheRequest) {
    if (req.headers.origin !== `http://${req.headers.host}`) {
      res.writeHead(403, headers).end();
      return;
    }
    void cloud.cache(`github:${cacheRequest[1]}`).catch(() => {});
    res.writeHead(202, headers).end();
    return;
  }
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(405, { ...headers, Allow: 'GET, HEAD' }).end();
    return;
  }
  if (pathname === '/api/manuals') {
    if (cloudStatus) headers['X-AkiEFB-Cloud-Manuals'] = cloudStatus;
    let files = [];
    try {
      files = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const catalog = new Map();
    for (const file of files) {
      const manual = file.isFile() && manualFromFilename(file.name);
      if (manual) catalog.set(manual.id, manual);
    }
    if (cloud) {
      try {
        for (const manual of await cloud.list()) catalog.set(manual.bookmarkId ?? manual.id, manual);
      }
      catch { headers['X-AkiEFB-Cloud-Manuals'] = 'unavailable'; }
    }
    const manuals = [...catalog.values()];
    manuals.sort((a, b) => a.aircraft.localeCompare(b.aircraft) || a.airline.localeCompare(b.airline) || a.type.localeCompare(b.type));
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(manuals));
    return;
  }

  let filename;
  try {
    filename = decodeURIComponent(localPath);
  } catch {
    res.writeHead(400, headers).end();
    return;
  }
  if (/^github:\d+$/u.test(filename)) {
    if (!cloud) res.writeHead(404, headers).end();
    else await cloud.serve(req, res, filename, headers);
    return;
  }
  if (!filenamePattern.test(filename)) {
    res.writeHead(404, headers).end();
    return;
  }
  if (!await serveManualFile(req, res, join(directory, filename), headers)) {
    res.writeHead(404, headers).end();
  }
}

export async function serveManualFile(req, res, path, headers, expectedSize) {
  let file;
  try {
    if (!(await lstat(path)).isFile()) return false;
    file = await open(path, 'r');
    const { size } = await file.stat();
    if (expectedSize !== undefined && size !== expectedSize) return false;
    const pdfHeaders = { ...headers, 'Content-Type': 'application/pdf', 'Accept-Ranges': 'bytes' };
    // A range validator requires a full response when no validator is available.
    const range = req.method === 'GET' && req.headers.range && !req.headers['if-range']
      ? byteRange(req.headers.range, size) : undefined;
    if (range === null) {
      res.writeHead(416, { ...pdfHeaders, 'Content-Range': `bytes */${size}` }).end();
      return true;
    }
    if (range) pdfHeaders['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
    pdfHeaders['Content-Length'] = range ? range.end - range.start + 1 : size;
    res.writeHead(range ? 206 : 200, pdfHeaders);
    if (req.method === 'HEAD') res.end();
    else await pipeline(file.createReadStream({ ...range, autoClose: false }), res);
    return true;
  } catch (error) {
    if (res.destroyed) return true;
    if (error.code !== 'ENOENT') throw error;
    return false;
  } finally {
    await file?.close();
  }
}
