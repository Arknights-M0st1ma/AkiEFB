import { currentLive, TELEMETRY_EVENT } from '/efficiency-ui.js';
import { readFlightReply } from '/flight-reply.js';
import { airlineLogoPath } from '/airline-logos.js';
import { openOriginalOfp } from '/ofp-reader.js';

const $ = id => document.getElementById(id);
const utcDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', weekday: 'short', timeZone: 'UTC' });
const utcShortDate = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' });
const bridgeTimeoutMs = 6000;
const PLANE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m21 12-8-4V3.5a1.5 1.5 0 0 0-3 0V8l-8 4v2l8-2v6l-3 2v1l4.5-1 4.5 1v-1l-3-2v-6l8 2z"/></svg>';
const pilotIdOf = value => {
  const id = String(value ?? '').trim();
  return /^\d{1,12}$/u.test(id) ? id : '';
};

function formatRecentStamp(item) {
  const unix = item?.times?.offBlockUnix ?? item?.generatedUnix ?? (Number.isFinite(item?.savedAt) ? Math.round(item.savedAt / 1000) : NaN);
  const stamp = new Date(unix * 1000);
  if (!Number.isFinite(stamp.valueOf())) return '';
  return `${utcShortDate.format(stamp)} · ${stamp.toISOString().slice(11, 16)}z`;
}

export function showAirlineSymbol(prefix, icao) {
  const logo = $(prefix + '-logo'), fallback = $(prefix + '-fallback');
  const src = airlineLogoPath(icao, document.documentElement.dataset.themeTone);
  if (logo.getAttribute('src') === src) return;
  logo.hidden = true;
  fallback.removeAttribute('hidden');
  if (!src) { logo.removeAttribute('src'); return; }
  logo.onload = () => { logo.hidden = false; fallback.setAttribute('hidden', ''); };
  logo.src = src;
}

function previewTime(side, unix) {
  const time = $('preview-' + side + '-time');
  const stamp = new Date((unix ?? NaN) * 1000);
  const iso = Number.isFinite(stamp.valueOf()) ? stamp.toISOString() : '';
  time.textContent = iso ? iso.slice(11, 16) + 'z' : '—';
  if (iso) time.dateTime = iso;
  else time.removeAttribute('datetime');
  $('preview-' + side + '-date').textContent = iso ? utcDate.format(stamp) : '';
}

function previewAirport(side, icao, iata, name) {
  const code = /^[A-Z0-9]{3}$/u.test(iata ?? '') ? iata : icao;
  $('preview-' + side).textContent = code;
  $('preview-' + side + '-name').textContent = [code !== icao && icao, name].filter(Boolean).join(' · ');
}

function showPreview({ flight, times }) {
  showAirlineSymbol('preview', flight.airline.icao);
  $('preview-flight-number').textContent = flight.airline.callsign || flight.number || '—';
  $('preview-aircraft').textContent = [flight.aircraft, flight.registration].filter(Boolean).join(' · ');
  previewAirport('origin', flight.origin, flight.originIata, flight.originName);
  previewAirport('destination', flight.destination, flight.destinationIata, flight.destinationName);
  const departure = times.offBlockUnix ?? times.estimatedOffBlockUnix;
  const arrival = times.onBlockUnix ?? times.estimatedOnBlockUnix;
  previewTime('from', departure);
  previewTime('to', arrival);
  const blockMinutes = Number.isFinite(departure) && Number.isFinite(arrival) ? Math.round((arrival - departure) / 60) : 0;
  $('preview-block').hidden = blockMinutes <= 0;
  $('preview-duration').textContent = Math.floor(blockMinutes / 60) + 'h ' + String(blockMinutes % 60).padStart(2, '0') + 'm';
}

async function flightRequest(body, controller = new AbortController()) {
  const timer = setTimeout(() => controller.abort(), body?.action === 'fetch' ? 30000 : bridgeTimeoutMs);
  try {
    const headers = { Accept: 'application/json' };
    const options = body ? {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : { headers };
    const response = await fetch('/api/simbrief', { ...options, signal: controller.signal, cache: 'no-store' });
    return await readFlightReply(response, body?.action === 'discard');
  } finally { clearTimeout(timer); }
}

function errorMessage(error) {
  if (error.name === 'AbortError') return 'The request timed out. Try again.';
  if (error.name === 'SyntaxError') return 'Could not read the desktop bridge response. Restart AkiEFB and retry.';
  if (error instanceof TypeError) return 'Could not connect to the desktop bridge. Check the PC and try again.';
  return error.message;
}

function formatRecoveryAge(savedAt) {
  if (!Number.isFinite(savedAt)) return '';
  const mins = Math.max(0, Math.round((Date.now() - savedAt) / 60000));
  if (mins < 1) return 'Saved just now';
  return `Saved ${mins} min ago`;
}

function formatUtcHm(unix) {
  if (!Number.isFinite(unix)) return null;
  const iso = new Date(unix * 1000).toISOString();
  return iso.slice(11, 16) + 'z';
}

function recoveryAirport(side, icao, iata, name) {
  const code = /^[A-Z0-9]{3}$/u.test(iata ?? '') ? iata : (icao || '—');
  $('recovery-' + side).textContent = code;
  $('recovery-' + side + '-name').textContent = [code !== icao && icao, name].filter(Boolean).join(' · ');
}

async function recoveryRequest(action) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), bridgeTimeoutMs);
  try {
    const response = await fetch('/api/flight-recovery', {
      method: action ? 'POST' : 'GET',
      headers: action ? { Accept: 'application/json', 'Content-Type': 'application/json' } : { Accept: 'application/json' },
      body: action ? JSON.stringify({ action }) : undefined,
      signal: controller.signal,
      cache: 'no-store',
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Recovery request failed (${response.status})`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export function bindFlightSetup({ changeFlight, setStatus }) {
  const dialog = $('flight-setup-dialog'), settings = $('settings-dialog');
  const recoveryDialog = $('flight-recovery-dialog');
  const recoveryMessage = $('recovery-message'), recoveryOooi = $('recovery-oooi');
  const recoveryRestore = $('recovery-restore'), recoveryDiscard = $('recovery-discard');
  const preview = $('flight-preview'), message = $('flight-message'), fetchButton = $('flight-fetch');
  const confirm = $('flight-confirm'), confirmPrompt = $('flight-confirm-prompt');
  const cancel = $('flight-cancel'), settingsButton = $('flight-settings');
  const recentSection = $('flight-recent'), recentList = $('flight-recent-list');
  let pilotId = '', accountsLoaded = false;
  let recentOfps = [], selectedSavedKey = null;

  // The launcher owns the account identifiers (Settings, Accounts); the EFB only reads them so
  // there is one place to change and no per-browser copy to keep in sync.
  async function loadAccounts() {
    if (accountsLoaded) return;
    try {
      const response = await fetch('/api/bridge-settings', { cache: 'no-store', signal: AbortSignal.timeout(bridgeTimeoutMs) });
      if (response.ok) pilotId = pilotIdOf((await response.json()).simbriefPilotId);
    } catch { /* The session request can still restore a loaded flight. */ }
    if (!pilotId) await adoptLegacyPilotId();
    accountsLoaded = true;
  }

  // Earlier builds kept the Pilot ID in this browser. Hand it to the launcher once, then forget it.
  async function adoptLegacyPilotId() {
    let saved = '';
    try { saved = pilotIdOf(JSON.parse(localStorage.getItem('akiefb-pilot'))); } catch { saved = ''; }
    if (!saved) return;
    try {
      const response = await fetch('/api/bridge-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ simbriefPilotId: saved }),
        signal: AbortSignal.timeout(bridgeTimeoutMs),
      });
      if (!response.ok) return;
      pilotId = pilotIdOf((await response.json()).simbriefPilotId);
      localStorage.removeItem('akiefb-pilot');
    } catch { /* Keep the local copy until the launcher can take it. */ }
  }
  let draft = null, operation = null, active = null, bridgeId = null, restoring = false, showSetup = false;
  let pendingRecovery = null, recoveryBusy = false;

  function renderRecovery(summary) {
    const f = summary.flight || {};
    showAirlineSymbol('recovery', f.airline);
    $('recovery-callsign').textContent = f.callsign || '—';
    $('recovery-aircraft').textContent = [f.aircraft, f.registration].filter(Boolean).join(' · ');
    $('recovery-phase').textContent = summary.phase || 'PREFLIGHT';
    $('recovery-age').textContent = formatRecoveryAge(summary.savedAt);
    recoveryAirport('origin', f.origin, f.originIata, f.originName);
    recoveryAirport('destination', f.destination, f.destinationIata, f.destinationName);
    const items = [
      ['OUT', formatUtcHm(summary.events?.out)],
      ['OFF', formatUtcHm(summary.events?.off)],
      ['ON', formatUtcHm(summary.events?.on)],
    ].filter(([, text]) => Boolean(text));
    recoveryOooi.replaceChildren(...items.map(([label, text]) => {
      const wrap = document.createElement('div');
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = text;
      wrap.append(dt, dd);
      return wrap;
    }));
    recoveryOooi.hidden = items.length === 0;
  }

  function showRecovery(summary) {
    if (!summary || active) return;
    pendingRecovery = summary;
    renderRecovery(summary);
    recoveryMessage.hidden = true;
    recoveryMessage.textContent = '';
    recoveryRestore.disabled = recoveryDiscard.disabled = recoveryBusy;
    recoveryRestore.textContent = 'Restore flight';
    if (dialog.open) { showSetup = false; dialog.close(); }
    if (!settings.open && !recoveryDialog.open) {
      recoveryDialog.showModal();
      recoveryRestore.focus();
    }
    setStatus('idle', 'Previous flight available');
  }

  function closeRecovery() {
    pendingRecovery = null;
    if (recoveryDialog.open) recoveryDialog.close();
  }

  function renderRecentOfps() {
    if (!recentSection || !recentList) return;
    if (!recentOfps.length) {
      recentSection.hidden = true;
      recentList.replaceChildren();
      return;
    }
    const tone = document.documentElement.dataset.themeTone;
    const busy = Boolean(operation);
    recentList.replaceChildren(...recentOfps.map(item => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'flight-recent-item';
      button.setAttribute('role', 'listitem');
      button.disabled = busy;
      if (selectedSavedKey && selectedSavedKey === item.key) button.setAttribute('aria-current', 'true');

      const mark = document.createElement('span');
      mark.className = 'flight-recent-mark';
      const logoSrc = airlineLogoPath(item.flight?.airline, tone);
      if (logoSrc) {
        const img = document.createElement('img');
        img.alt = '';
        img.src = logoSrc;
        img.onerror = () => {
          mark.classList.add('is-fallback');
          mark.innerHTML = PLANE_SVG;
        };
        mark.append(img);
      } else {
        mark.classList.add('is-fallback');
        mark.innerHTML = PLANE_SVG;
      }

      const main = document.createElement('span');
      main.className = 'flight-recent-main';
      const head = document.createElement('span');
      head.className = 'flight-recent-head';
      const callsign = document.createElement('strong');
      callsign.textContent = item.flight?.callsign || '—';
      const route = document.createElement('span');
      route.textContent = [item.flight?.origin, item.flight?.destination].filter(Boolean).join(' → ') || '—';
      head.append(callsign, route);

      const meta = document.createElement('span');
      meta.className = 'flight-recent-meta';
      meta.textContent = [item.flight?.aircraft, item.flight?.registration].filter(Boolean).join(' · ') || 'Saved OFP';
      main.append(head, meta);

      const stamp = document.createElement('span');
      stamp.className = 'flight-recent-time';
      stamp.textContent = formatRecentStamp(item);

      button.append(mark, main, stamp);
      button.onclick = () => void loadSavedOfp(item.key);
      return button;
    }));
    recentSection.hidden = false;
  }

  async function loadRecentOfps() {
    try {
      const response = await fetch('/api/ofp/recent', { cache: 'no-store', signal: AbortSignal.timeout(bridgeTimeoutMs) });
      if (!response.ok) return;
      const data = await response.json();
      recentOfps = Array.isArray(data?.ofps) ? data.ofps.slice(0, 5) : [];
      renderRecentOfps();
    } catch { /* Cached list is optional when bridge is unreachable. */ }
  }

  async function loadSavedOfp(key) {
    if (operation || !key) return;
    discardDraft();
    selectedSavedKey = key;
    present('Loading saved OFP…');
    const result = await run({ action: 'load-saved', key });
    if (!result) {
      selectedSavedKey = null;
      renderRecentOfps();
      return;
    }
    if (!result.id || !result.flight?.airline || !result.times) {
      selectedSavedKey = null;
      importFailed(new Error('The saved OFP could not be loaded.'));
      return;
    }
    bridgeId = result.bridgeId ?? bridgeId;
    draft = result;
    showPreview(draft);
    setStatus(active ? 'ready' : 'idle', 'SimBrief · Saved OFP');
    present();
  }

  function updateControls() {
    const confirming = operation?.action === 'confirm';
    const showingSaved = Boolean(draft && selectedSavedKey);
    preview.hidden = confirmPrompt.hidden = confirm.hidden = $('flight-ofp').hidden = !draft;
    fetchButton.hidden = !pilotId || (Boolean(draft) && !showingSaved);
    fetchButton.classList.toggle('primary', !draft);
    fetchButton.textContent = showingSaved ? 'Fetch latest' : 'Retry';
    settingsButton.hidden = Boolean(draft);
    settingsButton.classList.toggle('primary', !pilotId);
    fetchButton.disabled = confirm.disabled = $('flight-ofp').disabled = Boolean(operation);
    cancel.disabled = confirming;
    confirm.textContent = confirming ? 'Confirming…' : 'Confirm flight';
    renderRecentOfps();
  }

  function showPendingSetup() {
    if (!showSetup || settings.open || dialog.open) return;
    dialog.showModal();
    (draft ? confirm : pilotId ? fetchButton : settingsButton).focus();
  }

  function present(text = '') {
    showSetup = true;
    message.textContent = text;
    message.hidden = !text;
    updateControls();
    showPendingSetup();
    void loadRecentOfps();
  }

  function setSessionStatus() {
    setStatus(active ? 'ready' : 'idle', active ? 'SimBrief · Active flight' : 'No active flight');
  }

  function discardDraft() {
    if (draft) void flightRequest({ action: 'discard', id: draft.id }).catch(() => {});
    draft = null;
    selectedSavedKey = null;
  }

  function cancelSetup() {
    if (operation?.action === 'confirm') return;
    operation?.controller.abort();
    operation = null;
    discardDraft();
    showSetup = false;
    dialog.close();
    setSessionStatus();
  }

  function openSettings() {
    if (settings.open || operation?.action === 'confirm') return;
    if (dialog.open) dialog.close();
    document.dispatchEvent(new Event('akiefb:settings-open'));
    settings.showModal();
  }

  function adopt(session) {
    if (typeof session?.bridgeId !== 'string') throw new Error('Restart the desktop bridge and reload the EFB.');
    bridgeId = session.bridgeId;
    if (session.flight?.id !== active?.id) {
      $('ofp-reader').close();
      changeFlight(session.flight, session.seenEvents);
    }
    active = session.flight;
    $('ofp-open').disabled = !active;
    setSessionStatus();
  }

  function importFailed(error) {
    present(errorMessage(error));
    setStatus(active ? 'ready' : 'error', active ? 'SimBrief · Active flight' : 'Flight import failed');
  }

  async function run(body) {
    const request = { action: body.action, controller: new AbortController() };
    operation = request;
    updateControls();
    try {
      const result = await flightRequest(body, request.controller);
      return operation === request ? result : null;
    } catch (error) {
      if (operation === request) importFailed(error);
      return null;
    } finally {
      if (operation === request) { operation = null; updateControls(); }
    }
  }

  async function fetchPreview(automatic = false) {
    if (operation) return;
    discardDraft();
    if (!pilotId) {
      present('Set the SimBrief Pilot ID in the AkiEFB launcher (Settings, Accounts), then reload this page.');
      return;
    }
    if (dialog.open) present('Fetching the latest OFP…');
    setStatus('loading', 'SimBrief · Fetching plan');
    const result = await run({ action: 'fetch', automatic });
    if (!result) return;
    if (result.bridgeId && !result.id) {
      showSetup = false;
      if (dialog.open) dialog.close();
      adopt(result);
      return;
    }
    if (!result.id || !result.flight?.airline || !result.times) {
      importFailed(new Error('The desktop bridge returned an incomplete plan. Try fetching it again.'));
      return;
    }
    bridgeId = result.bridgeId ?? bridgeId;
    draft = result;
    showPreview(draft);
    setStatus(active ? 'ready' : 'idle', 'SimBrief · Awaiting confirmation');
    present();
  }

  async function restore() {
    if (restoring || operation || dialog.open || settings.open || recoveryBusy) return;
    restoring = true;
    const current = active;
    try {
      await loadAccounts();
      const session = await flightRequest();
      if (operation || active !== current) return;
      const newBridge = session?.bridgeId !== bridgeId;
      adopt(session);
      if (!active && session?.recovery) {
        showRecovery(session.recovery);
      } else {
        if (pendingRecovery) closeRecovery();
        if (newBridge && !active) await fetchPreview(true);
      }
    } catch (error) {
      if (operation || active !== current) return;
      if (active) setStatus('stale', 'Desktop bridge unavailable');
      else importFailed(error);
    } finally { restoring = false; }
  }

  async function resolveRecovery(action) {
    if (recoveryBusy || !pendingRecovery) return;
    recoveryBusy = true;
    recoveryRestore.disabled = recoveryDiscard.disabled = true;
    recoveryRestore.textContent = action === 'restore' ? 'Restoring…' : 'Restore flight';
    recoveryMessage.hidden = true;
    try {
      const result = await recoveryRequest(action);
      closeRecovery();
      if (action === 'restore' && result.flight) {
        adopt(result);
      } else if (!active) {
        await fetchPreview(true);
      }
    } catch (error) {
      recoveryMessage.textContent = errorMessage(error);
      recoveryMessage.hidden = false;
      if (/expired|no longer available/i.test(error.message)) {
        closeRecovery();
        if (!active) void fetchPreview(true);
      }
    } finally {
      recoveryBusy = false;
      recoveryRestore.disabled = recoveryDiscard.disabled = false;
      recoveryRestore.textContent = 'Restore flight';
    }
  }


  confirm.onclick = async () => {
    if (!draft || operation) return;
    present('Activating the flight…');
    const session = await run({ action: 'confirm', id: draft.id });
    if (!session) {
      discardDraft();
      updateControls();
      return;
    }
    if (!session.flight || typeof session.bridgeId !== 'string') {
      discardDraft();
      importFailed(new Error('The desktop bridge could not confirm this flight. Try again.'));
      return;
    }
    draft = null;
    selectedSavedKey = null;
    showSetup = false;
    dialog.close();
    adopt(session);
  };
  recoveryRestore.onclick = () => void resolveRecovery('restore');
  recoveryDiscard.onclick = () => void resolveRecovery('discard');
  recoveryDialog.oncancel = event => { event.preventDefault(); };
  fetchButton.onclick = () => void fetchPreview();
  $('flight-ofp').onclick = () => openOriginalOfp(draft);
  $('ofp-open').onclick = () => openOriginalOfp(active);
  settingsButton.onclick = openSettings;
  cancel.onclick = cancelSetup;
  dialog.oncancel = event => { event.preventDefault(); cancelSetup(); };
  $('close-settings').onclick = () => settings.close();
  settings.addEventListener('close', showPendingSetup);
  window.addEventListener('pageshow', event => { if (event.persisted) void restore(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void restore(); });
  document.addEventListener('akiefb-theme', () => {
    if (draft?.flight?.airline) showAirlineSymbol('preview', draft.flight.airline.icao);
    if (recentOfps.length) renderRecentOfps();
  });
  document.addEventListener(TELEMETRY_EVENT, () => {
    const { snapshot } = currentLive();
    if (!snapshot) return;
    if (snapshot.recovery && !active) {
      if (pendingRecovery?.id !== snapshot.recovery.id || !recoveryDialog.open) showRecovery(snapshot.recovery);
    } else if (!snapshot.recovery && pendingRecovery) {
      closeRecovery();
    }
    if (snapshot.bridgeId && (snapshot.bridgeId !== bridgeId || snapshot.flightId !== (active?.id ?? null))) void restore();
  });
  return { openSettings, importFlight: () => void fetchPreview(), startup: restore() };
}
