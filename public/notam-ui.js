import { decodeNotamBriefing } from '/notam-model.js';

const $ = id => document.getElementById(id);
const view = $('notam-view'), filters = $('notam-filters'), bulletin = $('notam-bulletin');
const list = $('notam-list'), status = $('notam-state');
const scopeNames = { dep: 'Departure', arr: 'Arrival', altn: 'Alternate', fir: 'En route / FIR' };
let plan = null, renderedPlan, notices = [], scope = 'all';

function node(tag, content, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content != null) element.textContent = content;
  return element;
}

function card(notice) {
  const item = node('article', null, 'notam-card');
  const title = [notice.icao, notice.id].filter(Boolean).join(' · ');
  const caption = [scopeNames[notice.scope], notice.subject].filter(Boolean).join(' · ');
  const header = node('header', null, 'notam-card-heading');
  header.append(node('h2', title));
  if (caption) header.append(node('span', caption));
  item.append(header);
  if (notice.headline) item.append(node('p', notice.headline, 'notam-headline'));
  else if (notice.summary) item.append(node('p', notice.summary, 'notam-summary'));
  const fields = notice.details.filter(([label]) => label !== 'Cancels' || !notice.headline);
  if (fields.length) {
    const details = node('dl', null, 'notam-details');
    for (const [label, content] of fields) {
      const field = node('div');
      field.append(node('dt', label), node('dd', content));
      details.append(field);
    }
    item.append(details);
  }
  const raw = node('details', null, 'notam-raw');
  raw.append(node('summary', 'Original NOTAM'));
  if (notice.headline && notice.summary) raw.append(node('p', notice.summary, 'notam-summary'));
  raw.append(node('pre', notice.raw));
  item.append(raw);
  return item;
}

function renderList() {
  const selected = scope === 'all' ? notices : notices.filter(notice => notice.scope === scope);
  for (const button of filters.children) {
    button.setAttribute('aria-pressed', String(button.dataset.notamScope === scope));
  }
  status.textContent = selected.length
    ? (scope === 'all' ? String(selected.length) : selected.length + ' of ' + notices.length) + ' notices decoded'
    : 'No decoded notices in this section of the OFP.';
  list.replaceChildren(...selected.map(card));
}

export function setNotamPlan(value) {
  plan = value;
  if (!view.hidden) refreshNotam();
}

export function refreshNotam() {
  if (renderedPlan === plan) return;
  renderedPlan = plan;
  scope = 'all';
  const source = $('notam-source');
  const generated = new Date((plan?.generatedUnix ?? NaN) * 1000);
  const timestamp = Number.isFinite(generated.valueOf()) ? generated.toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '';
  source.textContent = plan ? ['SimBrief OFP', plan.flight.origin + ' → ' + plan.flight.destination, timestamp].filter(Boolean).join(' · ') : '';
  bulletin.hidden = !plan?.notamBriefing;
  bulletin.open = false;
  $('notam-bulletin-text').textContent = plan?.notamBriefing ?? '';
  notices = plan ? decodeNotamBriefing(plan) : [];
  filters.hidden = !notices.length;
  view.scrollTop = 0;
  if (notices.length) { renderList(); return; }
  list.replaceChildren();
  status.textContent = !plan ? 'Load a flight from Settings to view its NOTAM briefing.'
    : plan.notamBriefing ? 'No individual notices decoded. The original OFP briefing is available below.'
    : 'No NOTAM briefing available. Enable Include NOTAMs in SimBrief, generate the OFP and load it from Settings.';
}

filters.onclick = event => {
  const button = event.target.closest('button[data-notam-scope]');
  if (!button || button.dataset.notamScope === scope) return;
  scope = button.dataset.notamScope;
  renderList();
};
