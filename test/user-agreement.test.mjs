import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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

const harness = `using System;
using System.IO;
using AkiEFB.Bridge;

static class AgreementProbe
{
    static int Main(string[] args)
    {
        string root = args[0];
        if (UserAgreement.MinimumReadSeconds < 5) return 2;
        if (UserAgreement.IsAccepted(root)) return 3;
        UserAgreement.RecordAcceptance(root);
        if (!UserAgreement.IsAccepted(root)) return 4;
        File.WriteAllText(UserAgreement.PathFor(root), "{\\"version\\":\\"0.9\\"}");
        if (UserAgreement.IsAccepted(root)) return 5;
        File.WriteAllText(UserAgreement.PathFor(root), "{not-json");
        if (UserAgreement.IsAccepted(root)) return 6;
        return 0;
    }
}
`;

test('user agreement enforces a 5-second read minimum and versioned local persistence', t => {
  if (!csc) return t.skip('csc.exe is not available');
  const directory = mkdtempSync(join(tmpdir(), 'aki-agreement-'));
  try {
    const probe = join(directory, 'AgreementProbe.cs');
    const exe = join(directory, 'AgreementProbe.exe');
    const installRoot = join(directory, 'install');
    writeFileSync(probe, harness, 'utf8');
    try {
      execFileSync(csc, [
        '/nologo', '/target:exe', '/platform:anycpu', '/codepage:65001', '/out:' + exe,
        '/r:System.dll', '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', '/r:System.Web.Extensions.dll',
        source('tools/bridge/UserAgreement.cs'), probe,
      ], { stdio: 'pipe' });
      execFileSync(exe, [installRoot], { stdio: 'pipe' });
    } catch (error) {
      if (error.code === 'EPERM') return t.skip('this sandbox cannot spawn the compiler');
      throw error;
    }
    assert.ok(existsSync(join(installRoot, '.local', 'agreement.json')));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
