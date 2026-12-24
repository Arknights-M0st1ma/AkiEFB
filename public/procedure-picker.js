import { procedureName as upper } from './clearance-procedures.js';
import {
  procedureSuggestions, corridorAnchor, matchReason, matchApproachVias, routeGeometryFromPlan,
} from './procedure-match.js';
import { procedurePatch, procedureState, resolveApproachRow } from './procedure-selection.js';
import { runwayApproaches } from './arrival-model.js';
import { legFix } from './procedure-track.js';
import {
  createProcedureMap, collectProcedureGeometry, combineProcedureGeometry, exactApproachVia, summarizeConstraints,
} from './procedure-map.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export { resolveApproachRow };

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

const stageLabels = { sid: 'SID', app: 'APPROACH', star: 'STAR', via: 'APP VIA', trans: 'TRANS', review: 'REVIEW' };

function stepsFor(side, eff) {
  const arrival = side === 'arrival';
  const steps = arrival ? ['app', 'star', 'via', 'trans', 'review'] : ['sid', 'trans', 'review'];
  return steps.map(id => ({
    id, label: arrival && id === 'trans' ? 'STAR VIA' : stageLabels[id],
    disabled: (id === 'via' && !eff.hasVias) || (id === 'trans' && !eff.hasTransitions),
  }));
}

export function computeNextStep({ side, stage, effective = {} }) {
  const steps = stepsFor(side, effective);
  const i = steps.findIndex(step => step.id === stage);
  const next = steps.slice(i + 1).find(step => !step.disabled);
  return { nextStage: next?.id ?? null, ctaLabel: next ? next.label + ' →' : '' };
}

/**
 * Pure interactive state manager for Option 2 guided stepper, desktop hover + click-to-apply,
 * touch/iPad non-committing preview, and keyboard navigation (testable without DOM).
 */
export function createPickerPreviewState({ previewOnTap = false } = {}) {
  let state = {
    stage: 'sid',
    runway: '',
    hovered: null, // { id, branch } — ephemeral mouse hover preview (never commits)
    focused: null, // { id, branch } — pinned preview (eye icon, Preview on tap, or keyboard)
    previewOnTap: Boolean(previewOnTap),
    showGhosts: false,
    atisOpen: false,
  };

  function defaultBranchFor(candidate) {
    if (!candidate) return '';
    return candidate.defaultBranch ?? '';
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
      if (state.previewOnTap && state.focused?.id !== candidate.id) {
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
      const flight = plan?.flight ?? {};
      const key = side === 'arrival' ? 'star' : 'sid';
      const rwy = upper(runway);
      const eff = procedureState(side, flight, airport, { ...currentValues, rwy });
      const edit = { rwy, [stage]: candidate.id };
      if (stage === 'trans') {
        if (!eff[key] || ['NONE', 'RV'].includes(eff[key])) return null;
        edit[key] = eff[key];
      } else if (stage === 'via') {
        if (!eff.app || eff.app === 'NONE') return null;
        if (upper(currentValues.app) !== eff.app) edit.app = eff.app;
        if (upper(currentValues.rwy) === rwy) delete edit.rwy;
      } else {
        const child = stage === 'app' ? 'via' : 'trans';
        const options = candidate.branches ?? [];
        // Keep compatible choices when changing parents. Never commit a ranking as a selection.
        if (branch) edit[child] = branch;
        else if (!['NONE', 'AUTO'].includes(currentValues[child]) && candidate.id !== eff[stage] && !options.some(opt => opt.id === upper(currentValues[child]))) {
          edit[child] = '';
        }
      }
      return procedurePatch(side, flight, airport, currentValues, edit);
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

function option(id, label, kind, activeId, detail = '', flags = {}) {
  const { ofp = false, match = false, entryOnly = false, recommended = false, reason = '', branches = [], defaultBranch = '', endpoint = '' } = flags;
  return { id, label, kind, active: Boolean(activeId) && id === activeId, ofp, match: match && !entryOnly, entryOnly, recommended,
    reason, detail, previewBranch: flags.previewBranch || defaultBranch, subtitle: formatCardSubtitle(reason, detail), branches, defaultBranch, endpoint };
}

function starEndpoint(catalog, eff) {
  const entry = catalog?.procedures?.find(row => row.name === eff.star);
  if (eff.trans && eff.trans !== 'NONE' && !entry?.transitions?.[eff.trans]?.length) return null;
  const leg = (entry?.branchPaths?.[eff.trans]?.legs ?? entry?.legs)?.at(-1);
  return legFix(leg);
}

export function buildStageCandidates({ side, stage, runway, plan, airport, catalog, current = {}, effective }) {
  const arrival = side === 'arrival', key = arrival ? 'star' : 'sid';
  const rwy = upper(runway), flight = plan?.flight ?? {};
  const eff = effective ?? procedureState(side, flight, airport, { ...current, rwy });
  const activeId = upper(current[stage]) ? eff[stage] : '';
  const activeBranch = activeId ? (stage === 'app' ? eff.via : stage === key ? upper(current.trans) : '') : '';
  if (!rwy && airport?.runways?.length && stage !== 'review') {
    return {
      candidates: [], fix: '', needsRunway: true, activeId: '', activeBranch: '', warning: '',
      anchor: corridorAnchor(plan, side, arrival ? airport.starProcedures : airport.procedures),
    };
  }
  const { items, fix, warning, anchor } = procedureSuggestions(plan, side, rwy, eff.rows, {
    airport, catalog, app: eff.app, via: eff.via,
  });
  const proc = items.find(item => item.name === eff[key]);
  const selected = eff.trans && eff.trans !== 'NONE' ? proc?.transitions.find(t => t.name === eff.trans) : proc?.direct;
  const suggested = items.find(item => item.recommended);
  const messages = [warning];
  const filed = items.find(item => item.ofp);
  if (current[key] && filed && filed !== proc && filed.eligible) messages.push('OFP ' + filed.name);
  if (current[key] && suggested && suggested !== proc && suggested !== filed) messages.push('Route fits ' + suggested.name);
  const needsBranch = proc && !eff.trans && !proc.direct.match && proc.transitions.some(t => t.eligible);
  if (needsBranch || (current.trans && selected && !selected.recommended &&
      (proc.direct.recommended || proc.transitions.some(t => t.recommended)))) {
    messages.push('Check ' + (arrival ? 'STAR VIA' : 'TRANS') + ' at ' + fix);
  }
  if (selected?.join.gap) messages.push('Check STAR / APP join');
  if (selected?.join.manual) messages.push('Select APP via ' + selected.join.via);
  if (selected?.reversal) messages.push('Check turn at ' + fix);
  if (selected?.disconnected) messages.push('Check ' + key.toUpperCase() + ' track discontinuity');
  const result = (candidates, fix = '') => ({
    candidates, fix, activeId, activeBranch, warning: messages.filter(Boolean).join(' · '), anchor,
  });
  if (stage === 'review') return result([]);
  if (stage === 'app' || stage === 'via') {
    const rows = runwayApproaches(airport?.approaches, rwy);
    const matched = matchApproachVias(rows.map(row => ({
      ...row, ...catalog?.approaches?.find(entry => entry.label === row.label),
    })), starEndpoint(catalog, eff));
    const exit = matched.starExitIdent;
    if (stage === 'via') {
      if (!eff.hasVias) return result([]);
      const hits = matched.byApproach.get(eff.app) ?? [];
      const candidates = eff.vias.map(name => option(name, name, 'via', activeId, '', {
        match: hits.includes(name), recommended: hits.length === 1 && hits.includes(name),
        reason: hits.includes(name) ? 'From STAR exit ' + exit : '',
      })).sort((a, b) => Number(b.match) - Number(a.match));
      candidates.push(option('AUTO', 'AUTO', 'via', activeId, 'Exact STAR connection only'),
        option('NONE', 'NO VIA', 'via', activeId, 'Vectors to final'));
      return result(candidates, exit);
    }
    const planned = rwy === upper(flight.arrivalRunway) ? resolveApproachRow(airport, flight.arrivalApproach, rwy) : null;
    const candidates = rows.map(row => {
      const hits = matched.byApproach.get(row.label) ?? [];
      const vias = row.transitions ?? [];
      const ils = row.ils;
      const detail = [
        ils?.ident, ils?.frequencyMHz,
        Number.isFinite(ils?.courseMag) && 'CRS ' + String(Math.round(ils.courseMag) % 360 || 360).padStart(3, '0') + '°M',
        row.type !== 'LOC' && ils?.glideslopeDeg ? 'GS ' + ils.glideslopeDeg.toFixed(1) + '°' : '',
        vias.length ? vias.length + ' VIA' : 'No VIA',
      ].filter(Boolean).join(' · ');
      return option(row.label, row.label, 'approach', activeId, detail, {
        ofp: planned === row, match: hits.length > 0, reason: hits.length ? 'From ' + exit : '',
        defaultBranch: row.label === activeId ? activeBranch : '',
        branches: vias.map(id => ({ id, label: id, match: hits.includes(id) })),
      });
    });
    candidates.sort((a, b) => Number(b.ofp) - Number(a.ofp) || Number(b.match) - Number(a.match));
    candidates.push(option('NONE', 'NO APP', 'special', activeId, 'Visual / no approach'));
    return result(candidates, exit);
  }

  const end = arrival ? 'entry' : 'exit';
  if (stage === 'trans') {
    if (!proc?.transitions.length) return result([]);
    const candidates = proc.transitions.map(t => option(t.name, t.name, 'trans', activeId,
      t[end] ? (arrival ? 'Entry ' : 'Exit ') + t[end] : '', {
        ofp: t.ofp, match: t.match, entryOnly: t.entryOnly, recommended: t.recommended, reason: matchReason(t, side, fix),
      }));
    const direct = option('NONE', arrival ? 'NO STAR VIA' : 'NO TRANS', 'trans', activeId, '', {
      match: proc.direct.match, entryOnly: proc.direct.entryOnly, recommended: proc.direct.recommended,
      reason: proc.direct.match ? matchReason(proc.direct, side, fix) : '',
    });
    if (direct.recommended) candidates.unshift(direct);
    else candidates.push(direct);
    return result(candidates, fix);
  }
  const candidates = items.map(item => {
    const branches = item.transitions.map(t => ({ id: t.name, label: t.name, ofp: t.ofp, match: t.match && !t.entryOnly }));
    const name = arrival ? 'STAR VIA' : 'TRANS';
    const detail = branches.length ? branches.length + ' ' + name : 'No ' + name;
    // Keep the saved branch visible even if another branch ranks higher.
    const displayed = item === proc && current.trans ? selected : item;
    const join = displayed?.join ?? {};
    const connection = join.direct ? 'Direct APP' : join.via ? (join.manual ? 'Select APP via ' : 'APP via ') + join.via : '';
    const reason = [matchReason(displayed, side, fix), connection].filter(Boolean).join(' · ');
    return option(item.name, item.name, key, activeId, detail, {
      ofp: item.ofp, match: displayed?.match, entryOnly: displayed?.entryOnly,
      recommended: item.recommended && Boolean(displayed?.eligible), reason,
      branches, defaultBranch: activeId === item.name ? activeBranch : '', endpoint: displayed?.[end],
      previewBranch: item === proc && current.trans ? current.trans :
        item.eligible && !item.ambiguousBranch ? item.bestBranch : '',
    });
  });
  if (!arrival) candidates.push(option('RV', 'RV', 'special', activeId, 'Radar vectors'));
  candidates.push(option('NONE', 'NO ' + key.toUpperCase(), 'special', activeId));
  return result(candidates, fix);
}

export function setupProcedurePicker({
  side, form, getPlan, getAirport, save, refresh,
  getExpected, getClearance = () => ({}),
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
    if (!previous || !save(previous.values)) return;
    const stage = previous.stage;
    previous = null;
    undo.hidden = true;
    const eff = effectiveValues(currentClearanceValues());
    if (open) {
      const reload = previewState.get().runway !== eff.rwy;
      previewState.open({ runway: eff.rwy, stage });
      if (reload) fetchCatalog(currentAirportIcao(), eff.rwy);
      else showStage(stage);
    }
    refresh();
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

    const advice = el('div', '', 'proc-advice');
    advice.setAttribute('role', 'status');
    listPane.append(listToolbar, cardList, advice, listFooter);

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
      atisDrawer, listPane, advice, anchorChip, tapPreviewBtn, cardList,
      listFooter, footerUndo, footerNext,
      detailPane,
      mapPane, mapStage, baseSvg, canvas, legend, mapBanner, compareDock,
    };
    return ui;
  }

  function currentClearanceValues() {
    const saved = getClearance();
    return Object.fromEntries(fields.map(name => [name, upper(saved[name])]));
  }

  function effectiveValues(saved) {
    return procedureState(side, getPlan()?.flight, getAirport(), saved);
  }

  function currentAirportIcao() {
    const plan = getPlan();
    return upper(arrival ? plan?.flight?.destination : plan?.flight?.origin);
  }

  async function fetchCatalog(icao, runway) {
    catalogController?.abort();
    catalogController = null;
    activeCatalog = null;
    catalogLoading = false;
    if (!icao) return;
    const cacheKey = `${icao}|${side}|${runway}`;
    if (catalogCache.has(cacheKey)) {
      activeCatalog = catalogCache.get(cacheKey);
      catalogLoading = false;
      renderAll({ autoFit: true, forceFit: true, animate: false });
      return;
    }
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

  function renderAtisDrawer() {
    if (!ui) return;
    const exp = getExpected();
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

  function stepValue(step, eff, saved) {
    if (step.id === 'review') return step.label;
    const val = eff[step.id];
    if (val === 'NONE') return 'None';
    if (val) return (saved[step.id] ? '' : 'OFP ') + val;
    if (step.disabled) {
      const parent = step.id === 'via' ? eff.app : (arrival ? eff.star : eff.sid);
      if (!parent) return '—';
      if (['NONE', 'RV'].includes(parent)) return 'N/A';
      const known = step.id === 'via' ? eff.appRow?.transitions : eff.transitionsKnown;
      return known ? 'None' : 'Unknown';
    }
    return step.id === 'via' ? 'Auto' : 'Select…';
  }

  function renderAdvice(exp) {
    const restricted = exp.unavailable.includes(previewState.get().runway);
    const message = [exp.conflict, ui.advice.dataset.notice].filter(Boolean).join(' · ');
    ui.advice.hidden = !message;
    if (ui.advice.textContent !== message) ui.advice.textContent = message;
    // A live ATIS may change while the pointer is down. Update in place.
    ui.listPane.dataset.restricted = String(restricted);
  }

  function renderStepperAndFooter(exp, curVals, eff) {
    const s = previewState.get();
    const stepNodes = [];

    // Context runway anchor pill at start of breadcrumb.
    const rwyChip = el('span', '', 'proc-step-rwy');
    rwyChip.append(el('small', currentAirportIcao() || 'RWY'), el('b', s.runway ? `RWY ${s.runway}` : 'ALL'));
    stepNodes.push(rwyChip);

    const steps = stepsFor(side, eff);

    steps.forEach(st => {
      stepNodes.push(el('span', '›', 'proc-step-sep'));
      const tab = btn('', () => showStage(st.id), 'proc-step-btn');
      tab.dataset.stage = st.id;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(s.stage === st.id));
      tab.disabled = Boolean(st.disabled);
      const done = Boolean(curVals[st.id]);
      if (done) tab.classList.add('is-done');
      const top = el('small', st.label + (done ? ' ✓' : ''));
      const val = el('b', stepValue(st, eff, curVals));
      if (st.id !== 'review') tab.append(top);
      tab.append(val);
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
    const next = computeNextStep({ side, stage: s.stage, effective: eff });
    const showUndo = Boolean(previous);
    const showNext = Boolean(next.nextStage) && Boolean(eff.rwy || !getAirport()?.runways?.length);
    ui.footerUndo.hidden = !showUndo;
    ui.footerNext.hidden = !showNext;
    ui.listFooter.hidden = !showUndo && !showNext;
    if (showNext) {
      ui.footerNext.textContent = next.ctaLabel;
      ui.footerNext.onclick = () => showStage(next.nextStage);
    }
  }

  function showStage(stage) {
    previewState.setStage(stage);
    ui.cardList.scrollTop = 0;
    renderAll({ autoFit: true, forceFit: true, animate: true });
  }

  function geometryFor(stage, id, branch, eff) {
    if (activeCatalog?.status !== 'ready') return null;
    const s = previewState.get();
    const key = arrival ? 'star' : 'sid';
    const options = {
      side, runwayObj: activeCatalog.runways?.find(r => r.ident === s.runway),
      transitionAltFt: activeCatalog.airport?.transitionAltitudeFt ?? 18000,
    };
    if (stage === 'review') {
      const parts = [geometryFor(key, eff[key], eff.trans, eff)];
      if (arrival) parts.push(geometryFor('app', eff.app, eff.via, eff));
      const geom = combineProcedureGeometry(parts);
      const expected = [eff[key], eff.app].filter(name => name && !['NONE', 'RV'].includes(name));
      if (parts.filter(part => part?.hasGeometry).length < expected.length) geom.incomplete = true;
      return geom;
    }
    if (stage === 'trans') return geometryFor(key, eff[key], id, eff);
    if (stage === 'via') return geometryFor('app', eff.app, id, eff);
    if (!id || id === 'NONE' || id === 'RV') return null;
    if (stage === 'app') {
      const entry = resolveApproachRow(activeCatalog, id, s.runway);
      if (!entry) return null;
      const star = activeCatalog.procedures?.find(p => p.name === eff.star);
      const viaName = !branch || branch === 'AUTO' ? exactApproachVia(star, entry, eff.trans) : branch;
      return collectProcedureGeometry(entry, { ...options, kind: 'approach', viaName });
    }
    const entry = activeCatalog.procedures?.find(p => p.name === id);
    if (!entry) return null;
    return collectProcedureGeometry(entry, { ...options, kind: key, transitionName: branch });
  }

  function commit(patch, stage) {
    const saved = currentClearanceValues();
    const before = Object.fromEntries(Object.keys(patch).map(name => [name, saved[name]]));
    if (Object.keys(before).some(name => before[name] !== patch[name])) {
      if (!save(patch)) return false;
      previous = { values: before, stage };
    }
    return true;
  }

  function applySelection(candidate, branch) {
    const s = previewState.get();
    const patch = previewState.buildApplyPatch({
      side, stage: s.stage, runway: s.runway, candidate, branch,
      plan: getPlan(), airport: getAirport(), currentValues: currentClearanceValues(),
    });
    if (!patch || !commit(patch, s.stage)) return;
    refresh();
    const effective = effectiveValues(currentClearanceValues());
    const { nextStage } = computeNextStep({ side, stage: s.stage, effective });
    showStage(nextStage ?? 'review');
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

  function renderCompareDock(stageData, activeGeom, previewGeom, eff, activePreview) {
    const s = previewState.get();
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
      : (eff[s.stage] ? 'OFP ' + eff[s.stage] : s.stage === 'via' && eff.hasVias ? 'Auto' : 'None');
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
      (!cand.previewBranch || cand.previewBranch === activePreview.branch) && cand.reason,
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

  function renderDetailPane(stageData, eff, activeGeom, previewGeom, activePreview) {
    if (!ui) return;
    const s = previewState.get();
    const isPreviewing = Boolean(
      activePreview && !(activePreview.id === stageData.activeId && upper(activePreview.branch) === upper(stageData.activeBranch)),
    );
    const reviewing = s.stage === 'review';
    const inherited = !isPreviewing && !reviewing && !stageData.activeId && eff[s.stage];
    const targetId = reviewing ? 'REVIEW' : isPreviewing ? activePreview.id : stageData.activeId || inherited;
    const targetBranch = isPreviewing ? activePreview.branch : stageData.activeBranch;
    const targetCand = stageData.candidates.find(c => c.id === targetId) ?? null;
    const geom = isPreviewing ? previewGeom : activeGeom;

    const head = el('div', '', 'proc-detail-head');
    const titleRow = el('div', '', 'proc-detail-title-row');
    const displayName = targetCand
      ? [targetCand.label, targetBranch && targetBranch !== 'NONE' && targetBranch !== 'AUTO' ? targetBranch : ''].filter(Boolean).join(' · ')
      : (targetId || 'No procedure');
    titleRow.append(el('strong', displayName, 'proc-detail-title'));
    if (!reviewing && (targetCand || targetId)) {
      const status = isPreviewing ? 'PREVIEW' : inherited ? 'OFP' : 'ACTIVE';
      titleRow.append(el('small', status, 'proc-tag is-' + status.toLowerCase()));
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

    const metaLabel = reviewing ? 'RWY' : s.stage === 'app' || s.stage === 'via' ? 'INFO' : (arrival ? 'ENTRY' : 'EXIT');
    const metaValue = reviewing ? eff.rwy || '—' : s.stage === 'app' || s.stage === 'via'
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
    } else if (activeCatalog?.status === 'error') {
      body.append(el('p', 'Could not load procedure geometry.', 'proc-detail-empty'));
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
    // Show the path behind a match, but leave the explicit choice used by
    // Apply, keyboard Enter and branch chips untouched.
    const preview = previewState.activePreview();
    const hint = preview && data.candidates.find(c => c.id === preview.id)?.previewBranch;
    const activePreview = hint && !preview.branch ? { ...preview, branch: hint } : preview;
    const key = arrival ? 'star' : 'sid';
    const activeGeom = data.needsRunway ? null : geometryFor(s.stage, data.activeId || effective[s.stage],
      s.stage === key ? effective.trans : effective.via, effective);
    const isDifferentPreview = activePreview && !(activePreview.id === data.activeId && upper(activePreview.branch) === upper(data.activeBranch));
    const previewGeom = isDifferentPreview
      ? geometryFor(s.stage, activePreview.id, activePreview.branch, effective)
      : null;

    const ghostGeoms = [];
    if (s.showGhosts && activeCatalog?.status === 'ready') {
      for (const cand of data.candidates) {
        if (!cand.match || cand.kind === 'special') continue;
        if (cand.id === data.activeId || cand.id === activePreview?.id) continue;
        const g = geometryFor(s.stage, cand.id, cand.previewBranch, effective);
        if (g?.hasGeometry) ghostGeoms.push({ ...g, label: cand.label });
      }
    }

    renderDetailPane(data, effective, activeGeom, previewGeom, activePreview);
    const showCompareDock = renderCompareDock(data, activeGeom, previewGeom, effective, activePreview);

    if (catalogLoading) {
      ui.mapBanner.textContent = 'Loading procedure geometry…';
      ui.mapBanner.hidden = false;
    } else if (activeCatalog?.status === 'missing') {
      ui.mapBanner.textContent = 'Optional navdata not installed — showing OFP route context.';
      ui.mapBanner.hidden = false;
    } else if (activeCatalog?.status === 'airport-missing') {
      ui.mapBanner.textContent = 'Airport procedures not found in navdata — showing OFP route context.';
      ui.mapBanner.hidden = false;
    } else if (activeCatalog?.status === 'error' || activeGeom?.incomplete) {
      ui.mapBanner.textContent = 'Published track unavailable or incomplete';
      ui.mapBanner.hidden = false;
    } else if (s.stage === 'review' && activeGeom?.discontinuous) {
      ui.mapBanner.textContent = 'Track discontinuity · check published legs';
      ui.mapBanner.hidden = false;
    } else {
      ui.mapBanner.hidden = true;
    }

    const anchor = data.anchor;
    const ofpRoute = routeGeometryFromPlan(plan);
    const ilsFeather = arrival && s.runway ? (activeCatalog?.ils?.[s.runway] ?? null) : null;

    mapInstance.setData({
      side,
      stage: s.stage,
      airport: activeCatalog?.airport ?? null,
      runways: activeCatalog?.runways ?? [],
      selectedRunway: s.runway,
      ofpRoute,
      anchor,
      activeGeom: s.stage === 'star' && vals.app
        ? combineProcedureGeometry([activeGeom, geometryFor('app', effective.app, effective.via, effective)])
        : activeGeom,
      previewGeom,
      ghostGeoms,
      showGhosts: s.showGhosts,
      ilsFeather,
      showCompareDock,
    }, fitOpts);
  }

  function renderCards(stageData, curVals, eff) {
    const s = previewState.get();
    lastCandidates = stageData.candidates;
    ui.advice.dataset.notice = stageData.warning;

    const reviewing = s.stage === 'review';
    ui.tapPreviewBtn.hidden = reviewing;
    ui.cardList.setAttribute('role', reviewing ? 'group' : 'listbox');
    if (reviewing) {
      ui.anchorChip.textContent = (arrival ? 'ARR' : 'DEP') + ' · ' + currentAirportIcao();
      const rows = stepsFor(side, eff).filter(step => step.id !== 'review').map(step => {
        const row = btn('', () => showStage(step.id), 'proc-review-row');
        row.dataset.stage = step.id;
        row.disabled = Boolean(step.disabled);
        const val = stepValue(step, eff, curVals);
        row.append(el('small', step.label), el('b', val === 'Select…' ? 'Not selected' : val));
        return row;
      });
      ui.cardList.replaceChildren(...rows);
      return;
    }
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
      const suggest = cand.recommended && !catalogLoading &&
        (!activeCatalog?.airac || !getAirport()?.airac || activeCatalog.airac === getAirport().airac);
      if (suggest) card.classList.add('is-recommended');
      if (isFocused) card.classList.add('is-focused');
      else if (isHovered && !cand.active) card.classList.add('is-hovered');

      const topRow = el('div', '', 'proc-card-head');
      const titleWrap = el('span', '', 'proc-card-title-wrap');
      titleWrap.append(el('b', cand.label, 'proc-card-title'));
      if (cand.active) titleWrap.append(el('small', 'ACTIVE', 'proc-tag is-active'));
      else if (suggest) titleWrap.append(el('small', 'SUGGESTED', 'proc-tag is-suggested'));
      else if (cand.entryOnly) titleWrap.append(el('small', 'ENTRY', 'proc-tag is-entry'));
      else if (cand.ofp && cand.kind === 'approach') titleWrap.append(el('small', 'OFP', 'proc-tag is-ofp'));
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

      if (cand.subtitle) {
        const sub = el('div', cand.subtitle, 'proc-card-sub');
        sub.title = cand.subtitle;
        card.append(sub);
      }

      // A pinned preview can inspect a branch without committing the parent.
      if (cand.branches.length && isFocused) {
        const chipRow = el('div', '', 'proc-chip-row');
        for (const br of cand.branches) {
          const chip = btn(br.label, event => {
            event.stopPropagation();
            const outcome = previewState.branchTapAction(cand, br.id);
            if (outcome.action === 'preview') renderAll({ autoFit: true, forceFit: true, animate: true });
            else applySelection(cand, outcome.branch);
          }, 'proc-chip');
          const isSelectedChip = upper(s.focused.branch) === upper(br.id);
          chip.setAttribute('aria-pressed', String(isSelectedChip));
          if (isSelectedChip) chip.classList.add('is-preview-chip');
          if (br.match) chip.classList.add('is-match');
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
          ? 'Continue'
          : `Apply ${cand.label}${chosenBranch && chosenBranch !== 'NONE' ? ' · ' + chosenBranch : ''}`;
        const applyBtn = btn(applyLabel, event => {
          event.stopPropagation();
          applySelection(cand, chosenBranch);
        }, 'proc-btn proc-btn-apply');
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

    if (!lastCandidates.some(c => c.kind !== 'special')) {
      const message = stageData.needsRunway ? 'Select a runway first' : getAirport()?.status === 'ready'
        ? 'No published ' + stageLabels[s.stage] + (s.runway ? ' for RWY ' + s.runway : '')
        : 'Procedure data unavailable';
      cards.unshift(el('p', message, 'proc-detail-empty'));
    }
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
    if (stepsFor(side, eff).some(step => step.id === s.stage && step.disabled)) {
      previewState.setStage('review');
    }
    const stageData = buildStageCandidates({
      side, stage: previewState.get().stage, runway: s.runway, plan: getPlan(), airport: getAirport(), catalog: activeCatalog, current: curVals, effective: eff,
    });
    const exp = getExpected();
    renderStepperAndFooter(exp, curVals, eff);
    renderAtisDrawer();
    renderLegend();
    renderCards(stageData, curVals, eff);
    renderAdvice(exp);
    updateMap(stageData, curVals, eff, { autoFit, forceFit, animate });

    form.querySelector('[data-picking]')?.removeAttribute('data-picking');
    input(previewState.get().stage)?.closest('dl > div')?.setAttribute('data-picking', '');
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

  function start({ rwy, stage }) {
    if (!getPlan()) return;
    const targetRunway = upper(rwy);
    const defaultStage = stage || (arrival ? 'app' : 'sid');
    open = true;
    panel.hidden = false;
    layout.classList.add('selecting');
    view.classList.add('is-selecting');
    ensureShell();
    previewState.open({ runway: targetRunway, stage: defaultStage });
    refresh();
    ui.cardList.scrollTop = 0;
    fetchCatalog(currentAirportIcao(), targetRunway);
    panel.scrollIntoView({ block: 'nearest' });
    list.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
  }

  function saveField(name, value) {
    const saved = currentClearanceValues();
    const patch = procedurePatch(side, getPlan()?.flight, getAirport(), saved, { [name]: value });
    if (!commit(patch, name === 'rwy' ? (arrival ? 'app' : 'sid') : name)) {
      input(name).value = saved[name];
      return;
    }
    input(name).value = patch[name];
    const eff = effectiveValues(currentClearanceValues());
    const reload = open && previewState.get().runway !== eff.rwy;
    if (reload) previewState.open({ runway: eff.rwy, stage: arrival ? 'app' : 'sid' });
    previewState.clearPreview();
    refresh();
    if (!open) undo.hidden = !previous;
    else if (reload) fetchCatalog(currentAirportIcao(), eff.rwy);
    else showStage(name === 'rwy' ? (arrival ? 'app' : 'sid') : name);
  }

  list.addEventListener('click', event => {
    const runway = event.target.closest('button');
    if (!runway) return;
    const stage = arrival ? 'app' : 'sid';
    const patch = procedurePatch(side, getPlan()?.flight, getAirport(), currentClearanceValues(), { rwy: runway.value });
    if (commit(patch, stage)) start({ rwy: patch.rwy, stage });
  });
  if (arrival) {
    document.getElementById('arr-approach-list')?.addEventListener('click', event => {
      const row = getAirport()?.approaches?.find(r => r.label === event.target.closest('button')?.value);
      if (!row) return;
      const rwy = row.runway || current('rwy') || getPlan()?.flight?.arrivalRunway || '';
      const patch = procedurePatch(side, getPlan()?.flight, getAirport(), currentClearanceValues(), { rwy, app: row.label });
      if (commit(patch, 'app')) start({ rwy, stage: 'star' });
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
    saveField,
    handles(name) { return syncedFieldSet.has(name); },
    refreshContext() {
      // Weather and ATIS can change while a pointer is down. Leave the option DOM and map alone.
      if (!open) return;
      const saved = currentClearanceValues();
      const exp = getExpected();
      renderStepperAndFooter(exp, saved, effectiveValues(saved));
      renderAdvice(exp);
      renderAtisDrawer();
    },
    updateOptions() {
      const saved = currentClearanceValues();
      const eff = effectiveValues(saved);
      for (const name of fields) input(name).placeholder = !saved[name] && eff[name] ? eff[name] : '';
      if (arrival) viaBtn.hidden = !eff.hasVias || open;
      return eff;
    },
    reset,
  };
}
