import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
        File.WriteAllText(UserAgreement.PathFor(root), "{\\"version\\":\\"1.0\\"}");
        if (UserAgreement.IsAccepted(root)) return 5;
        UserAgreement.RecordAcceptance(root);
        if (!UserAgreement.IsAccepted(root)) return 7;
        File.WriteAllText(UserAgreement.PathFor(root), "{not-json");
        if (UserAgreement.IsAccepted(root)) return 6;
        return 0;
    }
}
`;

test('the source package and Bridge agreement identify the MITNC-1.0 license', () => {
  const pkg = JSON.parse(readFileSync(source('package.json'), 'utf8'));
  assert.equal(pkg.license, 'SEE LICENSE IN LICENSE');
  const license = readFileSync(source('LICENSE'), 'utf8');
  assert.match(license, /^SPDX-License-Identifier: LicenseRef-MITNC-1\.0\r?$/m);
  assert.match(license, /Anthropic, PBC/);
  assert.match(readFileSync(source('tools/bridge/UserAgreement.cs'), 'utf8'), /MITNC-1\.0/);
});

test('Bridge requires fresh acceptance after agreement 1.0 and saves it locally', t => {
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
