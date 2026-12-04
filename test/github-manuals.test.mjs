import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createGitHubManuals } from '../src/github-manuals.mjs';
import { serveManuals } from '../src/manuals.mjs';

test('GitHub manual catalog stays lightweight and PDF ranges follow a private asset redirect', async t => {
  const calls = [];
  let ignoreRange = false;
  const cloud = createGitHubManuals({
    token: () => 'mock-user-token',
    tag: 'pdf-range-test',
    fetcher: async (url, { headers }) => {
      const parsed = new URL(url);
      calls.push({ host: parsed.hostname, range: headers.Range, authorization: headers.Authorization });
      if (parsed.pathname.endsWith('/tags/pdf-range-test')) return Response.json({ assets: [
        { id: 7, name: 'AkiEFB-PDF-Range-Test.pdf', state: 'uploaded', size: 10 },
        { id: 8, name: 'private.txt', state: 'uploaded', size: 10 },
      ] });
      if (parsed.pathname.endsWith('/assets/7')) {
        return Response.redirect('https://release-assets.githubusercontent.com/example?signature=private', 302);
      }
      if (ignoreRange) return new Response('%PDF-data!', { headers: { 'Content-Type': 'application/octet-stream' } });
      return new Response('data!', { status: 206, headers: {
        'Content-Length': '5', 'Content-Range': 'bytes 5-9/10', 'Content-Type': 'application/octet-stream',
      } });
    },
  });
  const server = createServer((req, res) => {
    void cloud.serve(req, res, req.url.slice(1), { 'Cache-Control': 'no-store' });
  }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await cloud.list(), [{ id: 'github:7', title: 'AkiEFB PDF Range Test', aircraft: 'Test', type: 'PDF', airline: '' }]);
  const metadata = await fetch(root + '/github:7', { method: 'HEAD' });
  assert.equal(metadata.headers.get('content-length'), '10');
  assert.equal(calls.length, 1);
  assert.equal((await fetch(root + '/github:8')).status, 404);
  const partial = await fetch(root + '/github:7', { headers: { Range: 'bytes=-5' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), 'bytes 5-9/10');
  assert.equal(await partial.text(), 'data!');
  assert.deepEqual(calls.slice(1), [
    { host: 'api.github.com', range: 'bytes=5-9', authorization: 'Bearer mock-user-token' },
    { host: 'release-assets.githubusercontent.com', range: 'bytes=5-9', authorization: undefined },
  ]);
  ignoreRange = true;
  assert.equal((await fetch(root + '/github:7', { headers: { Range: 'bytes=-5' } })).status, 502);
});

test('an unpublished Release does not expose the test PDF', async () => {
  const cloud = createGitHubManuals({ token: () => 'mock-user-token', fetcher: async () => new Response(null, { status: 404 }) });
  assert.deepEqual(await cloud.list(), []);
});

test('the published manuals Release takes priority and uses GitHub labels for normalized filenames', async () => {
  const tags = [];
  const cloud = createGitHubManuals({
    token: () => 'mock-reader',
    fetcher: async url => {
      tags.push(new URL(url).pathname.split('/').at(-1));
      return Response.json({ assets: [
        { id: 13, name: 'CES.A350.SOP.pdf', label: 'CES A350 SOP.pdf', state: 'uploaded', size: 100 },
        { id: 14, name: 'data.zip', label: 'CES B737 SOP.pdf', state: 'uploaded', size: 100 },
      ] });
    },
  });
  assert.deepEqual(await cloud.list(), [
    { id: 'github:13', bookmarkId: 'CES A350 SOP.pdf', airline: 'CES', aircraft: 'A350', type: 'SOP' },
  ]);
  assert.deepEqual(tags, ['manuals']);
});

test('a downloaded PDF is reused from disk only after its full length and SHA-256 match', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'akiefb-pdf-cache-'));
  const bytes = '%PDF-data!';
  const digest = createHash('sha256').update(bytes).digest('hex');
  let downloads = 0;
  let body = '%PDF-bad!!';
  const options = {
    token: () => 'mock-reader',
    cacheDirectory: directory,
    fetcher: async url => {
      if (url.endsWith('/tags/manuals')) return Response.json({ assets: [
        { id: 42, name: 'CES A350 SOP.pdf', state: 'uploaded', size: bytes.length, digest: `sha256:${digest}` },
      ] });
      downloads++;
      return new Response(body);
    },
  };
  let cloud = createGitHubManuals(options);
  await assert.rejects(cloud.cache('github:42'), /checksum/);
  assert.deepEqual(await readdir(directory), []);

  body = bytes;
  await Promise.all([cloud.cache('github:42'), cloud.cache('github:42')]);
  assert.equal(downloads, 2);
  assert.deepEqual(await readdir(directory), [`${digest}.pdf`]);

  // A new service instance can use the verified file without contacting the asset endpoint.
  cloud = createGitHubManuals(options);
  const server = createServer((req, res) => {
    serveManuals(req, res, req.url, directory, cloud).catch(() => res.destroy());
  }).listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await unlink(join(directory, `${digest}.pdf`));
    await rmdir(directory);
  });
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}/api/manuals/github%3A42`;
  const cached = await fetch(root, { headers: { Range: 'bytes=-5' } });
  assert.equal(cached.status, 206);
  assert.equal(cached.headers.get('x-akiefb-pdf-cache'), 'hit');
  assert.equal(await cached.text(), 'data!');
  assert.equal((await fetch(root + '/cache', { method: 'POST' })).status, 403);
  assert.equal(downloads, 2);
});

test('listDetailed and startDownload manage Bridge manuals catalog and verified caching', async t => {
  const root = await mkdtemp(join(tmpdir(), 'akiefb-manuals-bridge-'));
  const localDir = join(root, 'local');
  const cacheDir = join(root, 'cache');
  const bytes = '%PDF-1.7 bridge manual test';
  const digest = createHash('sha256').update(bytes).digest('hex');
  await mkdir(localDir, { recursive: true });
  await writeFile(join(localDir, 'ANA B777 QRH.pdf'), '%PDF-local-qrh');
  t.after(() => rm(root, { recursive: true, force: true }));

  const cloud = createGitHubManuals({
    token: () => 'mock-reader',
    cacheDirectory: cacheDir,
    fetcher: async url => {
      if (url.endsWith('/tags/manuals')) {
        return Response.json({
          assets: [
            { id: 42, name: 'JAL B787 FCOM.pdf', state: 'uploaded', size: bytes.length, digest: `sha256:${digest}` },
            { id: 43, name: 'CES A350 SOP.pdf', state: 'uploaded', size: 12 },
          ],
        });
      }
      if (url.endsWith('/assets/42')) return new Response(bytes);
      return new Response(null, { status: 404 });
    },
  });

  const before = await cloud.listDetailed(localDir);
  assert.equal(before.catalogAvailable, true);
  assert.equal(before.manuals.length, 3);
  const localItem = before.manuals.find(m => m.id === 'ANA B777 QRH.pdf');
  assert.equal(localItem.airline, 'ANA');
  assert.equal(localItem.source, 'local');
  assert.equal(localItem.cached, true);
  assert.equal(localItem.action, '');

  const cloudItem = before.manuals.find(m => m.id === 'github:42');
  assert.equal(cloudItem.airline, 'JAL');
  assert.equal(cloudItem.source, 'cloud');
  assert.equal(cloudItem.cached, false);
  assert.equal(cloudItem.action, 'Download');

  const noDigestItem = before.manuals.find(m => m.id === 'github:43');
  assert.equal(noDigestItem.airline, 'CES');
  assert.equal(noDigestItem.action, '');

  await assert.rejects(cloud.startDownload('github:999'), /Unknown manual/);
  await assert.rejects(cloud.startDownload('github:43'), /checksum/);

  await cloud.startDownload('github:42');
  // Wait briefly for the background download job to finish writing & verifying.
  let after;
  for (let i = 0; i < 40; i++) {
    after = await cloud.listDetailed(localDir);
    const entry = after.manuals.find(m => m.id === 'github:42');
    if (entry.cached) break;
    await new Promise(r => setTimeout(r, 25));
  }
  const doneEntry = after.manuals.find(m => m.id === 'github:42');
  assert.equal(doneEntry.cached, true);
  assert.equal(doneEntry.action, '');
  assert.equal(doneEntry.error, '');
  assert.deepEqual(await readdir(cacheDir), [`${digest}.pdf`]);
});
