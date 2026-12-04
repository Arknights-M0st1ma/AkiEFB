import { aircraftSymbols, createChartMap, procedureLimits } from '/chart-map.js';
import { CHART_PRESETS, matchChartPreset } from '/chart-symbology.js';
import { procedureName } from '/clearance-procedures.js';
import { currentLive, TELEMETRY_EVENT } from '/efficiency-ui.js';
import { createChartWeather } from '/chart-weather.js';

const $ = id => document.getElementById(id);
const panel = $('chart-view');
const layerPanel = $('chart-layers');
const routePanel = $('chart-route');
const layerToggle = $('chart-layers-toggle');
const layerCount = $('chart-layers-count');
const routeToggle = $('chart-route-toggle');
const presetSelect = $('chart-preset');
const presetButtons = [...layerPanel.querySelectorAll('[data-preset]')];
const followToggle = $('chart-follow');
const trackToggle = $('chart-track');
const clearTrackButton = $('chart-track-clear');
const ringsToggle = $('chart-rings');
const symbolToggle = $('chart-aircraft-style');
const symbolMenu = $('chart-symbol-menu');
const state = $('chart-data-state');
const routeWeather = createChartWeather($('chart-weather'));
const checkboxes = [...layerPanel.querySelectorAll('input')];
let activePreset = 'high';
try {
  const savedPreset = localStorage.getItem('akiefb-chart-preset');
  if (Object.hasOwn(CHART_PRESETS, savedPreset)) activePreset = savedPreset;
} catch { /* Keep default High Enroute preset. */ }
let enabled = new Set(CHART_PRESETS[activePreset].layers);
for (const input of checkboxes) input.checked = enabled.has(input.value);
if (layerCount) layerCount.textContent = String(enabled.size);
let plan = null, baseRoute = [], route = [], fitPending = true, routeOpen = false;
let terminals = {};
let data = {}, lastQuery, timer, controller;
const map = createChartMap({
  box: $('chart-map'), base: $('chart-base'), canvas: $('chart-canvas'), panel,
  scale: $('chart-scale'), onView: scheduleLayers,
  onFollow: following => followToggle.setAttribute('aria-pressed', String(following)),
});
map.setPreset(activePreset);
panel.dataset.vfr = String(CHART_PRESETS[activePreset].vfrLand);
presetSelect.value = activePreset;
for (const btn of presetButtons) btn.setAttribute('aria-pressed', String(btn.dataset.preset === activePreset));

function symbolIcon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '-16 -16 32 32');
  svg.setAttribute('class', 'chart-aircraft-glyph');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', aircraftSymbols[name].path);
  svg.append(path);
  return svg;
}

function openSymbols(open) {
  symbolMenu.hidden = !open;
  symbolToggle.setAttribute('aria-expanded', String(open));
}

function selectSymbol(name) {
  if (!Object.hasOwn(aircraftSymbols, name)) return;
  for (const button of symbolMenu.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.value === name));
  }
  symbolToggle.replaceChildren(symbolIcon(name));
  symbolToggle.title = aircraftSymbols[name].label;
  map.setAircraftStyle(name);
}

for (const [name, { label }] of Object.entries(aircraftSymbols)) {
  const button = document.createElement('button');
  button.type = 'button';
  button.value = name;
  button.append(symbolIcon(name), label);
  symbolMenu.append(button);
}
let initialStyle = 'jet';
try {
  const saved = localStorage.getItem('akiefb-chart-aircraft-symbol');
  if (Object.hasOwn(aircraftSymbols, saved)) initialStyle = saved;
} catch { /* Keep the default glyph. */ }
selectSymbol(initialStyle);
symbolToggle.onclick = () => openSymbols(symbolMenu.hidden);
symbolMenu.onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  selectSymbol(button.value);
  try { localStorage.setItem('akiefb-chart-aircraft-symbol', button.value); } catch { /* Keep this session's selection. */ }
};
followToggle.onclick = () => map.follow();

let showTrack = true;
try {
  const savedTrack = localStorage.getItem('akiefb-chart-track-visible');
  if (savedTrack === 'false') showTrack = false;
} catch { /* Default to showing the historical track. */ }
trackToggle.setAttribute('aria-pressed', String(showTrack));
map.setShowTrack(showTrack);

let trackVersion = null, trackSeq = 0, trackCount = 0, trackLoading = false, trackClearBusy = false;

async function loadFullTrack() {
  if (trackLoading) return;
  trackLoading = true;
  try {
    const response = await fetch('/api/flight-track', { cache: 'no-store' });
    if (!response.ok) return;
    const result = await response.json();
    trackVersion = result.version ?? null;
    trackSeq = result.seq ?? 0;
    trackCount = result.count ?? 0;
    clearTrackButton.disabled = trackCount === 0 || trackClearBusy;
    map.setTrack(result.segments ?? []);
  } catch { /* Keep current track until next telemetry sync. */ }
  finally { trackLoading = false; }
}

function syncTrack(summary) {
  if (!summary) return;
  clearTrackButton.disabled = summary.count === 0 || trackClearBusy;
  if (summary.count === 0) {
    if (trackCount !== 0 || trackVersion !== summary.version) {
      trackVersion = summary.version;
      trackSeq = 0;
      trackCount = 0;
      map.setTrack([]);
    }
    return;
  }
  if (trackVersion !== summary.version || summary.count < trackCount || summary.seq > trackSeq + 1) {
    void loadFullTrack();
    return;
  }
  if (summary.seq === trackSeq + 1 && summary.last) {
    trackSeq = summary.seq;
    trackCount = summary.count;
    map.appendTrackPoint(summary.last, Boolean(summary.break));
  }
}

trackToggle.onclick = () => {
  showTrack = !showTrack;
  trackToggle.setAttribute('aria-pressed', String(showTrack));
  map.setShowTrack(showTrack);
  try { localStorage.setItem('akiefb-chart-track-visible', String(showTrack)); } catch { /* Session-only. */ }
};

clearTrackButton.onclick = async () => {
  if (trackClearBusy || clearTrackButton.disabled) return;
  trackClearBusy = true;
  clearTrackButton.disabled = true;
  try {
    const response = await fetch('/api/flight-track/clear', { method: 'POST', cache: 'no-store' });
    if (response.ok) {
      const result = await response.json();
      trackVersion = result.version ?? trackVersion;
      trackSeq = 0;
      trackCount = 0;
      map.setTrack([]);
    }
  } catch { /* Leave state unchanged if request fails. */ }
  finally {
    trackClearBusy = false;
    clearTrackButton.disabled = trackCount === 0;
  }
};

let showRings = true;
try {
  const savedRings = localStorage.getItem('akiefb-chart-rings-visible');
  if (savedRings === 'false') showRings = false;
} catch { /* Default to showing range rings when live aircraft is present. */ }
ringsToggle.setAttribute('aria-pressed', String(showRings));
map.setShowRings(showRings);
ringsToggle.onclick = () => {
  showRings = !showRings;
  ringsToggle.setAttribute('aria-pressed', String(showRings));
  map.setShowRings(showRings);
  try { localStorage.setItem('akiefb-chart-rings-visible', String(showRings)); } catch { /* Session-only. */ }
};

function updateAircraft() {
  if (panel.hidden) return;
  const { snapshot, fresh } = currentLive();
  syncTrack(snapshot?.track);
  const latest = fresh ? snapshot?.latest : null;
  const lat = latest?.latitude, lon = latest?.longitude;
  const available = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  followToggle.disabled = !available;
  panel.dataset.aircraft = String(available);
  map.setAircraft(available ? { lat, lon, heading: Number.isFinite(latest.trueHeadingDeg) ? latest.trueHeadingDeg : null } : null);
}
document.addEventListener(TELEMETRY_EVENT, updateAircraft);

function openLayers(open) {
  layerPanel.hidden = !open;
  layerToggle.setAttribute('aria-expanded', String(open));
}
function openRoute(open) {
  routeOpen = open;
  panel.dataset.routeOpen = String(open);
  routePanel.inert = !open;
  routePanel.setAttribute('aria-hidden', String(!open));
  routeToggle.setAttribute('aria-expanded', String(open));
  routeWeather.show(open);
  if (open) openLayers(false);
}

function routePoints(flightPlan) {
  const flight = flightPlan?.flight;
  if (!flight) return [];
  const fixes = [...(flightPlan.planned?.navlog ?? [])];
  if (flight.origin && fixes[0]?.ident !== flight.origin) {
    fixes.unshift({ ident: flight.origin, latitude: flight.originLatitude, longitude: flight.originLongitude });
  }
  if (flight.destination && fixes.at(-1)?.ident !== flight.destination) {
    fixes.push({ ident: flight.destination, latitude: flight.destinationLatitude, longitude: flight.destinationLongitude });
  }
  return fixes.map((fix, index) => {
    const departure = index === 0 && fix.ident === flight.origin;
    const arrival = index === fixes.length - 1 && fix.ident === flight.destination;
    const airport = departure || arrival;
    const lat = fix.latitude ?? (departure ? flight.originLatitude : arrival ? flight.destinationLatitude : null);
    const lon = fix.longitude ?? (departure ? flight.originLongitude : arrival ? flight.destinationLongitude : null);
    return { ...fix, index, airport, lat, lon, located: Number.isFinite(lat) && Number.isFinite(lon) };
  });
}

function terminalSelection(side, clearance, flight) {
  const departure = side === 'departure';
  const icao = departure ? flight?.origin : flight?.destination;
  if (!icao) return null;
  const plannedRunway = procedureName(departure ? flight.departureRunway : flight.arrivalRunway);
  const plannedProcedure = procedureName(departure ? flight.sid : flight.star);
  const plannedTransition = procedureName(departure ? flight.sidTransition : flight.starTransition);
  const runway = procedureName(clearance?.rwy) || plannedRunway;
  const procedure = procedureName(departure ? clearance?.sid : clearance?.star) || plannedProcedure;
  const transition = procedure && procedure !== 'RV'
    ? procedureName(clearance?.trans) || (procedure === plannedProcedure ? plannedTransition : '') : '';
  const approach = !departure ? procedureName(clearance?.app) ||
    (runway === plannedRunway ? procedureName(flight.arrivalApproach) : '') : '';
  if (![runway, procedure, transition, approach].some(Boolean)) return null;
  return {
    runway,
    query: new URLSearchParams({ icao, side, runway, procedure, transition, approach }).toString(),
    summary: [icao, runway && `RWY ${runway}`, procedure, transition, approach].filter(Boolean).join(' · '),
    plannedProcedure, plannedTransition,
    replace: procedure !== plannedProcedure || runway !== plannedRunway || transition !== plannedTransition,
  };
}

function terminalPoints(entry, side) {
  const runway = entry?.result?.runway;
  const threshold = runway && {
    ident: `RW${runway.ident}`, viaAirway: null, lon: runway.ends[0][0], lat: runway.ends[0][1], located: true, terminalSide: side,
  };
  const points = [];
  for (const path of entry?.result?.paths ?? []) {
    for (const leg of path.legs) {
      if (!leg.at || !leg.ident) continue;
      if (points.at(-1)?.ident === leg.ident && points.at(-1)?.lon === leg.at[0] && points.at(-1)?.lat === leg.at[1]) continue;
      points.push({ ident: leg.ident, viaAirway: path.label, lon: leg.at[0], lat: leg.at[1], located: true, terminalSide: side,
        limits: procedureLimits(leg) });
    }
  }
  if (threshold && !points.some(point => point.ident === threshold.ident)) {
    if (side === 'departure') points.unshift(threshold);
    else points.push(threshold);
  }
  return points;
}

function sameFix(first, second) {
  return first?.located && second?.located && first.ident === second.ident &&
    Math.abs(first.lat - second.lat) < .01 && Math.abs(first.lon - second.lon) < .01;
}

function renderTerminals() {
  const block = $('chart-terminal');
  const sides = Object.entries(terminals);
  block.hidden = !sides.length;
  block.replaceChildren();
  for (const [side, entry] of sides) {
    const row = document.createElement('p');
    const label = document.createElement('b');
    label.dataset.side = side;
    label.textContent = side === 'departure' ? 'DEP' : 'ARR';
    const summary = document.createElement('span');
    summary.textContent = entry.summary;
    row.append(label, summary);
    block.append(row);
    const status = entry.error || (entry.result?.unresolved.length
      ? `No map geometry: ${entry.result.unresolved.join(', ')}` : '');
    if (status) {
      const message = document.createElement('small');
      message.setAttribute('role', 'status');
      message.textContent = status;
      block.append(message);
    }
  }
}

function renderRoute() {
  const flight = plan?.flight;
  const omit = new Set(), junctions = new Set();
  const dep = terminalPoints(terminals.departure, 'departure');
  const arr = terminalPoints(terminals.arrival, 'arrival');
  for (const [side, entry] of Object.entries(terminals)) {
    const depart = side === 'departure';
    if (!entry.replace && !entry.result?.paths.some(path => path.kind === (depart ? 'sid' : 'star'))) continue;
    const names = [entry.plannedProcedure, entry.plannedTransition].filter(Boolean);
    // SimBrief uses the SID on the leading navlog legs and the STAR on the trailing legs.
    // Leave enroute legs alone even if they contain the same airway name later in the plan.
    let boundary;
    for (let index = depart ? 0 : baseRoute.length - 1; index >= 0 && index < baseRoute.length; index += depart ? 1 : -1) {
      const point = baseRoute[index];
      if (!point.airport && !names.includes(procedureName(point.viaAirway))) break;
      omit.add(index);
      boundary = point;
    }
    const join = depart ? dep.at(-1) : arr[0];
    if (!boundary?.airport && sameFix(boundary, join)) {
      junctions.add(boundary.index);
    }
  }
  const main = baseRoute.filter(point => !omit.has(point.index));
  const sharedDeparture = sameFix(dep.at(-1), main[0]) ? main[0] : null;
  const sharedArrival = sameFix(arr[0], main.at(-1)) ? main.at(-1) : null;
  if (sharedDeparture) dep.pop();
  if (sharedArrival) arr.shift();
  route = [...dep, ...main, ...arr];
  let routeIndex = dep.length;
  const located = baseRoute.flatMap(point => {
    if (junctions.has(point.index)) return [{ ...point, ident: null, index: -1 }];
    if (omit.has(point.index)) return [];
    const index = routeIndex++;
    return point.located ? [{ ...point, index, junction: point === sharedDeparture || point === sharedArrival }] : [];
  });
  route = route.map((point, index) => ({ ...point, index }));
  const shapes = Object.fromEntries(Object.entries(terminals).map(([side, entry]) => [side, entry.result]));
  const alternates = (plan?.alternates ?? [])
    .filter(a => a?.icao)
    .map(a => ({ icao: a.icao, lat: a.latitude, lon: a.longitude }));
  map.setRoute(located, shapes, alternates);
  $('chart-empty').hidden = located.length > 0 || dep.length > 0 || arr.length > 0;
  $('chart-route-title').textContent = flight?.origin && flight.destination
    ? `${flight.origin} → ${flight.destination}` : 'Flight plan';
  $('chart-route-distance').textContent = Number.isFinite(flight?.distanceNm) ? `${Math.round(flight.distanceNm)} NM` : '';
  $('chart-route-text').textContent = flight?.route ?? '';
  routeWeather.update(plan, terminals);
  renderTerminals();
  $('chart-route-points').replaceChildren(...route.map(point => {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.point = String(point.index);
    button.disabled = !point.located;
    button.setAttribute('aria-pressed', 'false');
    const ident = document.createElement('b');
    ident.textContent = point.ident ?? '—';
    if (point.terminalSide) {
      button.dataset.side = point.terminalSide;
      if (point.limits?.length) button.title = point.limits.join('\n');
    }
    const via = document.createElement('small');
    via.textContent = point.viaAirway || '';
    const altitude = document.createElement('small');
    altitude.textContent = point.altitudeFt > 0 ? `${point.altitudeFt.toLocaleString('en-US')} ft` : '';
    button.append(ident, via, altitude);
    row.append(button);
    return row;
  }));
}

export function setChartClearances(departure, arrival) {
  const next = {};
  for (const [side, clearance] of Object.entries({ departure, arrival })) {
    const selection = terminalSelection(side, clearance, plan?.flight);
    const current = terminals[side];
    if (selection?.query !== current?.query) current?.request?.abort();
    if (selection) next[side] = selection.query === current?.query ? current : selection;
  }
  const changed = Object.keys(next).length !== Object.keys(terminals).length ||
    Object.keys(next).some(side => next[side] !== terminals[side]);
  terminals = next;
  if (changed) {
    renderRoute();
    if (!panel.hidden) refreshChart();
  }
  return changed;
}

function chartError(response) {
  if (response.status === 404) return 'Restart AkiEFB Bridge to load map updates';
  if (response.status === 400) return 'Invalid chart request';
  return 'Could not read Little Navmap navdata';
}

async function loadTerminal(entry) {
  if (entry.request || entry.result || entry.error) return;
  const request = new AbortController();
  entry.request = request;
  try {
    const response = await fetch('/api/chart/procedures?' + entry.query, { signal: request.signal });
    if (!response.ok) throw new Error(chartError(response));
    const result = await response.json();
    if (request.signal.aborted) return;
    if (result.status === 'ready') entry.result = result;
    else entry.error = result.status === 'airport-missing' ? 'Airport absent from navdata' : 'Install Little Navmap navdata';
  } catch (error) {
    if (request.signal.aborted) return;
    entry.error = error.message;
  } finally {
    if (entry.request === request) entry.request = undefined;
  }
  renderRoute();
  map.refit();
}

function scheduleLayers(bounds) {
  if (panel.hidden) return;
  clearTimeout(timer);
  controller?.abort();
  if (!enabled.size) {
    state.textContent = '';
    lastQuery = undefined;
    data = {};
    return;
  }
  const query = new URLSearchParams({ ...bounds, layers: [...enabled].join(',') }).toString();
  if (query === lastQuery) return;
  timer = setTimeout(() => loadLayers(query), 170);
}

async function loadLayers(query) {
  const request = new AbortController();
  controller = request;
  state.textContent = 'Loading layers…';
  try {
    const response = await fetch('/api/chart?' + query, { signal: request.signal });
    if (!response.ok) throw new Error(chartError(response));
    const result = await response.json();
    if (request.signal.aborted) return;
    if (result.status !== 'ready') {
      state.textContent = 'Install Little Navmap navdata to show layers';
      data = {};
    } else {
      lastQuery = query;
      data = result.layers;
      state.textContent = result.incomplete.length ? `AIRAC ${result.airac} · Zoom in for full detail` : `AIRAC ${result.airac}`;
    }
    map.setLayers(data, enabled);
  } catch (error) {
    if (request.signal.aborted) return;
    state.textContent = error.message === 'Failed to fetch' ? 'EFB service connection lost' : error.message;
  } finally {
    if (controller === request) controller = undefined;
  }
}

export function setChartPlan(next, departure, arrival) {
  if (next === plan) return;
  plan = next;
  baseRoute = routePoints(plan);
  $('chart-empty').textContent = plan ? 'No route coordinates in this flight plan' : 'No active flight plan';
  fitPending = true;
  if (!setChartClearances(departure, arrival)) {
    renderRoute();
    if (!panel.hidden) refreshChart();
  }
}

export function refreshChart() {
  updateAircraft();
  if (trackVersion === null) void loadFullTrack();
  routeWeather.show(routeOpen);
  for (const entry of Object.values(terminals)) loadTerminal(entry);
  if (fitPending) {
    fitPending = false;
    map.fit();
  } else map.refresh();
}

export function suspendChart() {
  clearTimeout(timer);
  controller?.abort();
  routeWeather.show(false);
  for (const entry of Object.values(terminals)) {
    entry.request?.abort();
    entry.request = undefined;
    entry.error = undefined;
  }
  openLayers(false);
  openSymbols(false);
}

layerToggle.onclick = () => openLayers(layerPanel.hidden);
routeToggle.onclick = () => openRoute(!routeOpen);
$('chart-theme').onclick = event => {
  const button = event.currentTarget;
  const night = panel.dataset.theme !== 'night';
  panel.dataset.theme = night ? 'night' : 'day';
  const label = button.querySelector('.chart-theme-label');
  if (label) label.textContent = night ? 'Day' : 'Night';
  else button.textContent = night ? 'Day' : 'Night';
  const moon = button.querySelector('[data-icon="moon"]');
  const sun = button.querySelector('[data-icon="sun"]');
  moon?.toggleAttribute('hidden', night);
  sun?.toggleAttribute('hidden', !night);
  button.setAttribute('aria-pressed', String(night));
  map.draw();
};
$('chart-zoom-in').onclick = () => map.zoom(1);
$('chart-zoom-out').onclick = () => map.zoom(-1);
$('chart-fit').onclick = () => {
  for (const button of $('chart-route-points').querySelectorAll('[aria-pressed="true"]')) button.setAttribute('aria-pressed', 'false');
  map.follow(false);
  map.clearSelection();
  map.fit();
};
$('chart-route-points').onclick = event => {
  const button = event.target.closest('[data-point]');
  if (!button) return;
  for (const row of $('chart-route-points').querySelectorAll('button')) row.setAttribute('aria-pressed', String(row === button));
  map.focus(route[Number(button.dataset.point)]);
  if (window.matchMedia('(max-width: 650px)').matches) {
    openRoute(false);
    routeToggle.focus();
  }
};
function applyPreset(id) {
  if (!Object.hasOwn(CHART_PRESETS, id)) return;
  activePreset = id;
  const preset = CHART_PRESETS[id];
  const set = new Set(preset.layers);
  for (const checkbox of checkboxes) checkbox.checked = set.has(checkbox.value);
  try { localStorage.setItem('akiefb-chart-preset', id); } catch { /* Session-only. */ }
  updateLayers();
}
function updateLayers() {
  enabled = new Set(checkboxes.filter(input => input.checked).map(input => input.value));
  if (layerCount) layerCount.textContent = String(enabled.size);
  activePreset = matchChartPreset(enabled);
  const vfr = activePreset === 'vfr';
  panel.dataset.vfr = String(vfr);
  presetSelect.value = activePreset;
  for (const btn of presetButtons) btn.setAttribute('aria-pressed', String(btn.dataset.preset === activePreset));
  map.setPreset(activePreset);
  map.setLayers(data, enabled);
  map.refresh();
}
layerPanel.onchange = updateLayers;
presetSelect.onchange = () => {
  if (Object.hasOwn(CHART_PRESETS, presetSelect.value)) applyPreset(presetSelect.value);
};
for (const btn of presetButtons) {
  btn.onclick = () => applyPreset(btn.dataset.preset);
}
document.addEventListener('pointerdown', event => {
  if (!layerPanel.hidden && !event.target.closest('.chart-layers')) openLayers(false);
  if (!symbolMenu.hidden && !event.target.closest('.chart-symbol-picker')) openSymbols(false);
});
document.addEventListener('keydown', event => {
  if (panel.hidden || event.defaultPrevented || event.key !== 'Escape') return;
  if (!symbolMenu.hidden) {
    openSymbols(false);
    symbolToggle.focus();
  } else if (!layerPanel.hidden) {
    openLayers(false);
    layerToggle.focus();
  } else if (routeOpen) {
    openRoute(false);
    routeToggle.focus();
  }
});
