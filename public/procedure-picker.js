import { procedureName as upper } from './clearance-procedures.js';
import {
  procedureSuggestions, corridorAnchor, matchReason, matchApproachVias, routeGeometryFromPlan,
} from './procedure-match.js';
import { runwayApproaches, arrivalChecks } from './arrival-model.js';
import { resolveExpectedRunways } from './runway-context.js';
import {
  createProcedureMap, collectProcedureGeometry, summarizeConstraints,
} from './procedure-map.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Match an approach row against either a full label ("ILS Y 34L") or short OFP/manual label ("ILS Y" + runway). */
export function resolveApproachRow(airport, label, runway = '') {
  const target = upper(label);
  const rwy = upper(runway);
  if (!target || target === 'NONE') return null;
  const rows = airport?.approaches ?? [];
  return rows.find(row => row.label === target)
    ?? (rwy ? rows.find(row => row.label === `${target} ${rwy}`) : null)
    ?? (rwy ? rows.find(row => row.runway === rwy && upper(row.type) === target) : null)
    ?? null;
}

const appVias = (airport, label, runway = '') => resolveApproachRow(airport, label, runway)?.transitions ?? [];

// A choice either advances a draft or supplies the complete patch to save, never both.
export function procedurePage(plan, airport, side, draft) {
  const arrival = side === 'arrival';
  const proc = arrival ? 'star' : 'sid';
  const { rwy, app } = draft;
  if (draft.editVia) {
    const choices = appVias(airport, app, rwy).map(label => ({ label, patch: { via: label } }));
    choices.push({ label: 'AUTO', patch: { via: '' } }, { label: 'NO VIA', patch: { via: 'NONE' } });
    return { field: 'via', title: 'APP VIA', choices };
  }
  if (arrival && !app) {
    const planned = plan.flight.arrivalRunway === rwy ? upper(plan.flight.arrivalApproach) : '';
    const choices = runwayApproaches(airport.approaches, rwy).map(row => {
      const ils = row.ils;
      const detail = [ils?.ident, ils?.frequencyMHz, Number.isFinite(ils?.courseMag) && 'CRS ' + Math.round(ils.courseMag),
        row.transitions.length && row.transitions.length + ' VIA'].filter(Boolean).join(' · ');
      return { label: row.label, detail, ofp: Boolean(planned && (row.label === planned || row.label === planned + ' ' + rwy)),
        next: { rwy, app: row.label, via: '' } };
    });
    choices.push({ label: 'NO APP', next: { rwy, app: 'NONE', via: '' } });
    return { field: 'app', title: 'APP', choices };
  }

  const { items, fix } = procedureSuggestions(plan, side, rwy, arrival ? airport.starProcedures : airport.procedures);
  if (draft[proc]) {
    const selected = items.find(item => item.name === draft[proc]);
    const choices = (selected?.transitions ?? []).map(branch => ({
      label: branch.name, ofp: branch.ofp, match: branch.match, patch: { ...draft, trans: branch.name },
    }));
    choices.push({ label: 'NO TRANS', patch: { ...draft, trans: 'NONE' } });
    return { field: 'trans', title: arrival ? 'STAR TRANS' : 'TRANS', fix, choices };
  }
  const choices = items.map(item => {
    const next = { ...draft, [proc]: item.name };
    const branches = item.transitions;
    const endpoint = arrival ? item.entry : item.exit;
    const detail = branches.length > 1 ? branches.length + ' TRANS ›'
      : branches.length ? 'TRANS ' + branches[0].name : endpoint && (arrival ? 'Entry ' : 'Exit ') + endpoint;
    // If navdata no longer has the planned branch, don't silently reattach it via a blank field.
    const planned = arrival ? plan.flight.star : plan.flight.sid;
    const plannedTrans = arrival ? plan.flight.starTransition : plan.flight.sidTransition;
    const trans = branches[0]?.name ?? (item.name === upper(planned) && plannedTrans ? 'NONE' : '');
    return { label: item.name, detail, ofp: item.ofp, match: item.match,
      ...(branches.length > 1 ? { next } : { patch: { ...next, trans } }) };
  });
  if (!arrival) choices.push({ label: 'RV', detail: 'Radar vectors', patch: { rwy, sid: 'RV', trans: '' } });
  const title = proc.toUpperCase();
  choices.push({ label: 'NO ' + title, patch: { ...draft, [proc]: 'NONE', trans: '' } });
  return { field: proc, title, fix, choices };
}

/** Combine match reason and secondary detail without repeating the same entry/exit fix or transition. */
export function formatCardSubtitle(reason, detail) {
  const r = String(reason ?? '').trim();
  const d = String(detail ?? '').trim();
  if (!r) return d;
  if (!d) return r;
  const rUpper = r.toUpperCase();
  const dUpper = d.toUpperCase();
  if (rUpper.includes(dUpper)) return r;
  const fixMatch = dUpper.match(/^(?:ENTRY|EXIT|TRANS)\s+([A-Z0-9]+)$/u);
  if (fixMatch && new RegExp(`\\b${fixMatch[1]}\\b`, 'u').test(rUpper)) return r;
  return `${r} · ${d}`;
}

/**
 * Compute the contextual next-step CTA for the list footer bar.
 * Returns empty ctaLabel on the final step (no redundant Done button; top-right ✕ closes).
 */
export function computeNextStep({ side, stage, effective = {}, savedValues = {}, hasTransitions = false, hasVias = false }) {
  if (side === 'departure') {
    if (stage === 'sid' && hasTransitions && !savedValues.trans) {
      return { nextStage: 'trans', ctaLabel: 'Next: TRANS →' };
    }
    return { nextStage: null, ctaLabel: '' };
  }
  if (stage === 'app') {
    if (!savedValues.star) return { nextStage: 'star', ctaLabel: 'Next: STAR →' };
    if (hasVias && !savedValues.via && effective.app && effective.app !== 'NONE') {
      return { nextStage: 'via', ctaLabel: 'Next: VIA →' };
    }
    return { nextStage: null, ctaLabel: '' };
  }
  if (stage === 'star') {
    if (hasVias && !savedValues.via && effective.app && effective.app !== 'NONE') {
      return { nextStage: 'via', ctaLabel: 'Next: VIA →' };
    }
    return { nextStage: null, ctaLabel: '' };
  }
  return { nextStage: null, ctaLabel: '' };
}

/**
 * Pure interactive state manager for Option 2 guided stepper, desktop hover + click-to-apply,
 * touch/iPad non-committing preview, and keyboard navigation (testable without DOM).
 */
export function createPickerPreviewState({ previewOnTap = false } = {}) {
  let state = {
    stage: 'sid', // DEP: 'sid' | 'trans'; ARR: 'app' | 'star' | 'via'
    runway: '',
    hovered: null, // { id, branch } — ephemeral mouse hover preview (never commits)
    focused: null, // { id, branch } — pinned preview (eye icon, Preview on tap, or keyboard)
    previewOnTap: Boolean(previewOnTap),
    showGhosts: false,
    atisOpen: false,
  };

  function defaultBranchFor(candidate) {
    if (!candidate) return '';
    if (candidate.defaultBranch !== undefined) return candidate.defaultBranch;
    const best = (candidate.branches ?? []).find(b => b.ofp || b.match) ?? candidate.branches?.[0];
    return best?.id ?? '';
  }

  return {
    get() { return state; },
    activePreview() {
      return state.hovered ?? state.focused ?? null;
    },
    open({ runway, stage, focused = null }) {
      state = { ...state, runway: upper(runway), stage, hovered: null, focused, atisOpen: false };
      return state;
    },
    setRunway(runway) {
      state = { ...state, runway: upper(runway), hovered: null, focused: null };
      return state;
    },
    setStage(stage) {
      state = { ...state, stage, hovered: null, focused: null };
      return state;
    },
    setPreviewOnTap(value) {
      state = { ...state, previewOnTap: Boolean(value) };
      return state;
    },
    setShowGhosts(value) {
      state = { ...state, showGhosts: Boolean(value) };
      return state;
    },
    toggleAtis() {
      state = { ...state, atisOpen: !state.atisOpen };
      return state;
    },
    hover(candidate, branch) {
      if (!candidate) {
        state = { ...state, hovered: null };
        return state;
      }
      const nextBranch = branch !== undefined ? branch : defaultBranchFor(candidate);
      state = { ...state, hovered: { id: candidate.id, branch: nextBranch } };
      return state;
    },
    clearHover() {
      if (!state.hovered) return state;
      state = { ...state, hovered: null };
      return state;
    },
    focus(candidate, branch) {
      if (!candidate) {
        state = { ...state, focused: null, hovered: null };
        return state;
      }
      const sameId = state.focused?.id === candidate.id;
      const nextBranch = branch !== undefined ? branch : (sameId ? state.focused.branch : defaultBranchFor(candidate));
      state = { ...state, hovered: null, focused: { id: candidate.id, branch: nextBranch } };
      return state;
    },
    togglePin(candidate, branch) {
      if (!candidate) {
        state = { ...state, focused: null, hovered: null };
        return state;
      }
      const nextBranch = branch !== undefined ? branch : defaultBranchFor(candidate);
      if (state.focused?.id === candidate.id && upper(state.focused.branch) === upper(nextBranch)) {
        state = { ...state, focused: null, hovered: null };
      } else {
        state = { ...state, hovered: null, focused: { id: candidate.id, branch: nextBranch } };
      }
      return state;
    },
    cardTapAction(candidate, branch) {
      const nextBranch = branch !== undefined ? branch : defaultBranchFor(candidate);
      if (state.previewOnTap) {
        this.focus(candidate, nextBranch);
        return { action: 'preview', preview: state.focused };
      }
      return { action: 'apply', branch: nextBranch };
    },
    branchTapAction(candidate, branch) {
      const nextBranch = branch !== undefined ? branch : defaultBranchFor(candidate);
      if (state.previewOnTap || (state.focused && state.focused.id === candidate.id)) {
        this.focus(candidate, nextBranch);
        return { action: 'preview', preview: state.focused };
      }
      return { action: 'apply', branch: nextBranch };
    },
    clearPreview() {
      state = { ...state, focused: null, hovered: null };
      return state;
    },
    moveCandidate(candidates, delta) {
      if (!candidates?.length) return state;
      const currentId = state.focused?.id ?? state.hovered?.id ?? candidates.find(c => c.active)?.id;
      const idx = candidates.findIndex(c => c.id === currentId);
      const nextIdx = idx < 0
        ? (delta >= 0 ? 0 : candidates.length - 1)
        : Math.max(0, Math.min(candidates.length - 1, idx + delta));
      const target = candidates[nextIdx];
      state = { ...state, hovered: null, focused: { id: target.id, branch: defaultBranchFor(target) } };
      return state;
    },
    cycleBranch(candidates, delta) {
      const current = state.focused ?? state.hovered;
      if (!current) return state;
      const candidate = (candidates ?? []).find(c => c.id === current.id);
      const branches = candidate?.branches ?? [];
      if (!branches.length) return state;
      const idx = branches.findIndex(b => b.id === current.branch);
      const nextIdx = idx < 0
        ? 0
        : (idx + delta + branches.length) % branches.length;
      state = { ...state, hovered: null, focused: { id: candidate.id, branch: branches[nextIdx].id } };
      return state;
    },
    buildApplyPatch({ side, stage, runway, candidate, branch, plan, airport = null, currentValues = {} }) {
      if (!candidate) return null;
      const rwy = upper(runway);
      const flight = plan?.flight ?? {};

      if (side === 'departure') {
        if (stage === 'trans') {
          const effSid = upper(currentValues.sid) || (rwy === upper(flight.departureRunway) ? upper(flight.sid) : '');
          const transVal = candidate.id === 'NONE' ? 'NONE' : candidate.id;
          return { rwy, ...(effSid ? { sid: effSid } : {}), trans: transVal };
        }
        if (candidate.id === 'RV') return { rwy, sid: 'RV', trans: '' };
        if (candidate.id === 'NONE') return { rwy, sid: 'NONE', trans: '' };
        const plannedSid = upper(flight.sid);
        const plannedTrans = upper(flight.sidTransition);
        let trans = upper(branch ?? defaultBranchFor(candidate));
        if (!trans && candidate.id === plannedSid && plannedTrans && !(candidate.branches ?? []).some(b => b.id === plannedTrans)) {
          trans = 'NONE';
        }
        return { rwy, sid: candidate.id, trans };
      }

      if (stage === 'app') {
        const patch = candidate.id === 'NONE'
          ? { rwy, app: 'NONE', via: '' }
          : { rwy, app: candidate.id, via: upper(branch ?? defaultBranchFor(candidate)) };
        // Reconcile cross-runway STAR: clear previously saved STAR/TRANS if it does not serve the new runway.
        const savedStar = upper(currentValues.star);
        if (savedStar && savedStar !== 'NONE') {
          const checks = arrivalChecks(airport, { rwy, star: savedStar, app: patch.app });
          const starRows = (airport?.starProcedures ?? []).filter(row => upper(row.star) === savedStar);
          const starServesRunway = !starRows.length || starRows.some(row => !row.runways?.length || row.runways.map(upper).includes(rwy));
          const runwayChanged = Boolean(upper(currentValues.rwy)) && upper(currentValues.rwy) !== rwy;
          if (checks.starMismatch || !starServesRunway || (!airport && runwayChanged)) {
            patch.star = '';
            patch.trans = '';
          }
        }
        return patch;
      }

      if (stage === 'via') {
        const viaVal = candidate.id === 'AUTO' ? '' : candidate.id;
        const effAppRaw = upper(currentValues.app) || (rwy === upper(flight.arrivalRunway) ? upper(flight.arrivalApproach) : '');
        const canonicalApp = resolveApproachRow(airport, effAppRaw, rwy)?.label ?? effAppRaw;
        const patch = { via: viaVal };
        if (rwy && upper(currentValues.rwy) !== rwy) patch.rwy = rwy;
        if (canonicalApp && upper(currentValues.app) !== canonicalApp) patch.app = canonicalApp;
        return patch;
      }

      // stage === 'star'
      const patch = candidate.id === 'NONE'
        ? { rwy, star: 'NONE', trans: '' }
        : (() => {
          const plannedStar = upper(flight.star);
          const plannedTrans = upper(flight.starTransition);
          let trans = upper(branch ?? defaultBranchFor(candidate));
          if (!trans && candidate.id === plannedStar && plannedTrans && !(candidate.branches ?? []).some(b => b.id === plannedTrans)) {
            trans = 'NONE';
          }
          return { rwy, star: candidate.id, trans };
        })();
      // Reconcile cross-runway APP: clear previously saved APP/VIA if it belongs to another runway.
      const savedApp = upper(currentValues.app);
      if (savedApp && savedApp !== 'NONE') {
        const checks = arrivalChecks(airport, { rwy, star: patch.star, app: savedApp });
        const savedAppRow = (airport?.approaches ?? []).find(row => upper(row.label) === savedApp);
        const appWrongRunway = Boolean(savedAppRow?.runway) && upper(savedAppRow.runway) !== rwy;
        const runwayChanged = Boolean(upper(currentValues.rwy)) && upper(currentValues.rwy) !== rwy;
        if (checks.approachMismatch || appWrongRunway || (!airport && runwayChanged)) {
          patch.app = '';
          patch.via = '';
        }
      }
      return patch;
    },
  };
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null && text !== '') node.textContent = text;
  if (className) node.className = className;
  return node;
}

function btn(label, run, className = 'proc-action') {
  const node = el('button', label, className);
  node.type = 'button';
  node.onclick = run;
  return node;
}

function eyeIcon() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'proc-eye-icon');
  const p1 = document.createElementNS(SVG_NS, 'path');
  p1.setAttribute('d', 'M2.2 10s3-5.2 7.8-5.2S17.8 10 17.8 10s-3 5.2-7.8 5.2S2.2 10 2.2 10Z');
  const c = document.createElementNS(SVG_NS, 'circle');
  c.setAttribute('cx', '10'); c.setAttribute('cy', '10'); c.setAttribute('r', '2.4');
  svg.append(p1, c);
  return svg;
}

/** Build structured candidates for the current stage (DEP: SID / TRANS; ARR: APP / STAR / VIA). */
export function buildStageCandidates({ side, stage, runway, plan, airport, catalog, current }) {
  const arrival = side === 'arrival';
  const rwy = upper(runway);
  const flight = plan?.flight ?? {};

  if (!arrival) {
    const { fix, items } = procedureSuggestions(plan, 'departure', rwy, airport?.procedures);
    const activeSid = upper(current.sid) || (rwy === upper(flight.departureRunway) ? upper(flight.sid) : '');
    const activeTrans = upper(current.trans) || (activeSid === upper(flight.sid) ? upper(flight.sidTransition) : '');

    if (stage === 'trans') {
      const selected = items.find(item => item.name === activeSid);
      const candidates = (selected?.transitions ?? []).map(t => {
        const active = upper(activeTrans) === upper(t.name);
        const reason = [t.ofp ? 'OFP' : '', t.match && fix ? `Matches exit ${fix}` : ''].filter(Boolean).join(' · ');
        const detail = t.exit ? `Exit ${t.exit}` : `${activeSid} transition`;
        return {
          id: t.name, label: t.name, kind: 'trans', active, ofp: t.ofp, match: t.match,
          reason, detail, subtitle: formatCardSubtitle(reason, detail),
          branches: [], defaultBranch: '',
        };
      });
      candidates.push({
        id: 'NONE', label: 'NO TRANS', kind: 'trans', active: upper(current.trans) === 'NONE' || !activeTrans,
        ofp: false, match: false, reason: '', detail: 'Direct / end at SID exit', subtitle: 'Direct / end at SID exit',
        branches: [], defaultBranch: '',
      });
      return { fix, candidates, activeId: activeTrans || 'NONE', activeBranch: '' };
    }

    const candidates = items.map(item => {
      const branches = item.transitions.map(t => ({
        id: t.name, label: t.name, ofp: t.ofp, match: t.match,
      }));
      if (branches.length) branches.push({ id: 'NONE', label: 'NO TRANS', ofp: false, match: false });
      const active = item.name === activeSid;
      const reason = matchReason(item, 'departure', fix);
      const bestBranch = active && activeTrans
        ? activeTrans
        : (branches.find(b => b.ofp)?.id ?? branches.find(b => b.match)?.id ?? branches[0]?.id ?? '');
      const detail = branches.length > 1
        ? `${item.transitions.length} TRANS`
        : item.transitions.length === 1
          ? `TRANS ${item.transitions[0].name}`
          : item.exit ? `Exit ${item.exit}` : '';
      return {
        id: item.name,
        label: item.name,
        kind: 'sid',
        active,
        ofp: item.ofp,
        match: item.match,
        reason,
        detail,
        subtitle: formatCardSubtitle(reason, detail),
        endpoint: item.exit || '',
        branches,
        defaultBranch: bestBranch,
      };
    });
    candidates.push(
      { id: 'RV', label: 'RV', kind: 'special', active: activeSid === 'RV', ofp: false, match: false, reason: '', detail: 'Radar vectors', subtitle: 'Radar vectors', branches: [], defaultBranch: '' },
      { id: 'NONE', label: 'NO SID', kind: 'special', active: upper(current.sid) === 'NONE', ofp: false, match: false, reason: '', detail: 'No departure procedure', subtitle: 'No departure procedure', branches: [], defaultBranch: '' },
    );
    return { fix, candidates, activeId: activeSid, activeBranch: activeTrans };
  }

  const activeStar = upper(current.star) || (rwy === upper(flight.arrivalRunway) ? upper(flight.star) : '');
  const activeStarTrans = upper(current.trans) || (activeStar === upper(flight.star) ? upper(flight.starTransition) : '');
  const rawActiveApp = upper(current.app) || (rwy === upper(flight.arrivalRunway) ? upper(flight.arrivalApproach) : '');
  const resolvedActiveApp = resolveApproachRow(airport, rawActiveApp, rwy);
  const activeApp = resolvedActiveApp?.label ?? rawActiveApp;
  const activeVia = upper(current.via);

  const starEntry = catalog?.procedures?.find(p => p.name === activeStar);
  const starExitLeg = starEntry?.legs?.filter(l => l.at && l.ident).at(-1);
  const starExit = starExitLeg ? { ident: starExitLeg.ident, lat: starExitLeg.at[1], lon: starExitLeg.at[0] } : null;

  if (stage === 'app') {
    const plannedApp = rwy === upper(flight.arrivalRunway) ? upper(flight.arrivalApproach) : '';
    const appRows = runwayApproaches(airport?.approaches, rwy);
    const viaMatch = matchApproachVias(
      appRows.map(r => ({ ...r, vias: catalog?.approaches?.find(a => a.label === r.label)?.vias })),
      starExit,
    );
    const candidates = appRows.map(row => {
      const ofp = Boolean(plannedApp && (row.label === plannedApp || row.label === `${plannedApp} ${rwy}`));
      const active = Boolean(activeApp && (row.label === activeApp || row.label === `${activeApp} ${rwy}`));
      const connectedVias = viaMatch.byApproach.get(row.label) ?? [];
      const ils = row.ils;
      const detail = [
        ils?.ident,
        ils?.frequencyMHz,
        Number.isFinite(ils?.courseMag) && `CRS ${String(Math.round(ils.courseMag) % 360 || 360).padStart(3, '0')}°`,
        row.type !== 'LOC' && ils?.glideslopeDeg ? `GS ${ils.glideslopeDeg.toFixed(1)}°` : null,
      ].filter(Boolean).join(' · ');
      const branches = row.transitions.length
        ? [
          { id: '', label: 'AUTO', ofp: false, match: false },
          ...row.transitions.map(v => ({ id: v, label: v, ofp: false, match: connectedVias.includes(v) })),
          { id: 'NONE', label: 'NO VIA', ofp: false, match: false },
        ]
        : [];
      const reason = [
        ofp ? 'OFP' : '',
        connectedVias.length ? `Connects from ${viaMatch.starExitIdent} (${connectedVias[0]})` : '',
      ].filter(Boolean).join(' · ');
      const finalDetail = detail || (row.transitions.length ? `${row.transitions.length} VIA` : row.type);
      const defaultBranch = active ? activeVia : (connectedVias[0] ?? '');
      return {
        id: row.label,
        label: row.label,
        kind: 'approach',
        active,
        ofp,
        match: connectedVias.length > 0,
        reason,
        detail: finalDetail,
        subtitle: formatCardSubtitle(reason, finalDetail),
        branches,
        defaultBranch,
      };
    });
    candidates.push({
      id: 'NONE', label: 'NO APP', kind: 'special', active: upper(current.app) === 'NONE',
      ofp: false, match: false, reason: '', detail: 'Visual / no approach', subtitle: 'Visual / no approach', branches: [], defaultBranch: '',
    });
    return { fix: viaMatch.starExitIdent, candidates, activeId: activeApp, activeBranch: activeVia };
  }

  if (stage === 'via') {
    const appRow = resolvedActiveApp;
    const vias = appRow?.transitions ?? [];
    const viaMatch = appRow
      ? matchApproachVias([{ ...appRow, vias: catalog?.approaches?.find(a => a.label === appRow.label)?.vias }], starExit)
      : { starExitIdent: '', matchedVias: new Set() };
    const candidates = [
      { id: 'AUTO', label: 'AUTO', kind: 'via', active: !activeVia, ofp: false, match: false, reason: '', detail: 'Auto-join STAR exit when exact', subtitle: 'Auto-join STAR exit when exact', branches: [], defaultBranch: '' },
      ...vias.map(v => {
        const matched = viaMatch.matchedVias.has(v);
        const reason = matched ? `Connects from STAR exit ${viaMatch.starExitIdent}` : '';
        const detail = appRow ? `${appRow.label} transition` : 'Approach VIA';
        return {
          id: v, label: v, kind: 'via', active: activeVia === v, ofp: false, match: matched,
          reason, detail, subtitle: formatCardSubtitle(reason, detail),
          branches: [], defaultBranch: '',
        };
      }),
      { id: 'NONE', label: 'NO VIA', kind: 'via', active: activeVia === 'NONE', ofp: false, match: false, reason: '', detail: 'Vectors to final / no VIA', subtitle: 'Vectors to final / no VIA', branches: [], defaultBranch: '' },
    ];
    return { fix: viaMatch.starExitIdent, candidates, activeId: activeVia || 'AUTO', activeBranch: '' };
  }

  // stage === 'star'
  const { fix, items } = procedureSuggestions(plan, 'arrival', rwy, airport?.starProcedures);
  const candidates = items.map(item => {
    const branches = item.transitions.map(t => ({
      id: t.name, label: t.name, ofp: t.ofp, match: t.match,
    }));
    if (branches.length) branches.push({ id: 'NONE', label: 'NO TRANS', ofp: false, match: false });
    const active = item.name === activeStar;
    const reason = matchReason(item, 'arrival', fix);
    const bestBranch = active && activeStarTrans
      ? activeStarTrans
      : (branches.find(b => b.ofp)?.id ?? branches.find(b => b.match)?.id ?? branches[0]?.id ?? '');
    const detail = branches.length > 1
      ? `${item.transitions.length} TRANS`
      : item.transitions.length === 1
        ? `TRANS ${item.transitions[0].name}`
        : item.entry ? `Entry ${item.entry}` : '';
    return {
      id: item.name,
      label: item.name,
      kind: 'star',
      active,
      ofp: item.ofp,
      match: item.match,
      reason,
      detail,
      subtitle: formatCardSubtitle(reason, detail),
      endpoint: item.entry || '',
      branches,
      defaultBranch: bestBranch,
    };
  });
  candidates.push({
    id: 'NONE', label: 'NO STAR', kind: 'special', active: upper(current.star) === 'NONE',
    ofp: false, match: false, reason: '', detail: 'Direct / radar vectors', subtitle: 'Direct / radar vectors', branches: [], defaultBranch: '',
  });
  return { fix, candidates, activeId: activeStar, activeBranch: activeStarTrans };
}

export function setupProcedurePicker({
  side, form, getPlan, getAirport, save, refresh,
  getAtis = () => [], getWind = () => ({ wind: null, label: 'Wind est.' }), getClearance = () => ({}),
}) {
  const arrival = side === 'arrival';
  const prefix = arrival ? 'arr' : 'dep';
  const view = form.closest('.departure-view');
  const list = document.getElementById(prefix + '-runway-list');
  const layout = view.querySelector('.dep-runway-layout');
  const panel = el('section', '', 'panel procedure-picker');
  panel.setAttribute('aria-label', 'Procedure comparison workspace');
  panel.hidden = true;
  layout.append(panel);

  const isTouchPrimary = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(hover: none), (pointer: coarse)').matches;
  const previewState = createPickerPreviewState({ previewOnTap: isTouchPrimary() });
  const fields = arrival ? ['rwy', 'app', 'star', 'trans', 'via'] : ['rwy', 'sid', 'trans'];
  const syncedFieldSet = new Set(fields);
  const input = name => form.elements[name];
  const current = name => upper(input(name)?.value);

  const catalogCache = new Map();
  let catalogController = null;
  let activeCatalog = null;
  let catalogLoading = false;
  let previous = null;
  let open = false;
  let mapInstance = null;
  let lastCandidates = [];
  let lastTouchAt = 0;
  let internalWrite = false;

  const markTouch = event => {
    if (!event || event.type === 'touchstart' || event.pointerType === 'touch') {
      lastTouchAt = performance.now();
    }
  };
  const isTrueMouseHover = event => event.pointerType === 'mouse' && (performance.now() - lastTouchAt) > 700;
  panel.addEventListener('pointerdown', markTouch, { passive: true, capture: true });
  panel.addEventListener('touchstart', markTouch, { passive: true, capture: true });

  // Persistent header controls on the clearance form (Undo + APP VIA).
  const undo = btn('Undo', () => {
    if (previous) {
      internalWrite = true;
      const ok = save(previous);
      internalWrite = false;
      if (ok) {
        previous = null;
        undo.hidden = true;
        refresh();
        if (open) renderAll({ autoFit: true, forceFit: true, animate: true });
      }
    }
  }, 'proc-action proc-undo');
  undo.hidden = true;
  const heading = form.querySelector('.panel-heading');
  heading.querySelector('h2').after(undo);
  const viaBtn = btn('APP VIA ›', () => start({ rwy: current('rwy') || getPlan()?.flight?.arrivalRunway || '', stage: 'via' }));
  viaBtn.hidden = true;
  if (arrival) undo.after(viaBtn);

  // Build stable DOM shell once so basemap SVG & canvas never unmount or lose pan/zoom.
  let ui = null;
  function ensureShell() {
    if (ui) return ui;
    const header = el('div', '', 'proc-header');
    const stepper = el('div', '', 'proc-stepper');
    stepper.setAttribute('role', 'tablist');
    stepper.setAttribute('aria-label', 'Procedure steps');

    const headerRight = el('div', '', 'proc-header-right');
    const expectedWrap = el('button', '', 'proc-expected-pill');
    expectedWrap.type = 'button';
    expectedWrap.onclick = () => {
      previewState.toggleAtis();
      renderAtisDrawer();
    };
    const closeIcon = btn('✕', cancel, 'proc-close-icon');
    closeIcon.setAttribute('aria-label', 'Close procedure comparison');
    headerRight.append(expectedWrap, closeIcon);
    header.append(stepper, headerRight);

    const atisDrawer = el('div', '', 'proc-atis-drawer');
    atisDrawer.hidden = true;

    const workspace = el('div', '', 'proc-workspace');

    // Left pane: uncluttered toolbar + clean flat list + single sticky contextual footer.
    const listPane = el('div', '', 'proc-list-pane');
    const listToolbar = el('div', '', 'proc-list-toolbar');
    const anchorChip = el('span', '', 'proc-anchor-chip');
    const tapPreviewBtn = btn('Tap to preview', () => {
      previewState.setPreviewOnTap(!previewState.get().previewOnTap);
      renderAll({ autoFit: false });
    }, 'proc-mode-pill');
    listToolbar.append(anchorChip, tapPreviewBtn);

    const cardList = el('div', '', 'proc-card-list');
    cardList.setAttribute('role', 'listbox');
    cardList.setAttribute('aria-label', 'Procedure options');

    const listFooter = el('div', '', 'proc-list-footer');
    const footerUndo = btn('Undo', () => undo.click(), 'proc-btn proc-btn-ghost');
    footerUndo.hidden = true;
    const footerNext = btn('', () => {}, 'proc-btn proc-btn-next');
    footerNext.hidden = true;
    listFooter.append(footerUndo, footerNext);
    listFooter.hidden = true;

    listPane.append(listToolbar, cardList, listFooter);

    // Middle pane: compact Procedure Brief / Legs Inspector.
    const detailPane = el('div', '', 'proc-detail-pane');
    detailPane.setAttribute('aria-label', 'Procedure details');

    // Right pane: compact live map stage (Natural Earth SVG basemap + Canvas) + legend + compare dock.
    const mapPane = el('div', '', 'proc-map-pane');
    const mapStage = el('div', '', 'proc-map-stage');
    const baseSvg = document.createElementNS(SVG_NS, 'svg');
    baseSvg.setAttribute('class', 'proc-map-base');
    baseSvg.setAttribute('aria-hidden', 'true');
    const canvas = document.createElement('canvas');
    canvas.className = 'proc-map-canvas';
    const legend = el('div', '', 'proc-map-legend');
    const tools = el('div', '', 'proc-map-tools');
    const fitBtn = btn('Fit', () => mapInstance?.fit(true, { animate: true }), 'proc-map-tool');
    const zoomInBtn = btn('+', () => mapInstance?.zoomBy(0.55), 'proc-map-tool');
    zoomInBtn.setAttribute('aria-label', 'Zoom in');
    const zoomOutBtn = btn('−', () => mapInstance?.zoomBy(-0.55), 'proc-map-tool');
    zoomOutBtn.setAttribute('aria-label', 'Zoom out');
    tools.append(fitBtn, zoomInBtn, zoomOutBtn);

    const mapBanner = el('div', '', 'proc-map-banner');
    mapBanner.hidden = true;

    mapStage.append(baseSvg, canvas, legend, tools, mapBanner);

    const compareDock = el('div', '', 'proc-compare-dock');
    compareDock.hidden = true;

    mapPane.append(mapStage, compareDock);
    workspace.append(listPane, detailPane, mapPane);

    panel.replaceChildren(header, atisDrawer, workspace);
    mapInstance = createProcedureMap(canvas, { baseSvg, container: mapPane });

    ui = {
      header, stepper, expectedWrap, closeIcon,
      atisDrawer, listPane, anchorChip, tapPreviewBtn, cardList,
      listFooter, footerUndo, footerNext,
      detailPane,
      mapPane, mapStage, baseSvg, canvas, legend, mapBanner, compareDock,
    };
    return ui;
  }

  function currentClearanceValues() {
    const c = getClearance() ?? {};
    return {
      rwy: current('rwy') || upper(c.rwy),
      sid: arrival ? '' : (current('sid') || upper(c.sid)),
      star: arrival ? (current('star') || upper(c.star)) : '',
      trans: current('trans') || upper(c.trans),
      app: arrival ? (current('app') || upper(c.app)) : '',
      via: arrival ? (current('via') || upper(c.via)) : '',
    };
  }

  function effectiveValues(curVals) {
    const s = previewState.get();
    const flight = getPlan()?.flight ?? {};
    const airport = getAirport();
    const rwy = s.runway || curVals.rwy || upper(arrival ? flight.arrivalRunway : flight.departureRunway);
    if (!arrival) {
      const sid = curVals.sid || (rwy === upper(flight.departureRunway) ? upper(flight.sid) : '');
      const trans = curVals.trans || (sid === upper(flight.sid) ? upper(flight.sidTransition) : '');
      const { items } = procedureSuggestions(getPlan(), 'departure', rwy, airport?.procedures);
      const sidRow = items.find(i => i.name === sid);
      return { rwy, sid, trans, hasTransitions: Boolean(sidRow?.transitions?.length) };
    }
    const rawApp = curVals.app || (rwy === upper(flight.arrivalRunway) ? upper(flight.arrivalApproach) : '');
    const appRow = resolveApproachRow(airport, rawApp, rwy);
    const app = appRow?.label ?? rawApp;
    const star = curVals.star || (rwy === upper(flight.arrivalRunway) ? upper(flight.star) : '');
    const trans = curVals.trans || (star === upper(flight.star) ? upper(flight.starTransition) : '');
    const via = curVals.via;
    return { rwy, app, star, trans, via, hasVias: Boolean(appRow?.transitions?.length) };
  }

  function currentAirportIcao() {
    const plan = getPlan();
    return upper(arrival ? plan?.flight?.destination : plan?.flight?.origin);
  }

  async function fetchCatalog(icao, runway) {
    if (!icao) return;
    const cacheKey = `${icao}|${side}|${runway}`;
    if (catalogCache.has(cacheKey)) {
      activeCatalog = catalogCache.get(cacheKey);
      catalogLoading = false;
      renderAll({ autoFit: true, forceFit: true, animate: false });
      return;
    }
    catalogController?.abort();
    const ctrl = catalogController = new AbortController();
    catalogLoading = true;
    activeCatalog = null;
    renderAll({ autoFit: false });
    try {
      const params = new URLSearchParams({ icao, side });
      if (runway) params.set('runway', runway);
      const res = await fetch(`/api/airport-procedure-preview?${params}`, { signal: ctrl.signal });
      if (catalogController !== ctrl) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (catalogController !== ctrl) return;
      if (data.status === 'ready') catalogCache.set(cacheKey, data);
      activeCatalog = data;
    } catch {
      if (catalogController !== ctrl) return;
      activeCatalog = { status: 'error', runways: [], procedures: [], approaches: [] };
    } finally {
      if (catalogController === ctrl) {
        catalogController = null;
        catalogLoading = false;
        if (open) renderAll({ autoFit: true, forceFit: true, animate: false });
      }
    }
  }

  function resolveExpected() {
    const airport = getAirport();
    const { wind, label } = getWind() ?? {};
    return resolveExpectedRunways({
      side,
      atisReports: getAtis() ?? [],
      wind,
      windSourceLabel: label || 'Wind est.',
      runwayDetails: airport?.runwayDetails ?? {},
      publishedRunways: airport?.runways ?? [],
    });
  }

  function renderAtisDrawer() {
    if (!ui) return;
    const exp = resolveExpected();
    const s = previewState.get();
    if (!s.atisOpen || (!exp.atisText && !exp.ignoredClauses.length)) {
      ui.atisDrawer.hidden = true;
      return;
    }
    ui.atisDrawer.hidden = false;
    const nodes = [];
    const top = el('div', '', 'proc-atis-drawer-head');
    top.append(
      el('strong', exp.atisCode ? `ATIS ${exp.atisCode}` : 'Live ATIS'),
      btn('Hide', () => { previewState.toggleAtis(); renderAtisDrawer(); }, 'proc-btn-inline'),
    );
    nodes.push(top);
    if (exp.atisText) nodes.push(el('pre', exp.atisText, 'proc-atis-text'));
    if (exp.ignoredClauses.length) {
      nodes.push(el('div', `Ignored non-active RWY clauses: ${exp.ignoredClauses.join(' · ')}`, 'proc-atis-ignored'));
    }
    ui.atisDrawer.replaceChildren(...nodes);
  }

  function formatStepVal(val, fallback = 'Select…') {
    if (!val) return fallback;
    if (val === 'NONE') return 'None';
    return val;
  }

  function renderStepperAndFooter(exp, curVals, eff) {
    const s = previewState.get();
    const stepNodes = [];

    // Context runway anchor pill at start of breadcrumb.
    const rwyChip = el('span', '', 'proc-step-rwy');
    rwyChip.append(el('small', currentAirportIcao() || 'RWY'), el('b', s.runway ? `RWY ${s.runway}` : 'ALL'));
    stepNodes.push(rwyChip);

    const steps = arrival
      ? [
        { id: 'app', label: 'APP', val: formatStepVal(eff.app), done: Boolean(curVals.app) },
        { id: 'star', label: 'STAR', val: formatStepVal(eff.star), done: Boolean(curVals.star) },
        { id: 'via', label: 'VIA', val: eff.via ? formatStepVal(eff.via) : 'AUTO', done: Boolean(curVals.via), disabled: !eff.app || eff.app === 'NONE' || !eff.hasVias },
      ]
      : [
        { id: 'sid', label: 'SID', val: formatStepVal(eff.sid), done: Boolean(curVals.sid) },
        ...(eff.hasTransitions ? [{ id: 'trans', label: 'TRANS', val: formatStepVal(eff.trans, 'Direct'), done: Boolean(curVals.trans) }] : []),
      ];

    steps.forEach(st => {
      stepNodes.push(el('span', '›', 'proc-step-sep'));
      const tab = btn('', () => {
        if (st.disabled) return;
        previewState.setStage(st.id);
        renderAll({ autoFit: true, forceFit: true, animate: true });
      }, 'proc-step-btn');
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(s.stage === st.id));
      tab.disabled = Boolean(st.disabled);
      if (st.done) tab.classList.add('is-done');
      const top = el('small', st.done ? `${st.label} ✓` : st.label);
      const val = el('b', st.val);
      tab.append(top, val);
      stepNodes.push(tab);
    });
    ui.stepper.replaceChildren(...stepNodes);

    // Expected RWY compact badge.
    const rwysText = exp.runways.length ? exp.runways.join('/') : '—';
    ui.expectedWrap.replaceChildren(
      el('span', `EXP ${rwysText}`, 'proc-exp-rwys'),
      el('small', exp.badge, `proc-exp-badge is-${exp.source}`),
    );
    ui.expectedWrap.disabled = !exp.atisText && !exp.ignoredClauses.length;
    ui.expectedWrap.title = exp.atisText ? 'Inspect ATIS text & ignored clauses' : (exp.detail || '');

    // Compact footer: only visible when Undo or a contextual Next step is available (no redundant Done button).
    const next = computeNextStep({
      side,
      stage: s.stage,
      effective: eff,
      savedValues: curVals,
      hasTransitions: Boolean(eff.hasTransitions),
      hasVias: Boolean(eff.hasVias),
    });
    const showUndo = Boolean(previous);
    const showNext = Boolean(next.nextStage);
    ui.footerUndo.hidden = !showUndo;
    ui.footerNext.hidden = !showNext;
    ui.listFooter.hidden = !showUndo && !showNext;
    if (showNext) {
      ui.footerNext.textContent = next.ctaLabel;
      ui.footerNext.onclick = () => {
        previewState.setStage(next.nextStage);
        renderAll({ autoFit: true, forceFit: true, animate: true });
      };
    }
  }

  function geometryFor(stage, id, branch, eff) {
    if (!activeCatalog || activeCatalog.status !== 'ready' || !id || id === 'NONE' || id === 'RV') return null;
    const s = previewState.get();
    const rwyObj = activeCatalog.runways?.find(r => r.ident === s.runway) ?? null;
    const transAlt = activeCatalog.airport?.transitionAltitudeFt ?? 18000;
    if (stage === 'trans' && !arrival) {
      const entry = activeCatalog.procedures?.find(p => p.name === eff.sid);
      if (!entry) return null;
      return collectProcedureGeometry(entry, {
        side: 'departure', kind: 'sid', transitionName: id, runwayObj: rwyObj, transitionAltFt: transAlt,
      });
    }
    if (stage === 'app') {
      const entry = activeCatalog.approaches?.find(a => a.label === id || a.label === `${id} ${s.runway}`);
      if (!entry) return null;
      return collectProcedureGeometry(entry, {
        side: 'arrival', kind: 'approach', viaName: branch, runwayObj: rwyObj, transitionAltFt: transAlt,
      });
    }
    if (stage === 'via') {
      const appId = eff.app;
      if (!appId || appId === 'NONE') return null;
      const entry = activeCatalog.approaches?.find(a => a.label === appId || a.label === `${appId} ${s.runway}`);
      if (!entry) return null;
      const via = id === 'AUTO' ? '' : id;
      return collectProcedureGeometry(entry, {
        side: 'arrival', kind: 'approach', viaName: via, runwayObj: rwyObj, transitionAltFt: transAlt,
      });
    }
    const entry = activeCatalog.procedures?.find(p => p.name === id);
    if (!entry) return null;
    return collectProcedureGeometry(entry, {
      side, kind: arrival ? 'star' : 'sid', transitionName: branch, runwayObj: rwyObj, transitionAltFt: transAlt,
    });
  }

  function applySelection(candidate, branch) {
    if (!candidate) return;
    const s = previewState.get();
    const curVals = currentClearanceValues();
    const patch = previewState.buildApplyPatch({
      side, stage: s.stage, runway: s.runway, candidate, branch,
      plan: getPlan(), airport: getAirport(), currentValues: curVals,
    });
    if (!patch) return;
    const before = Object.fromEntries(Object.keys(patch).map(name => [name, input(name)?.value ?? '']));
    const changed = Object.keys(before).some(name => before[name] !== patch[name]);
    if (changed) {
      internalWrite = true;
      const ok = save(patch);
      internalWrite = false;
      if (!ok) return;
      previous = before;
    }
    previewState.clearPreview();
    refresh();
    renderAll({ autoFit: true, forceFit: true, animate: true });
  }

  function renderLegend() {
    if (!ui) return;
    const s = previewState.get();
    const items = [
      ['is-active', 'Active'],
      ['is-preview', 'Preview'],
      ['is-ofp', 'OFP'],
    ].map(([cls, text]) => {
      const span = el('span', '', 'proc-legend-item');
      span.append(el('i', '', `proc-legend-swatch ${cls}`), document.createTextNode(text));
      return span;
    });
    const ghostBtn = btn('Ghosts', () => {
      previewState.setShowGhosts(!previewState.get().showGhosts);
      renderLegend();
      updateMap(undefined, undefined, undefined, { autoFit: false, forceFit: false, animate: false });
    }, 'proc-legend-toggle');
    ghostBtn.setAttribute('aria-pressed', String(s.showGhosts));
    ghostBtn.title = 'Show route-matched ghost tracks';
    ui.legend.replaceChildren(...items, ghostBtn);
  }

  function renderCompareDock(stageData, activeGeom, previewGeom) {
    const s = previewState.get();
    const activePreview = previewState.activePreview();
    if (!activePreview) {
      ui.compareDock.hidden = true;
      ui.compareDock.classList.remove('is-interactive');
      return false;
    }
    const cand = stageData.candidates.find(c => c.id === activePreview.id);
    if (!cand) {
      ui.compareDock.hidden = true;
      ui.compareDock.classList.remove('is-interactive');
      return false;
    }
    const isPinned = Boolean(s.focused) && !s.hovered;
    const isSameAsActive = cand.active && upper(activePreview.branch) === upper(stageData.activeBranch);
    if (isSameAsActive && !isPinned) {
      ui.compareDock.hidden = true;
      ui.compareDock.classList.remove('is-interactive');
      return false;
    }

    const activeName = stageData.activeId
      ? [stageData.activeId, stageData.activeBranch && stageData.activeBranch !== 'NONE' && stageData.activeBranch].filter(Boolean).join(' · ')
      : 'None';
    const previewName = [cand.label, activePreview.branch && activePreview.branch !== 'NONE' && activePreview.branch].filter(Boolean).join(' · ');

    let distText = '—';
    let deltaClass = '';
    if (previewGeom?.distanceNm != null) {
      distText = `${previewGeom.distanceNm.toFixed(1)} NM`;
      if (activeGeom?.distanceNm != null) {
        const diff = Math.round((previewGeom.distanceNm - activeGeom.distanceNm) * 10) / 10;
        if (Math.abs(diff) < 0.2) {
          distText += ' (same)';
        } else {
          const sign = diff > 0 ? '+' : '−';
          distText += ` (${sign}${Math.abs(diff).toFixed(1)} NM)`;
          deltaClass = diff < 0 ? 'is-shorter' : 'is-longer';
        }
      }
    } else if (cand.kind === 'special') {
      distText = cand.detail || 'No published track';
    }

    const metaBits = [
      cand.reason,
      previewGeom ? summarizeConstraints(previewGeom.constraints, 2) : '',
    ].filter(Boolean);

    const info = el('div', '', 'proc-compare-info');
    const rowTop = el('div', '', 'proc-compare-row');
    rowTop.append(
      el('span', activeName, 'proc-compare-active'),
      el('span', '→', 'proc-compare-arrow'),
      el('strong', previewName, 'proc-compare-preview'),
      el('span', distText, `proc-compare-dist ${deltaClass}`),
    );
    const rowMeta = el('div', metaBits.join(' · '), 'proc-compare-meta');
    info.append(rowTop);
    if (rowMeta.textContent) info.append(rowMeta);

    ui.compareDock.classList.remove('is-interactive');
    ui.compareDock.replaceChildren(info);
    ui.compareDock.hidden = false;
    return true;
  }

  function renderDetailPane(stageData, eff, activeGeom, previewGeom) {
    if (!ui) return;
    const s = previewState.get();
    const activePreview = previewState.activePreview();
    const isPreviewing = Boolean(
      activePreview && !(activePreview.id === stageData.activeId && upper(activePreview.branch) === upper(stageData.activeBranch)),
    );
    const targetId = isPreviewing ? activePreview.id : stageData.activeId;
    const targetBranch = isPreviewing ? activePreview.branch : stageData.activeBranch;
    const targetCand = stageData.candidates.find(c => c.id === targetId) ?? null;
    const geom = isPreviewing ? previewGeom : activeGeom;

    const head = el('div', '', 'proc-detail-head');
    const titleRow = el('div', '', 'proc-detail-title-row');
    const displayName = targetCand
      ? [targetCand.label, targetBranch && targetBranch !== 'NONE' && targetBranch !== 'AUTO' ? targetBranch : ''].filter(Boolean).join(' · ')
      : (targetId || 'No procedure');
    titleRow.append(el('strong', displayName, 'proc-detail-title'));
    if (targetCand || targetId) {
      titleRow.append(el('small', isPreviewing ? 'PREVIEW' : 'ACTIVE', `proc-tag ${isPreviewing ? 'is-preview' : 'is-active'}`));
    }
    if (s.runway) titleRow.append(el('span', `RWY ${s.runway}`, 'proc-detail-rwy'));
    head.append(titleRow);

    const stats = el('div', '', 'proc-detail-stats');
    const distCell = el('div', '', 'proc-detail-stat');
    distCell.append(el('small', 'DIST'));
    const distVal = el('b', geom?.distanceNm != null ? `${geom.distanceNm.toFixed(1)} NM` : '—');
    if (isPreviewing && geom?.distanceNm != null && activeGeom?.distanceNm != null) {
      const diff = Math.round((geom.distanceNm - activeGeom.distanceNm) * 10) / 10;
      if (Math.abs(diff) >= 0.2) {
        const sign = diff > 0 ? '+' : '−';
        distVal.append(el('em', ` ${sign}${Math.abs(diff).toFixed(1)}`, diff < 0 ? 'is-shorter' : 'is-longer'));
      }
    }
    distCell.append(distVal);

    const legCount = geom?.legRows?.length ?? 0;
    const legsCell = el('div', '', 'proc-detail-stat');
    legsCell.append(el('small', 'LEGS'), el('b', legCount > 0 ? String(legCount) : '—'));

    const metaLabel = s.stage === 'app' || s.stage === 'via' ? 'INFO' : (arrival ? 'ENTRY' : 'EXIT');
    const metaValue = s.stage === 'app' || s.stage === 'via'
      ? (targetCand?.detail || '—')
      : (geom?.endpointIdent || targetCand?.endpoint || targetCand?.detail || '—');
    const metaCell = el('div', '', 'proc-detail-stat proc-detail-stat-wide');
    metaCell.append(el('small', metaLabel), el('b', metaValue));
    stats.append(distCell, legsCell, metaCell);
    head.append(stats);

    const body = el('div', '', 'proc-detail-body');
    if (catalogLoading) {
      body.append(el('p', 'Loading published legs…', 'proc-detail-empty'));
    } else if (activeCatalog?.status === 'missing') {
      body.append(el('p', 'Install Navigraph navdata to inspect published legs.', 'proc-detail-empty'));
    } else if (activeCatalog?.status === 'airport-missing') {
      body.append(el('p', 'Airport procedures absent from navdata.', 'proc-detail-empty'));
    } else if (!targetId || targetCand?.kind === 'special' || targetId === 'NONE' || targetId === 'RV') {
      body.append(el('p', targetCand?.detail || 'Select a published procedure to inspect legs.', 'proc-detail-empty'));
    } else if (!geom?.legRows?.length) {
      body.append(el('p', 'No published leg geometry available.', 'proc-detail-empty'));
    } else {
      const table = el('table', '', 'proc-legs-table');
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      for (const col of ['FIX', 'TRK', 'DIST', 'ALT / SPD']) hr.append(el('th', col));
      thead.append(hr);
      const tbody = document.createElement('tbody');
      for (const row of geom.legRows) {
        const tr = document.createElement('tr');
        const fixTd = el('td', '', 'proc-leg-fix');
        fixTd.append(document.createTextNode(row.ident));
        if (row.flyover) {
          const fo = el('span', 'FO', 'proc-leg-flag');
          fo.title = 'Flyover waypoint';
          fixTd.append(fo);
        } else if (row.curved) {
          const rf = el('span', row.type || 'ARC', 'proc-leg-flag');
          rf.title = 'Curved RF/AF leg';
          fixTd.append(rf);
        }
        const trkTd = el('td', row.trackDeg != null ? `${String(row.trackDeg).padStart(3, '0')}°` : '—', 'proc-leg-num');
        const distTd = el('td', row.distNm != null ? `${row.distNm.toFixed(1)}` : '—', 'proc-leg-num');
        const restTd = el('td', '', 'proc-leg-rest');
        if (row.altText || row.spdText) {
          if (row.altText) restTd.append(el('span', row.altText, 'proc-leg-alt'));
          if (row.spdText) restTd.append(el('span', row.spdText, 'proc-leg-spd'));
        } else {
          restTd.textContent = '—';
        }
        tr.append(fixTd, trkTd, distTd, restTd);
        tbody.append(tr);
      }
      table.append(thead, tbody);
      body.append(table);

      if (geom.missedFixes?.length) {
        const missedNames = [...new Set(geom.missedFixes.map(f => f.ident).filter(Boolean))];
        if (missedNames.length) {
          body.append(el('div', `Missed: ${missedNames.join(' → ')}`, 'proc-detail-missed'));
        }
      }
    }

    ui.detailPane.replaceChildren(head, body);
  }

  function updateMap(stageData, curVals, eff, fitOpts = {}) {
    if (!mapInstance || !ui) return;
    const s = previewState.get();
    const plan = getPlan();
    const vals = curVals ?? currentClearanceValues();
    const effective = eff ?? effectiveValues(vals);
    const data = stageData ?? buildStageCandidates({
      side, stage: s.stage, runway: s.runway, plan, airport: getAirport(), catalog: activeCatalog, current: vals,
    });
    const activePreview = previewState.activePreview();
    const activeGeom = geometryFor(s.stage, data.activeId, data.activeBranch, effective);
    const isDifferentPreview = activePreview && !(activePreview.id === data.activeId && upper(activePreview.branch) === upper(data.activeBranch));
    const previewGeom = isDifferentPreview
      ? geometryFor(s.stage, activePreview.id, activePreview.branch, effective)
      : null;

    const ghostGeoms = [];
    if (s.showGhosts && activeCatalog?.status === 'ready') {
      for (const cand of data.candidates) {
        if (!cand.match || cand.kind === 'special') continue;
        if (cand.id === data.activeId || cand.id === activePreview?.id) continue;
        const g = geometryFor(s.stage, cand.id, cand.defaultBranch, effective);
        if (g?.hasGeometry) ghostGeoms.push({ ...g, label: cand.label });
      }
    }

    renderDetailPane(data, effective, activeGeom, previewGeom);
    const showCompareDock = renderCompareDock(data, activeGeom, previewGeom);

    if (catalogLoading) {
      ui.mapBanner.textContent = 'Loading procedure geometry…';
      ui.mapBanner.hidden = false;
    } else if (activeCatalog?.status === 'missing') {
      ui.mapBanner.textContent = 'Optional navdata not installed — showing OFP route context.';
      ui.mapBanner.hidden = false;
    } else if (activeCatalog?.status === 'airport-missing') {
      ui.mapBanner.textContent = 'Airport procedures not found in navdata — showing OFP route context.';
      ui.mapBanner.hidden = false;
    } else {
      ui.mapBanner.hidden = true;
    }

    const anchor = corridorAnchor(plan, side);
    const ofpRoute = routeGeometryFromPlan(plan);
    const ilsFeather = arrival && s.runway ? (activeCatalog?.ils?.[s.runway] ?? null) : null;
    const dockOverCanvas = showCompareDock && window.innerWidth > 860;

    mapInstance.setData({
      side,
      stage: s.stage,
      airport: activeCatalog?.airport ?? null,
      runways: activeCatalog?.runways ?? [],
      selectedRunway: s.runway,
      ofpRoute,
      anchor,
      activeGeom,
      previewGeom,
      ghostGeoms,
      showGhosts: s.showGhosts,
      ilsFeather,
      showCompareDock: dockOverCanvas,
    }, fitOpts);
  }

  function renderCards(stageData, curVals, eff) {
    const s = previewState.get();
    lastCandidates = stageData.candidates;

    ui.anchorChip.textContent = stageData.fix
      ? `${arrival ? (s.stage === 'app' || s.stage === 'via' ? 'STAR EXIT' : 'OFP ENTRY') : 'OFP EXIT'} ${stageData.fix}`
      : (arrival ? 'Arrival options' : 'Departure options');
    ui.tapPreviewBtn.setAttribute('aria-pressed', String(s.previewOnTap));

    const cards = stageData.candidates.map(cand => {
      const isFocused = s.focused?.id === cand.id;
      const isHovered = s.hovered?.id === cand.id;
      const chosenBranch = isFocused
        ? s.focused.branch
        : (cand.active ? stageData.activeBranch : cand.defaultBranch);

      const card = el('div', '', 'proc-card');
      card.setAttribute('role', 'option');
      card.setAttribute('aria-selected', String(cand.active));
      card.dataset.id = cand.id;
      if (cand.active) card.classList.add('is-active');
      if (cand.ofp || cand.match) card.classList.add('is-recommended');
      if (isFocused) card.classList.add('is-focused');
      else if (isHovered && !cand.active) card.classList.add('is-hovered');

      const topRow = el('div', '', 'proc-card-head');
      const titleWrap = el('span', '', 'proc-card-title-wrap');
      titleWrap.append(el('b', cand.label, 'proc-card-title'));
      // Calm, restrained badges (max 2: status + single OFP/MATCH cue).
      if (cand.active) titleWrap.append(el('small', 'ACTIVE', 'proc-tag is-active'));
      else if (cand.ofp) titleWrap.append(el('small', 'OFP', 'proc-tag is-ofp'));
      else if (cand.match) titleWrap.append(el('small', 'MATCH', 'proc-tag is-match'));
      topRow.append(titleWrap);

      // Quiet eye icon button for explicit non-committing preview.
      if (!cand.active || cand.branches.length > 1) {
        const previewBtn = btn('', event => {
          event.stopPropagation();
          previewState.togglePin(cand, chosenBranch);
          renderAll({ autoFit: true, forceFit: true, animate: true });
        }, 'proc-preview-btn');
        previewBtn.append(eyeIcon());
        previewBtn.setAttribute('aria-pressed', String(isFocused));
        previewBtn.setAttribute('aria-label', `${isFocused ? 'Clear preview of' : 'Preview'} ${cand.label}`);
        previewBtn.title = isFocused ? 'Clear preview' : 'Preview on map';
        topRow.append(previewBtn);
      }
      card.append(topRow);

      if (cand.subtitle) card.append(el('div', cand.subtitle, 'proc-card-sub'));

      // Inline TRANS / VIA chips on active, focused, or hovered cards.
      if (cand.branches.length && (cand.active || isFocused || isHovered)) {
        const chipRow = el('div', '', 'proc-chip-row');
        for (const br of cand.branches) {
          const chip = btn(br.label, event => {
            event.stopPropagation();
            const outcome = previewState.branchTapAction(cand, br.id);
            if (outcome.action === 'preview') renderAll({ autoFit: true, forceFit: true, animate: true });
            else applySelection(cand, outcome.branch);
          }, 'proc-chip');
          const isSelectedChip = isFocused
            ? upper(s.focused.branch) === upper(br.id)
            : (cand.active && upper(stageData.activeBranch) === upper(br.id));
          chip.setAttribute('aria-pressed', String(isSelectedChip));
          if (isFocused && isSelectedChip) chip.classList.add('is-preview-chip');
          if (br.ofp || br.match) chip.classList.add('is-match');
          chip.addEventListener('pointerenter', event => {
            if (!isTrueMouseHover(event)) return;
            previewState.hover(cand, br.id);
            updateMap(stageData, curVals, eff, { autoFit: true, animate: true });
          });
          chipRow.append(chip);
        }
        card.append(chipRow);
      }

      // Inline Apply + Cancel directly on the pinned preview card (right under thumb on iPad/touch).
      if (isFocused) {
        const isSame = cand.active && upper(chosenBranch) === upper(stageData.activeBranch);
        const actionRow = el('div', '', 'proc-card-actions');
        const applyLabel = isSame
          ? 'Active'
          : `Apply ${cand.label}${chosenBranch && chosenBranch !== 'NONE' ? ' · ' + chosenBranch : ''}`;
        const applyBtn = btn(applyLabel, event => {
          event.stopPropagation();
          applySelection(cand, chosenBranch);
        }, 'proc-btn proc-btn-apply');
        applyBtn.disabled = isSame;
        const clearBtn = btn('Cancel', event => {
          event.stopPropagation();
          previewState.clearPreview();
          renderAll({ autoFit: true, forceFit: true, animate: true });
        }, 'proc-btn proc-btn-ghost');
        actionRow.append(applyBtn, clearBtn);
        card.append(actionRow);
      }

      // Desktop mouse hover previews ephemerally and smoothly fits (respecting manual pan/zoom).
      card.addEventListener('pointerenter', event => {
        if (!isTrueMouseHover(event)) return;
        previewState.hover(cand, chosenBranch);
        updateMap(stageData, curVals, eff, { autoFit: true, animate: true });
        for (const n of ui.cardList.children) {
          n.classList.toggle('is-hovered', n === card && !n.classList.contains('is-active') && !n.classList.contains('is-focused'));
        }
      });
      card.addEventListener('pointerleave', event => {
        if (!isTrueMouseHover(event)) return;
        previewState.clearHover();
        updateMap(stageData, curVals, eff, { autoFit: true, animate: true });
        card.classList.remove('is-hovered');
      });
      card.addEventListener('click', () => {
        const outcome = previewState.cardTapAction(cand, chosenBranch);
        if (outcome.action === 'preview') renderAll({ autoFit: true, forceFit: true, animate: true });
        else applySelection(cand, outcome.branch);
      });

      return card;
    });

    ui.cardList.replaceChildren(...cards);
    const focusEl = ui.cardList.querySelector('.proc-card.is-focused') ?? ui.cardList.querySelector('.proc-card.is-active');
    if (s.focused) focusEl?.scrollIntoView({ block: 'nearest' });
  }

  function renderAll({ autoFit = false, forceFit = false, animate = true } = {}) {
    if (!open) return;
    ensureShell();
    const s = previewState.get();
    const curVals = currentClearanceValues();
    const eff = effectiveValues(curVals);
    // If DEP switched to a SID with no transitions while on 'trans', return cleanly to 'sid'.
    if (!arrival && s.stage === 'trans' && !eff.hasTransitions) {
      previewState.setStage('sid');
    }
    const stageData = buildStageCandidates({
      side, stage: previewState.get().stage, runway: s.runway, plan: getPlan(), airport: getAirport(), catalog: activeCatalog, current: curVals,
    });
    renderStepperAndFooter(resolveExpected(), curVals, eff);
    renderAtisDrawer();
    renderLegend();
    renderCards(stageData, curVals, eff);
    updateMap(stageData, curVals, eff, { autoFit, forceFit, animate });

    // Reflect active workspace runway as a non-persisted visual draft on top RWY field if unsaved/different.
    const rwyParent = input('rwy')?.parentElement;
    if (rwyParent) {
      if (s.runway && s.runway !== current('rwy')) rwyParent.dataset.draft = s.runway;
      else rwyParent.removeAttribute('data-draft');
    }
    form.querySelector('[data-picking]')?.removeAttribute('data-picking');
    const stage = previewState.get().stage;
    const fieldName = stage === 'via' ? 'via' : stage;
    input(fieldName)?.closest('dl > div')?.setAttribute('data-picking', '');
    undo.hidden = true;
  }

  function close() {
    open = false;
    catalogController?.abort();
    catalogController = null;
    previewState.clearPreview();
    panel.hidden = true;
    layout.classList.remove('selecting');
    view.classList.remove('is-selecting');
    form.querySelector('[data-picking]')?.removeAttribute('data-picking');
    for (const name of fields) input(name)?.parentElement?.removeAttribute('data-draft');
    undo.hidden = !previous;
  }

  function reset() {
    previous = null;
    activeCatalog = null;
    catalogCache.clear();
    close();
  }

  function cancel() {
    close();
    refresh();
  }

  function start({ rwy, stage, app }) {
    if (!getPlan()) return;
    const targetRunway = upper(rwy);
    const defaultStage = stage || (arrival ? 'app' : 'sid');
    open = true;
    panel.hidden = false;
    layout.classList.add('selecting');
    view.classList.add('is-selecting');
    ensureShell();
    previewState.open({ runway: targetRunway, stage: defaultStage });
    if (app && arrival) {
      previewState.focus({ id: upper(app), branches: [] }, '');
    }
    renderAll({ autoFit: true, forceFit: true, animate: false });
    refresh();
    fetchCatalog(currentAirportIcao(), targetRunway);
    panel.scrollIntoView({ block: 'nearest' });
    list.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
  }

  /** Synchronize the open workspace when a user edits RWY/SID/TRANS/APP/STAR/VIA in the top form. */
  function syncFromForm(changedField) {
    if (internalWrite) return;
    if (previous && changedField && syncedFieldSet.has(changedField)) {
      previous = null;
      undo.hidden = true;
    }
    if (!open || panel.hidden) return;
    const s = previewState.get();
    if (changedField === 'rwy') {
      const nextRwy = current('rwy');
      if (nextRwy && nextRwy !== s.runway) {
        previewState.setRunway(nextRwy);
        refresh();
        renderAll({ autoFit: true, forceFit: true, animate: false });
        fetchCatalog(currentAirportIcao(), nextRwy);
        return;
      }
    }
    previewState.clearPreview();
    renderAll({ autoFit: true, forceFit: true, animate: true });
  }

  list.addEventListener('click', event => {
    const runway = event.target.closest('button');
    if (runway) start({ rwy: runway.value });
  });
  if (arrival) {
    document.getElementById('arr-approach-list')?.addEventListener('click', event => {
      const row = getAirport()?.approaches?.find(r => r.label === event.target.closest('button')?.value);
      if (row) start({ rwy: row.runway || current('rwy') || getPlan()?.flight?.arrivalRunway || '', stage: 'app', app: row.label });
    });
  }

  view.addEventListener('keydown', event => {
    if (!open || panel.hidden) return;
    if (event.target.matches('input, textarea, select')) return;
    const s = previewState.get();
    if (event.key === 'Escape') {
      event.preventDefault();
      if (s.focused || s.hovered) {
        previewState.clearPreview();
        renderAll({ autoFit: true, forceFit: true, animate: true });
      } else {
        cancel();
      }
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      previewState.moveCandidate(lastCandidates, 1);
      renderAll({ autoFit: true, forceFit: true, animate: true });
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      previewState.moveCandidate(lastCandidates, -1);
      renderAll({ autoFit: true, forceFit: true, animate: true });
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      previewState.cycleBranch(lastCandidates, 1);
      renderAll({ autoFit: true, forceFit: true, animate: true });
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      previewState.cycleBranch(lastCandidates, -1);
      renderAll({ autoFit: true, forceFit: true, animate: true });
      return;
    }
    if (event.key === 'Enter' && s.focused) {
      event.preventDefault();
      const cand = lastCandidates.find(c => c.id === s.focused.id);
      if (cand) applySelection(cand, s.focused.branch);
    }
  });

  // Stay open when focusing synced clearance fields (RWY/SID/TRANS/APP/STAR/VIA); close only on unrelated fields.
  form.addEventListener('focusin', event => {
    if (!open || panel.hidden) return;
    const target = event.target;
    if (target.matches('.dep-option-toggle')) {
      const sibling = target.parentElement?.querySelector('input');
      if (sibling && syncedFieldSet.has(sibling.name)) return;
    }
    if (target.matches('input, textarea')) {
      if (syncedFieldSet.has(target.name)) return;
      cancel();
    }
  });
  new MutationObserver(() => { if (view.hidden && open) cancel(); }).observe(view, { attributeFilter: ['hidden'] });

  return {
    get runway() { return open ? previewState.get().runway : undefined; },
    open: start,
    syncFromForm,
    refreshContext() {
      if (open) renderAll({ autoFit: false });
    },
    updateVias() {
      const flight = getPlan()?.flight ?? {};
      const rwy = (open ? previewState.get().runway : '') || current('rwy') || upper(flight.arrivalRunway);
      const app = current('app') || (rwy === upper(flight.arrivalRunway) ? upper(flight.arrivalApproach) : '');
      const names = appVias(getAirport(), app, rwy);
      viaBtn.hidden = !names.length || open;
      document.getElementById('arr-via-options')?.replaceChildren(...names.map(value => new Option(value, value)));
    },
    reset,
  };
}
