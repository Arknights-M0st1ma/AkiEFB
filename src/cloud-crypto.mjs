import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { MAX_BACKUP_BYTES, isRecord } from '../public/backup-format.js';

const compress = promisify(gzip);
const decompress = promisify(gunzip);
const magic = Buffer.from('AKC1');
const maxSealedBytes = MAX_BACKUP_BYTES + 1024 * 1024;
const maxLocalBytes = 1024 * 1024;

function recoveryCode(secret) {
  const check = createHash('sha256').update('AkiEFB Cloud recovery v1').update(secret).digest('base64url').slice(0, 6);
  return 'AK1-' + secret.toString('base64url') + '-' + check;
}

export function createRecoveryKey() {
  const secret = randomBytes(32);
  try { return recoveryCode(secret); }
  finally { secret.fill(0); }
}

export function deriveCloudKeys(recoveryKey) {
  const code = typeof recoveryKey === 'string' ? recoveryKey.trim() : '';
  const parts = /^AK1-([A-Za-z0-9_-]{43})-[A-Za-z0-9_-]{6}$/u.exec(code);
  if (!parts) throw new Error('Invalid recovery key.');
  const secret = Buffer.from(parts[1], 'base64url');
  try {
    // Re-encoding also rejects alternate base64 spellings of the same secret.
    if (recoveryCode(secret) !== code) throw new Error('Invalid recovery key.');
    const derive = purpose => Buffer.from(hkdfSync('sha256', secret, 'AkiEFB Cloud v1', purpose, 32));
    return { token: derive('authorization').toString('base64url'), key: derive('archive encryption') };
  } finally { secret.fill(0); }
}

function checkKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('Invalid cloud encryption key.');
}

function binary(bytes) {
  if (bytes instanceof ArrayBuffer) return Buffer.from(bytes);
  if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  throw new Error('Expected binary data.');
}

export async function sealBackup(archive, key) {
  checkKey(key);
  if (typeof archive !== 'string' || !archive || Buffer.byteLength(archive) > MAX_BACKUP_BYTES || !archive.isWellFormed()) {
    throw new Error('Expected a UTF-8 backup of up to 72 MB.');
  }
  const compressed = await compress(archive, { maxOutputLength: maxSealedBytes - 32 });
  try {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    cipher.setAAD(magic);
    const encrypted = cipher.update(compressed);
    const last = cipher.final();
    return Buffer.concat([magic, iv, cipher.getAuthTag(), encrypted, last]);
  } finally { compressed.fill(0); }
}

export async function openBackup(bytes, key) {
  checkKey(key);
  const sealed = binary(bytes);
  if (sealed.length <= 32 || sealed.length > maxSealedBytes || !sealed.subarray(0, 4).equals(magic)) {
    throw new Error('Invalid encrypted backup.');
  }
  let compressed;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(4, 16), { authTagLength: 16 });
    decipher.setAAD(magic);
    decipher.setAuthTag(sealed.subarray(16, 32));
    compressed = decipher.update(sealed.subarray(32));
    // GCM releases bytes on update, but they are untrusted until final succeeds.
    decipher.final();
    const archive = await decompress(compressed, { maxOutputLength: MAX_BACKUP_BYTES });
    if (!archive.length) throw new Error('Empty backup.');
    return archive;
  } catch {
    throw new Error('Cannot open this backup. Check the recovery key and file.');
  } finally { compressed?.fill(0); }
}

// Static script and binary pipes only. The first input byte selects the
// operation. PowerShell errors must never echo decrypted material to the UI.
const dpapiScript = String.raw`
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Security
  $pipe = [Console]::OpenStandardInput()
  $mode = $pipe.ReadByte()
  $data = [IO.MemoryStream]::new()
  $pipe.CopyTo($data)
  $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
  $purpose = [Text.Encoding]::UTF8.GetBytes('AkiEFB Cloud credentials v1')
  if ($mode -eq 1) {
    $result = [Security.Cryptography.ProtectedData]::Protect($data.ToArray(), $purpose, $scope)
  } elseif ($mode -eq 2) {
    $result = [Security.Cryptography.ProtectedData]::Unprotect($data.ToArray(), $purpose, $scope)
  } else { exit 1 }
  [Console]::OpenStandardOutput().Write($result, 0, $result.Length)
} catch { exit 1 }
`;

function dpapi(mode, bytes) {
  if (process.platform !== 'win32') throw new Error('Local cloud credentials require Windows DPAPI.');
  const shell = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Error('Windows could not access local cloud credentials.'));
    const child = execFile(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', dpapiScript], {
      encoding: 'buffer', windowsHide: true, timeout: 30000, maxBuffer: maxLocalBytes * 2,
    }, (error, stdout) => {
      if (error || !stdout?.length) failed();
      else resolve(stdout);
    });
    child.stdin.on('error', failed);
    child.stdin.write(Buffer.from([mode]));
    child.stdin.end(bytes);
  });
}

export async function protectLocal(data) {
  if (!isRecord(data)) throw new Error('Invalid local cloud settings.');
  const bytes = Buffer.from(JSON.stringify(data));
  try {
    if (bytes.length > maxLocalBytes) throw new Error('Local cloud settings are too large.');
    return await dpapi(1, bytes);
  } finally { bytes.fill(0); }
}

export async function unprotectLocal(bytes) {
  const sealed = binary(bytes);
  if (!sealed.length || sealed.length > maxLocalBytes * 2) throw new Error('Invalid local cloud settings.');
  const plain = await dpapi(2, sealed);
  try {
    if (plain.length <= maxLocalBytes) {
      const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain));
      if (isRecord(data)) return data;
    }
  } catch { /* JSON error messages can include part of the decrypted text. */ }
  finally { plain.fill(0); }
  throw new Error('Invalid local cloud settings.');
}
