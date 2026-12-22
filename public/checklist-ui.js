// Interactive QRH / Normal Checklist UI controller (two-column phase sidebar, centered manual cards,
// and OOOI prerequisite checking).
import {
  CHECKLIST_REMINDERS_STORAGE_KEY,
  ChecklistSessionState,
  DEFAULT_CHECKLIST_REMINDERS_ENABLED,
  evaluateGatedOooiChecklistWarning,
  getChecklistPack,
  listChecklistPacks,
  resolveChecklistFamily,
  shouldShowChecklistReminderNotice,
} from '/checklist-data.js';

const $ = id => document.getElementById(id);
const STORAGE_PREFIX = 'akiefb-checklist-v1:';

function readChecklistRemindersPref() {
  try {
    return localStorage.getItem(CHECKLIST_REMINDERS_STORAGE_KEY) === 'true';
  } catch {
    return DEFAULT_CHECKLIST_REMINDERS_ENABLED;
  }
}

const state = new ChecklistSessionState(getChecklistPack('A330'));
let activePlan = null;
let storageKey = `${STORAGE_PREFIX}session`;
let uiBound = false;
let reminderUiBound = false;
let checklistRemindersEnabled = readChecklistRemindersPref();
let reminderNoticeDismissed = false;

export function getChecklistRemindersEnabled() {
  return checklistRemindersEnabled;
}

export function setChecklistRemindersEnabled(enabled) {
  const next = Boolean(enabled);
  const turnedOff = checklistRemindersEnabled && !next;
  checklistRemindersEnabled = next;
  if (next || turnedOff) {
    reminderNoticeDismissed = false;
  }
  try {
    localStorage.setItem(CHECKLIST_REMINDERS_STORAGE_KEY, String(next));
  } catch { /* Session-only fallback. */ }
  const toggle = $('settings-checklist-reminders');
  if (toggle) toggle.checked = next;
  return checklistRemindersEnabled;
}

function bindReminderControls() {
  if (reminderUiBound || typeof document === 'undefined') return;
  reminderUiBound = true;

  const toggle = $('settings-checklist-reminders');
  if (toggle) {
    toggle.checked = checklistRemindersEnabled;
    toggle.onchange = () => {
      setChecklistRemindersEnabled(toggle.checked);
    };
  }
  document.addEventListener('akiefb:settings-open', () => {
    const el = $('settings-checklist-reminders');
    if (el) el.checked = checklistRemindersEnabled;
  });

  const dialog = $('checklist-reminder-dialog');
  const closeBtn = $('checklist-reminder-close');
  const dismissBtn = $('checklist-reminder-dismiss');
  const openSettingsBtn = $('checklist-reminder-open-settings');
  const enableBtn = $('checklist-reminder-enable');

  const dismissNotice = () => {
    reminderNoticeDismissed = true;
    if (dialog?.open) dialog.close();
  };
  if (closeBtn) closeBtn.onclick = dismissNotice;
  if (dismissBtn) dismissBtn.onclick = dismissNotice;
  if (enableBtn) {
    enableBtn.onclick = () => {
      setChecklistRemindersEnabled(true);
      if (dialog?.open) dialog.close();
    };
  }
  if (openSettingsBtn) {
    openSettingsBtn.onclick = () => {
      reminderNoticeDismissed = true;
      if (dialog?.open) dialog.close();
      document.dispatchEvent(new CustomEvent('akiefb:open-settings-tab', {
        detail: { tab: 'simulator', focusId: 'settings-checklist-reminders' },
      }));
    };
  }
  if (dialog) {
    dialog.addEventListener('cancel', () => {
      reminderNoticeDismissed = true;
    });
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const { top, right, bottom, left } = dialog.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) {
        dismissNotice();
      }
    });
  }
}

function maybeShowReminderOffNotice() {
  if (typeof document === 'undefined') return false;
  if (!shouldShowChecklistReminderNotice({
    remindersEnabled: checklistRemindersEnabled,
    noticeDismissed: reminderNoticeDismissed,
  })) {
    return false;
  }
  const dialog = $('checklist-reminder-dialog');
  if (!dialog || dialog.open || document.querySelector('dialog[open]:not(#update-tour)')) return false;
  dialog.showModal();
  $('checklist-reminder-enable')?.focus();
  return true;
}

if (typeof document !== 'undefined') {
  bindReminderControls();
}

function flightKeyOf(plan) {
  if (!plan?.flight) return 'session';
  const callsign = plan.flight.airline?.callsign || plan.flight.number || 'flight';
  const offBlock = plan.planned?.times?.offBlockUnix ?? '0';
  return `${callsign}:${offBlock}`;
}

function saveState() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state.serialize()));
  } catch { /* Session-only fallback. */ }
}

function loadState() {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return false;
    return state.restore(JSON.parse(raw));
  } catch {
    return false;
  }
}

function syncFamilySelector() {
  const select = $('checklist-family');
  const pill = $('checklist-variant-pill');
  const autoBtn = $('checklist-auto-match');
  if (select && !select.options.length) {
    for (const pack of listChecklistPacks()) {
      const opt = document.createElement('option');
      opt.value = pack.id;
      opt.textContent = pack.family;
      opt.title = pack.source;
      select.append(opt);
    }
  }
  if (select) {
    select.value = state.pack.id;
    select.title = `${state.pack.source} · For flight simulation only`;
  }
  const ac = activePlan?.flight?.aircraft?.trim() || activePlan?.flight?.aircraftName?.trim();
  const matched = resolveChecklistFamily(activePlan?.flight);
  const isMatchedPack = Boolean(matched && (matched.id === state.pack.id || state.pack.familyGroup === matched.id));
  if (pill) {
    if (state.manualPackOverride) {
      pill.textContent = ac ? `Manual Override · OFP ${ac.toUpperCase()}` : 'Manual Override';
      pill.dataset.mode = 'manual';
      pill.hidden = false;
    } else if (ac && isMatchedPack) {
      pill.textContent = `${ac.toUpperCase()} · Matched`;
      pill.dataset.mode = 'matched';
      pill.hidden = false;
    } else if (ac) {
      pill.textContent = `OFP ${ac.toUpperCase()}`;
      pill.dataset.mode = 'ofp';
      pill.hidden = false;
    } else {
      pill.hidden = true;
    }
  }
  if (autoBtn) {
    autoBtn.hidden = !(state.manualPackOverride && matched);
    if (matched) autoBtn.title = `Switch back to auto-matched ${matched.family} checklist`;
  }
}

function renderSidebar() {
  const sidebar = $('checklist-phases');
  if (!sidebar) return;
  sidebar.replaceChildren(...state.pack.phases.map(phase => {
    const prog = state.phaseProgress(phase.id);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'checklist-phase-btn';
    btn.dataset.phase = phase.id;
    btn.dataset.status = prog.status;
    btn.setAttribute('aria-current', String(phase.id === state.activePhaseId));

    const dot = document.createElement('span');
    dot.className = 'checklist-phase-dot';
    dot.setAttribute('aria-hidden', 'true');
    dot.textContent = prog.complete ? '✓' : '';

    const label = document.createElement('span');
    label.className = 'checklist-phase-label';
    const title = document.createElement('strong');
    title.textContent = phase.title;
    label.append(title);
    if (phase.badge) {
      const badge = document.createElement('small');
      badge.textContent = phase.badge;
      label.append(badge);
    }

    const count = document.createElement('span');
    count.className = 'checklist-phase-count';
    count.textContent = `${prog.done}/${prog.total}`;

    btn.append(dot, label, count);
    btn.onclick = () => {
      if (state.setActivePhase(phase.id)) {
        saveState();
        renderAll({ scrollToActive: false });
        const main = $('checklist-main');
        if (main) main.scrollTop = 0;
      }
    };
    return btn;
  }));
}

function renderPhaseItems({ scrollToActive = false } = {}) {
  const phase = state.getPhase();
  if (!phase) return;
  const prog = state.phaseProgress(phase.id);
  const nextId = state.nextActiveItemId(phase.id);

  const heading = $('checklist-phase-title');
  const trigger = $('checklist-phase-trigger');
  const progressEl = $('checklist-phase-progress');
  const list = $('checklist-items');
  const reminder = $('checklist-reminder');
  const banner = $('checklist-complete-banner');
  const nextBtn = $('checklist-next-phase');
  const resetPhaseBtn = $('checklist-reset-phase');
  const resetAllBtn = $('checklist-reset-all');

  if (heading) heading.textContent = phase.badge ? `${phase.title} (${phase.badge})` : phase.title;
  if (trigger) {
    trigger.textContent = phase.trigger || '';
    trigger.hidden = !phase.trigger;
  }
  if (progressEl) progressEl.textContent = `${prog.done} / ${prog.total}`;
  if (resetPhaseBtn) resetPhaseBtn.disabled = prog.done === 0;
  if (resetAllBtn) resetAllBtn.disabled = state.overallProgress().itemsDone === 0;

  if (list) {
    const nodes = [];
    for (const item of phase.items) {
      if (item.section === 'below-line') {
        const divider = document.createElement('div');
        divider.className = 'checklist-divider';
        divider.setAttribute('role', 'separator');
        divider.textContent = item.dividerLabel || 'Below the Line';
        nodes.push(divider);
      }

      const done = state.isCompleted(item.id);
      const isActive = !done && item.id === nextId;
      const itemState = done ? 'done' : isActive ? 'active' : 'pending';

      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'checklist-card';
      card.dataset.item = item.id;
      card.dataset.state = itemState;
      card.setAttribute('aria-pressed', String(done));
      if (item.note) card.title = item.note;

      const check = document.createElement('span');
      check.className = 'checklist-check';
      check.setAttribute('aria-hidden', 'true');
      check.textContent = done ? '✓' : '';

      const body = document.createElement('span');
      body.className = 'checklist-card-body';

      const summary = document.createElement('span');
      summary.className = 'checklist-summary';
      const challenge = document.createElement('span');
      challenge.className = 'checklist-challenge';
      challenge.textContent = item.challenge;
      const leader = document.createElement('span');
      leader.className = 'checklist-leader';
      leader.setAttribute('aria-hidden', 'true');
      const response = document.createElement('span');
      response.className = 'checklist-response';
      response.textContent = item.response;
      summary.append(challenge, leader, response);
      body.append(summary);

      if (Array.isArray(item.subItems) && item.subItems.length) {
        const sub = document.createElement('span');
        sub.className = 'checklist-subitems';
        for (const text of item.subItems) {
          const chip = document.createElement('span');
          chip.textContent = text;
          sub.append(chip);
        }
        body.append(sub);
      }

      card.append(check, body);
      card.onclick = () => {
        const result = state.toggleItem(item.id);
        if (!result) return;
        saveState();
        renderAll({ scrollToActive: result.completed });
      };
      nodes.push(card);
    }
    list.replaceChildren(...nodes);
  }

  if (reminder) {
    reminder.textContent = phase.reminder || '';
    reminder.hidden = !phase.reminder;
  }

  if (banner) {
    banner.hidden = !prog.complete;
  }
  if (nextBtn) {
    const nextPhase = state.nextPhaseId(phase.id);
    const nextObj = nextPhase ? state.getPhase(nextPhase) : null;
    nextBtn.hidden = !nextObj;
    if (nextObj) {
      nextBtn.textContent = `Next: ${nextObj.title} ›`;
      nextBtn.onclick = () => {
        state.setActivePhase(nextObj.id);
        saveState();
        renderAll({ scrollToActive: false });
        const main = $('checklist-main');
        if (main) main.scrollTop = 0;
      };
    }
  }

  if (scrollToActive && typeof document !== 'undefined') {
    const target = prog.complete
      ? banner
      : list?.querySelector('.checklist-card[data-state="active"]');
    target?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }
}

function renderAll(options) {
  syncFamilySelector();
  renderSidebar();
  renderPhaseItems(options);
}

function bindChecklistUi() {
  if (uiBound || typeof document === 'undefined') return;
  uiBound = true;
  const select = $('checklist-family');
  const autoBtn = $('checklist-auto-match');
  const resetPhaseBtn = $('checklist-reset-phase');
  const resetAllBtn = $('checklist-reset-all');

  if (select) {
    select.onchange = () => {
      const pack = getChecklistPack(select.value);
      state.selectManualPack(pack);
      saveState();
      renderAll({ scrollToActive: false });
      const main = $('checklist-main');
      if (main) main.scrollTop = 0;
    };
  }
  if (autoBtn) {
    autoBtn.onclick = () => {
      state.resetToAutoMatch(activePlan?.flight);
      saveState();
      renderAll({ scrollToActive: false });
      const main = $('checklist-main');
      if (main) main.scrollTop = 0;
    };
  }
  if (resetPhaseBtn) {
    resetPhaseBtn.onclick = () => {
      state.resetPhase();
      saveState();
      renderAll({ scrollToActive: false });
    };
  }
  if (resetAllBtn) {
    resetAllBtn.onclick = () => {
      state.resetAll();
      saveState();
      renderAll({ scrollToActive: false });
    };
  }
}

export function setChecklistPlan(plan) {
  activePlan = plan || null;
  const nextKey = `${STORAGE_PREFIX}${flightKeyOf(plan)}`;
  const isNewFlight = nextKey !== storageKey;
  if (isNewFlight) {
    storageKey = nextKey;
    state.syncPlanAircraft(plan?.flight, { isNewFlight: true });
    loadState();
  } else {
    state.syncPlanAircraft(plan?.flight, { isNewFlight: false });
  }
  if (uiBound) renderAll({ scrollToActive: false });
}

export function refreshChecklist() {
  bindReminderControls();
  bindChecklistUi();
  loadState();
  renderAll({ scrollToActive: false });
  maybeShowReminderOffNotice();
}

/**
 * Evaluate prerequisite checklists for an OOOI event ('out'|'off'|'on'|'in').
 * Fires ONLY when:
 *   1. "Enable Checklist Reminders" in Settings is ON (`true`), AND
 *   2. A valid checklist applies to the current flight (Auto-Matched or manually selected).
 */
export function checkOooiChecklistPrerequisites(event) {
  return evaluateGatedOooiChecklistWarning(event, state, {
    aircraft: activePlan?.flight,
    remindersEnabled: checklistRemindersEnabled,
  });
}
