import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const bridge = fileURLToPath(new URL('../tools/bridge/', import.meta.url));

test('native X-Plane auto-start plug-in installs, launches Bridge once and uninstalls safely', t => {
  if (process.platform !== 'win32') return t.skip('Windows x64 Bridge');
  const csc = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const vswhere = join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!existsSync(csc) || !existsSync(vswhere)) return t.skip('Windows compiler tools unavailable');
  const opts = { windowsHide: true, encoding: 'utf8', stdio: 'pipe' };
  const vc = execFileSync(vswhere, ['-latest', '-products', '*', '-requires',
    'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], opts);
  if (!vc.trim()) return t.skip('MSVC x64 tools unavailable');

  const dir = mkdtempSync(join(tmpdir(), 'aki-xp café & sim-'));
  try {
    execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-File',
      join(bridge, 'build-xplane.ps1'), '-OutDir', dir], opts);
    const exe = join(dir, 'AkiEFBBridge.exe');
    execFileSync(csc, [
      '/nologo', '/target:exe', '/platform:x64', '/codepage:65001', '/out:' + exe,
      '/resource:' + join(dir, 'AkiEFBBridge.xpl') + ',AkiEFBBridge.xpl',
      join(bridge, 'XPlaneAutoStart.cs'), join(bridge, 'XPlaneAutoStartTests.cs'),
    ], opts);
    const output = execFileSync(exe, [], { ...opts, timeout: 15000 });
    assert.match(output, /PASS: safe discovery and manual selection/u);
    assert.match(output, /PASS: native X-Plane lifecycle and tray launch/u);
    assert.match(output, /PASS: repair, removal and third-party file protection/u);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
