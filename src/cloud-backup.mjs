import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BROWSER_GROUPS, validateBrowserPreferences } from '../public/profile-preferences.js';
import { PC_GROUPS, checkSelection, decodeBackup, encodeBackup, isRecord } from '../public/backup-format.js';
import { createRecoveryKey, deriveCloudKeys, openBackup, protectLocal, sealBackup, unprotectLocal } from './cloud-crypto.mjs';
import { createCloudTransport, cloudOrigin, CloudError, sha256 } from './cloud-transport.mjs';

const defaults = ['ops', 'appearance', 'map', 'reminders', 'clock', 'audio'];
const modes = ['off', 'manual', 'auto'];

function validateSelection(categories, browser, partial = false) {
  checkSelection(categories, [...BROWSER_GROUPS, ...PC_GROUPS]);
  validateBrowserPreferences(browser);
  if (Object.keys(browser).some(name => !categories.includes(name))
      || (!partial && categories.some(name => BROWSER_GROUPS.includes(name) && !Object.hasOwn(browser, name)))) {
    throw new CloudError('Reopen Cloud and check the selected categories.');
  }
}

function asCloudError(error) {
  return error instanceof CloudError ? error : new CloudError('Could not prepare the backup. Check local data and disk access.');
}

function parseKey(recoveryKey) {
  try { return deriveCloudKeys(recoveryKey); }
  catch { throw new CloudError('Check the recovery key, including its final characters.'); }
}

// Wrap a separate local key once per enrollment. Frequent preference changes
// and upload acknowledgements need neither a PowerShell process nor a cleartext file.
function accountFile(dir, origin, protect, unprotect) {
  const file = join(dir, 'cloud-account.bin');
  async function enroll(recoveryKey) {
    const localKey = randomBytes(32);
    const wrapped = await protect({ origin, recoveryKey, localKey: localKey.toString('base64') });
    return { wrapped, localKey, ...parseKey(recoveryKey) };
  }
  async function load() {
    let contents;
    try { contents = await readFile(file); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const { envelope, ciphertext } = JSON.parse(contents);
    const wrapped = Buffer.from(envelope, 'base64');
    const credentials = await unprotect(wrapped);
    if (credentials.origin !== origin) throw new CloudError('Cloud host changed. Reconnect to the original host or disconnect this PC.');
    const localKey = Buffer.from(credentials.localKey, 'base64');
    const settings = JSON.parse(await openBackup(Buffer.from(ciphertext, 'base64'), localKey));
    validateSelection(settings.categories, settings.browser, settings.mode !== 'auto');
    if (settings.version !== 1 || !modes.includes(settings.mode)) throw new Error('Invalid local cloud settings.');
    return { auth: { wrapped, localKey, ...parseKey(credentials.recoveryKey) }, settings };
  }
  async function write(auth, settings) {
    const ciphertext = await sealBackup(JSON.stringify(settings), auth.localKey);
    await mkdir(dir, { recursive: true });
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, JSON.stringify({
        envelope: auth.wrapped.toString('base64'), ciphertext: ciphertext.toString('base64'),
      }), { flag: 'wx', mode: 0o600 });
      await rename(temp, file);
    } finally { await rm(temp, { force: true }).catch(() => {}); }
  }
  return { enroll, load, write, forget: () => rm(file, { force: true }) };
}

export function createCloudBackup({
  dir, endpoint, snapshot, fetcher, protect = protectLocal, unprotect = unprotectLocal,
  debounceMs = 6000, retryMs = 30_000, onScheduleChange = () => {},
}) {
  let origin = '', error = '';
  try { origin = cloudOrigin(endpoint); }
  catch { error = 'Invalid cloud address. Set a trusted HTTPS origin on the Bridge PC.'; }
  const vault = accountFile(dir, origin, protect, unprotect);
  const remote = createCloudTransport(origin, fetcher);
  let auth, settings, locked = false, busy = false, active, timer, failures = 0, stopping = false;
  let revision = 0, completed = 0;
  const ready = initialize();
  let queue = ready;

  function status() {
    return {
      configured: Boolean(origin), host: origin ? new URL(origin).host : '',
      connected: Boolean(auth || locked), mode: settings?.mode ?? 'off',
      categories: settings?.categories ?? defaults, lastBackupAt: settings?.head?.createdAt ?? null,
      pending: settings?.mode !== 'off' && Boolean(settings?.attempt || (settings?.mode === 'auto' && revision !== completed)),
      busy, error,
    };
  }
  async function initialize() {
    if (!origin) return;
    try {
      const saved = await vault.load();
      if (!saved) return;
      ({ auth, settings } = saved);
      refreshSchedule();
    } catch (cause) {
      locked = true;
      error = cause instanceof CloudError ? cause.message : 'Cannot unlock cloud settings. Use the original Windows account or reconnect with your recovery key.';
    }
  }
  async function commit(next) {
    try { await vault.write(auth, next); }
    catch { throw new CloudError('Cannot save cloud settings on this PC. Check disk access.'); }
    settings = next;
  }
  function refreshSchedule() {
    clearTimeout(timer);
    onScheduleChange(settings?.mode === 'auto' && settings.categories.includes('bridge'));
    if (settings?.mode === 'auto') changed();
  }
  function schedule(ms) {
    clearTimeout(timer);
    if (stopping || settings?.mode !== 'auto') return;
    timer = setTimeout(() => {
      if (revision !== completed && settings?.mode === 'auto' && !stopping) {
        void enqueue('automatic', {}).catch(() => {});
      }
    }, ms);
    timer.unref();
  }
  function changed(...categories) {
    if (settings?.mode !== 'auto' || (categories.length && !categories.some(k => settings.categories.includes(k)))) return;
    revision++;
    schedule(debounceMs);
  }

  async function upload(automatic, signal, submitted) {
    const current = revision;
    let recoveredReceipt = false;
    // An interrupted response may hide a successful commit. Resolve it before
    // attempting a new version, including after restarting the desktop app.
    if (settings.attempt) {
      const [latest] = await remote.versions(auth.token, signal);
      if (latest?.id === settings.attempt.id) {
        await commit({ ...settings, head: latest, fingerprint: settings.attempt.fingerprint, attempt: null });
        recoveredReceipt = true;
      }
    }
    const include = settings.categories.filter(key => PC_GROUPS.includes(key));
    const { groups, profiles } = await snapshot({ include, browser: automatic ? settings.browser : submitted });
    const fingerprint = sha256(JSON.stringify({ groups, profiles }));
    if ((!automatic && !recoveredReceipt) || fingerprint !== settings.fingerprint) {
      const bytes = await sealBackup(encodeBackup(groups, profiles), auth.key);
      if (signal.aborted) throw new CloudError('Cloud operation cancelled.');
      await commit({ ...settings, attempt: { id: sha256(bytes), fingerprint } });
      const head = await remote.upload(auth.token, bytes, settings.head?.id, signal);
      await commit({ ...settings, head, fingerprint, attempt: null });
    }
    completed = current;
    failures = 0;
    error = '';
    if (revision !== completed) schedule(debounceMs);
  }

  async function execute(action, body, signal) {
    if (!isRecord(body)) throw new CloudError('Invalid cloud request.');
    if (!origin) throw new CloudError(error || 'Cloud is not configured for this installation.');
    if (action === 'disconnect') {
      await vault.forget();
      auth = settings = null;
      locked = false;
      error = '';
      refreshSchedule();
      return status();
    }
    if (locked) throw new CloudError(error);
    if (['activate', 'connect', 'generate'].includes(action)) {
      if (auth) throw new CloudError('Disconnect before switching accounts.');
      if (action === 'generate') return { recoveryKey: createRecoveryKey() };
      if (typeof body.recoveryKey !== 'string') throw new CloudError('Enter a recovery key.');
      const key = body.recoveryKey.trim();
      parseKey(key);
      let credentials;
      try { credentials = await vault.enroll(key); }
      catch { throw new CloudError('Windows could not protect this account. Sign in to your Windows profile and retry.'); }
      let head = null;
      if (action === 'activate') await remote.activate(credentials.token, typeof body.code === 'string' ? body.code.trim() : '', signal);
      else [head = null] = await remote.versions(credentials.token, signal);
      const start = { version: 1, mode: 'manual', categories: defaults, browser: {}, head };
      try { await vault.write(credentials, start); }
      catch { throw new CloudError('Cannot save this account on the PC. Keep your recovery key and use Connect to retry.'); }
      auth = credentials;
      settings = start;
      failures = revision = completed = 0;
      error = '';
      return status();
    }
    if (!auth) throw new CloudError('Connect to AkiEFB Cloud first.');
    if (action === 'configure') {
      const { mode, categories, browser } = body;
      if (!modes.includes(mode)) throw new CloudError('Select a backup mode.');
      validateSelection(categories, browser, mode !== 'auto');
      await commit({ ...settings, mode, categories, browser: mode === 'auto' ? browser : {} });
      error = '';
      failures = 0;
      refreshSchedule();
      return status();
    }
    if (action === 'automatic' && (settings.mode !== 'auto' || revision === completed)) return status();
    if (settings.mode === 'off') throw new CloudError('Enable manual or automatic backups first.');
    if (action === 'preferences') {
      if (settings.mode !== 'auto') return status();
      validateSelection(settings.categories, body.browser, true);
      const browser = { ...settings.browser, ...body.browser };
      if (JSON.stringify(browser) !== JSON.stringify(settings.browser)) {
        await commit({ ...settings, browser });
        changed(...Object.keys(body.browser));
      }
    } else if (action === 'upload' || action === 'automatic') {
      if (action === 'upload') {
        validateSelection(settings.categories, body.browser);
        if (settings.mode === 'auto') await commit({ ...settings, browser: body.browser });
      }
      await upload(action === 'automatic', signal, body.browser);
    } else if (action === 'versions') {
      return { versions: await remote.versions(auth.token, signal) };
    } else if (action === 'download') {
      const bytes = await remote.download(auth.token, body.id, signal);
      try {
        const archive = await openBackup(bytes, auth.key);
        decodeBackup(archive);
        return archive;
      } catch { throw new CloudError('Could not authenticate this backup. Try another version.'); }
    } else throw new CloudError('Unknown cloud operation.');
    return status();
  }

  function enqueue(action, body) {
    const task = queue.then(async () => {
      if (stopping && action === 'automatic') return;
      busy = true;
      active = new AbortController();
      try {
        const result = await execute(action, body, active.signal);
        if (Buffer.isBuffer(result) || !Object.hasOwn(result, 'busy')) return result;
        return { ...result, busy: false };
      } catch (cause) {
        const problem = asCloudError(cause);
        if (!active.signal.aborted && (action === 'automatic' || action === 'upload')) {
          error = problem.message;
          if (settings?.mode === 'auto') {
            if (problem.retry) {
              if (revision === completed) revision++;
              schedule(Math.min(15 * 60_000, retryMs * 2 ** Math.min(failures++, 6)));
            } else if (problem.status === 401 || problem.status === 409) {
              await commit({ ...settings, mode: 'manual', attempt: null, browser: {} });
              refreshSchedule();
            }
          }
        }
        throw problem;
      } finally {
        busy = false;
        active = null;
      }
    });
    queue = task.then(() => {}, () => {});
    return task;
  }

  return {
    changed,
    async dispatch(action, body = {}) {
      if (action === 'status') { await ready; return status(); }
      if (action === 'automatic') throw new CloudError('Invalid cloud action.');
      if (action === 'disconnect' || (action === 'configure' && body?.mode === 'off')) {
        active?.abort();
        clearTimeout(timer);
      }
      return enqueue(action, body);
    },
    close() { stopping = true; clearTimeout(timer); active?.abort(); onScheduleChange(false); },
  };
}
