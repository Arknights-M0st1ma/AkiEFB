import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Cabin } from '../src/cabin.mjs';
import { createGitHubCabinPacks } from '../src/github-cabin-packs.mjs';

const id = 'jal-domestic';

test('downloads a private voice pack once, installs it, and preserves it after a failed update', {
  skip: process.platform !== 'win32', timeout: 30_000,
}, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'akiefb-cabin-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const fixture = join(temp, 'fixture');
  const root = join(temp, 'packs');
  const installed = join(root, id, 'audio', 'boarding_started.mp3');
  const audio = join(fixture, 'audio');
  await mkdir(audio, { recursive: true });
  await writeFile(join(audio, 'boarding_started.mp3'), 'first version');
  const powershell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  function zip(path, destination) {
    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      "Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:AKIEFB_TEST_VOICE_INPUT, $env:AKIEFB_TEST_VOICE_ZIP)"],
    { env: { ...process.env, AKIEFB_TEST_VOICE_INPUT: path, AKIEFB_TEST_VOICE_ZIP: destination } });
    return readFile(destination);
  }
  const valid = await zip(fixture, join(temp, 'valid.zip'));
  const invalid = await zip(audio, join(temp, 'invalid.zip'));
  await writeFile(join(audio, 'boarding_started.mp3'), 'second version');
  await writeFile(join(audio, 'music_boarding_iwill.mp3'), 'background music');
  const update = await zip(fixture, join(temp, 'update.zip'));
  let archive = valid, sent = valid, tick = 0, downloads = 0;
  const cabin = new Cabin({ root });
  const options = {
    cabin, token: () => 'mock-reader', now: () => tick,
    fetcher: async (url, { headers }) => {
      if (url.endsWith('/tags/cabin-packs')) {
        assert.equal(headers.Authorization, 'Bearer mock-reader');
        return Response.json({ draft: false, assets: [{
          id: 42, state: 'uploaded', name: `${id}.zip`, size: archive.length,
          digest: `sha256:${createHash('sha256').update(archive).digest('hex')}`,
        }] });
      }
      if (url.endsWith('/assets/42')) {
        assert.equal(headers.Authorization, 'Bearer mock-reader');
        return Response.redirect('https://release-assets.githubusercontent.com/voice-pack', 302);
      }
      assert.equal(headers.Authorization, undefined);
      downloads++;
      return new Response(sent);
    },
  };
  const cloud = createGitHubCabinPacks(options);
  const domestic = async (service = cloud) => (await service.list()).packs.find(pack => pack.id === id);
  async function settled() {
    let pack = await domestic();
    for (let attempt = 0; pack.phase && attempt < 300; attempt++) {
      await delay(25);
      pack = await domestic();
    }
    assert.equal(pack.phase, '');
    return pack;
  }
  assert.equal((await domestic()).action, 'Download');
  assert.equal(downloads, 0);
  await Promise.all([cloud.start(id), cloud.start(id)]);
  assert.equal((await settled()).action, '');
  assert.equal(downloads, 1);
  assert.deepEqual(cabin.events(), ['boarding_started']);
  assert.equal(await readFile(installed, 'utf8'), 'first version');
  assert.equal((await domestic(createGitHubCabinPacks(options))).action, '');

  archive = invalid;
  sent = Buffer.alloc(archive.length);
  tick += 20_000;
  assert.equal((await domestic()).action, 'Update');
  await cloud.start(id);
  assert.match((await settled()).error, /checksum/);
  sent = invalid;
  await cloud.start(id);
  assert.match((await settled()).error, /could not be extracted/);
  assert.equal(await readFile(installed, 'utf8'), 'first version');

  await rename(join(root, id), join(root, `.${id}.previous`));
  cloud.recover();
  assert.equal(await readFile(installed, 'utf8'), 'first version');

  sent = archive = update;
  tick += 20_000;
  assert.equal((await domestic()).action, 'Update');
  await cloud.start(id);
  assert.equal((await settled()).action, '');
  assert.equal(await readFile(installed, 'utf8'), 'second version');
  assert.equal(await readFile(join(root, id, 'audio', 'music_boarding_iwill.mp3'), 'utf8'), 'background music');
  assert.deepEqual(cabin.events(), ['boarding_started']);
});

test('shows a manually installed voice pack even when the GitHub catalog is down', async t => {
  const root = await mkdtemp(join(tmpdir(), 'akiefb-cabin-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cabin = new Cabin({ root });
  const audio = join(root, id, 'audio');
  await mkdir(audio, { recursive: true });
  await writeFile(join(audio, 'boarding_started.mp3'), 'local clip');
  const cloud = createGitHubCabinPacks({
    cabin, token: () => 'mock-reader', fetcher: async () => new Response(null, { status: 503 }),
  });
  const { packs, catalogAvailable } = await cloud.list();
  assert.equal(catalogAvailable, false);
  assert.equal(packs.find(pack => pack.id === id).installed, true);
});
