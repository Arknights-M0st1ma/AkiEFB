import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createInterface } from 'node:readline';

test('local EFB starts signed out and one launcher session unlocks both private resources', { timeout: 15_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'akiefb-login-'));
  const manual = 'CES A350 FCTM.pdf';
  await writeFile(join(root, manual), '%PDF-local');
  const key = 'a'.repeat(64);
  const fakeGitHub = `
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const { hostname, pathname } = new URL(url);
      if (hostname !== 'api.github.com') return realFetch(url, options);
      if (options.headers.Authorization === 'Bearer ghu_outsider') {
        return new Response(null, { status: 404 });
      }
      if (options.headers.Authorization !== 'Bearer ghu_reader') return new Response(null, { status: 401 });
      const repo = 'JapanCoastGuard114514/AkiEFB-manuals';
      if (pathname === '/repos/' + repo) {
        return Response.json({ full_name: repo, private: true, permissions: { pull: true } });
      }
      if (pathname.endsWith('/tags/manuals')) {
        return Response.json({ assets: [{ id: 42, name: 'JAL B787 FCOM.pdf', size: 10, state: 'uploaded' }] });
      }
      if (pathname.endsWith('/tags/cabin-packs')) return Response.json({ draft: false, assets: [] });
      if (pathname.endsWith('/assets/42')) return new Response('%PDF-cloud', { headers: { 'Content-Type': 'application/pdf' } });
      throw new Error('Unexpected GitHub request');
    };
  `;
  const preload = 'data:text/javascript;base64,' + Buffer.from(fakeGitHub).toString('base64');
  const child = spawn(process.execPath, ['--import', preload, 'scripts/server.mjs', '--launcher-auth'], {
    env: { ...process.env, PORT: '0', AKIEFB_SETTINGS_FILE: join(root, 'settings.json'),
      AKIEFB_MANUALS_PATH: root, AKIEFB_MANUALS_RELEASE_TAG: 'manuals' },
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill();
    await closed;
    await rm(root, { recursive: true, force: true });
  });
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });
  child.stdin.end(JSON.stringify({ key }));
  const readline = createInterface({ input: child.stdout });
  const ready = await Promise.race([
    once(readline, 'line', { signal: AbortSignal.timeout(5000) }),
    closed.then(() => { throw new Error(diagnostics || 'EFB service exited before startup.'); }),
  ]);
  const port = /localhost:(\d+)/u.exec(ready[0])[1];
  const base = `http://127.0.0.1:${port}`;
  const request = (path, options) => fetch(base + path, options);
  const launcherHeaders = { 'X-AkiEFB-Launcher': key, 'Content-Type': 'application/json' };
  const voiceHeaders = { 'X-AkiEFB-Voice-Packs': '1', 'Content-Type': 'application/json' };
  const manualsHeaders = { 'X-AkiEFB-Manuals': '1', 'Content-Type': 'application/json' };
  const launcher = (body) => request('/api/github/launcher', body ? {
    method: 'POST', headers: launcherHeaders, body: JSON.stringify(body),
  } : { headers: launcherHeaders });
  const voicePacks = () => request('/api/cabin-packs', { headers: voiceHeaders });
  const manualsCatalog = () => request('/api/manuals-catalog', { headers: manualsHeaders });

  assert.equal((await request('/')).status, 200);
  assert.equal((await request('/api/cabin')).status, 200);
  const flightImport = await request('/api/simbrief', {
    method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'fetch' }),
  });
  assert.equal(flightImport.status, 400);
  assert.equal((await flightImport.json()).error, 'Set the SimBrief Pilot ID in the AkiEFB launcher');
  // Strict Sign-In Only: unauthenticated requests to manuals & voice packs are rejected with 401 and no listings.
  const unsigned = await request('/api/manuals');
  assert.equal(unsigned.status, 401);
  assert.deepEqual(await unsigned.json(), { code: 'sign-in', launcher: true });
  assert.equal((await request('/api/manuals?local=1')).status, 401);
  assert.equal((await request('/api/manuals/' + encodeURIComponent(manual))).status, 401);
  assert.equal((await request('/api/manuals/github%3A42')).status, 401);
  const unsignedPacksRes = await voicePacks();
  assert.equal(unsignedPacksRes.status, 401);
  const unsignedPacks = await unsignedPacksRes.json();
  assert.equal(unsignedPacks.code, 'sign-in');
  assert.equal(unsignedPacks.needsSignIn, true);
  assert.equal(unsignedPacks.packs, undefined);
  assert.equal((await request('/api/cabin-packs', {
    method: 'POST', headers: voiceHeaders, body: JSON.stringify({ id: 'jal-domestic' }),
  })).status, 401);
  assert.equal((await request('/api/manuals-catalog')).status, 403);
  const unsignedCatalogRes = await manualsCatalog();
  assert.equal(unsignedCatalogRes.status, 401);
  const unsignedCatalog = await unsignedCatalogRes.json();
  assert.equal(unsignedCatalog.code, 'sign-in');
  assert.equal(unsignedCatalog.needsSignIn, true);
  assert.equal(unsignedCatalog.manuals, undefined);
  assert.equal((await request('/api/manuals-catalog', {
    method: 'POST', headers: manualsHeaders, body: JSON.stringify({ id: 'github:42' }),
  })).status, 401);
  assert.equal((await request('/api/github/launcher')).status, 403);
  assert.equal((await request('/api/github/login', { method: 'POST', headers: { Origin: 'https://other.example' } })).status, 403);
  const signIn = () => request('/api/github/login', { method: 'POST', headers: { Origin: base } });
  assert.equal((await (await signIn()).json()).requested, true);
  assert.equal((await (await launcher()).json()).requested, true);
  assert.equal((await (await launcher({ action: 'cancel' })).json()).requested, false);
  assert.equal((await (await signIn()).json()).requested, true);

  // Authenticated user WITHOUT repository access is rejected with 403 and receives no listings.
  const outsider = { login: 'outsider', token: 'ghu_outsider', expiresAt: Date.now() + 60_000 };
  assert.equal((await launcher({ action: 'session', session: outsider })).status, 200);
  const forbiddenManuals = await request('/api/manuals');
  assert.equal(forbiddenManuals.status, 403);
  assert.equal((await forbiddenManuals.json()).code, 'repository-access');
  assert.equal((await request('/api/manuals/' + encodeURIComponent(manual))).status, 403);
  const forbiddenPacks = await voicePacks();
  assert.equal(forbiddenPacks.status, 403);
  const forbiddenPacksBody = await forbiddenPacks.json();
  assert.equal(forbiddenPacksBody.code, 'repository-access');
  assert.equal(forbiddenPacksBody.packs, undefined);
  const forbiddenCatalog = await manualsCatalog();
  assert.equal(forbiddenCatalog.status, 403);
  const forbiddenCatalogBody = await forbiddenCatalog.json();
  assert.equal(forbiddenCatalogBody.code, 'repository-access');
  assert.equal(forbiddenCatalogBody.manuals, undefined);

  // Authorized user WITH repository access unlocks both Docs and Voice Packs.
  const session = { login: 'reader', token: 'ghu_reader', expiresAt: Date.now() + 60_000 };
  assert.equal((await launcher({ action: 'session', session })).status, 200);
  assert.equal((await (await request('/api/github/login')).json()).requested, false);
  assert.deepEqual((await (await request('/api/manuals?local=1')).json()).map(item => item.id), [manual]);
  assert.deepEqual((await (await request('/api/manuals')).json()).map(item => item.id), [manual, 'github:42']);
  assert.equal(await (await request('/api/manuals/' + encodeURIComponent(manual))).text(), '%PDF-local');
  assert.equal(await (await request('/api/manuals/github%3A42')).text(), '%PDF-cloud');
  const signedInPacksRes = await voicePacks();
  assert.equal(signedInPacksRes.status, 200);
  const signedInPacks = await signedInPacksRes.json();
  assert.equal(signedInPacks.needsSignIn, false);
  assert.equal(signedInPacks.catalogAvailable, true);
  assert.ok(Array.isArray(signedInPacks.packs) && signedInPacks.packs.length > 0);
  const signedInCatalogRes = await manualsCatalog();
  assert.equal(signedInCatalogRes.status, 200);
  const signedInCatalog = await signedInCatalogRes.json();
  assert.equal(signedInCatalog.needsSignIn, false);
  assert.equal(signedInCatalog.catalogAvailable, true);
  assert.deepEqual(signedInCatalog.manuals.map(m => ({ id: m.id, airline: m.airline, source: m.source })), [
    { id: manual, airline: 'CES', source: 'local' },
    { id: 'github:42', airline: 'JAL', source: 'cloud' },
  ]);

  // Logout re-locks both Docs and Voice Packs while keeping offline /api/cabin runtime playback accessible.
  assert.equal((await launcher({ action: 'logout' })).status, 200);
  assert.equal((await request('/api/manuals')).status, 401);
  assert.equal((await request('/api/manuals/github:42')).status, 401);
  assert.equal((await voicePacks()).status, 401);
  assert.equal((await manualsCatalog()).status, 401);
  assert.equal((await request('/api/cabin')).status, 200);
});
