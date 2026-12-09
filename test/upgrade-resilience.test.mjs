import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildCacheBustReloadUrl,
  createVersionMonitor,
  formatVersionUpdateMessage,
  normalizeVersion,
  performCacheBypassReload,
} from '../public/version-check.js';

const serverScript = fileURLToPath(new URL('../scripts/server.mjs', import.meta.url));
const githubLoginCs = fileURLToPath(new URL('../tools/bridge/GitHubLogin.cs', import.meta.url));

test('GitHubSessionStore persists credentials in AppData, migrates legacy .local tokens, survives folder upgrades, and forgets cleanly', async t => {
  const framework = process.env.SystemRoot ?? 'C:\\Windows';
  const csc = [
    join(framework, 'Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'),
    join(framework, 'Microsoft.NET\\Framework\\v4.0.30319\\csc.exe'),
  ].find(existsSync);
  if (!csc) return t.skip('csc.exe is not available');

  const dir = await mkdtemp(join(tmpdir(), 'aki-gh-persist-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const appDataDir = join(dir, 'AppData', 'AkiEFB');
  const installOld = join(dir, 'AkiEFB-0.12.0');
  const installNew = join(dir, 'AkiEFB-0.13.0');
  await mkdir(join(installOld, '.local'), { recursive: true });
  await mkdir(installNew, { recursive: true });

  const probeCs = join(dir, 'GitHubPersistProbe.cs');
  const probeExe = join(dir, 'GitHubPersistProbe.exe');
  await writeFile(probeCs, `using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using AkiEFB.Bridge;

static class GitHubPersistProbe
{
    static int Main(string[] args)
    {
        string installOld = args[0];
        string installNew = args[1];
        string expectedAppData = args[2];

        if (!String.Equals(GitHubSessionStore.ResolveAppDataDir(), Path.GetFullPath(expectedAppData), StringComparison.OrdinalIgnoreCase))
            return 2;

        // 1. Seed legacy token strictly inside installOld\\.local\\github-login.bin (simulating pre-fix install).
        long futureMs = (long)(DateTime.UtcNow.AddHours(6) - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        long refreshFutureMs = (long)(DateTime.UtcNow.AddDays(90) - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        var legacySession = new GitHubSession
        {
            login = "pilot-aki",
            token = "ghu_LegacyMigratedToken12345",
            expiresAt = futureMs,
            refreshToken = "ghr_RefreshToken98765",
            refreshExpiresAt = refreshFutureMs,
        };
        string legacyFile = GitHubSessionStore.LegacyPath(installOld);
        Directory.CreateDirectory(Path.GetDirectoryName(legacyFile));
        byte[] raw = Encoding.UTF8.GetBytes(legacySession.Serialize());
        File.WriteAllBytes(legacyFile, ProtectedData.Protect(raw, null, DataProtectionScope.CurrentUser));

        if (File.Exists(GitHubSessionStore.PrimaryPath())) return 3;

        // 2. Loading from old install migrates token into AppData automatically.
        GitHubSession migrated = GitHubSessionStore.Load(installOld);
        if (migrated == null || migrated.login != "pilot-aki" || migrated.token != "ghu_LegacyMigratedToken12345") return 4;
        if (!File.Exists(GitHubSessionStore.PrimaryPath())) return 5;

        // 3. Upgrading to a brand-new folder (installNew) with no .local\\github-login.bin preserves login seamlessly!
        if (File.Exists(GitHubSessionStore.LegacyPath(installNew))) return 6;
        GitHubSession afterUpgrade = GitHubSessionStore.Load(installNew);
        if (afterUpgrade == null || afterUpgrade.login != "pilot-aki" || afterUpgrade.refreshToken != "ghr_RefreshToken98765") return 7;
        if (afterUpgrade.IsExpired() || !afterUpgrade.CanRefresh()) return 8;

        // 4. Verify IsExpired / CanRefresh logic on an expired access token with valid vs expired refresh token.
        long pastMs = (long)(DateTime.UtcNow.AddMinutes(-5) - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        var expiredAccess = new GitHubSession { login = "pilot-aki", token = "ghu_Old", expiresAt = pastMs, refreshToken = "ghr_Valid", refreshExpiresAt = refreshFutureMs };
        if (!expiredAccess.IsExpired() || !expiredAccess.CanRefresh()) return 9;
        var expiredBoth = new GitHubSession { login = "pilot-aki", token = "ghu_Old", expiresAt = pastMs, refreshToken = "ghr_Old", refreshExpiresAt = pastMs };
        if (!expiredBoth.IsExpired() || expiredBoth.CanRefresh()) return 10;

        // 5. Forget() clears BOTH AppData and legacy token files cleanly.
        GitHubSessionStore.Forget(installOld);
        if (File.Exists(GitHubSessionStore.PrimaryPath())) return 11;
        if (File.Exists(legacyFile)) return 12;
        if (GitHubSessionStore.Load(installNew) != null) return 13;

        return 0;
    }
}
`, 'utf8');

  try {
    execFileSync(csc, [
      '/nologo', '/target:exe', '/platform:anycpu', '/codepage:65001',
      '/main:GitHubPersistProbe', '/out:' + probeExe,
      '/r:System.dll', '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll',
      '/r:System.Security.dll', '/r:System.Web.Extensions.dll',
      githubLoginCs,
      probeCs,
    ], { stdio: 'pipe' });
    execFileSync(probeExe, [installOld, installNew, appDataDir], {
      stdio: 'pipe',
      env: { ...process.env, AKIEFB_APPDATA_DIR: appDataDir },
    });
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('this sandbox cannot spawn the compiler');
    throw error;
  }
});

test('createVersionMonitor detects backend upgrades, supports temporary dismiss, and cache-busts reload cleanly', async () => {
  assert.equal(normalizeVersion('v0.12.0'), '0.12.0');
  assert.equal(normalizeVersion(' 0.13.0 '), '0.13.0');
  assert.equal(normalizeVersion(''), null);
  assert.equal(
    formatVersionUpdateMessage('0.13.0'),
    'AkiEFB updated to v0.13.0 — Reload now to use the latest version',
  );

  const monitor = createVersionMonitor();
  // First boot observation locks client version without prompting.
  let st = monitor.observe({ version: '0.12.0', bootId: 'boot-a' });
  assert.equal(st.clientVersion, '0.12.0');
  assert.equal(st.updateAvailable, false);
  assert.equal(st.shouldPrompt, false);

  // Same version after a normal restart does not prompt.
  st = monitor.observe({ version: '0.12.0', bootId: 'boot-b' });
  assert.equal(st.updateAvailable, false);
  assert.equal(st.shouldPrompt, false);

  // Backend updated to 0.13.0 -> triggers update prompt.
  st = monitor.observe({ version: '0.13.0', bootId: 'boot-c' });
  assert.equal(st.updateAvailable, true);
  assert.equal(st.shouldPrompt, true);
  assert.equal(st.serverVersion, '0.13.0');

  // Temporary dismiss hides prompt for 0.13.0...
  st = monitor.dismiss();
  assert.equal(st.updateAvailable, true);
  assert.equal(st.shouldPrompt, false);
  assert.equal(monitor.observe({ version: '0.13.0', bootId: 'boot-c' }).shouldPrompt, false);

  // ...but a newer upgrade to 0.14.0 prompts again.
  st = monitor.observe({ version: '0.14.0', bootId: 'boot-d' });
  assert.equal(st.shouldPrompt, true);

  // Cache-bypass reload URL & Cache Storage cleanup.
  const busted = buildCacheBustReloadUrl('http://192.168.1.10:4173/?_akiefb_v=old#map', '0.14.0', 1700000000000);
  assert.equal(busted, 'http://192.168.1.10:4173/?_akiefb_v=0.14.0-1700000000000#map');

  const deletedCaches = [];
  let replacedWith = null;
  await performCacheBypassReload({
    version: '0.14.0',
    nowMs: 1700000000000,
    locationObj: {
      href: 'http://192.168.1.10:4173/',
      replace(url) { replacedWith = url; },
    },
    cachesObj: {
      async keys() { return ['akiefb-v1', 'static-shell']; },
      async delete(k) { deletedCaches.push(k); return true; },
    },
  });
  assert.deepEqual(deletedCaches, ['akiefb-v1', 'static-shell']);
  assert.equal(replacedWith, 'http://192.168.1.10:4173/?_akiefb_v=0.14.0-1700000000000');
});

test('server exposes X-AkiEFB-Version header, /api/status, SSE appVersion, and no-cache entry assets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aki-version-srv-'));
  const child = spawn(process.execPath, [serverScript], {
    env: {
      ...process.env,
      PORT: '0',
      AKIEFB_APP_VERSION: '0.13.5-test',
      AKIEFB_BOOT_ID: 'boot-unit-1',
      AKIEFB_SETTINGS_FILE: join(dir, 'settings.json'),
      AKIEFB_APPDATA_DIR: join(dir, 'appdata'),
      AKIEFB_SESSION_FILE: join(dir, 'session.json'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const baseUrl = await new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => reject(new Error(`Server timed out: ${stderr}`)), 10000);
      child.stdout.setEncoding('utf8').on('data', chunk => {
        stdout += chunk;
        const m = stdout.match(/http:\/\/localhost:(\d+)/u);
        if (m) {
          clearTimeout(timer);
          resolve(`http://127.0.0.1:${m[1]}`);
        }
      });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.once('exit', code => {
        clearTimeout(timer);
        reject(new Error(`Server exited early (${code}): ${stderr}`));
      });
    });

    // 1. GET /api/status
    const statusRes = await fetch(`${baseUrl}/api/status`);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.headers.get('x-akiefb-version'), '0.13.5-test');
    assert.equal(statusRes.headers.get('x-akiefb-boot-id'), 'boot-unit-1');
    const statusData = await statusRes.json();
    assert.equal(statusData.ok, true);
    assert.equal(statusData.version, '0.13.5-test');
    assert.equal(statusData.bootId, 'boot-unit-1');

    // 2. GET / (index.html) sends no-cache, must-revalidate and version header
    const indexRes = await fetch(`${baseUrl}/`);
    assert.equal(indexRes.status, 200);
    assert.equal(indexRes.headers.get('x-akiefb-version'), '0.13.5-test');
    const cc = indexRes.headers.get('cache-control') || '';
    assert.match(cc, /no-cache/u);
    assert.match(cc, /must-revalidate/u);

    // 3. GET /api/simbrief includes appVersion & bootId
    const flightRes = await fetch(`${baseUrl}/api/simbrief`);
    assert.equal(flightRes.status, 200);
    const flightData = await flightRes.json();
    assert.equal(flightData.appVersion, '0.13.5-test');
    assert.equal(flightData.bootId, 'boot-unit-1');

    // 4. First SSE frame from /api/xplane/events includes appVersion & bootId
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/xplane/events`, { signal: sseAbort.signal });
    assert.equal(sseRes.status, 200);
    assert.equal(sseRes.headers.get('x-akiefb-version'), '0.13.5-test');
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let sseBuf = '';
    while (!sseBuf.includes('\n\n')) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });
    }
    sseAbort.abort();
    const dataLine = sseBuf.split('\n').find(line => line.startsWith('data:'));
    assert.ok(dataLine, 'SSE must emit initial state event');
    const ssePayload = JSON.parse(dataLine.slice(5).trim());
    assert.equal(ssePayload.appVersion, '0.13.5-test');
    assert.equal(ssePayload.bootId, 'boot-unit-1');
  } finally {
    child.kill();
    await new Promise(resolve => child.once('exit', resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
