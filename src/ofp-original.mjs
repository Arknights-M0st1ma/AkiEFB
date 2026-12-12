import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const MAX_HTML = 4 * 1024 * 1024, MAX_PDF = 24 * 1024 * 1024;
const isPdfUrl = url => typeof url === 'string'
  && /^https:\/\/(?:www\.)?simbrief\.com\/ofp\/flightplans\/(?!latest\.pdf$)[a-z0-9_-][a-z0-9_.-]{0,254}\.pdf$/iu.test(url);

// Only use the fixed document named by this release. Never look up the pilot's latest OFP.
function originalPdf(raw) {
  for (const files of [raw.files, raw.fms_downloads]) {
    const link = files?.pdf?.link;
    if (isPdfUrl(link)) return link;
    if (typeof files?.directory !== 'string' || typeof link !== 'string') continue;
    const url = files.directory.replace(/\/?$/u, '/') + link;
    if (isPdfUrl(url)) return url;
  }
  return null;
}

async function writeAtomic(path, data) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, data, { mode: 0o600 });
    await rename(temp, path);
  } finally { await rm(temp, { force: true }); }
}

async function downloadPdf(url, fetcher, timeoutMs) {
  const response = await fetcher(url, {
    redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/pdf' },
  });
  if (response.status !== 200 || response.redirected || Number(response.headers.get('content-length')) > MAX_PDF) {
    await response.body?.cancel();
    return null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_PDF) return null;
    chunks.push(chunk);
  }
  const pdf = Buffer.concat(chunks, size);
  return pdf.subarray(0, 5).equals(Buffer.from('%PDF-')) && pdf.subarray(-1024).includes('%%EOF') ? pdf : null;
}

// Keep the imported bytes outside the plan, which is also sent in flight sessions and snapshots.
export function createOfpOriginals({ dir, fetcher = fetch, timeoutMs = 8000 }) {
  const folder = join(dir, 'ofp-originals');
  const pending = new Map(), retryAt = new Map();
  const file = (key, extension) => join(folder, key + '.' + extension);

  async function capture(raw, pilotId) {
    const text = raw.text?.plan_html;
    const html = typeof text === 'string' && Buffer.byteLength(text) <= MAX_HTML && text.trim() ? text : null;
    const url = originalPdf(raw);
    if (!html && !url) return null;
    const data = JSON.stringify({ url, html });
    const key = createHash('sha256')
      .update(JSON.stringify([pilotId, raw.params?.time_generated, raw.general?.release, raw.atc?.callsign]))
      .update(data).digest('hex');
    await mkdir(folder, { recursive: true });
    await writeAtomic(file(key, 'json'), data);
    return { key, hasHtml: !!html };
  }

  async function pdfFor(key, url) {
    if (!isPdfUrl(url) || retryAt.get(key) > Date.now()) return null;
    if (!pending.has(key)) {
      const task = downloadPdf(url, fetcher, timeoutMs).then(async pdf => {
        if (!pdf) return null;
        const path = file(key, 'pdf');
        await writeAtomic(path, pdf);
        return { format: 'pdf', path, size: pdf.length };
      }).catch(() => null);
      pending.set(key, task);
      const result = await task;
      pending.delete(key);
      if (!result) retryAt.set(key, Date.now() + 60000);
      return result;
    }
    return pending.get(key);
  }

  async function read(original, format) {
    const key = original?.key;
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/u.test(key)) return null;
    if (format !== 'html') {
      const path = file(key, 'pdf');
      const stat = await lstat(path).catch(() => null);
      if (stat?.isFile() && stat.size > 0 && stat.size <= MAX_PDF) return { format: 'pdf', path, size: stat.size };
    }
    const document = await readFile(file(key, 'json'), 'utf8').then(JSON.parse).catch(() => null);
    if (!document) return null;
    if (format !== 'html') {
      const pdf = await pdfFor(key, document.url);
      if (pdf || format === 'pdf') return pdf;
    }
    return typeof document.html === 'string' ? { format: 'html', html: document.html } : null;
  }

  async function prune(keep) {
    const names = await readdir(folder).catch(() => []);
    for (const name of names) {
      const key = /^([a-f0-9]{64})\.(?:pdf|json)$/u.exec(name)?.[1];
      if (!key || keep.has(key) || pending.has(key)) continue;
      retryAt.delete(key);
      const path = join(folder, name);
      // Allow another concurrent import to finish writing its plan and updating the index.
      const stat = await lstat(path).catch(() => null);
      if (stat?.isFile() && stat.mtimeMs < Date.now() - 60000) await rm(path, { force: true });
    }
  }

  return { capture, read, prune };
}
