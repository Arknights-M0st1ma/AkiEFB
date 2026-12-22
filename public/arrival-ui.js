import { zoneOffset, formatLocalTime } from '/local-time.js';
import { japanPressure } from '/weather-pressure.js';
import { setupDepartureOptions } from '/departure-options.js';
import { currentLive } from '/efficiency-ui.js';
import { markXp } from '/data-source.js';
import { navlogKey, navlogSignature, navlogRows, navlogEstimates, kgToPlan } from '/navlog-model.js';
import { tafPeriods, windLabel, visibilityLabel, cloudLabel, weatherTime } from '/wx-model.js';
import { CLEARANCE_EVENT } from '/clearance-procedures.js';
import { setupProcedurePicker } from '/procedure-picker.js';
import { resolveExpectedRunways } from '/runway-context.js';
import {
  arrivalKey, reportWind, tafWindAt, windComponents, componentText, reportQnh,
  diversionRows, arrivalAtisOrder, runwayApproaches, arrivalChecks,
} from '/arrival-model.js';

const $ = id => document.getElementById(id);
const finite = Number.isFinite;
const form = $('arr-clearance-form');
const controls = [...form.elements];
setupDepartureOptions(form, 'arr');
const field = name => form.elements[name];
const atisStatus = $('arr-atis-status');
const atisReports = $('arr-atis-reports');
const refreshButton = $('arr-atis-refresh');
const WIND_KEY = 'akiefb-arr-wind-v1';
let key = null, airport = '', plan = null, flight = null, saved = {}, airportData = null, rows = [];
const picker = setupProcedurePicker({
  side: 'arrival', form, getPlan: () => plan, getAirport: () => airportData,
  save: persist, refresh: updateSelection,
  getAtis: () => atis,
  getWind: () => ({
    wind: currentWind(),
    label: windSource === 'eta' ? 'TAF ETA est.' : liveWeather?.metar ? 'Wind est.' : ofpWeather?.metar ? 'OFP wind est.' : 'Wind est.',
  }),
  getClearance: arrivalClearance,
});
let dataRequest, atisRequest, weatherRequest, ofpWeather, liveWeather, atis = [];
let windSource = 'metar';
try { if (localStorage.getItem(WIND_KEY) === 'eta') windSource = 'eta'; } catch { /* Default to METAR. */ }

const feet = value => value == null ? '—' : `${Math.round(value).toLocaleString('en-US')} ft`;
const metres = value => Math.round(value * 0.3048).toLocaleString('en-US');
const mass = value => finite(value) ? (value / 1000).toFixed(1) : '—';
const utc = value => finite(value) ? new Date(value * 1000).toISOString().slice(11, 16).replace(':', '') + 'Z' : '—';
const three = value => String(Math.round(value) % 360 || 360).padStart(3, '0');
const clock = (id, unix, zone, live) => {
  const utcLine = document.createElement('span'), local = document.createElement('small');
  utcLine.textContent = utc(unix);
  local.textContent = finite(unix) ? formatLocalTime(unix, zone) : '';
  $(id).replaceChildren(utcLine, local);
  markXp(id, live);
};

function readSaved() {
  try { return JSON.parse(localStorage.getItem(key)) ?? {}; }
  catch { return {}; }
}

/** The saved arrival clearance for the current plan. */
export function arrivalClearance() {
  return { rwy: saved.rwy ?? '', star: saved.star ?? '', trans: saved.trans ?? '', app: saved.app ?? '', via: saved.via ?? '', bay: saved.bay ?? '' };
}

function announceClearance() {
  document.dispatchEvent(new CustomEvent(CLEARANCE_EVENT, { detail: { page: 'arrival', ...arrivalClearance() } }));
}

function save(control) {
  if (!key || !controls.includes(control) || !control.name || control.value === (saved[control.name] ?? '')) return;
  const patch = { [control.name]: control.value };
  if (control.name === 'app') patch.via = '';
  persist(patch);
}

function persist(patch) {
  if (!key) return false;
  const next = { ...readSaved(), ...patch };
  try {
    localStorage.setItem(key, JSON.stringify(next));
    saved = next;
    $('arr-save-state').textContent = 'Saved on this device';
  } catch {
    $('arr-save-state').textContent = 'Save failed';
    return false;
  }
  for (const [name, value] of Object.entries(patch)) field(name).value = value;
  if (['rwy', 'star', 'trans', 'app', 'via'].some(name => Object.hasOwn(patch, name))) announceClearance();
  return true;
}

function options(id, values) {
  $(id).replaceChildren(...values.map(value => new Option(value, value)));
}

// LOG records and simulator telemetry correct the planned EFOB and landing time.
function liveEstimate() {
  if (!plan) return {};
  const { snapshot } = currentLive(), navKey = navlogKey(plan);
  const live = snapshot?.live?.flightKey === navKey ? snapshot.live : null;
  const matches = navKey && snapshot?.navlog?.flightKey === navKey && snapshot.navlog.signature === navlogSignature(plan);
  if (!matches) return { live };
  const estimate = navlogEstimates(plan, rows, snapshot.navlog.records, live, snapshot.timeSource ?? 'simulator', snapshot.navlog.route ?? {});
  return { efob: estimate.efob, landingUnix: estimate.landingUnix, live };
}

function arrivalTimes(estimate = liveEstimate()) {
  const times = plan?.planned.times ?? {};
  const live = finite(estimate.landingUnix);
  const eta = live ? estimate.landingUnix : times.estimatedLandingUnix ?? times.landingUnix ?? null;
  return { eta, live, onBlock: finite(eta) && finite(times.taxiInSeconds) ? eta + times.taxiInSeconds : times.estimatedOnBlockUnix ?? times.onBlockUnix ?? null };
}

function currentWind() {
  if (windSource === 'eta') return tafWindAt(liveWeather?.taf?.data?.fcsts, arrivalTimes().eta);
  return reportWind(liveWeather?.metar?.data, liveWeather?.metar?.text || ofpWeather?.metar);
}

function runwayLines(runway, detail) {
  const lines = [];
  if (finite(detail?.ldaFt)) {
    const width = finite(detail.widthFt) ? ` × ${metres(detail.widthFt)}` : '';
    lines.push(`LDA ${metres(detail.ldaFt)}${width} m${finite(detail.headingTrue) ? ' · ' + three(detail.headingTrue) : ''}`);
  }
  const ils = detail?.ils;
  const parts = [finite(detail?.thresholdElevationFt) ? `THR ${Math.round(detail.thresholdElevationFt)} ft` : null,
    ils ? [ils.ident, ils.frequencyMHz, finite(ils.courseMag) ? three(ils.courseMag) + '°' : null].filter(Boolean).join(' ') : null];
  if (parts.some(Boolean)) lines.push(parts.filter(Boolean).join(' · '));
  if (detail?.thresholdOffsetFt > 0) lines.push(`Displaced THR ${metres(detail.thresholdOffsetFt)} m`);
  return lines;
}

function renderRunways() {
  const runways = airportData?.runways ?? [];
  const wind = currentWind();
  const expected = resolveExpectedRunways({
    side: 'arrival',
    atisReports: atis,
    wind,
    windSourceLabel: windSource === 'eta' ? 'TAF ETA est.' : 'Wind est.',
    runwayDetails: airportData?.runwayDetails ?? {},
    publishedRunways: runways,
  });
  const expPill = $('arr-expected-rwy');
  if (expPill) {
    expPill.hidden = !airport;
    expPill.dataset.source = expected.source;
    expPill.textContent = expected.runways.length
      ? `EXP ${expected.runways.join('/')} · ${expected.badge}`
      : `EXP — · ${expected.badge}`;
  }
  const compareBtn = $('arr-compare-open');
  if (compareBtn) compareBtn.disabled = !plan;
  const status = {
    missing: 'Install Little Navmap navdata',
    'airport-missing': 'Airport absent from navdata',
    ready: runways.length ? '' : 'No landing runways in navdata',
  };
  $('arr-runway-source').textContent = airportData
    ? [airportData.airac && `Navigraph · AIRAC ${airportData.airac}`, status[airportData.status]].filter(Boolean).join(' · ')
    : airport ? 'Loading…' : '—';
  options('arr-rwy-options', runways);
  $('arr-runway-list').replaceChildren(...runways.map(runway => {
    const detail = airportData.runwayDetails?.[runway];
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'dep-runway arr-runway';
    button.value = runway;
    button.append(runway);
    if (expected.runways.includes(runway)) {
      const expBadge = document.createElement('small');
      expBadge.className = 'rwy-exp-tag';
      expBadge.textContent = expected.source === 'atis' ? 'ATIS' : 'WIND';
      button.append(expBadge);
    }
    if (runway === flight?.arrivalRunway) {
      const badge = document.createElement('small');
      badge.textContent = 'OFP';
      button.append(badge);
    }
    const component = componentText(windComponents(wind, detail?.headingTrue));
    const windLine = document.createElement('small');
    windLine.className = 'arr-runway-wind';
    windLine.textContent = component?.text ?? '';
    windLine.dataset.tailwind = String(Boolean(component?.tailwind));
    windLine.hidden = !component;
    button.append(windLine);
    for (const line of runwayLines(runway, detail)) {
      const small = document.createElement('small');
      small.className = 'dep-runway-detail';
      small.textContent = line;
      button.append(small);
    }
    return button;
  }));
  const label = windSource === 'eta' ? 'TAF at ETA' : liveWeather?.metar ? 'METAR' : ofpWeather?.metar ? 'OFP METAR' : 'METAR';
  for (const button of document.querySelectorAll('[data-wind]')) button.setAttribute('aria-pressed', String(button.dataset.wind === windSource));
  $('arr-wind-note').textContent = wind ? `Wind ${windLabel({ wdir: wind.direction, wspd: wind.speed, wgst: wind.gust })} kt · ${label}` : `No ${label} wind`;
  updateSelection();
  picker.refreshContext();
}

function renderApproaches(runway) {
  const known = Object.hasOwn(airportData?.runwayDetails ?? {}, runway);
  const approaches = runwayApproaches(airportData?.approaches, known ? runway : '');
  const selected = field('app').value.trim().toUpperCase();
  $('arr-approach-runway').textContent = known ? runway : approaches.length ? 'All runways' : '';
  $('arr-approach-list').replaceChildren(...approaches.map(approach => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'arr-approach';
    button.value = approach.label;
    button.setAttribute('aria-pressed', String(approach.label === selected));
    const title = document.createElement('b');
    title.textContent = approach.label;
    button.append(title);
    const ils = approach.ils;
    const lines = [
      ils ? [ils.ident, ils.frequencyMHz, finite(ils.courseMag) ? `CRS ${three(ils.courseMag)}` : null,
        approach.type !== 'LOC' && ils.glideslopeDeg ? `GS ${ils.glideslopeDeg.toFixed(1)}°` : null].filter(Boolean).join(' · ') : null,
      approach.transitions.length ? `via ${approach.transitions.slice(0, 4).join(' ')}${approach.transitions.length > 4 ? ' …' : ''}` : null,
    ];
    for (const line of lines.filter(Boolean)) {
      const small = document.createElement('small');
      small.textContent = line;
      button.append(small);
    }
    return button;
  }));
  if (!approaches.length) {
    const empty = document.createElement('p');
    empty.className = 'arr-empty';
    empty.textContent = airportData?.status === 'ready' ? 'No approaches in navdata' : '—';
    $('arr-approach-list').append(empty);
  }
}

function updateSelection() {
  const runway = picker.runway ?? field('rwy').value.trim().toUpperCase();
  const visible = runway || flight?.arrivalRunway || '';
  for (const button of $('arr-runway-list').querySelectorAll('button')) {
    const active = button.value === runway;
    button.setAttribute('aria-pressed', String(active));
    for (const detail of button.querySelectorAll('.dep-runway-detail')) detail.hidden = !active;
  }
  const checks = arrivalChecks(airportData, { rwy: runway, star: field('star').value, app: field('app').value });
  options('arr-star-options', checks.starOptions);
  options('arr-trans-options', checks.transitions);
  options('arr-app-options', checks.approachOptions);
  const warnings = [checks.starMismatch && 'STAR does not serve this runway', checks.approachMismatch && 'Approach is for another runway'].filter(Boolean);
  $('arr-check-warning').textContent = warnings.join(' · ');
  $('arr-check-warning').hidden = Boolean(picker.runway) || !warnings.length;
  picker.updateVias();
  renderApproaches(visible);
}

function renderBrief() {
  const brief = airportData?.brief;
  $('arr-elevation').textContent = feet(brief?.elevationFt);
  $('arr-transition-altitude').textContent = feet(brief?.transitionAltitudeFt);
  $('arr-transition-level').textContent = brief?.transitionLevelFt > 0
    ? `FL${String(Math.round(brief.transitionLevelFt / 100)).padStart(3, '0')}` : '—';
  const variation = brief?.magneticVariation;
  $('arr-magnetic-variation').textContent = variation == null ? '—'
    : `${Math.abs(variation).toFixed(1)}°${variation < 0 ? 'W' : variation > 0 ? 'E' : ''}`;
  $('arr-frequencies').replaceChildren(...(airportData?.frequencies ?? []).map(row => {
    const div = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = row.label;
    dd.textContent = row.mhz.slice(0, 3).join(' · ') + (row.mhz.length > 3 ? ` +${row.mhz.length - 3}` : '');
    dd.title = row.mhz.join(' · ');
    div.append(dt, dd);
    return div;
  }));
  if (!airportData?.frequencies?.length) $('arr-frequencies').textContent = '—';
}

function periodText(period) {
  const visibility = period.visib == null || period.visib === '' ? null : visibilityLabel(period);
  const cloud = cloudLabel(period);
  return [windLabel(period), visibility, period.wxString, cloud].filter(value => value && value !== '—').join(' · ') || 'No change listed';
}

function renderWeather() {
  for (const kind of ['metar', 'taf']) {
    const live = liveWeather?.[kind];
    const raw = live?.text || ofpWeather?.[kind] || '—';
    $('arr-' + kind).textContent = raw;
    $('arr-' + kind + '-pressure').textContent = japanPressure(flight?.destination, raw);
    const date = new Date(live?.issued ?? NaN);
    $('arr-' + kind + '-time').textContent = live
      ? (finite(date.getTime()) ? date.toISOString().slice(8, 16).replace('T', ' ') + 'Z' : '') + (live.cached ? ' · Cached' : '')
      : ofpWeather?.[kind] ? 'OFP' : '';
  }
  const { eta } = arrivalTimes();
  const periods = tafPeriods(liveWeather?.taf, eta).filter(period => period.applies);
  $('arr-eta-period-time').textContent = finite(eta) ? utc(eta) : '';
  $('arr-eta-periods').replaceChildren(...periods.map(period => {
    const row = document.createElement('div');
    const label = document.createElement('b'), range = document.createElement('small'), text = document.createElement('span');
    label.textContent = period.label;
    range.textContent = `${weatherTime(period.timeFrom)} – ${weatherTime(period.timeTo)}`;
    text.textContent = periodText(period);
    row.append(label, range, text);
    return row;
  }));
  if (!periods.length) {
    $('arr-eta-periods').textContent = !liveWeather?.taf ? 'Live TAF needed' : finite(eta) ? 'ETA outside the TAF' : '—';
  }
  const qnh = reportQnh(liveWeather?.metar?.text || ofpWeather?.metar);
  field('qnh').placeholder = qnh ?? '';
}

function renderDiversion() {
  const unit = plan?.planned.weightUnit?.toUpperCase();
  $('arr-fuel-unit').textContent = unit ? `× 1,000 ${unit}` : '—';
  $('arr-diversion-destination').textContent = flight?.destination ?? '—';
  const estimate = liveEstimate();
  const { eta, live, onBlock } = arrivalTimes(estimate);
  const efob = finite(estimate.efob) ? estimate.efob : plan?.planned.fuel.landing;
  $('arr-efob').textContent = mass(efob);
  markXp('arr-efob', finite(estimate.efob));
  $('arr-efob-source').textContent = !plan ? '' : finite(estimate.efob) ? `OFP ${mass(plan.planned.fuel.landing)}` : 'OFP';
  const zone = flight?.destinationTimeZone;
  clock('arr-eta', eta, zone, live);
  clock('arr-onblock', onBlock, zone, live);
  const rowsOut = diversionRows(plan, { efob: estimate.efob, landingUnix: estimate.landingUnix });
  $('arr-diversion-rows').replaceChildren(...rowsOut.map(row => {
    const tr = document.createElement('tr');
    const cells = [row.icao ?? '—', mass(row.mdf), mass(row.hold), finite(row.holdMinutes) ? String(row.holdMinutes) : '--', utc(row.etaUnix)];
    for (const value of cells) {
      const td = document.createElement('td');
      td.textContent = value;
      tr.append(td);
    }
    tr.children[2].dataset.sign = !finite(row.hold) ? 'empty' : row.hold < 0 ? 'negative' : 'positive';
    markXp(tr.children[2], finite(estimate.efob) && finite(row.hold));
    if (row.runway) tr.children[0].title = `RWY ${row.runway}${finite(row.distanceNm) ? ` · ${Math.round(row.distanceNm)} NM` : ''}`;
    return tr;
  }));
  if (!rowsOut.length) {
    const tr = document.createElement('tr'), td = document.createElement('td');
    td.colSpan = 5;
    td.textContent = plan ? 'No alternate planned' : '—';
    tr.append(td);
    $('arr-diversion-rows').append(tr);
  }
  const fuel = plan?.planned.fuel, times = plan?.planned.times, weights = plan?.planned.weights;
  $('arr-reserve').textContent = finite(fuel?.reserve) ? `${mass(fuel.reserve)}${finite(times?.reserveSeconds) ? ` · ${Math.round(times.reserveSeconds / 60)} min` : ''}` : '—';
  const recorded = kgToPlan(estimate.live?.lwKg, plan?.planned.weightUnit);
  const landing = finite(recorded) ? recorded : weights?.landing;
  const margin = finite(landing) && finite(weights?.maxLanding) ? landing - weights.maxLanding : null;
  $('arr-landing-weight').textContent = finite(landing) ? `${mass(landing)} · ${mass(margin)}` : '—';
  $('arr-landing-weight').dataset.alert = String(finite(margin) && margin > 0);
  markXp('arr-landing-weight', finite(recorded));
}

function renderAtis() {
  const arrival = atis.find(report => report.kind === 'ARR') ?? atis.find(report => report.kind === 'ATIS');
  field('atis').placeholder = arrival?.code ?? '';
}

async function fetchAirport(endpoint, signal) {
  const response = await fetch(`/api/airport-${endpoint}?icao=${encodeURIComponent(airport)}`, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function loadAirport() {
  if (dataRequest) return;
  const request = dataRequest = new AbortController();
  try {
    const data = await fetchAirport('arrival', request.signal);
    if (dataRequest !== request || JSON.stringify(data) === JSON.stringify(airportData)) return;
    picker.reset();
    airportData = data;
    renderRunways();
    renderBrief();
  } catch {
    if (dataRequest === request) {
      picker.reset();
      airportData = null;
      renderRunways();
      renderBrief();
      $('arr-runway-source').textContent = 'Little Navmap navdata could not be read';
    }
  } finally {
    if (dataRequest === request) dataRequest = null;
  }
}

async function loadAtis() {
  if (!airport || atisRequest) return;
  const request = atisRequest = new AbortController();
  refreshButton.disabled = true;
  if (!atisReports.childElementCount) atisStatus.textContent = 'Checking live sources…';
  try {
    const data = await fetchAirport('atis', request.signal);
    if (atisRequest !== request) return;
    const source = data.source === 'VATSIM' ? 'VATSIM · Simulation' : data.source;
    atisStatus.textContent = source ? `${airport} · ${source}` : `No live ATIS available for ${airport}`;
    atis = arrivalAtisOrder(data.reports);
    atisReports.replaceChildren(...atis.map(report => {
      const article = document.createElement('article');
      const heading = document.createElement('small');
      const message = document.createElement('pre');
      heading.textContent = [report.kind, report.code, report.time].filter(Boolean).join(' · ');
      message.textContent = report.text;
      article.append(heading, message);
      return article;
    }));
  } catch {
    if (atisRequest !== request) return;
    atis = [];
    atisReports.replaceChildren();
    atisStatus.textContent = 'Live ATIS could not be loaded';
  } finally {
    if (atisRequest === request) {
      atisRequest = null;
      refreshButton.disabled = false;
      renderAtis();
      renderRunways();
    }
  }
}

async function loadWeather() {
  if (weatherRequest) return;
  const request = weatherRequest = new AbortController();
  try {
    const data = await fetchAirport('weather', request.signal);
    if (weatherRequest === request) liveWeather = data;
  } catch {
    if (weatherRequest === request) liveWeather = null;
  } finally {
    if (weatherRequest === request) {
      weatherRequest = null;
      renderWeather();
      renderRunways();
    }
  }
}

export function refreshArrival() {
  if ($('arrival-view').hidden || !airport) return;
  renderDiversion();
  loadAirport();
  loadAtis();
  loadWeather();
}

export function setArrivalPlan(next, pilotId) {
  plan = next;
  flight = next?.flight ?? null;
  rows = navlogRows(next);
  const nextKey = arrivalKey(next, pilotId);
  if (key !== nextKey) {
    save(document.activeElement);
    picker.reset();
    key = nextKey;
    saved = key ? readSaved() : {};
    for (const control of controls) {
      control.disabled = !key;
      if (control.name) control.value = saved[control.name] ?? '';
    }
    $('arr-save-state').textContent = Object.values(saved).some(Boolean) ? 'Saved on this device' : 'Manual entry';
    announceClearance();
  }
  field('star').placeholder = flight?.star ?? '';
  field('rwy').placeholder = flight?.arrivalRunway ?? '';
  $('arr-airport-code').textContent = [flight?.destination, flight?.destinationIata].filter(Boolean).join('/') || '—';
  $('arr-airport-name').textContent = flight?.destinationName ?? '—';
  const times = next?.planned.times;
  $('arr-zone').textContent = zoneOffset(times?.landingUnix ?? times?.onBlockUnix, flight?.destinationTimeZone)?.label ?? '—';
  ofpWeather = next?.weather?.find(report => report.icao === flight?.destination);
  const nextAirport = flight?.destination ?? '';
  $('arr-airport-map').disabled = !nextAirport;
  if (airport !== nextAirport) {
    dataRequest?.abort();
    atisRequest?.abort();
    weatherRequest?.abort();
    dataRequest = atisRequest = weatherRequest = null;
    airportData = liveWeather = null;
    atis = [];
    airport = nextAirport;
    atisReports.replaceChildren();
    atisStatus.textContent = airport ? '' : 'Load a flight plan to check ATIS';
    refreshButton.disabled = !airport;
  }
  renderRunways();
  renderBrief();
  renderWeather();
  renderDiversion();
  renderAtis();
  refreshArrival();
}

form.addEventListener('submit', event => {
  event.preventDefault();
  save(document.activeElement);
});
form.addEventListener('focusout', event => save(event.target));
form.addEventListener('change', event => {
  save(event.target);
  if (event.target.name === 'star') {
    const curTrans = field('trans').value.trim().toUpperCase();
    if (curTrans && curTrans !== 'NONE') {
      const rwy = picker.runway ?? field('rwy').value.trim().toUpperCase();
      const star = field('star').value.trim().toUpperCase();
      const checks = arrivalChecks(airportData, { rwy, star, app: field('app').value });
      if (star === 'NONE' || (airportData?.starProcedures && !checks.transitions.includes(curTrans))) {
        persist({ trans: '' });
        updateSelection();
      }
    }
  } else if (event.target.name === 'app') {
    const curVia = field('via').value.trim().toUpperCase();
    if (curVia && curVia !== 'NONE') {
      const app = field('app').value.trim().toUpperCase();
      const rwy = picker.runway ?? field('rwy').value.trim().toUpperCase();
      const appRow = (airportData?.approaches ?? []).find(row => row.label === app || (rwy && row.label === `${app} ${rwy}`));
      if (app === 'NONE' || (appRow && !appRow.transitions.includes(curVia))) {
        persist({ via: '' });
        updateSelection();
      }
    }
  }
  if (['rwy', 'app', 'star', 'trans', 'via'].includes(event.target.name)) picker.syncFromForm(event.target.name);
});
for (const name of ['rwy', 'star', 'app']) field(name).addEventListener('input', () => {
  updateSelection();
  picker.syncFromForm(name);
});
for (const name of ['trans', 'via']) field(name).addEventListener('input', () => picker.syncFromForm(name));
document.addEventListener('pointerdown', event => {
  const active = document.activeElement;
  if (active !== event.target && form.contains(active)) save(active);
}, true);
for (const button of document.querySelectorAll('[data-wind]')) {
  button.addEventListener('click', () => {
    windSource = button.dataset.wind;
    try { localStorage.setItem(WIND_KEY, windSource); } catch { /* Keep the choice for this session only. */ }
    renderRunways();
  });
}
refreshButton.addEventListener('click', refreshArrival);
$('arr-compare-open')?.addEventListener('click', () => {
  const rwy = field('rwy').value.trim().toUpperCase() || flight?.arrivalRunway || airportData?.runways?.[0] || '';
  picker.open({ rwy });
});
setInterval(refreshArrival, 60_000);
// Telemetry and LOG checks move the EFOB and ETA; repaint them without refetching airport data.
setInterval(() => { if (!$('arrival-view').hidden && plan) renderDiversion(); }, 5_000);
