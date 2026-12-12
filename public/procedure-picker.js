import { procedureName as upper } from './clearance-procedures.js';
import { procedureSuggestions } from './procedure-match.js';
import { runwayApproaches } from './arrival-model.js';

const appVias = (airport, label) => airport?.approaches?.find(row => row.label === upper(label))?.transitions ?? [];

// A choice either advances a draft or supplies the complete patch to save, never both.
export function procedurePage(plan, airport, side, draft) {
  const arrival = side === 'arrival';
  const proc = arrival ? 'star' : 'sid';
  const { rwy, app } = draft;
  if (draft.editVia) {
    const choices = appVias(airport, app).map(label => ({ label, patch: { via: label } }));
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

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, run, className = 'proc-action') {
  const node = element('button', label, className);
  node.type = 'button';
  node.onclick = run;
  return node;
}

export function setupProcedurePicker({ side, form, getPlan, getAirport, save, refresh }) {
  const arrival = side === 'arrival';
  const prefix = arrival ? 'arr' : 'dep';
  const view = form.closest('.departure-view');
  const list = document.getElementById(prefix + '-runway-list');
  const layout = view.querySelector('.dep-runway-layout');
  const panel = element('section', '', 'panel procedure-picker');
  panel.setAttribute('aria-label', 'Procedure selection');
  panel.hidden = true;
  layout.append(panel);
  const path = [];
  const fields = arrival ? ['rwy', 'app', 'star', 'trans', 'via'] : ['rwy', 'sid', 'trans'];
  const input = name => form.elements[name];
  const current = name => upper(input(name).value);
  let previous = null;

  const undo = button('Undo', () => {
    if (previous && save(previous)) {
      reset();
      refresh();
    }
  }, 'proc-action proc-undo');
  undo.hidden = true;
  const heading = form.querySelector('.panel-heading');
  heading.querySelector('h2').after(undo);
  const via = button('APP VIA ›', () => start({ rwy: current('rwy'), app: current('app'), editVia: true }));
  via.hidden = true;
  if (arrival) undo.after(via);

  function close() {
    path.length = 0;
    panel.hidden = true;
    panel.replaceChildren();
    layout.classList.remove('selecting');
    form.querySelector('[data-picking]')?.removeAttribute('data-picking');
    for (const name of fields) input(name).parentElement.removeAttribute('data-draft');
    undo.hidden = !previous;
  }

  function reset() {
    previous = null;
    close();
  }

  function cancel() {
    close();
    refresh();
  }

  function choose(choice) {
    if (choice.next) {
      path.push(choice.next);
      render();
      return;
    }
    const before = Object.fromEntries(Object.keys(choice.patch).map(name => [name, input(name).value]));
    if (Object.keys(before).some(name => before[name] !== choice.patch[name])) {
      if (!save(choice.patch)) return;
      previous = before;
    }
    cancel();
    list.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
  }

  function render() {
    const draft = path.at(-1);
    const { field, title, fix, choices } = procedurePage(getPlan(), getAirport(), side, draft);
    const head = element('div', '', 'proc-heading');
    const crumbs = [draft.rwy, draft.app, draft.sid || draft.star].filter(Boolean);
    head.append(element('h2', title), element('span', crumbs.join('  ›  '), 'proc-path'));
    head.append(button('Cancel', cancel));
    const grid = element('div', '', 'proc-grid');
    for (const choice of choices) {
      const tile = button('', () => choose(choice), 'proc-tile');
      tile.append(element('b', choice.label));
      if (choice.ofp || choice.match) {
        tile.append(element('small', choice.ofp ? 'OFP' : 'MATCH', 'proc-badge'));
        tile.classList.add('recommended');
      }
      if (choice.detail) tile.append(element('small', choice.detail, 'proc-detail'));
      grid.append(tile);
    }
    const foot = element('div', '', 'proc-footer');
    if (fix) {
      const caption = element('small', arrival ? 'OFP ENTRY ' : 'OFP EXIT ');
      caption.append(element('b', fix));
      foot.append(caption);
    }
    if (path.length > 1) {
      const back = field === 'trans' ? (arrival ? 'STAR' : 'SID') : 'APP';
      foot.append(button('‹ ' + back, () => { path.pop(); render(); }));
    }
    panel.replaceChildren(head, grid);
    if (foot.childElementCount) panel.append(foot);
    form.querySelector('[data-picking]')?.removeAttribute('data-picking');
    // Preview on the form without changing its submitted values or notifying MAP.
    undo.hidden = true;
    if (!draft.editVia) {
      for (const name of fields) input(name).parentElement.dataset.draft = draft[name] || '—';
    }
    input(field).closest('dl > div').setAttribute('data-picking', '');
    panel.hidden = false;
    layout.classList.add('selecting');
    refresh();
    grid.firstElementChild.focus({ preventScroll: true });
  }

  function start(draft) {
    if (!getPlan() || !getAirport()) return;
    path.length = 0;
    path.push(draft);
    render();
    panel.scrollIntoView({ block: 'nearest' });
    list.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
  }

  list.addEventListener('click', event => {
    const runway = event.target.closest('button');
    if (runway) start({ rwy: runway.value });
  });
  if (arrival) document.getElementById('arr-approach-list').addEventListener('click', event => {
    const row = getAirport()?.approaches?.find(row => row.label === event.target.closest('button')?.value);
    if (row) start({ rwy: row.runway || current('rwy') || getPlan().flight.arrivalRunway || '', app: row.label, via: '' });
  });
  view.addEventListener('keydown', event => {
    if (!panel.hidden && event.key === 'Escape') cancel();
  });
  form.addEventListener('focusin', event => {
    if (!panel.hidden && event.target.matches('input, textarea, .dep-option-toggle')) cancel();
  });
  form.addEventListener('input', event => {
    if (previous && fields.includes(event.target.name)) reset();
  });
  new MutationObserver(() => { if (view.hidden && !panel.hidden) cancel(); }).observe(view, { attributeFilter: ['hidden'] });
  return {
    get runway() { return path.at(-1)?.rwy; },
    updateVias() {
      const names = appVias(getAirport(), current('app'));
      via.hidden = !names.length || path.length > 0;
      document.getElementById('arr-via-options').replaceChildren(...names.map(value => new Option(value, value)));
    },
    reset,
  };
}
