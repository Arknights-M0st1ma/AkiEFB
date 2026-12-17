import { createHash } from 'node:crypto';

const maxCiphertext = 73 * 1024 * 1024;
const digestPattern = /^[a-f0-9]{64}$/u;
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export class CloudError extends Error {
  constructor(message, status = 400, retry = false) {
    super(message);
    this.status = status;
    this.retry = retry;
  }
}

// This address comes only from the installation. Neither a browser nor an
// imported backup can supply a destination for a user's bearer credential.
export function cloudOrigin(value) {
  if (!value) return '';
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new CloudError('Cloud requires a trusted HTTPS origin.');
  }
  return url.origin;
}

function checkReceipt(entry) {
  if (typeof entry?.id !== 'string' || !digestPattern.test(entry.id)
      || !Number.isSafeInteger(entry.createdAt) || entry.createdAt <= 0 || entry.createdAt > 8640000000000000
      || !Number.isSafeInteger(entry.size) || entry.size <= 32 || entry.size > maxCiphertext) {
    throw new CloudError('Invalid cloud receipt.');
  }
  return { id: entry.id, size: entry.size, createdAt: entry.createdAt };
}

async function readResponse(response, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw new CloudError('Cloud response exceeded the size limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export function createCloudTransport(origin, fetcher = fetch) {
  async function request(token, route, signal, { method = 'GET', body, headers = {}, binary = false } = {}) {
    const deadline = AbortSignal.timeout(binary || method === 'PUT' ? 120_000 : 15_000);
    try {
      const response = await fetcher(origin + '/v1/' + route, {
        method, body, signal: AbortSignal.any([signal, deadline]), redirect: 'error',
        headers: { Authorization: 'Bearer ' + token, ...headers },
      });
      if (!response.ok) {
        await response.body?.cancel();
        const status = response.status;
        if (status === 409) throw new CloudError('Another PC uploaded a newer version. Review the history, then disconnect and reconnect before uploading.', 409);
        if (status === 401) throw new CloudError('Access denied. Check the recovery key or contact the operator.', 401);
        if (status === 403) throw new CloudError('Activation code rejected or expired.', 403);
        if (status === 404) throw new CloudError('This backup is no longer available.', 404);
        if (status === 413) throw new CloudError('Backup exceeds the server size limit.', 413);
        throw new CloudError('Cloud request failed (HTTP ' + status + ').', 502, status === 429 || status >= 500);
      }
      const bytes = await readResponse(response, binary ? maxCiphertext : 64 * 1024);
      if (binary) return bytes;
      try { return JSON.parse(bytes.toString('utf8')); }
      catch { throw new CloudError('Invalid cloud response.'); }
    } catch (error) {
      if (error instanceof CloudError) throw error;
      if (signal.aborted) throw new CloudError('Cloud operation cancelled.');
      throw new CloudError(deadline.aborted ? 'Cloud request timed out.' : 'Cannot reach the cloud service.', 503, true);
    }
  }

  return {
    async activate(token, code, signal) {
      if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{32}$/u.test(code)) throw new CloudError('Enter a valid activation code.');
      const response = await request(token, 'activate', signal, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      });
      if (response?.activated !== true) throw new CloudError('Activation was not confirmed. Try connecting with your recovery key.');
    },
    async versions(token, signal) {
      const result = await request(token, 'backups', signal);
      if (!Array.isArray(result?.versions)) throw new CloudError('Invalid version history.');
      return result.versions.map(checkReceipt);
    },
    async upload(token, bytes, previous, signal) {
      const entry = checkReceipt(await request(token, 'backups', signal, {
        method: 'PUT', body: bytes, headers: {
          'Content-Type': 'application/octet-stream', 'X-AkiEFB-Previous': previous ?? 'none',
        },
      }));
      if (entry.id !== sha256(bytes) || entry.size !== bytes.length) throw new CloudError('Server did not confirm the uploaded file.');
      return entry;
    },
    async download(token, id, signal) {
      if (typeof id !== 'string' || !digestPattern.test(id)) throw new CloudError('Select a backup version.');
      const bytes = await request(token, 'backups/' + id, signal, { binary: true });
      if (sha256(bytes) !== id) throw new CloudError('The downloaded file does not match this version.');
      return bytes;
    },
  };
}
