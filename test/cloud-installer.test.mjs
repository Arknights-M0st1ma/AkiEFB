import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { makeInstaller } from '../cloud/build-installer.mjs';
import { configurePC } from '../cloud/setup-pc.mjs';

test('Workbench upload embeds exactly the checked server and only publishes to loopback', async () => {
  const read = name => readFile(new URL('../cloud/' + name, import.meta.url), 'utf8');
  const template = await read('install-docker.sh');
  const source = await read('server.mjs');
  const windows = text => text.replace(/\r?\n/gu, '\r\n');
  const installer = makeInstaller(windows(template), windows(source));
  assert.equal(installer, makeInstaller(template, source));
  assert.ok(!installer.includes('\r'));
  const embedded = installer.split("<<'AKIEFB_NODE_SOURCE'\n")[1].split('\nAKIEFB_NODE_SOURCE\n')[0] + '\n';
  assert.equal(embedded, source.replace(/\r\n/gu, '\n').trimEnd() + '\n');
  assert.ok(installer.includes('digest=' + createHash('sha256').update(embedded).digest('hex') + '\n'));
  assert.deepEqual(installer.match(/--publish \S+/gu), ['--publish 127.0.0.1:8787:8787']);
  assert.throws(() => makeInstaller(template, 'AKIEFB_NODE_SOURCE'), /delimiter/u);
});

test('the operator PC verifies HTTPS anonymously and refuses to replace an existing destination', async t => {
  const root = await mkdtemp(join(tmpdir(), 'akiefb-cloud-setup-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, '.local', 'cloud-url.txt');
  const ip = '192.0.2.8';
  const seen = [];
  const request = async (url, options) => {
    seen.push([url, options]);
    return Response.json({ error: 'Authorization required.' }, { status: 401 });
  };
  await assert.rejects(configurePC(ip + '/v1', root, request), /IPv4/u);
  for (const response of [new Response(), new Response('denied', { status: 401 }), new Response('x'.repeat(1025), { status: 401 })]) {
    await assert.rejects(configurePC(ip, root, async () => response), /verify/u);
  }
  await assert.rejects(configurePC(ip, root, async () => { throw new Error('certificate'); }), /verify/u);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  await configurePC(ip, root, request);
  await configurePC(ip, root, request);
  await assert.rejects(configurePC('192.0.2.9', root, request), /already configured/u);
  assert.equal(await readFile(file, 'utf8'), 'https://' + ip + '\n');
  assert.equal(seen.length, 2);
  for (const [url, options] of seen) {
    assert.equal(url, 'https://' + ip + '/v1/backups');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.ok(!options.headers && !options.body);
  }
});
