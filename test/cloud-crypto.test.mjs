import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { decodeBackup, encodeBackup, MAX_BACKUP_BYTES } from '../public/backup-format.js';
import {
  createRecoveryKey, deriveCloudKeys, openBackup, protectLocal, sealBackup, unprotectLocal,
} from '../src/cloud-crypto.mjs';

test('recovery codes check transcription errors and keep authorization separate from encryption', () => {
  const recovery = createRecoveryKey();
  assert.ok(/^AK1-[A-Za-z0-9_-]{43}-[A-Za-z0-9_-]{6}$/u.test(recovery));
  assert.ok(recovery !== createRecoveryKey());
  const { key, token } = deriveCloudKeys(' \n' + recovery + '\r\n');
  assert.ok(Buffer.isBuffer(key) && key.length === 32);
  assert.ok(/^[A-Za-z0-9_-]{43}$/u.test(token));
  assert.ok(!key.equals(Buffer.from(token, 'base64url')));
  assert.ok(deriveCloudKeys(recovery).key.equals(key));
  assert.ok(deriveCloudKeys(recovery).token === token);
  const typo = recovery.slice(0, -1) + (recovery.endsWith('x') ? 'y' : 'x');
  for (const invalid of [null, '', 'AK1-', recovery.slice(1), recovery.replace('AK1-', 'AK2-'), typo]) {
    assert.throws(() => deriveCloudKeys(invalid), { message: 'Invalid recovery key.' });
  }
});

test('v1 derivation remains compatible with a synthetic 32-byte recovery vector', () => {
  const encoded = Buffer.alloc(32, 1).toString('base64url');
  const { token, key } = deriveCloudKeys('AK1-' + encoded + '-omRyS3');
  assert.equal(createHash('sha256').update(token).update(key).digest('hex'),
    'e59a6f8ab39141fa35d0afed836cf990e28654d9df49965f282f7e25a0d65363');
});

test('AKC1 encrypts and compresses a large UTF-8 EFB archive with a fresh IV each time', async () => {
  const { key } = deriveCloudKeys(createRecoveryKey());
  const entries = Array.from({ length: 500 }, (_, i) => ({ page: i + 1, name: '测试书签'.repeat(24) }));
  const bookmarks = Object.fromEntries([1, 2, 3].map(id => ['akiefb-docs-bookmarks:github:' + id, JSON.stringify(entries)]));
  const archive = encodeBackup({ appearance: { 'akiefb-airline-theme': '"night"' }, bookmarks });
  assert.ok(Buffer.byteLength(archive) > 450 * 1024);
  const first = await sealBackup(archive, key);
  const second = await sealBackup(archive, key);
  assert.ok(Buffer.isBuffer(first));
  assert.equal(first.toString('ascii', 0, 4), 'AKC1');
  assert.ok(!first.subarray(4, 16).equals(second.subarray(4, 16)));
  assert.ok(first.length < Buffer.byteLength(archive) / 4);
  assert.ok(!first.includes('测试书签'));
  const restored = await openBackup(first, key);
  assert.ok(Buffer.isBuffer(restored) && restored.equals(Buffer.from(archive)));
  const fromFetch = Uint8Array.from(second).buffer;
  assert.deepEqual(decodeBackup(await openBackup(fromFetch, key)).groups.bookmarks, bookmarks);
});

test('wrong keys, damaged header, nonce, tag, payload and truncated files are rejected', async () => {
  const { key, token } = deriveCloudKeys(createRecoveryKey());
  const file = await sealBackup('{"test":1}', key);
  for (const position of [0, 3, 4, 15, 16, 31, 32, file.length - 1]) {
    const damaged = Buffer.from(file);
    damaged[position] ^= 1;
    await assert.rejects(openBackup(damaged, key));
  }
  await assert.rejects(openBackup(file, Buffer.from(token, 'base64url')));
  await assert.rejects(openBackup(file, randomBytes(32)));
  await assert.rejects(openBackup(file, Buffer.alloc(31)));
  await assert.rejects(openBackup(file.subarray(0, 32), key));
  await assert.rejects(openBackup(file.subarray(0, -1), key));
  await assert.rejects(sealBackup('{"test":1}', Buffer.alloc(16)));
});

// Construct authenticated negative cases independently of the production encoder.
function envelope(key, bytes, aad = true) {
  const header = Buffer.from('AKC1');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  if (aad) cipher.setAAD(header);
  const data = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([header, iv, cipher.getAuthTag(), data]);
}

test('version is authenticated and both sealed size and inflated size are bounded', async () => {
  const key = randomBytes(32);
  await assert.rejects(openBackup(envelope(key, gzipSync('{}'), false), key));
  await assert.rejects(openBackup(envelope(key, Buffer.from('{}')), key));
  await assert.rejects(sealBackup('航'.repeat(MAX_BACKUP_BYTES / 3 + 1), key));
  const tooBig = Buffer.alloc(MAX_BACKUP_BYTES + 1024 * 1024 + 1);
  tooBig.write('AKC1');
  await assert.rejects(openBackup(tooBig, key), /Invalid encrypted backup/);
  const member = gzipSync(Buffer.alloc(1024 * 1024, 32));
  const overLimit = Buffer.concat(Array(MAX_BACKUP_BYTES / (1024 * 1024) + 1).fill(member));
  await assert.rejects(openBackup(envelope(key, overLimit), key));
});

test('the local store rejects invalid data without falling back to plaintext', async () => {
  await assert.rejects(protectLocal(null));
  await assert.rejects(protectLocal([]));
  await assert.rejects(protectLocal({ test: 'a'.repeat(1024 * 1024) }));
  await assert.rejects(unprotectLocal(Buffer.from('{"test":"plaintext"}')));
  if (process.platform !== 'win32') await assert.rejects(protectLocal({ test: true }), /Windows DPAPI/);
});

test('Windows CurrentUser DPAPI round-trips synthetic settings in fresh processes and detects changes', {
  skip: process.platform !== 'win32',
}, async t => {
  // A sandbox account without a loaded Windows profile cannot use DPAPI. Check
  // that condition independently so it cannot hide a bug in our pipe protocol.
  const shell = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const probe = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', [
    '$ErrorActionPreference = "Stop"; Add-Type -AssemblyName System.Security',
    'try { [void][Security.Cryptography.ProtectedData]::Protect([byte[]](1,2), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser) }',
    'catch [Security.Cryptography.CryptographicException] { exit 42 }',
  ].join('\n')], { windowsHide: true, timeout: 30000 });
  if (probe.status === 42) {
    await assert.rejects(protectLocal({ test: true }), /Windows could not access/);
    t.diagnostic('DPAPI unavailable for this Windows profile. Verified fail-closed behavior only.');
    return;
  }
  assert.equal(probe.status, 0);
  const state = { recovery: createRecoveryKey(), notes: '测试书签'.repeat(45000) };
  const sealed = await protectLocal(state);
  assert.ok(Buffer.isBuffer(sealed) && !sealed.includes(state.recovery));
  const restored = await unprotectLocal(sealed);
  assert.ok(restored.recovery === state.recovery && restored.notes === state.notes);
  sealed[sealed.length - 1] ^= 1;
  await assert.rejects(unprotectLocal(sealed), /Windows could not access/);
});
