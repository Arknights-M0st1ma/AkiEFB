import { zoneOffset } from '/local-time.js';
import { japanPressure } from '/weather-pressure.js';
import { setupDepartureOptions } from '/departure-options.js';
import { CLEARANCE_EVENT } from '/clearance-procedures.js';
import { setupProcedurePicker } from '/procedure-picker.js';
import { windComponents, componentText } from '/arrival-model.js';
import { resolveExpectedRunways, runwayWindContext, runwayPillText } from '/runway-context.js';
import { bindAirportAtis } from '/airport-atis.js';

const $ = id => document.getElementById(id);
const form = $('dep-clearance-form');
const controls = [...form.elements].filter(control => control.name);
setupDepartureOptions(form);
const runwayField = form.elements.rwy;
const atisPanel = bindAirportAtis('dep', reports => {
  atis = reports;
  renderRunways();
}, refreshDeparture);
let key = null, airport = '', flight = null, saved = {}, airportData = null, departurePlan, atis = [];
let windContext = {};
const picker = setupProcedurePicker({
  side: 'departure', form, getPlan: () => departurePlan, getAirport: () => airportData,
  save: persist, refresh: updateRunwaySelection,
  getExpected: expectedRunways,
  getClearance: departureClearance,
});
let runwayRequest, weatherRequest, ofpWeather, liveWeather;
const feet = value => value == null ? '—' : `${Math.round(value).toLocaleString('en-US')} ft`;

function readClearance() {
  try { return JSON.parse(localStorage.getItem(key)) ?? {}; }
  catch { return {}; }
}

/** The saved departure clearance for the current plan. */
export function departureClearance() {
  return { rwy: saved.rwy ?? '', sid: saved.sid ?? '', trans: saved.trans ?? '', bay: saved.bay ?? '' };
}

// Append only on pilot confirmation. Never infer a SID, runway or squawk from free text.
export function appendDepartureNote(text) {
  const other = form.elements.other;
  const next = [other.value, text].filter(Boolean).join('\n');
  if (next.length > other.maxLength) throw new Error('Not enough room in DEP Other.');
  if (!persist({ other: next })) throw new Error('Could not save DEP Other.');
}

function announceClearance(edited = false) {
  document.dispatchEvent(new CustomEvent(CLEARANCE_EVENT, { detail: { page: 'departure', edited, ...departureClearance() } }));
}

function save(control) {
  if (!key || !controls.includes(control) || control.value === (saved[control.name] ?? '')) return;
  const { name, value } = control;
  if (picker.handles(name)) picker.saveField(name, value);
  else persist({ [name]: value });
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
  if (['rwy', 'sid', 'trans'].some(name => Object.hasOwn(patch, name))) announceClearance(true);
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
  const expected = expectedRunways();
  const expPill = $('dep-expected-rwy');
  expPill.hidden = !airport;
  expPill.dataset.source = expected.source;
  expPill.textContent = runwayPillText(expected);
  expPill.title = expected.detail;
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
      const components = componentText(windComponents(windContext.wind, runway.headingTrue));
      detail.textContent = [dimensions, heading && heading + '°T', components?.text].filter(Boolean).join(' · ');
    }
  }
  const eff = picker.updateOptions();
  const candidates = [...new Set(eff.rows.map(row => row.sid))];
  $('dep-sid-options').replaceChildren(...sidOptions([...candidates, 'NONE']));
  options('dep-trans-options', eff.hasTransitions ? [...eff.transitions, 'NONE'] : []);
  $('dep-sid-warning').hidden = !(Object.hasOwn(airportData?.sids ?? {}, eff.rwy) &&
    eff.sid && !['RV', 'NONE'].includes(eff.sid) && !candidates.includes(eff.sid));

}

function expectedRunways() {
  return resolveExpectedRunways({
    side: 'departure', atisReports: atis, ...windContext,
    runwayDetails: airportData?.runwayDetails ?? {}, publishedRunways: airportData?.runways ?? [],
    plannedRunway: flight?.departureRunway, selectedRunway: saved.rwy,
  });
}

function renderRunways() {
  const planned = flight?.departureRunway;
  const times = departurePlan?.planned?.times;
  const offBlock = times?.estimatedOffBlockUnix ?? times?.offBlockUnix;
  const taxi = times?.taxiSeconds;
  const targetUnix = times?.estimatedTakeoffUnix ?? times?.takeoffUnix
    ?? (Number.isFinite(offBlock) && Number.isFinite(taxi) ? offBlock + taxi : null);
  windContext = runwayWindContext({ side: 'departure', liveWeather, ofpWeather, targetUnix });
  const runways = airportData?.runways ?? [];
  const expected = expectedRunways();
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
    const restricted = expected.unavailable.includes(runway);
    if (restricted || expected.runways.includes(runway)) {
      const expBadge = document.createElement('small');
      expBadge.className = 'rwy-exp-tag';
      expBadge.dataset.restricted = String(restricted);
      expBadge.textContent = restricted ? 'RESTRICTED' : expected.source === 'atis' ? 'ATIS' : 'WIND';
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
  atisPanel.load();
  loadWeather();
}

export function setDeparturePlan(plan, pilotId) {
  const nextFlight = plan?.flight;
  const times = plan?.planned.times;
  const nextKey = plan ? 'akiefb-clearance-v1:' + JSON.stringify([
    pilotId, nextFlight.airline.callsign ?? nextFlight.number, nextFlight.origin, nextFlight.destination,
    times.offBlockUnix, plan.generatedUnix, plan.release, nextFlight.route, nextFlight.departureRunway, nextFlight.sid,
  ]) : null;
  if (key !== nextKey) save(document.activeElement);
  departurePlan = plan;
  flight = nextFlight;
  if (key !== nextKey) {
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
    weatherRequest?.abort();
    weatherRequest = liveWeather = null;
    runwayRequest = airportData = null;
    airport = nextAirport;
  }
  atisPanel.setFlight(airport, key);
  renderRunways();
  renderWeather();
  refreshDeparture();
}

form.addEventListener('submit', event => {
  event.preventDefault();
  save(document.activeElement);
});
form.addEventListener('focusout', event => save(event.target));
form.addEventListener('change', event => save(event.target));
document.addEventListener('pointerdown', event => {
  const active = document.activeElement;
  if (active !== event.target) save(active);
}, true);
$('dep-compare-open')?.addEventListener('click', () => {
  const rwy = runwayField.value.trim().toUpperCase() || flight?.departureRunway || '';
  picker.open({ rwy });
});
setInterval(refreshDeparture, 60_000);
