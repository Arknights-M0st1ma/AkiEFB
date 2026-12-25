import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = new URL('../', import.meta.url);
const source = path => fileURLToPath(new URL(path, repo));

const framework = process.env.SystemRoot ?? 'C:\\Windows';
const csc = [
  join(framework, 'Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'),
  join(framework, 'Microsoft.NET\\Framework\\v4.0.30319\\csc.exe'),
].find(existsSync);

test('native MSFS exe.xml auto-start management and launch options', t => {
  if (!csc) return t.skip('csc.exe is not available');
  const directory = mkdtempSync(join(tmpdir(), 'aki-msfs-autostart-'));
  try {
    const exe = join(directory, 'MsfsAutoStartTests.exe');
    try {
      execFileSync(csc, [
        '/nologo', '/target:exe', '/platform:anycpu', '/codepage:65001',
        '/main:AkiEFB.Bridge.MsfsAutoStartTests', '/out:' + exe,
        '/r:System.dll', '/r:System.Xml.dll',
        source('tools/bridge/MsfsAutoStart.cs'),
        source('tools/bridge/MsfsAutoStartTests.cs'),
      ], { stdio: 'pipe' });
      const output = execFileSync(exe, [], { stdio: 'pipe', encoding: 'utf8', windowsHide: true });
      assert.match(output, /PASS: CLI launch option parsing/u);
      assert.match(output, /PASS: edition detection across MSFS 2020 & 2024/u);
      assert.match(output, /PASS: fresh exe\.xml creation/u);
      assert.match(output, /PASS: launch repair and global settings protection/u);
      assert.match(output, /PASS: third-party preservation, backup creation, and idempotent enable\/disable/u);
      assert.match(output, /PASS: stale-path detection and safe auto-heal/u);
      assert.match(output, /PASS: malformed XML non-destructive protection/u);
    } catch (error) {
      if (error.code === 'EPERM') return t.skip('this sandbox cannot spawn the compiler');
      throw error;
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function queryServerSimulator(env) {
  const child = spawn(process.execPath, [source('scripts/server.mjs')], {
    cwd: source('.'),
    env: { ...process.env, ...env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  try {
    const readyUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('Server startup timed out')), 8000);
      child.stdout.on('data', chunk => {
        buf += chunk.toString('utf8');
        const m = buf.match(/AkiEFB ready:\s*(http:\/\/localhost:\d+)/u);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited early (${code})`)); });
    });
    const controller = new AbortController();
    const res = await fetch(`${readyUrl}/api/xplane/events`, { signal: controller.signal });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let sse = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sse += decoder.decode(value, { stream: true });
        const line = sse.split(/\r?\n/u).find(l => l.startsWith('data:'));
        if (line) {
          const payload = JSON.parse(line.slice(5).trim());
          return payload.simulator;
        }
      }
      throw new Error('SSE stream closed without initial state event');
    } finally {
      controller.abort();
      await reader.cancel().catch(() => {});
    }
  } finally {
    child.kill();
    await new Promise(resolve => child.once('exit', resolve));
  }
}

test('server honors AKIEFB_DEFAULT_SIMULATOR only when no saved simulator preference exists', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aki-default-sim-'));
  try {
    const settingsFile = join(dir, 'settings.json');
    const sessionFile = join(dir, 'session.json');
    const baseEnv = {
      AKIEFB_SETTINGS_FILE: settingsFile,
      AKIEFB_SESSION_FILE: sessionFile,
      AKIEFB_APPDATA_DIR: dir,
      AKIEFB_DEFAULT_SIMULATOR: 'msfs2024',
    };

    // No saved settings.json -> uses AKIEFB_DEFAULT_SIMULATOR=msfs2024
    const simWhenUnset = await queryServerSimulator(baseEnv);
    assert.equal(simWhenUnset, 'msfs2024');

    // Saved settings.json with xplane -> saved preference stays untouched
    writeFileSync(settingsFile, JSON.stringify({ simulator: 'xplane' }), 'utf8');
    const simWhenSaved = await queryServerSimulator(baseEnv);
    assert.equal(simWhenSaved, 'xplane');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
