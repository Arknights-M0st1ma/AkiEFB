import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, createReadStream, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

const DAY = 24 * 60 * 60 * 1000;
const MAX_BYTES = 73 * 1024 * 1024;
const MAGIC = Buffer.from('AKC1');
const digest = value => createHash('sha256').update(value).digest('hex');

function accounts(dir) {
  if (!dir) throw new Error('Missing storage directory.');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, 'accounts.sqlite'));
  db.exec(`PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      inviteHash TEXT UNIQUE,
      expiresAt INTEGER NOT NULL,
      tokenHash TEXT UNIQUE,
      activatedAt INTEGER,
      revokedAt INTEGER
    ) STRICT`);
  return db;
}

function invite(db, ttlMs) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > 30 * DAY) throw new Error('Invalid expiry.');
  const code = randomBytes(24).toString('base64url');
  const id = randomUUID();
  const expiresAt = Date.now() + ttlMs;
  db.prepare('INSERT INTO accounts (id, inviteHash, expiresAt) VALUES (?, ?, ?)').run(id, digest(code), expiresAt);
  return { id, code, expiresAt };
}

export async function issueInvite(dir, { ttlMs = DAY } = {}) {
  const db = accounts(dir);
  try { return invite(db, ttlMs).code; }
  finally { db.close(); }
}

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

async function receive(req, maxBytes, consume) {
  if (Number(req.headers['content-length']) > maxBytes) throw new RequestError(413, 'Request too large.');
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (size + chunk.length > maxBytes) throw new RequestError(413, 'Request too large.');
    await consume(chunk, size);
    size += chunk.length;
  }
  return size;
}

async function activationCode(req) {
  const chunks = [];
  await receive(req, 1024, chunk => chunks.push(chunk));
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* Invalid below. */ }
  if (typeof body?.code !== 'string' || Object.keys(body).length !== 1 || !/^[A-Za-z0-9_-]{32}$/u.test(body.code)) {
    throw new RequestError(400, 'Invalid invitation format.');
  }
  return body.code;
}

async function receiveBackup(req, temp, maxBytes) {
  const hash = createHash('sha256');
  const file = await open(temp, 'wx', 0o600);
  try {
    const size = await receive(req, maxBytes, async (chunk, offset) => {
      if (offset < MAGIC.length) {
        const prefix = chunk.subarray(0, MAGIC.length - offset);
        if (!prefix.equals(MAGIC.subarray(offset, offset + prefix.length))) throw new RequestError(400, 'Expected AKC1.');
      }
      hash.update(chunk);
      await file.writeFile(chunk);
    });
    // Header, 12-byte IV, 16-byte tag and at least one ciphertext byte.
    if (size <= 32) throw new RequestError(400, 'Incomplete AKC1 backup.');
    await file.sync();
    return { id: hash.digest('hex'), size };
  } finally { await file.close(); }
}

const filename = ({ id, createdAt }) => `${createdAt}-${id}.akc`;

// The timestamp and digest in each published filename are the index. Only
// complete, atomically renamed files are visible, including after a restart.
function history(folder, keep, prune = false) {
  let files;
  try { files = readdirSync(folder, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const versions = [];
  const entries = [];
  for (const file of files) {
    if (!file.isFile()) continue;
    const match = /^(\d{13})-([0-9a-f]{64})\.akc$/u.exec(file.name);
    if (match) entries.push({ id: match[2], createdAt: Number(match[1]) });
    else if (prune && /^\.upload-[0-9a-f-]{36}\.part$/u.test(file.name)) {
      const path = join(folder, file.name);
      // A concurrent rejected request can already have removed its part.
      const stat = statSync(path, { throwIfNoEntry: false });
      if (stat && Date.now() - stat.mtimeMs > DAY) unlinkSync(path);
    }
  }
  for (const entry of entries.sort((a, b) => b.createdAt - a.createdAt)) {
    const path = join(folder, filename(entry));
    if (versions.length < keep && !versions.some(v => v.id === entry.id)) {
      versions.push({ ...entry, size: statSync(path).size });
    } else if (prune) unlinkSync(path);
  }
  return versions;
}

// One service process owns this directory. No await between checking the
// latest digest and publishing the next one, even for simultaneous uploads.
function publish(folder, temp, backup, previous, keep) {
  const [latest] = history(folder, keep, true);
  if (backup.id === latest?.id) return { status: 200, version: latest };
  if ((latest?.id ?? 'none') !== previous) throw new RequestError(409, 'A newer backup exists.');
  const version = { ...backup, createdAt: Math.max(Date.now(), (latest?.createdAt ?? 0) + 1) };
  renameSync(temp, join(folder, filename(version)));
  if (process.platform === 'linux') {
    const fd = openSync(folder, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }
  history(folder, keep, true);
  return { status: 201, version };
}

export function createCloudServer({ dir, keep = 5, maxBytes = MAX_BYTES, maxUploads = 2 }) {
  if (![keep, maxBytes, maxUploads].every(n => Number.isSafeInteger(n) && n > 0) || maxBytes > MAX_BYTES) {
    throw new Error('Invalid storage limits.');
  }
  const db = accounts(dir);
  const activate = db.prepare(`UPDATE accounts SET inviteHash = NULL, tokenHash = ?, activatedAt = ?
    WHERE inviteHash = ? AND expiresAt > ? AND revokedAt IS NULL
      AND NOT EXISTS (SELECT 1 FROM accounts WHERE tokenHash = ?)`);
  const account = db.prepare('SELECT id FROM accounts WHERE tokenHash = ? AND revokedAt IS NULL');
  let uploads = 0;

  async function handle(req, res) {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/iu.exec(req.headers.authorization)?.[1];
    if (!token || req.headersDistinct.authorization.length !== 1
        || Buffer.from(token, 'base64url').toString('base64url') !== token) {
      throw new RequestError(401, 'Authorization required.');
    }
    const key = digest(token);
    const type = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
    if (req.url === '/v1/activate' && req.method === 'POST') {
      if (type !== 'application/json') throw new RequestError(415, 'Expected JSON.');
      const code = await activationCode(req);
      const now = Date.now();
      if (!activate.run(key, now, digest(code), now, key).changes) {
        throw new RequestError(403, 'Invitation unavailable or expired.');
      }
      return json(res, 201, { activated: true });
    }
    const owner = account.get(key);
    if (!owner) throw new RequestError(401, 'Authorization required.');
    const folder = join(dir, owner.id);
    if (req.method === 'GET' && req.url === '/v1/backups') {
      return json(res, 200, { versions: history(folder, keep) });
    }
    const id = /^\/v1\/backups\/([0-9a-f]{64})$/u.exec(req.url)?.[1];
    if (req.method === 'GET' && id) {
      const entry = history(folder, keep).find(v => v.id === id);
      if (!entry) throw new RequestError(404, 'Backup not found.');
      const path = join(folder, filename(entry));
      const stream = createReadStream(path, { fd: openSync(path, 'r') });
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': entry.size });
      return pipeline(stream, res);
    }
    if (req.method !== 'PUT' || req.url !== '/v1/backups') throw new RequestError(404, 'Not found.');
    if (type !== 'application/octet-stream') throw new RequestError(415, 'Expected an encrypted backup.');
    const previous = req.headers['x-akiefb-previous'];
    if (!/^(?:none|[0-9a-f]{64})$/u.test(previous)) throw new RequestError(400, 'Previous backup ID required.');
    if (uploads >= maxUploads) throw new RequestError(429, 'Upload busy. Retry later.');
    const temp = join(folder, '.upload-' + randomUUID() + '.part');
    uploads++;
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const backup = await receiveBackup(req, temp, maxBytes);
      if (!account.get(key)) throw new RequestError(401, 'Authorization revoked.');
      const { status, version } = publish(folder, temp, backup, previous, keep);
      json(res, status, version);
    } finally {
      uploads--;
      await rm(temp, { force: true });
    }
  }

  const server = createServer({
    requestTimeout: 180_000, headersTimeout: 10_000, keepAliveTimeout: 5000, maxHeaderSize: 8192,
  }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    handle(req, res).catch(error => {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (!req.complete) res.setHeader('Connection', 'close');
      if (error instanceof RequestError) return json(res, error.status, { error: error.message });
      json(res, 500, { error: 'Storage unavailable.' });
    });
  });
  server.maxConnections = 32;
  server.setTimeout(30_000);
  server.once('close', () => db.close());
  return server;
}

function main([command, dir, arg]) {
  process.umask(0o077);
  if (!dir || !['serve', 'invite', 'list', 'revoke'].includes(command)) {
    console.error('Usage: node cloud/server.mjs serve DIR [port] | invite DIR [hours] | list DIR | revoke DIR id');
    process.exitCode = 1;
    return;
  }
  if (command === 'serve') {
    const port = Number(arg ?? 8787);
    const server = createCloudServer({ dir });
    server.on('error', () => { console.error('Cloud listener unavailable.'); process.exitCode = 1; });
    server.listen(port, '127.0.0.1', () => console.log('Cloud listening on 127.0.0.1:' + server.address().port));
    return;
  }
  const db = accounts(dir);
  try {
    if (command === 'invite') console.log(JSON.stringify(invite(db, Number(arg ?? 24) * 3600000)));
    if (command === 'list') {
      console.log(JSON.stringify(db.prepare('SELECT id, expiresAt, activatedAt, revokedAt FROM accounts').all()));
    }
    if (command === 'revoke') {
      const result = db.prepare('UPDATE accounts SET revokedAt = ?, inviteHash = NULL WHERE id = ? AND revokedAt IS NULL')
        .run(Date.now(), arg);
      if (!result.changes) throw new Error('Unknown or revoked account.');
      console.log('Revoked.');
    }
  } finally { db.close(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(process.argv.slice(2)); }
  catch { console.error('Check the command, account ID and data directory.'); process.exitCode = 1; }
}
