import { zoneOffset } from '/local-time.js';
import { japanPressure } from '/weather-pressure.js';
import { setupDepartureOptions } from '/departure-options.js';
import { CLEARANCE_EVENT } from '/clearance-procedures.js';
import { setupProcedurePicker } from '/procedure-picker.js';
import { reportWind } from '/arrival-model.js';
import { resolveExpectedRunways } from '/runway-context.js';

const $ = id => document.getElementById(id);
const form = $('dep-clearance-form');
const controls = [...form.elements];
setupDepartureOptions(form);
const runwayField = form.elements.rwy;
const sidField = form.elements.sid;
const atisStatus = $('dep-atis-status');
const atisReports = $('dep-atis-reports');
const refreshButton = $('dep-atis-refresh');
let key = null, airport = '', flight = null, saved = {}, airportData = null, departurePlan, atis = [];
const picker = setupProcedurePicker({
  side: 'departure', form, getPlan: () => departurePlan, getAirport: () => airportData,
  save: persist, refresh: updateRunwaySelection,
  getAtis: () => atis,
  getWind: () => ({
    wind: reportWind(liveWeather?.metar?.data, liveWeather?.metar?.text || ofpWeather?.metar),
    label: liveWeather?.metar ? 'Wind est.' : ofpWeather?.metar ? 'OFP wind est.' : 'Wind est.',
  }),
  getClearance: departureClearance,
});
let runwayRequest, atisRequest, weatherRequest, ofpWeather, liveWeather;
const feet = value => value == null ? '—' : `${Math.round(value).toLocaleString('en-US')} ft`;

function readClearance() {
  try { return JSON.parse(localStorage.getItem(key)) ?? {}; }
  catch { return {}; }
}

/** The saved departure clearance for the current plan. */
export function departureClearance() {
  return { rwy: saved.rwy ?? '', sid: saved.sid ?? '', trans: saved.trans ?? '', bay: saved.bay ?? '' };
}

function announceClearance() {
  document.dispatchEvent(new CustomEvent(CLEARANCE_EVENT, { detail: { page: 'departure', ...departureClearance() } }));
}

function save(control) {
  if (!key || !controls.includes(control) || control.value === (saved[control.name] ?? '')) return;
  persist({ [control.name]: control.value });
}

function persist(patch) {
  if (!key) return false;
  const next = { ...readClearance(), ...patch };
  try {
    localStorage.setItem(key, JSON.stringify(next));
    saved = next;
    $('dep-save-state').textContent = 'Saved on this device';
  } catch {
    $('dep-save-state').textContent = 'Save failed';
    return false;
  }
  for (const [name, value] of Object.entries(patch)) form.elements[name].value = value;
  if (['rwy', 'sid', 'trans'].some(name => Object.hasOwn(patch, name))) announceClearance();
  return true;
}

function options(id, values) {
  $(id).replaceChildren(...values.map(value => new Option(value, value)));
}

// A radar vector is always a valid clearance even when nothing is published.
function sidOptions(values) {
  const vector = new Option('RV', 'RV');
  vector.label = 'Radar Vector';
  return [vector, ...values.filter(value => value !== 'RV').map(value => new Option(value, value))];
}

function updateRunwaySelection() {
  const selected = picker.runway ?? runwayField.value.trim().toUpperCase();
  for (const button of $('dep-runway-list').querySelectorAll('button')) {
    const active = button.value === selected;
    button.setAttribute('aria-pressed', String(active));
    const runway = airportData?.runwayDetails?.[button.value];
    const detail = button.querySelector('.dep-runway-detail');
    detail.hidden = !active || !runway;
    if (active && runway) {
      const dimensions = runway.lengthFt != null && runway.widthFt != null
        ? `${Math.round(runway.lengthFt * 0.3048).toLocaleString('en-US')} × ${Math.round(runway.widthFt * 0.3048)} m`
        : null;
      const heading = runway.headingTrue == null ? null : String(Math.round(runway.headingTrue)).padStart(3, '0');
      detail.textContent = [dimensions, heading].filter(Boolean).join(' · ');
    }
  }
  const sids = airportData?.sids ?? {};
  const candidates = selected ? sids[selected] ?? [] : airportData?.allSids ?? [];
  $('dep-sid-options').replaceChildren(...sidOptions(candidates));
  const sid = sidField.value.trim().toUpperCase();
  const procedures = airportData?.procedures ?? [];
  const transitions = procedures.filter(row => row.sid === sid && (!selected || row.runways.includes(selected)))
    .flatMap(row => row.transitions);
  options('dep-trans-options', [...new Set(transitions)].sort());
  $('dep-sid-warning').hidden = Boolean(picker.runway) || !(Object.hasOwn(sids, selected) && sid && !['RV', 'NONE'].includes(sid) && !candidates.includes(sid));

}

function renderRunways() {
  const planned = flight?.departureRunway;
  const runways = airportData?.runways ?? [];
  const expected = resolveExpectedRunways({
    side: 'departure',
    atisReports: atis,
    wind: reportWind(liveWeather?.metar?.data, liveWeather?.metar?.text || ofpWeather?.metar),
    windSourceLabel: liveWeather?.metar ? 'Wind est.' : ofpWeather?.metar ? 'OFP wind est.' : 'Wind est.',
    runwayDetails: airportData?.runwayDetails ?? {},
    publishedRunways: runways,
  });
  const expPill = $('dep-expected-rwy');
  if (expPill) {
    expPill.hidden = !airport;
    expPill.dataset.source = expected.source;
    expPill.textContent = expected.runways.length
      ? `EXP ${expected.runways.join('/')} · ${expected.badge}`
      : `EXP — · ${expected.badge}`;
  }
  const compareBtn = $('dep-compare-open');
  if (compareBtn) compareBtn.disabled = !departurePlan;
  options('dep-rwy-options', runways);
  const status = {
    missing: 'Install Little Navmap navdata',
    'airport-missing': 'Airport absent from navdata',
    ready: runways.length ? '' : 'No departure runways in navdata',
  };
  $('dep-runway-source').textContent = airportData
    ? [airportData.airac && `Navigraph · AIRAC ${airportData.airac}`, status[airportData.status]].filter(Boolean).join(' · ')
    : airport ? 'Loading…' : '—';
  $('dep-runway-list').replaceChildren(...runways.map(runway => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'dep-runway';
    button.value = runway;
    button.textContent = runway;
    if (expected.runways.includes(runway)) {
      const expBadge = document.createElement('small');
      expBadge.className = 'rwy-exp-tag';
      expBadge.textContent = expected.source === 'atis' ? 'ATIS' : 'WIND';
      button.append(expBadge);
    }
    if (runway === planned) {
      const badge = document.createElement('small');
      badge.textContent = 'OFP';
      button.append(badge);
    }
    const detail = document.createElement('small');
    detail.className = 'dep-runway-detail';
    detail.hidden = true;
    button.append(detail);
    return button;
  }));
  updateRunwaySelection();
  picker.refreshContext();
  const brief = airportData?.brief;
  $('dep-elevation').textContent = feet(brief?.elevationFt);
  $('dep-transition-altitude').textContent = feet(brief?.transitionAltitudeFt);
  $('dep-transition-level').textContent = brief?.transitionLevelFt > 0
    ? `FL${String(Math.round(brief.transitionLevelFt / 100)).padStart(3, '0')}` : '—';
  const variation = brief?.magneticVariation;
  $('dep-magnetic-variation').textContent = variation == null ? '—'
    : `${Math.abs(variation).toFixed(1)}°${variation < 0 ? 'W' : variation > 0 ? 'E' : ''}`;
}

async function fetchAirportData(endpoint, signal) {
  const response = await fetch(`/api/airport-${endpoint}?icao=${encodeURIComponent(airport)}`, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function loadRunways() {
  if (runwayRequest) return;
  const request = runwayRequest = new AbortController();
  try {
    const data = await fetchAirportData('runways', request.signal);
    if (runwayRequest !== request) return;
    if (JSON.stringify(data) === JSON.stringify(airportData)) return;
    picker.reset();
    airportData = data;
    renderRunways();
  } catch {
    if (runwayRequest === request) {
      picker.reset();
      airportData = null;
      renderRunways();
      $('dep-runway-source').textContent = 'Little Navmap navdata could not be read';
    }
  } finally {
    if (runwayRequest === request) runwayRequest = null;
  }
}

async function loadAtis() {
  if (!airport || atisRequest) return;
  const request = atisRequest = new AbortController();
  refreshButton.disabled = true;
  if (!atisReports.childElementCount) atisStatus.textContent = 'Checking live sources…';
  try {
    const data = await fetchAirportData('atis', request.signal);
    if (atisRequest !== request) return;
    const source = data.source === 'VATSIM' ? 'VATSIM · Simulation' : data.source;
    atisStatus.textContent = source ? `${airport} · ${source}` : `No live ATIS available for ${airport}`;
    atis = data.reports ?? [];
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
      renderRunways();
    }
  }
}

function renderWeather() {
  for (const kind of ['metar', 'taf']) {
    const live = liveWeather?.[kind];
    const raw = live?.text || ofpWeather?.[kind] || '—';
    $('dep-' + kind).textContent = raw;
    $('dep-' + kind + '-pressure').textContent = japanPressure(flight?.origin, raw);
    const date = new Date(live?.issued ?? NaN);
    $('dep-' + kind + '-time').textContent = live
      ? (Number.isFinite(date.getTime()) ? date.toISOString().slice(8, 16).replace('T', ' ') + 'Z' : '') + (live.cached ? ' · Cached' : '')
      : ofpWeather?.[kind] ? 'OFP' : '';
  }
}

async function loadWeather() {
  if (weatherRequest) return;
  const request = weatherRequest = new AbortController();
  try {
    const data = await fetchAirportData('weather', request.signal);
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

export function refreshDeparture() {
  if ($('departure-view').hidden || !airport) return;
  loadRunways();
  loadAtis();
  loadWeather();
}

export function setDeparturePlan(plan, pilotId) {
  departurePlan = plan;
  flight = plan?.flight;
  const times = plan?.planned.times;
  const nextKey = plan ? 'akiefb-clearance-v1:' + JSON.stringify([
    pilotId, flight.airline.callsign ?? flight.number, flight.origin, flight.destination,
    times.offBlockUnix, plan.generatedUnix, plan.release, flight.route, flight.departureRunway, flight.sid,
  ]) : null;
  if (key !== nextKey) {
    save(document.activeElement);
    picker.reset();
    key = nextKey;
    saved = key ? readClearance() : {};
    for (const control of controls) {
      control.disabled = !key;
      control.value = saved[control.name] ?? '';
    }
    $('dep-save-state').textContent = Object.values(saved).some(Boolean) ? 'Saved on this device' : 'Manual entry';
    announceClearance();
  }
  $('dep-airport-code').textContent = [flight?.origin, flight?.originIata].filter(Boolean).join('/') || '—';
  $('dep-airport-name').textContent = flight?.originName ?? '—';
  $('dep-zone').textContent = zoneOffset(times?.offBlockUnix ?? times?.estimatedOffBlockUnix, flight?.originTimeZone)?.label ?? '—';
  ofpWeather = plan?.weather?.find(report => report.icao === flight?.origin);
  $('dep-atc-plan').textContent = plan?.atcFlightPlan || '—';
  const nextAirport = flight?.origin ?? '';
  $('dep-airport-map').disabled = !nextAirport;
  if (airport !== nextAirport) {
    runwayRequest?.abort();
    atisRequest?.abort();
    weatherRequest?.abort();
    weatherRequest = liveWeather = null;
    runwayRequest = atisRequest = airportData = null;
    atis = [];
    airport = nextAirport;
    atisReports.replaceChildren();
    atisStatus.textContent = airport ? '' : 'Load a flight plan to check ATIS';
    refreshButton.disabled = !airport;
  }
  renderRunways();
  renderWeather();
  refreshDeparture();
}

form.addEventListener('submit', event => {
  event.preventDefault();
  save(document.activeElement);
});
form.addEventListener('focusout', event => save(event.target));
form.addEventListener('change', event => {
  save(event.target);
  if (event.target.name === 'sid') {
    const curTrans = form.elements.trans.value.trim().toUpperCase();
    if (curTrans && curTrans !== 'NONE') {
      const selected = picker.runway ?? runwayField.value.trim().toUpperCase();
      const sid = sidField.value.trim().toUpperCase();
      const valid = (airportData?.procedures ?? [])
        .filter(row => row.sid === sid && (!selected || row.runways.includes(selected)))
        .flatMap(row => row.transitions);
      if (['RV', 'NONE'].includes(sid) || (airportData?.procedures && !valid.includes(curTrans))) {
        persist({ trans: '' });
        updateRunwaySelection();
      }
    }
  }
  if (['rwy', 'sid', 'trans'].includes(event.target.name)) picker.syncFromForm(event.target.name);
});
runwayField.addEventListener('input', () => {
  updateRunwaySelection();
  picker.syncFromForm('rwy');
});
sidField.addEventListener('input', () => {
  updateRunwaySelection();
  picker.syncFromForm('sid');
});
form.elements.trans.addEventListener('input', () => picker.syncFromForm('trans'));
document.addEventListener('pointerdown', event => {
  const active = document.activeElement;
  if (active !== event.target) save(active);
}, true);
refreshButton.addEventListener('click', refreshDeparture);
$('dep-compare-open')?.addEventListener('click', () => {
  const rwy = runwayField.value.trim().toUpperCase() || flight?.departureRunway || airportData?.runways?.[0] || '';
  picker.open({ rwy });
});
setInterval(refreshDeparture, 60_000);
