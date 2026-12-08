import { currentLive } from '/efficiency-ui.js';
import { navlogKey, nominationKey } from '/navlog-model.js';
import { createWxMap } from '/wx-map.js';
import { ofpSigmetsToWxFeatures } from '/sigwx-model.js';
import { weatherTime, windLabel, visibilityLabel, cloudLabel, tafPeriods, weatherFrame } from '/wx-model.js';

const $ = id => document.getElementById(id);
const finite = Number.isFinite;
const now = () => Date.now() / 1000;
const visible = () => !$('weather-view').hidden;
const icaoPattern = /^[A-Z0-9]{4}$/u;
const layerButtons = [...document.querySelectorAll('[data-wx-layer]')];
const layers = Object.fromEntries(layerButtons.map(button => [button.dataset.wxLayer, button.getAttribute('aria-pressed') === 'true']));
try {
  const saved = JSON.parse(localStorage.getItem('akiefb-wx-layers'));
  for (const key of Object.keys(layers)) if (typeof saved?.[key] === 'boolean') layers[key] = saved[key];
} catch { /* Keep default layers. */ }
let plan, stations = new Map(), airport = '', customAirport = '', nominated = '';
let report, reportRequest, reportLoading = false, fitPending = true;
let selectedPeriod = null, forecastTime = null;
let grid, gridKey, gridDataKey, gridRequest, gridLoading = false, gridError = false, gridChecked = 0, gridTimer;
let sigmets, sigmetLoading = false, sigmetError = false, sigmetChecked = 0;

const map = createWxMap({
  box: $('wx-map'), base: $('wx-basemap'), overlay: $('wx-overlay'), cloud: $('wx-cloud-layer'), rain: $('wx-rain-layer'),
  onView: scheduleGrid, onAirport: selectAirport, onSigmet: showSigmet,
});

function age(value) {
  const mins = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 60_000));
  return finite(mins) ? mins < 60 ? mins + 'm old' : Math.floor(mins / 60) + 'h old' : '';
}
function metadata(report, observed) {
  if (!report) return reportLoading ? 'Checking…' : 'Unavailable';
  if (report.ofp) return 'OFP';
  const issued = weatherTime(report.issued), observation = observed ? weatherTime(report.data?.obsTime) : '—';
  return [report.cached ? 'Cached' : 'NOAA AWC', observation !== '—' && observation !== issued ? 'Obs ' + observation : '',
    issued !== '—' ? 'Issued ' + issued : '', age(report.issued)].filter(Boolean).join(' · ');
}
function ofpReport(kind) {
  const text = plan?.weather?.find(item => item.icao === airport)?.[kind];
  return text ? { text, ofp: true } : null;
}
function stationList() {
  const nominatedCode = (() => {
    try { return JSON.parse(localStorage.getItem(nominationKey(plan))); } catch { return null; }
  })();
  nominated = icaoPattern.test(nominatedCode ?? '') ? nominatedCode : '';
  const f = plan?.flight;
  const choices = [
    [f?.origin, 'DEP', f?.originLatitude, f?.originLongitude],
    [f?.destination, 'DEST', f?.destinationLatitude, f?.destinationLongitude],
    [f?.alternate, 'ALTN'], [nominated, 'NOM'], [customAirport, ''],
  ];
  const next = new Map();
  for (const [icao, role, lat, lon] of choices) {
    if (!icaoPattern.test(icao ?? '')) continue;
    const existing = next.get(icao);
    if (existing) { if (role) existing.role += ' / ' + role; continue; }
    const previous = stations.get(icao);
    next.set(icao, { icao, role, lat: previous?.lat ?? lat, lon: previous?.lon ?? lon, name: previous?.name });
  }
  stations = next;
  if (!stations.has(airport)) airport = stations.keys().next().value ?? '';
  renderStations();
}
function renderStations() {
  $('wx-stations').replaceChildren(...[...stations.values()].map(station => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.icao = station.icao;
    button.setAttribute('aria-pressed', String(station.icao === airport));
    button.textContent = station.icao;
    if (station.role) {
      const small = document.createElement('small');
      small.textContent = station.role;
      button.append(small);
    }
    return button;
  }));
}
function forecastTarget() {
  const t = plan?.planned.times;
  if (airport && airport === plan?.flight.destination) {
    const { snapshot, fresh } = currentLive();
    const live = fresh && snapshot?.live?.flightKey === navlogKey(plan) ? snapshot.live : null;
    const landingEta = finite(live?.etaUnix) && finite(t?.taxiInSeconds) ? live.etaUnix - t.taxiInSeconds : null;
    const time = live?.events?.on?.unix ?? landingEta ?? t?.estimatedLandingUnix ?? t?.landingUnix ?? t?.onBlockUnix;
    if (finite(time)) return { time, label: live?.events?.on ? 'ON' : 'ETA' };
  }
  if (airport && airport === plan?.flight.origin && t?.takeoffUnix > now()) {
    return { time: t.takeoffUnix, label: 'ETD' };
  }
  return { time: now(), label: 'Now' };
}
function renderTaf(taf) {
  const { time, label } = forecastTarget();
  const periods = tafPeriods(taf, time);
  const inValidity = finite(taf?.data?.validTimeFrom) && time >= taf.data.validTimeFrom && time < taf.data.validTimeTo;
  const validity = taf?.data && !inValidity ? ' · Outside validity' : '';
  $('wx-taf-state').textContent = metadata(taf) + ' · ' + label + ' ' + weatherTime(time) + validity;
  $('wx-taf-raw').textContent = taf?.text || '—';
  const active = selectedPeriod == null ? periods.findLastIndex(p => p.applies && !['TEMPO', 'PROB'].some(x => p.label.includes(x))) : selectedPeriod;
  const buttons = periods.map((period, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.period = index;
    button.classList.toggle('wx-period-applicable', period.applies);
    button.setAttribute('aria-pressed', String(index === active));
    button.textContent = period.label;
    const interval = document.createElement('small');
    interval.textContent = weatherTime(period.timeFrom) + '–' + weatherTime(period.timeTo);
    button.append(interval);
    return button;
  });
  $('wx-taf-periods').replaceChildren(...buttons);
  const p = periods[active];
  const applicable = periods.filter(period => period.applies && period.label !== 'Prevailing');
  $('wx-taf-detail').textContent = p ? [
    p.label, finite(p.wspd) ? windLabel(p) + ' kt' : '', visibilityLabel(p) === '—' ? '' : visibilityLabel(p),
    p.wxString, cloudLabel(p) === '—' ? '' : cloudLabel(p),
    applicable.length ? label + ': ' + applicable.map(period => period.label).join(' / ') : '',
  ].filter(Boolean).join(' · ') : '';
}
function renderReport() {
  const metar = report?.metar ?? ofpReport('metar'), taf = report?.taf ?? ofpReport('taf');
  const data = metar?.data;
  const name = stations.get(airport)?.name;
  $('wx-station-title').textContent = airport ? airport + (name ? ' · ' + name : '') : 'Airport';
  const category = $('wx-flight-category');
  category.textContent = data?.fltCat || '';
  category.dataset.category = data?.fltCat || '';
  $('wx-metar-state').textContent = airport ? (data?.metarType || 'METAR') + ' · ' + metadata(metar, true) : 'Select an airport';
  $('wx-metar-raw').textContent = metar?.text || '—';
  const items = [
    ['Wind', windLabel(data), 'kt'],
    ['Visibility', visibilityLabel(data, metar?.text), ''],
    ['Cloud', cloudLabel(data), ''],
    ['QNH', finite(data?.altim) ? data.altim.toFixed(0) : '—', 'hPa'],
    ['Temperature', finite(data?.temp) ? data.temp : '—', '°C'],
    ['Dew point', finite(data?.dewp) ? data.dewp : '—', '°C'],
  ];
  $('wx-metar-summary').replaceChildren(...items.map(([label, value, unit]) => {
    const item = document.createElement('div'), dt = document.createElement('dt');
    const dd = document.createElement('dd'), b = document.createElement('b');
    dt.textContent = label;
    b.textContent = value;
    dd.append(b);
    if (unit && value !== '—') {
      const small = document.createElement('small');
      small.textContent = unit;
      dd.append(small);
    }
    item.append(dt, dd);
    return item;
  }));
  renderTaf(taf);
}
async function json(path, signal) {
  const response = await fetch(path, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('Weather unavailable');
  return response.json();
}
async function loadAirport(focus = false) {
  if (!airport || reportRequest) return;
  const request = reportRequest = new AbortController(), selected = airport;
  reportLoading = true;
  renderReport();
  try {
    const data = await json('/api/airport-weather?icao=' + selected, request.signal);
    if (request !== reportRequest) return;
    report = data;
    const coordinates = data.metar?.data ?? data.taf?.data;
    if (coordinates && stations.has(selected)) {
      const station = stations.get(selected);
      station.lat ??= coordinates.lat;
      station.lon ??= coordinates.lon;
      station.name = coordinates.name?.split(',')[0];
      if (focus && finite(station.lat) && finite(station.lon)) map.focus(station.lat, station.lon);
    }
  } catch {
    if (request === reportRequest && report) {
      report = Object.fromEntries(Object.entries(report).map(([key, value]) => [key, value && { ...value, cached: true }]));
    }
  } finally {
    if (request === reportRequest) {
      reportRequest = null;
      reportLoading = false;
      renderReport();
      renderMap();
    }
  }
}
function selectAirport(icao, focus = false) {
  if (!icaoPattern.test(icao)) return;
  if (!stations.has(icao)) customAirport = icao;
  reportRequest?.abort();
  reportRequest = null;
  report = null;
  selectedPeriod = null;
  airport = icao;
  stationList();
  renderReport();
  renderMap();
  loadAirport(focus);
}
// SIGMET display ownership:
// The WX view is the sole home for active SIGMET overlays and advisory inspection.
// MAP (`public/chart-ui.js` / `public/chart-map.js`) explicitly excludes SIGMET polygons
// to keep aeronautical navigation charts uncluttered. Here in WX, live NOAA AWC ISIGMET
// polygons are fetched from `/api/wx-sigmets`, with automatic fallback to parsed SimBrief
// OFP SIGMET polygons (`ofpSigmetsToWxFeatures`) when the live feed is unavailable.
function activeSigmetFeatures() {
  const live = sigmets?.features ?? [];
  if (live.length) return { features: live, source: sigmets?.source || 'NOAA AWC', ofpFallback: false };
  const ofp = ofpSigmetsToWxFeatures(plan);
  if (ofp.length) return { features: ofp, source: 'SimBrief OFP', ofpFallback: true };
  return { features: [], source: sigmets?.source || '', ofpFallback: false };
}
function showSigmet(p) {
  const level = value => finite(value) ? value === 0 ? 'SFC' : 'FL' + String(Math.round(value / 100)).padStart(3, '0') : '—';
  $('wx-sigmet-title').textContent = [p.firId, 'SIGMET', p.hazard].filter(Boolean).join(' ');
  const validity = p.validTimeFrom && p.validTimeTo ? `${weatherTime(p.validTimeFrom)}–${weatherTime(p.validTimeTo)}` : 'OFP';
  $('wx-sigmet-meta').textContent = `${validity} · ${level(p.base)}–${level(p.top)}`;
  $('wx-sigmet-raw').textContent = p.rawSigmet || '—';
  $('wx-sigmet-detail').hidden = false;
}
const modelLayers = () => layers.cloud || layers.rain || layers.wind;
function renderMap() {
  const modelTime = forecastTime ?? now();
  const frame = weatherFrame(grid?.times, modelTime);
  const time = forecastTime == null ? now() : grid?.times[frame] ?? now();
  const sigmetFeed = activeSigmetFeatures();
  map.update({ stations: [...stations.values()], selected: airport, grid, layers, features: sigmetFeed.features, time });
  $('wx-frame-control').hidden = !modelLayers() || frame < 0;
  if (frame >= 0) {
    $('wx-frame').max = grid.times.length - 1;
    $('wx-frame').value = frame;
    $('wx-frame-time').textContent = weatherTime(grid.times[frame]);
  }
  for (const button of layerButtons) button.setAttribute('aria-pressed', String(layers[button.dataset.wxLayer]));
  for (const key of ['cloud', 'rain', 'wind']) $('wx-' + key + '-legend').hidden = !layers[key];
  const model = gridLoading ? 'Updating model…' : grid ? [grid.source, grid.cached || gridError ? 'Cached' : '',
    gridError && gridDataKey !== gridKey ? 'Previous map area' : '', age(grid.fetchedAt)].filter(Boolean).join(' · ') : 'Model unavailable';
  const alerts = sigmetLoading
    ? 'Checking SIGMET…'
    : sigmetFeed.ofpFallback
      ? 'SIGMET · SimBrief OFP'
      : sigmets
        ? ['SIGMET', sigmets.source, sigmets.cached || sigmetError ? 'Cached' : '', age(sigmets.fetchedAt)].filter(Boolean).join(' · ')
        : 'SIGMET unavailable';
  $('wx-map-state').textContent = [modelLayers() ? model : '', layers.sigmet ? alerts : ''].filter(Boolean).join('  |  ') || 'Route only';
}
function scheduleGrid(bounds) {
  clearTimeout(gridTimer);
  if (visible() && bounds && modelLayers()) gridTimer = setTimeout(() => loadGrid(bounds), 350);
}
async function loadGrid(bounds, force = false) {
  if (!visible() || !bounds || !modelLayers()) return;
  const key = Object.values(bounds).map(value => value.toFixed(1)).join(':');
  if (key === gridKey && (gridRequest || !force && Date.now() - gridChecked < 120_000)) return;
  gridRequest?.abort();
  const request = gridRequest = new AbortController();
  gridKey = key;
  gridLoading = true;
  renderMap();
  try {
    const data = await json('/api/wx-grid?' + new URLSearchParams(bounds), request.signal);
    if (request === gridRequest) { grid = data; gridDataKey = key; gridError = false; }
  } catch {
    if (request === gridRequest) gridError = true;
  } finally {
    if (request === gridRequest) {
      gridRequest = null;
      gridLoading = false;
      gridChecked = Date.now();
      renderMap();
    }
  }
}
async function loadSigmets(force = false) {
  if (!layers.sigmet || sigmetLoading || !force && Date.now() - sigmetChecked < 120_000) return;
  sigmetLoading = true;
  renderMap();
  try {
    sigmets = await json('/api/wx-sigmets');
    sigmetError = false;
  } catch { sigmetError = true; }
  finally {
    sigmetLoading = false;
    sigmetChecked = Date.now();
    renderMap();
  }
}
export function refreshWx() {
  stationList();
  renderReport();
  if (fitPending) { map.fit(); fitPending = false; }
  renderMap();
  loadAirport();
  loadSigmets();
  scheduleGrid(map.bounds());
}
export function setWxPlan(next) {
  if (plan === next) return;
  reportRequest?.abort();
  reportRequest = null;
  report = null;
  reportLoading = false;
  selectedPeriod = null;
  forecastTime = null;
  plan = next;
  airport = plan?.flight.origin ?? '';
  customAirport = '';
  fitPending = true;
  stationList();
  const f = plan?.flight;
  const route = [
    { latitude: f?.originLatitude, longitude: f?.originLongitude },
    ...(plan?.planned.navlog ?? []),
    { latitude: f?.destinationLatitude, longitude: f?.destinationLongitude },
  ].filter(p => finite(p.latitude) && finite(p.longitude))
    .map(p => ({ lat: p.latitude, lon: p.longitude, ident: p.ident }));
  map.setRoute(route);
  if (visible()) refreshWx();
}

$('wx-stations').onclick = event => {
  const button = event.target.closest('[data-icao]');
  if (button && button.dataset.icao !== airport) selectAirport(button.dataset.icao);
};
$('wx-airport-form').onsubmit = event => {
  event.preventDefault();
  const icao = $('wx-icao').value.trim().toUpperCase();
  if (!icaoPattern.test(icao)) return;
  $('wx-icao').value = '';
  selectAirport(icao, true);
};
$('wx-refresh').onclick = () => { loadAirport(); loadSigmets(true); loadGrid(map.bounds(), true); };
$('wx-fit').onclick = () => map.fit();
$('wx-zoom-in').onclick = () => map.zoom(.75);
$('wx-zoom-out').onclick = () => map.zoom(-.75);
$('wx-frame').oninput = event => { forecastTime = grid?.times[Number(event.target.value)] ?? null; renderMap(); };
$('wx-sigmet-close').onclick = () => { $('wx-sigmet-detail').hidden = true; };
$('wx-taf-periods').onclick = event => {
  const button = event.target.closest('[data-period]');
  if (button) { selectedPeriod = Number(button.dataset.period); renderTaf(report?.taf ?? ofpReport('taf')); }
};
for (const button of layerButtons) button.onclick = () => {
  const key = button.dataset.wxLayer;
  layers[key] = !layers[key];
  try { localStorage.setItem('akiefb-wx-layers', JSON.stringify(layers)); } catch { /* Keep current selection. */ }
  if (!layers.sigmet) $('wx-sigmet-detail').hidden = true;
  if (!modelLayers()) forecastTime = null;
  renderMap();
  loadSigmets();
  scheduleGrid(map.bounds());
};
setInterval(() => { if (visible()) refreshWx(); }, 60_000);
