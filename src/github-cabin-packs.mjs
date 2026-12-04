import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, renameSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { cabinPackMusic, cabinPackNames } from './cabin.mjs';
import { cabinRules } from './cabin-rules.mjs';
import { createGitHubRelease } from './github-release.mjs';

const ids = Object.keys(cabinPackNames);
const maxArchiveSize = 512 * 1024 * 1024;
const versionFile = '.cloud-digest';
const extractScript = fileURLToPath(new URL('../scripts/extract-cabin-pack.ps1', import.meta.url));
const run = promisify(execFile);

async function extractPack(stage, id) {
  const events = cabinRules[id].map(([event]) => event);
  const music = [...new Set(cabinPackMusic[id])];
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  await run(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', extractScript, '-Stage', stage, '-Events', events.join(','),
    ...(music.length ? ['-Music', music.join(',')] : [])],
  { windowsHide: true, timeout: 120_000 });
}

export function createGitHubCabinPacks({ cabin, token, fetcher = fetch, now = Date.now }) {
  const github = createGitHubRelease(token, fetcher);
  const jobs = new Map();
  let catalog, expires = 0, pending;
  const installedPath = id => join(cabin.root, id);
  const backupPath = id => join(cabin.root, `.${id}.previous`);
  const stagePath = id => join(cabin.root, `.${id}.download`);

  function recover() {
    for (const id of ids) {
      const backup = backupPath(id);
      if (existsSync(backup) && !existsSync(installedPath(id))) renameSync(backup, installedPath(id));
    }
  }

  async function readCatalog() {
    if (catalog && now() < expires) return catalog;
    pending ??= (async () => {
      const response = await github.release('cabin-packs');
      if (!response.ok && response.status !== 404) throw new Error('GitHub voice pack catalog is unavailable.');
      const release = response.ok ? await response.json() : null;
      const assets = new Map();
      for (const id of ids) {
        const asset = release?.draft === false && release.assets?.find(item => item.name === `${id}.zip`);
        const digest = /^sha256:([0-9a-f]{64})$/iu.exec(asset?.digest ?? '')?.[1].toLowerCase();
        if (asset?.state === 'uploaded' && Number.isSafeInteger(asset.id) && asset.id > 0
          && Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size <= maxArchiveSize && digest) {
          assets.set(id, { assetId: asset.id, size: asset.size, digest });
        }
      }
      catalog = assets;
      expires = now() + 15_000;
      return assets;
    })().finally(() => { pending = null; });
    return pending;
  }

  async function list({ includeCloud = true } = {}) {
    let assets;
    if (includeCloud) {
      try { assets = await readCatalog(); } catch { /* Local installation state is still available. */ }
    }
    const packs = await Promise.all(ids.map(async id => {
      const asset = assets?.get(id), job = jobs.get(id);
      const installed = cabin.events(id).length > 0;
      const digest = installed && await readFile(join(installedPath(id), versionFile), 'utf8').catch(() => '');
      return {
        id, name: cabinPackNames[id], installed, size: asset?.size ?? 0,
        action: !asset || digest === asset.digest ? '' : !installed ? 'Download' : digest ? 'Update' : 'Replace',
        phase: job?.phase ?? '', received: job?.received ?? 0, total: job?.total ?? 0, error: job?.error ?? '',
      };
    }));
    return { packs, catalogAvailable: Boolean(assets) };
  }

  async function install(id, asset, job) {
    const stage = stagePath(id);
    const target = installedPath(id), backup = backupPath(id);
    const signal = AbortSignal.timeout(15 * 60_000);
    let response;
    try {
      if (existsSync(backup) && !existsSync(target)) renameSync(backup, target);
      await rm(backup, { recursive: true, force: true });
      await rm(stage, { recursive: true, force: true });
      await mkdir(stage, { recursive: true });
      const zip = join(stage, 'pack.zip');
      response = await github.asset(asset.assetId, undefined, signal);
      if (response.status !== 200 || !response.body) throw new Error('GitHub did not return the voice pack.');
      const hash = createHash('sha256');
      const measure = new Transform({
        transform(chunk, _encoding, callback) {
          job.received += chunk.length;
          if (job.received > asset.size) return callback(new Error('Voice pack exceeds the expected size.'));
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      await pipeline(response.body, measure, createWriteStream(zip, { flags: 'wx' }), { signal });
      if (job.received !== asset.size || hash.digest('hex') !== asset.digest) {
        throw new Error('Voice pack failed checksum verification.');
      }
      job.phase = 'installing';
      try { await extractPack(stage, id); }
      catch { throw new Error('This voice pack could not be extracted.'); }
      const extracted = join(stage, 'pack');
      await writeFile(join(extracted, versionFile), asset.digest, { flag: 'wx' });
      if (cabin.isPlayingPack(id)) throw new Error('Stop cabin playback and try again.');
      // There is no event loop turn between moving the previous pack and installing the next one.
      if (existsSync(target)) renameSync(target, backup);
      try { renameSync(extracted, target); }
      catch (error) {
        if (existsSync(backup)) renameSync(backup, target);
        throw error;
      }
      await rm(backup, { recursive: true, force: true }).catch(() => {});
    } finally {
      if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {});
      await rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function start(id) {
    if (!ids.includes(id)) throw new Error('Unknown voice pack.');
    const asset = (await readCatalog()).get(id);
    if (!asset) throw new Error('This voice pack is not published.');
    if (jobs.get(id)?.phase) return;
    if (cabin.isPlayingPack(id)) throw new Error('Stop cabin playback and try again.');
    const job = { phase: 'downloading', received: 0, total: asset.size };
    jobs.set(id, job);
    void install(id, asset, job).then(() => jobs.delete(id), error => {
      job.error = error.code ? 'Voice pack download or installation failed. Try again.' : error.message;
      job.phase = '';
    });
  }

  function clearCatalog() {
    catalog = null;
    expires = 0;
  }

  return { recover, list, start, clearCatalog };
}
