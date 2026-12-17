import { isIPv4 } from 'node:net';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Operator utility. Verify the public gateway from outside ECS before enabling
// the client. Never contact a new destination with credentials or a backup.
export async function configurePC(ip, root, request = fetch) {
  if (!isIPv4(ip)) throw new Error('Enter just the IPv4 address shown in the ECS console.');
  const origin = 'https://' + ip;
  const directory = resolve(root, '.local');
  const file = resolve(directory, 'cloud-url.txt');
  const existing = await readFile(file, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing !== undefined && existing.trim() !== origin) throw new Error('Cloud address already configured. No settings changed.');

  try {
    const reply = await request(origin + '/v1/backups', {
      redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(15_000),
    });
    if (reply.status !== 401) throw new Error();
    let size = 0;
    const chunks = [];
    for await (const bytes of reply.body) {
      if ((size += bytes.length) > 1024) throw new Error();
      chunks.push(bytes);
    }
    if (JSON.parse(Buffer.concat(chunks).toString('utf8')).error !== 'Authorization required.') throw new Error();
  } catch {
    throw new Error('Could not verify AkiEFB Cloud over HTTPS. Check the IP, port 443 and certificate. No settings changed.');
  }
  if (existing === undefined) {
    await mkdir(directory, { recursive: true });
    await writeFile(file, origin + '\n', { flag: 'wx', mode: 0o600 });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (process.env.AKIEFB_CLOUD_URL !== undefined || process.env.AKIEFB_SETTINGS_FILE
        || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
      throw new Error('Use the standard Bridge configuration and enable certificate checks before setup.');
    }
    const ip = await terminal.question('ECS public IPv4: ');
    console.log('Verifying the public certificate and storage service...');
    await configurePC(ip.trim(), fileURLToPath(new URL('../', import.meta.url)));
    console.log('PASS: HTTPS verified. Restart Bridge and open Settings > Backup > Cloud on localhost.');
  } catch (error) {
    console.error('STOP:', error.message);
    process.exitCode = 1;
  } finally { terminal.close(); }
}
