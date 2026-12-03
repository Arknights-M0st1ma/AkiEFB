import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The launcher carries its own QR encoder, so its output is pinned to the MIT-licensed Python
// reference it was ported from: fixtures/qr-matrix.txt is that reference's output.
const repo = new URL('../', import.meta.url);
const source = path => fileURLToPath(new URL(path, repo));
// The fixture is stored with LF but a Windows checkout may hand it back with CRLF, and the
// harness prints LF, so line endings are normalised before the comparison.
const normalise = text => text.replace(/\r\n/gu, '\n').trimEnd();
const expected = normalise(readFileSync(source('test/fixtures/qr-matrix.txt'), 'utf8'));

const framework = process.env.SystemRoot ?? 'C:\\Windows';
const csc = [
  join(framework, 'Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'),
  join(framework, 'Microsoft.NET\\Framework\\v4.0.30319\\csc.exe'),
].find(existsSync);

test('the launcher QR encoder matches the reference implementation', t => {
  if (!csc) return t.skip('csc.exe is not available');
  const directory = mkdtempSync(join(tmpdir(), 'aki-qr-'));
  try {
    const exe = join(directory, 'QrParity.exe');
    let actual;
    try {
      execFileSync(csc, [
        '/nologo', '/target:exe', '/platform:anycpu', '/codepage:65001', '/out:' + exe,
        source('tools/bridge/QrCode.cs'), source('test/code/QrParity.cs'),
      ], { stdio: 'pipe' });
      actual = execFileSync(exe, { stdio: 'pipe' }).toString('utf8');
    } catch (error) {
      if (error.code === 'EPERM') return t.skip('this sandbox cannot spawn the compiler');
      throw error;
    }
    assert.equal(normalise(actual), expected);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
