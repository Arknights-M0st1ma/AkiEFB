import { BROWSER_GROUPS, readBrowserPreferences } from './profile-preferences.js';

const $ = id => document.getElementById('cloud-' + id);
const preferences = categories => categories.some(name => BROWSER_GROUPS.includes(name))
  ? readBrowserPreferences(localStorage, categories) : {};

// Always talk to the local Bridge. Only the Bridge knows how to contact the configured host.
async function request(action, body = {}) {
  let response;
  try {
    response = await fetch('/api/cloud/' + action, {
      method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(120_000),
      headers: { 'Content-Type': 'application/json', 'X-AkiEFB-Backup': '1' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the Bridge. Check the connection and try again.');
  }
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    const error = new Error(problem.error || 'Cloud request failed. Try again.');
    error.status = response.status;
    throw error;
  }
  return action === 'download' ? response.arrayBuffer() : response.json();
}

export function bindCloudUI({ renderCategories, displayDate, preview, showPreview }) {
  const root = document.getElementById('backup-cloud');
  const local = document.getElementById('backup-local');
  const localTab = document.getElementById('backup-tab-local');
  const cloudTab = document.getElementById('backup-tab-cloud');
  const categories = () => [...$('categories').querySelectorAll('input:checked')].map(input => input.value);
  let state, running = false, view = '', generation = 0;
  let baseline, timer, statusTimer, saving = false;

  function notify(text, error = false) {
    $('status').textContent = text;
    $('status').dataset.error = String(error);
  }

  function clearSecrets() {
    $('code').value = $('key').value = $('generated').value = '';
    $('saved').checked = false;
  }

  function edited() {
    const names = categories();
    return $('mode').value !== state.mode || names.length !== state.categories.length
      || names.some(name => !state.categories.includes(name));
  }

  function controls() {
    root.setAttribute('aria-busy', String(running));
    for (const control of root.querySelectorAll('button, input, select')) control.disabled = running;
    $('activate').disabled = running || !$('saved').checked || !$('code').value.trim() || !$('generated').value;
    $('connect').disabled = running || !$('key').value.trim();
    $('download').disabled = running || !$('version').value;
    if (view !== 'manage') return;
    const mode = $('mode').value, dirty = edited();
    $('save').hidden = !dirty;
    $('save').disabled = running || (mode !== 'off' && !categories().length);
    $('upload').hidden = dirty || mode === 'off';
    $('upload').disabled = running || state.busy;
    $('versions').disabled = running || dirty || mode === 'off';
    $('disconnect').disabled = running || state.busy;
    for (const input of $('categories').querySelectorAll('input')) input.disabled = running || mode === 'off';
  }

  function panel(name) {
    clearTimeout(statusTimer);
    clearSecrets();
    view = name;
    for (const section of root.querySelectorAll(':scope > .backup-stack')) section.hidden = section.id !== 'cloud-' + name;
    $('refresh').hidden = !['', 'welcome', 'manage'].includes(name);
    $('back').hidden = !$('refresh').hidden;
    if (!root.hidden) root.closest('.settings-content').scrollTop = 0;
    controls();
  }

  function showProgress(next, message = '') {
    $('title').textContent = next.host || 'Cloud backup';
    $('stamp').textContent = !next.connected ? '' : next.lastBackupAt
      ? 'Last backup · ' + displayDate(next.lastBackupAt) : 'No backup on this PC yet';
    notify(next.error || message || (!next.configured ? 'The operator needs to enable cloud backup for this installation.'
      : next.busy ? 'Backup in progress…' : next.pending ? 'Changes waiting for backup.' : ''), !!next.error);
  }

  // Check only the local queue, for a short window. Never re-render an edited form.
  function watchProgress(attempt = 0) {
    clearTimeout(statusTimer);
    if (attempt >= 5 || view !== 'manage' || root.hidden || (!state.busy && !(state.mode === 'auto' && state.pending))) return;
    const saved = state;
    const visible = () => !running && state === saved && view === 'manage' && !root.hidden && !document.hidden && !edited();
    statusTimer = setTimeout(async () => {
      if (!visible()) return;
      try {
        const next = await request('status');
        if (!visible()) return;
        if (!next.connected || next.mode !== state.mode || String(next.categories) !== String(state.categories)) {
          displayStatus(next);
          return;
        }
        state = next;
        showProgress(next);
        controls();
        watchProgress(attempt + 1);
      } catch (error) {
        if (visible()) notify(error.message, true);
      }
    }, Math.min(2000 * 2 ** attempt, 10_000));
  }

  function displayStatus(next, message = '') {
    state = next;
    if (next.connected) {
      $('mode').value = next.mode;
      renderCategories($('categories'), next.categories);
    }
    panel(!next.configured ? '' : next.connected ? 'manage' : 'welcome');
    showProgress(next, message);
    watchProgress();
    // A fresh browser must never overwrite preferences saved on a previous computer.
    if (!next.connected || next.mode !== 'auto') baseline = null;
    else {
      const current = preferences(next.categories);
      // A refresh or a visit to Versions must not swallow a pending edit.
      for (const name of Object.keys(current)) if (baseline?.[name]) current[name] = baseline[name];
      baseline = current;
    }
  }

  async function run(message, task, success = displayStatus) {
    if (running) return;
    const current = generation;
    running = true;
    controls();
    notify(message);
    try {
      const result = await task();
      if (current === generation) success(result);
    } catch (error) {
      if (current !== generation) return;
      if (error.status === 409 || (state?.connected && error.status === 401)) {
        const status = await request('status').catch(() => null);
        if (status && current === generation) displayStatus(status);
      }
      if (current === generation) notify(error.message, true);
    } finally {
      running = false;
      controls();
      if (current !== generation) refresh();
    }
  }

  const refresh = () => run('Checking this PC…', () => request('status'));
  function selectCloud(active) {
    root.hidden = !active;
    local.hidden = active;
    localTab.setAttribute('aria-pressed', String(!active));
    cloudTab.setAttribute('aria-pressed', String(active));
    root.closest('.settings-content').scrollTop = 0;
  }
  function open() {
    selectCloud(true);
    refresh();
  }
  function close() {
    if (root.hidden) return;
    generation++;
    selectCloud(false);
    panel('');
  }
  localTab.onclick = close;
  cloudTab.onclick = () => { if (root.hidden) open(); };
  document.getElementById('settings-dialog').addEventListener('close', close);
  const pane = document.getElementById('settings-pane-backup');
  new MutationObserver(() => { if (pane.hidden) close(); }).observe(pane, { attributes: true, attributeFilter: ['hidden'] });
  window.addEventListener('pagehide', close);
  root.oninput = controls;
  root.onchange = () => {
    controls();
    if (view === 'manage' && !edited()) watchProgress();
  };
  $('refresh').onclick = refresh;
  $('back').onclick = () => displayStatus(state);
  $('generate').onclick = () => run('Generating a recovery key…', () => request('generate'), result => {
    panel('setup');
    $('generated').value = result.recoveryKey;
    notify('');
  });
  $('generated').onclick = () => $('generated').select();
  $('existing').onclick = () => {
    panel('recover');
    notify('');
    $('key').focus();
  };
  $('activate').onclick = () => {
    if (!$('saved').checked || !$('generated').value || !$('code').value.trim()) return;
    run('Activating…', () => request('activate', {
      code: $('code').value.trim(), recoveryKey: $('generated').value,
    }), status => displayStatus(status, 'Connected. Choose Back up now to save your first backup.'));
  };
  $('connect').onclick = () => run('Connecting…',
    () => request('connect', { recoveryKey: $('key').value.trim() }),
    status => displayStatus(status, 'Connected. Check Versions before backing up this PC.'));
  $('disconnect').onclick = () => {
    panel('leave');
    notify('');
  };
  $('forget').onclick = () => run('Disconnecting…', () => request('disconnect'));
  $('save').onclick = () => {
    const mode = $('mode').value;
    const names = mode === 'off' ? state.categories : categories();
    run('Saving…', () => request('configure', {
      mode, categories: names, browser: mode === 'off' ? {} : preferences(names),
    }), status => displayStatus(status, 'Backup settings saved.'));
  };
  $('upload').onclick = () => run('Backing up…', () => request('upload', { browser: preferences(state.categories) }));
  $('versions').onclick = () => run('Loading backups…', () => request('versions'), ({ versions }) => {
    if (!versions.length) return notify('No cloud backups yet.');
    const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
    $('version').replaceChildren(...versions.map(({ id, createdAt, size }) =>
      new Option(timestamp.format(createdAt) + ' · ' + Math.ceil(size / 1024) + ' KB', id)));
    panel('history');
    notify('');
  });
  $('download').onclick = () => run('Checking backup…', async () => {
    const bytes = await request('download', { id: $('version').value });
    return { bytes, details: await preview(bytes) };
  }, ({ details, bytes }) => showPreview(details, bytes));

  function preferencesChanged() {
    if (!baseline) return;
    clearTimeout(timer);
    timer = setTimeout(saveChanges, 800);
  }

  async function saveChanges() {
    if (!baseline) return;
    if (saving || running) return preferencesChanged();
    const before = baseline;
    saving = true;
    try {
      const next = preferences(state.categories);
      const changed = Object.entries(next).filter(([name, group]) => JSON.stringify(before[name]) !== JSON.stringify(group));
      if (!changed.length) return;
      const status = await request('preferences', { browser: Object.fromEntries(changed) });
      if (baseline !== before) return;
      baseline = next;
      if (!running && !root.hidden && view === 'manage' && !edited()) {
        if (status.mode !== state.mode) return displayStatus(status);
        state = status;
        showProgress(status);
        watchProgress();
      }
    } catch (error) {
      if (baseline === before) notify(error.message, true);
    } finally { saving = false; }
  }
  document.addEventListener('change', preferencesChanged);
  document.addEventListener('click', preferencesChanged);
  window.addEventListener('storage', preferencesChanged);
  window.addEventListener('online', preferencesChanged);
  refresh();
  return { open, preferencesChanged };
}
