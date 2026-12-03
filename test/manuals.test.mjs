import { once } from 'node:events';
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serveManuals } from '../src/manuals.mjs';

test('manual catalog and PDF byte ranges', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'akiefb-manuals-'));
  const name = 'CES A350 FCTM.pdf';
  await writeFile(join(directory, name), '%PDF-data!');
  await writeFile(join(directory, 'private.pdf'), 'not cataloged');
  await mkdir(join(directory, 'CES A350 SOP.pdf'));
  let cloud;
  const server = createServer((req, res) => {
    serveManuals(req, res, new URL(req.url, 'http://localhost').pathname, directory, cloud).catch(() => res.destroy());
  });
  server.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await unlink(join(directory, name));
    await unlink(join(directory, 'private.pdf'));
    await rmdir(join(directory, 'CES A350 SOP.pdf'));
    await rmdir(directory);
  });
  await once(server, 'listening');
  const catalog = `http://127.0.0.1:${server.address().port}/api/manuals`;
  const pdf = `${catalog}/${encodeURIComponent(name)}`;
  assert.deepEqual(await (await fetch(catalog)).json(), [{ id: name, airline: 'CES', aircraft: 'A350', type: 'FCTM' }]);

  let response = await fetch(pdf, { method: 'HEAD', headers: { Range: 'bytes=0-3' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-length'), '10');
  assert.equal(response.headers.get('accept-ranges'), 'bytes');

  for (const [range, contentRange, body] of [
    ['bytes=0-3', 'bytes 0-3/10', '%PDF'],
    ['bytes=5-', 'bytes 5-9/10', 'data!'],
    ['bytes=-2', 'bytes 8-9/10', 'a!'],
    ['bytes=9-999', 'bytes 9-9/10', '!'],
  ]) {
    response = await fetch(pdf, { headers: { Range: range } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), contentRange);
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    assert.equal(await response.text(), body);
  }

  response = await fetch(pdf, { headers: { Range: 'bytes=10-' } });
  assert.equal(response.status, 416);
  assert.equal(response.headers.get('content-range'), 'bytes */10');
  assert.equal((await fetch(`${catalog}/private.pdf`)).status, 404);
  assert.equal((await fetch(`${catalog}/%2e%2e%2f${encodeURIComponent(name)}`)).status, 404);
  assert.equal((await fetch(`${catalog}/${encodeURIComponent('CES A350 SOP.pdf')}`)).status, 404);

  const cloudManual = { id: 'github:42', bookmarkId: name, airline: 'CES', aircraft: 'A350', type: 'FCTM' };
  cloud = { list: async () => [cloudManual] };
  assert.deepEqual(await (await fetch(catalog)).json(), [cloudManual]);
});
