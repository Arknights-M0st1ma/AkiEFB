import { BROWSER_GROUPS, readBrowserPreferences, applyBrowserPreferences } from './profile-preferences.js';
import { DISPLAY_GROUPS, MAX_BACKUP_BYTES, PC_GROUPS, decodeBackup, encodeBackup, pickGroups } from './backup-format.js';
import { bindCloudUI } from './cloud-ui.js';

const labels = {
  ops: 'OPS history', appearance: 'Appearance', map: 'Map, WX & VATSIM',
  reminders: 'Alerts & arrival wind', clock: 'Record time', audio: 'Cabin audio',
  bookmarks: 'Manual bookmarks', bridge: 'Launcher settings', pilot: 'Pilot IDs & crew',
};
const $ = id => document.getElementById('backup-' + id);
const displayDate = time => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const flightCount = count => count + (count === 1 ? ' flight' : ' flights');

function renderCategories(list, available, checked) {
  list.replaceChildren();
  for (const [group, label] of Object.entries(labels)) {
    if (!available.includes(group)) continue;
    const row = document.createElement('label');
    row.className = 'settings-switch';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = group;
    input.checked = checked(group);
    row.append(label, input);
    list.append(row);
  }
}

async function request(action, data, categories) {
  const binary = data instanceof ArrayBuffer;
  const response = await fetch('/api/backup/' + action, {
    method: 'POST', cache: 'no-store',
    headers: {
      'Content-Type': binary ? 'application/octet-stream' : 'application/json',
      'X-AkiEFB-Backup': '1',
      ...(categories ? { 'X-AkiEFB-Restore': categories.join(',') } : {}),
    },
    body: binary ? data : JSON.stringify(data),
  });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw new Error(problem.error || 'Backup request failed. Check the Bridge connection.');
  }
  return action === 'export' ? response.blob() : response.json();
}

function download(blob) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = 'AkiEFB-' + new Date().toISOString().slice(0, 19).replace(/:/gu, '-') + '.akiefb';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// An optional tablet snapshot is write-only on the LAN. Never send the file,
// pilot information or manual bookmarks to another device over local HTTP.
function bindDisplayCopy(notify) {
  const toggle = $('share');
  const key = 'akiefb-display-copy';
  let id, last, timer, pending = Promise.resolve();
  try { id = localStorage.getItem(key); } catch { toggle.disabled = true; return; }
  toggle.checked = !!id;
  function save() {
    if (!toggle.checked) return;
    pending = pending.then(async () => {
      if (!toggle.checked) return;
      const groups = readBrowserPreferences(localStorage, DISPLAY_GROUPS);
      const data = JSON.stringify(groups);
      if (last === data) return;
      const { savedAt } = await request('profile', { id, groups });
      last = data;
      if (!$('share-row').hidden) notify('Display saved on the Bridge PC · ' + displayDate(savedAt));
    }).catch(() => notify('Could not save this display on the Bridge PC. Check the connection.', true));
  }
  const schedule = () => {
    if (!toggle.checked) return;
    clearTimeout(timer);
    timer = setTimeout(save, 800);
  };
  toggle.onchange = async () => {
    try {
      if (toggle.checked) {
        id ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
        localStorage.setItem(key, id);
        last = null;
        save();
      } else {
        toggle.disabled = true;
        await pending;
        await request('profile', { id, groups: null });
        localStorage.removeItem(key);
        id = null;
        notify('Display removed from future PC backups. Existing files are unchanged.');
      }
    } catch {
      toggle.checked = !toggle.checked;
      notify('Could not change the display backup setting. Check browser storage and the Bridge connection.', true);
    } finally {
      toggle.disabled = false;
    }
  };
  document.addEventListener('change', schedule);
  document.addEventListener('click', schedule);
  document.addEventListener('visibilitychange', save);
  window.addEventListener('online', save);
  save();
  return schedule;
}

export function bindBackupUI() {
  const desktop = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const pane = $('local');
  const fileInput = $('file'), list = $('categories'), source = $('source');
  let preview, original, busy = false, fromCloud = false;
  const selected = () => [...list.querySelectorAll('input:checked')].map(input => input.value);
  const notify = (text, error = false) => {
    $('status').textContent = text;
    $('status').dataset.error = String(error);
  };
  const saveDisplay = desktop ? null : bindDisplayCopy(notify);
  const cloud = desktop ? bindCloudUI({
    displayDate,
    renderCategories: (list, names) => renderCategories(list, Object.keys(labels), group => names.includes(group)),
    preview: bytes => request('preview', bytes),
    showPreview(details, bytes) {
      fromCloud = true;
      preview = details;
      original = bytes;
      pane.hidden = false;
      $('cloud').hidden = true;
      render();
      notify('');
    },
  }) : null;

  function updateButtons() {
    for (const control of pane.querySelectorAll('button, select, #backup-categories input')) {
      control.disabled = busy || (control.value === 'clock' && !!preview?.clockLocked);
    }
    $('export').disabled = $('apply').disabled = busy || !selected().length;
    $('tab-cloud').disabled = busy;
    pane.setAttribute('aria-busy', String(busy));
  }

  function render() {
    const importing = !!preview;
    const available = preview?.available ?? (desktop ? Object.keys(labels) : BROWSER_GROUPS);
    $('tabs').hidden = !desktop || importing;
    $('title').textContent = fromCloud ? 'Restore from cloud' : importing ? 'Restore backup' : desktop ? 'Local backup' : 'This browser';
    $('open').hidden = $('export').hidden = importing;
    $('reset').hidden = $('apply').hidden = !importing;
    $('reload').hidden = true;
    $('share-row').hidden = desktop || importing;
    $('summary').hidden = !importing;
    $('source-row').hidden = !preview?.profiles.length;
    renderCategories(list, available, group => !(group === 'clock' && preview?.clockLocked)
      && (importing || !['pilot', 'bridge', 'bookmarks'].includes(group)));
    if (importing) {
      const info = [displayDate(preview.createdAt)];
      if (available.includes('ops')) info.push(flightCount(preview.flights), preview.skipped + ' skipped');
      if (preview.clockLocked) info.push('Record time locked during a flight');
      $('summary').textContent = info.join(' · ');
      source.replaceChildren(new Option('Exporting browser', ''));
      preview.profiles.forEach((profile, index) => {
        source.add(new Option('Display ' + (index + 1) + ' · ' + displayDate(profile.savedAt), String(index)));
      });
      $('note').textContent = fromCloud
        ? 'Restore selected settings on this device. Flights and bookmarks merge with local entries.'
        : desktop
        ? 'Selected settings will be replaced. Flights and bookmarks merge without overwriting existing entries.'
        : 'Only selected browser preferences will be restored here. Restore PC data on the Bridge PC.';
    } else {
      $('note').textContent = desktop
        ? 'Backups are unencrypted. Keep the file private. Sign-in credentials are excluded.'
        : 'Open localhost on the Bridge PC for OPS and PC settings. Browser backups are unencrypted.';
    }
    pane.closest('.settings-content').scrollTop = 0;
    updateButtons();
  }

  async function run(message, task) {
    if (busy) return;
    busy = true;
    updateButtons();
    notify(message);
    try { await task(); }
    catch (error) { notify(error.message || 'Could not complete the backup operation.', true); }
    finally { busy = false; updateButtons(); }
  }

  list.onchange = updateButtons;
  $('export').onclick = () => run('Preparing backup…', async () => {
    const names = selected();
    const browser = names.some(name => BROWSER_GROUPS.includes(name)) ? readBrowserPreferences(localStorage, names) : {};
    const include = names.filter(name => PC_GROUPS.includes(name));
    const blob = desktop ? await request('export', { browser, include })
      : new Blob([encodeBackup(browser)], { type: 'application/octet-stream' });
    download(blob);
    notify('Download started. Keep the .akiefb file somewhere safe.');
  });
  $('open').onclick = () => fileInput.click();
  fileInput.onchange = () => run('Checking backup…', async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file) return notify('');
    if (file.size > MAX_BACKUP_BYTES) throw new Error('Choose a backup of up to 72 MB.');
    const bytes = await file.arrayBuffer();
    if (desktop) {
      preview = await request('preview', bytes);
      original = bytes;
    } else {
      const { groups, createdAt, profiles } = decodeBackup(bytes);
      const browser = pickGroups(groups, BROWSER_GROUPS);
      const available = Object.keys(browser);
      if (!available.length) throw new Error('This file only contains PC data. Open it on the Bridge PC.');
      preview = { createdAt, browser, available, profiles };
    }
    render();
    notify('');
  });
  $('reset').onclick = () => {
    const returnToCloud = fromCloud;
    fromCloud = false;
    preview = original = null;
    notify('');
    render();
    if (returnToCloud) cloud.open();
  };
  $('reload').onclick = () => location.reload();
  $('apply').onclick = () => run('Restoring…', async () => {
    const names = selected();
    const pc = names.filter(name => PC_GROUPS.includes(name));
    const display = preview.profiles[source.value]?.groups ?? {};
    const browser = pickGroups({ ...preview.browser, ...display }, names);
    const undo = Object.keys(browser).length ? applyBrowserPreferences(localStorage, browser) : null;
    let result;
    try {
      if (pc.length) result = await request('restore', original, pc);
    } catch (error) {
      undo?.();
      throw error;
    }
    saveDisplay?.();
    cloud?.preferencesChanged();
    const message = ['Restored.'];
    if (pc.includes('ops')) message.push(flightCount(result.imported) + ' added, ' + result.skipped + ' skipped.');
    if (pc.includes('bridge') || pc.includes('pilot')) message.push('Restart the launcher to refresh its settings.');
    message.push('Reload the EFB to refresh this view.');
    notify(message.join(' '));
    preview = original = null;
    $('apply').hidden = $('reset').hidden = $('summary').hidden = $('source-row').hidden = true;
    $('note').hidden = list.hidden = true;
    $('reload').hidden = false;
    $('title').textContent = 'Restore complete';
  });
  render();
}
