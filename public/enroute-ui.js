import { currentLive } from '/efficiency-ui.js';
import { navlogKey, navlogSignature, navlogSource, navlogRows, navlogEstimates, nominationKey, distanceNm, validPosition } from '/navlog-model.js';
import { routeProgress } from '/route-progress.js';
import { stepBelow, signedImpact } from '/step-below.js';

const $ = id => document.getElementById(id);
const finite = Number.isFinite;
const utc = value => finite(value) ? new Date(value * 1000).toISOString().slice(11, 16).replace(':', '') + 'z' : '—';
const esc = value => String(value ?? '—').replace(/[&<>"']/gu, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const rounded = value => finite(value) ? Math.round(value).toLocaleString('en-US') : '—';
const ns = 'http://www.w3.org/2000/svg';
const svgNode = (name, attrs = {}, text) => {
  const node = document.createElementNS(ns, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text != null) node.textContent = text;
  return node;
};
let plan, rows = [], points = [], selection = null, nomination = null, result = null;
let request = null, requestedPosition = null, loadedAt = 0, drag = null, fuelSignature = '';
let estimateSpeed = null, nominationStorageKey;
const axis = $('enroute-axis'), track = $('enroute-track');
const cards = $('enroute-airports');

function nominate(icao) {
  nomination = nomination === icao ? null : icao;
  try { localStorage.setItem(nominationStorageKey, JSON.stringify(nomination)); }
  catch { $('enroute-nomination-state').textContent = 'Save failed'; }
  renderCards();
}
function renderCards() {
  const airports = result?.airports ?? [];
  cards.replaceChildren(...airports.map(airport => {
    const row = document.createElement('div');
    row.className = 'enroute-diversion';
    const nominated = nomination === airport.icao;
    const minutes = finite(estimateSpeed) && estimateSpeed > 60 ? Math.round(airport.distanceNm / estimateSpeed * 60) : null;
    const duration = minutes == null ? '—' : String(Math.floor(minutes / 60)).padStart(2, '0') + String(minutes % 60).padStart(2, '0');
    row.innerHTML = `<div class="enroute-travel"><b>${duration}<small> EST</small></b><small>${rounded(airport.distanceNm)} NM · direct</small>
      <button type="button" data-nominate="${esc(airport.icao)}" aria-pressed="${nominated}">${nominated ? 'Nominated' : 'Nominate'}</button></div>
      <article class="enroute-airport${nominated ? ' is-nominated' : ''}">
        <div><h3>${esc(airport.icao)}</h3><span>${rounded(airport.landingLengthM)} × ${rounded(airport.widthM)}<small> m LDA</small></span></div>
        <p>${esc(airport.name)}</p>
        <footer>${esc(airport.approachType || 'RWY')} ${esc(airport.runway)}<span>Elev ${rounded(airport.elevationFt)} ft</span></footer>
      </article>`;
    return row;
  }));
  $('enroute-nomination-state').textContent = nomination ? `Nominated · ${nomination}` : '';
  const profile = result?.profile;
  $('enroute-profile').textContent = profile
    ? `${profile.aircraft} · Landing length ≥ ${rounded(profile.lengthM)} m · Width ≥ ${profile.widthM} m`
    : plan ? `${plan.flight.aircraft || 'Aircraft'} · Runway profile unavailable` : '';
  $('enroute-candidate-state').textContent = !result ? 'Select a route position'
    : result.status === 'missing' ? 'Install Little Navmap navdata'
    : result.status === 'unknown-aircraft' ? 'Aircraft profile needed to screen airports'
    : !airports.length ? 'No airports meet runway screening within 600 NM'
    : 'Runway screening · Review weather, NOTAM and landing performance';
}

async function loadAirports(position) {
  if (!position || !plan?.flight.aircraft) return;
  const changed = !requestedPosition || distanceNm(position, requestedPosition) > 5;
  if (!changed && (request || Date.now() - loadedAt < 60_000)) return;
  request?.abort();
  const controller = request = new AbortController();
  requestedPosition = position;
  if (changed) { result = null; cards.replaceChildren(); }
  $('enroute-candidate-state').textContent = 'Finding diversion airports…';
  try {
    const query = new URLSearchParams({ lat: position.latitude, lon: position.longitude, aircraft: plan.flight.aircraft });
    const response = await fetch('/api/enroute-airports?' + query, { signal: controller.signal });
    if (!response.ok) throw new Error('Navigation data unavailable');
    const data = await response.json();
    if (request !== controller) return;
    result = data;
    loadedAt = Date.now();
    renderCards();
  } catch (error) {
    if (request !== controller) return;
    result = null;
    cards.replaceChildren();
    loadedAt = Date.now();
    $('enroute-candidate-state').textContent = error.message;
  } finally { if (request === controller) request = null; }
}

function renderFuel(estimates) {
  const unit = plan?.planned.weightUnit === 'lb' ? 'klb' : 't';
  const checks = estimates.rows.filter(row => finite(row.actualFuel) && finite(row.fuelRemaining) && !row.skipped)
    .map(row => ({ index: row.index, delta: (row.actualFuel - row.fuelRemaining) / 1000 }));
  const signature = JSON.stringify([checks, unit]);
  if (signature === fuelSignature) return;
  fuelSignature = signature;
  const svg = $('enroute-fuel-chart');
  svg.replaceChildren();
  let forecast = null;
  if (checks.length > 1) {
    const meanX = checks.reduce((sum, p) => sum + p.index, 0) / checks.length;
    const meanY = checks.reduce((sum, p) => sum + p.delta, 0) / checks.length;
    const variance = checks.reduce((sum, p) => sum + (p.index - meanX) ** 2, 0);
    const slope = variance ? checks.reduce((sum, p) => sum + (p.index - meanX) * (p.delta - meanY), 0) / variance : 0;
    forecast = meanY + slope * (rows.length - 1 - meanX);
  }
  const bound = Math.max(1, Math.abs(forecast ?? 0), ...checks.map(point => Math.abs(point.delta)));
  const y = delta => 75 - delta / bound * 42;
  const x = index => 16 + index / Math.max(1, rows.length - 1) * 198;
  svg.append(svgNode('path', { d: 'M16 75 H214', class: 'enroute-fuel-baseline' }));
  svg.append(svgNode('text', { x: 16, y: 15 }, 'Actual − OFP · ' + unit));
  svg.append(svgNode('text', { x: 214, y: 90, 'text-anchor': 'end' }, 'OFP 0'));
  if (!checks.length) {
    svg.append(svgNode('text', { x: 16, y: 115 }, 'Awaiting fuel checks'));
  } else {
    svg.append(svgNode('path', {
      d: checks.map((p, i) => (i ? 'L' : 'M') + x(p.index) + ' ' + y(p.delta)).join(' '),
      class: 'enroute-fuel-line',
    }));
    for (const point of checks) svg.append(svgNode('circle', { cx: x(point.index), cy: y(point.delta), r: 4 }));
    const last = checks.at(-1);
    if (forecast != null) {
      svg.append(svgNode('path', {
        d: `M${x(last.index)} ${y(last.delta)} L${x(rows.length - 1)} ${y(forecast)}`,
        class: 'enroute-fuel-trend',
      }));
    }
    svg.append(svgNode('text', { x: 16, y: 115, class: 'enroute-fuel-value' },
      `${last.delta > 0 ? '+' : ''}${last.delta.toFixed(1)} ${unit} · ${rows[last.index].ident}`));
  }
}

let fromFix = false, previousSteps = '';
function renderSteps(fix) {
  const { level, unit, rows: comparisons, message } = stepBelow(plan, fix, fromFix);
  const caption = fromFix ? '≈ ' + fix?.ident + ' to TOD' : '≈ Interpolated';
  const signature = JSON.stringify([level, unit, comparisons, message, caption]);
  if (signature === previousSteps) return;
  previousSteps = signature;
  $('step-trip').setAttribute('aria-pressed', String(!fromFix));
  $('step-fix').setAttribute('aria-pressed', String(fromFix));
  const panel = $('enroute-steps');
  if (message) {
    panel.textContent = message;
    return;
  }
  const fl = value => 'FL' + String(value).padStart(3, '0');
  panel.innerHTML = `<table aria-label="Time and fuel burn differences from ${fl(level)}">
    <thead><tr><th scope="col">${fl(level)}</th><th scope="col">Δ m:ss</th><th scope="col">Δ ${esc(unit || 'fuel')}</th></tr></thead>
    <tbody>${comparisons.map(row => `<tr>
      <th scope="row">${row.estimated ? '≈ ' : ''}${fl(row.level)}</th>
      <td>${signedImpact(row.seconds, true)}</td><td>${signedImpact(row.burn)}</td>
    </tr>`).join('')}</tbody></table>
    ${comparisons.some(row => row.estimated) ? '<small>' + esc(caption) + '</small>' : ''}`;
}

$('step-trip').onclick = () => { fromFix = false; refreshEnroute(); };
$('step-fix').onclick = () => { fromFix = true; refreshEnroute(); };

export function refreshEnroute() {
  if ($('enroute-view').hidden) return;
  const { snapshot, fresh } = currentLive();
  const key = navlogKey(plan);
  const matching = snapshot?.navlog?.flightKey === key && snapshot.navlog.signature === navlogSignature(plan);
  const log = matching ? snapshot.navlog : null;
  const live = fresh && (matching || snapshot?.live?.flightKey === key) &&
    validPosition(snapshot.latest) && !snapshot.latest.replay ? snapshot.latest : null;
  const records = matching ? snapshot.navlog.records : {};
  const estimates = (matching && snapshot.routeEstimates) || navlogEstimates(plan, rows, records,
    snapshot?.live?.flightKey === key ? snapshot.live : null, snapshot?.timeSource, log?.route ?? {}, matching ? { snapshot, fresh } : null);
  renderFuel(estimates);
  const progress = !live ? null : finite(log?.progress) && points.length === rows.length
    ? Math.max(0, log.progress) : routeProgress(points.map(p => ({ lat: p.latitude, lon: p.longitude })), live);
  const marker = $('enroute-live-marker');
  marker.hidden = progress == null;
  if (progress != null) marker.style.left = (72 + progress * 112) + 'px';
  const point = selection == null ? null : points[selection];
  const position = point || live || points[0];
  const active = rows[log?.targetIndex];
  const fix = point || active || points[progress == null ? 0 : Math.min(points.length - 1, Math.ceil(progress))];
  const speed = selection == null && live ? live.groundSpeedMps * 3600 / 1852 : fix?.groundSpeedKt;
  if (Math.round(speed || 0) !== Math.round(estimateSpeed || 0)) {
    estimateSpeed = speed;
    if (result) renderCards();
  }
  $('enroute-current').setAttribute('aria-pressed', String(selection == null));
  $('enroute-current-time').textContent = live ? utc(snapshot.live?.clockUnix) : 'OFP';
  $('enroute-position-label').textContent = point ? `${point.ident} · ${utc(estimates.rows[point.sourceIndex]?.plannedUnix)}`
    : live && fix ? `${rounded(distanceNm(live, fix))} NM to ${fix.ident}`
    : fix ? `${fix.ident} · ${navlogSource(plan)}` : 'Load a flight plan';
  for (const button of track.querySelectorAll('button')) button.setAttribute('aria-pressed', String(Number(button.dataset.index) === selection));
  if (selection == null && progress != null && !drag) {
    axis.scrollLeft = Math.max(0, 72 + progress * 112 - axis.clientWidth / 2);
  }
  renderSteps(fix);
  const mora = fix?.moraFt;
  $('enroute-mora').textContent = finite(mora) ? rounded(mora) + ' ft' : '—';
  if (position) loadAirports(position);
}

export function setEnroutePlan(next, filed = next) {
  request?.abort();
  request = null;
  requestedPosition = null;
  result = null;
  fuelSignature = '';
  fromFix = false;
  plan = next;
  rows = navlogRows(plan);
  points = rows.filter(row => [row.latitude, row.longitude].every(finite)).map(row => ({ ...row, sourceIndex: row.index }));
  selection = null;
  axis.scrollLeft = 0;
  nomination = null;
  // A clearance changes waypoint indexes, but the diversion nomination belongs to the filed flight.
  nominationStorageKey = nominationKey(filed);
  try { nomination = JSON.parse(localStorage.getItem(nominationStorageKey)); } catch { /* No saved nomination. */ }
  track.style.width = Math.max(500, points.length * 112 + 32) + 'px';
  track.querySelectorAll('button').forEach(node => node.remove());
  for (const [index, point] of points.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.index = index;
    button.style.left = (72 + index * 112) + 'px';
    button.textContent = point.ident;
    button.title = point.ident;
    track.append(button);
  }
  renderCards();
  refreshEnroute();
}

track.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || drag?.moved) return;
  selection = Number(button.dataset.index);
  refreshEnroute();
});
$('enroute-current').onclick = () => { selection = null; refreshEnroute(); };
cards.addEventListener('click', event => {
  const button = event.target.closest('[data-nominate]');
  if (button) nominate(button.dataset.nominate);
});
axis.addEventListener('pointerdown', event => {
  if (event.button !== 0 || drag) return;
  drag = { id: event.pointerId, x: event.clientX, left: axis.scrollLeft, moved: false };
});
axis.addEventListener('pointermove', event => {
  if (drag?.id !== event.pointerId) return;
  const dx = event.clientX - drag.x;
  if (Math.abs(dx) > 4) { drag.moved = true; axis.setPointerCapture(event.pointerId); }
  if (drag.moved) axis.scrollLeft = drag.left - dx;
});
function endDrag(event) {
  if (drag?.id !== event.pointerId) return;
  if (drag.moved && points.length) {
    selection = Math.max(0, Math.min(points.length - 1, Math.round((axis.scrollLeft + axis.clientWidth / 2 - 72) / 112)));
    refreshEnroute();
  }
  setTimeout(() => { drag = null; }, 0);
}
axis.addEventListener('pointerup', endDrag);
axis.addEventListener('pointercancel', endDrag);
setInterval(refreshEnroute, 2000);
