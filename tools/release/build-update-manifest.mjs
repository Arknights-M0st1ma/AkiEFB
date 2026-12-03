import { promises as fs } from 'node:fs';
import path from 'node:path';
import { digest, managedPath, validateManifest, REPOSITORY } from '../../scripts/update.mjs';

const [stage] = process.argv.slice(2);
if (!stage) throw new Error('Specify the release staging directory');
const version = JSON.parse(await fs.readFile(path.join(stage, 'package.json'), 'utf8')).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid release version');

const entries = [];
async function walk(dir, prefix = '') {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const relative = prefix + entry.name;
    if (entry.isSymbolicLink()) throw new Error('Release must not contain links');
    const source = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(source, relative + '/');
    else if (relative !== 'update-manifest.json') {
      managedPath(relative);
      entries.push({ path: relative, sha256: await digest(source), size: (await fs.stat(source)).size });
    }
  }
}
await walk(stage);
const manifest = validateManifest({ schema: 1, repository: REPOSITORY, version, files: entries.sort((a, b) => a.path.localeCompare(b.path)) });
await fs.writeFile(path.join(stage, 'update-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`Update manifest: ${entries.length} files`);
