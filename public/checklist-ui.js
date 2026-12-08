// Interactive QRH / Normal Checklist UI controller (two-column phase sidebar, centered manual cards,
// and OOOI prerequisite checking).
import {
  ChecklistSessionState,
  evaluateOooiChecklistWarning,
  getChecklistPack,
  listChecklistPacks,
  resolveChecklistFamily,
} from '/checklist-data.js';

const $ = id => document.getElementById(id);
const STORAGE_PREFIX = 'akiefb-checklist-v1:';

const state = new ChecklistSessionState(getChecklistPack('A330'));
let activePlan = null;
let storageKey = `${STORAGE_PREFIX}session`;
let uiBound = false;
let userInteracted = false;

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
      opt.textContent = `${pack.family} (${pack.source})`;
      select.append(opt);
    }
  }
  if (select) select.value = state.pack.id;
  const ac = activePlan?.flight?.aircraft?.trim();
  const matched = ac ? resolveChecklistFamily(ac) : null;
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
      userInteracted = true;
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
        userInteracted = true;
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
        userInteracted = true;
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
      userInteracted = true;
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
      userInteracted = true;
      state.resetToAutoMatch(activePlan?.flight?.aircraft);
      saveState();
      renderAll({ scrollToActive: false });
      const main = $('checklist-main');
      if (main) main.scrollTop = 0;
    };
  }
  if (resetPhaseBtn) {
    resetPhaseBtn.onclick = () => {
      userInteracted = true;
      state.resetPhase();
      saveState();
      renderAll({ scrollToActive: false });
    };
  }
  if (resetAllBtn) {
    resetAllBtn.onclick = () => {
      userInteracted = true;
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
    userInteracted = false;
    state.syncPlanAircraft(plan?.flight?.aircraft, { isNewFlight: true });
    loadState();
  } else {
    state.syncPlanAircraft(plan?.flight?.aircraft, { isNewFlight: false });
  }
  if (uiBound) renderAll({ scrollToActive: false });
}

export function refreshChecklist() {
  bindChecklistUi();
  userInteracted = true;
  loadState();
  renderAll({ scrollToActive: false });
}

/**
 * Evaluate prerequisite checklists for an OOOI event ('out'|'off'|'on'|'in').
 * Active whenever the flight's aircraft matches the active checklist family (e.g. A330/A350/B777),
 * the crew manually selected a checklist pack, or the crew has actively opened/used the Checklist.
 */
export function checkOooiChecklistPrerequisites(event) {
  const matched = resolveChecklistFamily(activePlan?.flight?.aircraft);
  const packMatches = Boolean(matched && (matched.id === state.pack.id || state.pack.familyGroup === matched.id));
  const applicable = Boolean(packMatches || state.manualPackOverride || userInteracted);
  if (!applicable) {
    return { incomplete: false, missingPhases: [], messages: [], primaryMessage: null };
  }
  return evaluateOooiChecklistWarning(event, state);
}
