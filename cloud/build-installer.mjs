import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// A single upload for operators using Workbench. No keys, data or client config.
export function makeInstaller(template, source) {
  const server = source.replace(/\r\n/gu, '\n').trimEnd() + '\n';
  if (server.includes('AKIEFB_NODE_SOURCE')) throw new Error('Unexpected delimiter in server source.');
  const hash = createHash('sha256').update(server).digest('hex');
  return template.replace(/\r\n/gu, '\n')
    .replaceAll('AKIEFB_SERVER_DIGEST', hash)
    .replace('AKIEFB_EMBED_SERVER', () => server.slice(0, -1));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (!process.argv[2]) throw new Error('Pass the desired output .sh file as the first argument.');
  const read = file => readFile(new URL(file, import.meta.url), 'utf8');
  const installer = makeInstaller(await read('install-docker.sh'), await read('server.mjs'));
  await writeFile(process.argv[2], installer, { flag: 'wx' });
  console.log('SHA256', createHash('sha256').update(installer).digest('hex'));
}
