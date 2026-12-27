import { aircraftSymbols, createChartMap, procedureLimits } from '/chart-map.js';
import { createChartRadar } from '/chart-radar.js';
import { readChartPreferences, saveChartLayers, saveChartTheme } from '/chart-preferences.js';
import {
  CHART_PRESETS,
  aircraftRunwayProfile,
  createDefaultMapState,
  formatAirspaceLimits,
  formatAirwayMea,
  formatCoord,
  suaCategory,
} from '/chart-symbology.js';
import { replacedProcedureNames, terminalSelection } from '/clearance-procedures.js';
import { enrouteText, withEnroute } from '/navlog-procedures.js';
import { joinMapRoute } from '/chart-route.js';
import { linkWaypoints, waypointHits, waypointPlacement } from '/chart-waypoints.js';
import { navlogKey, navlogSignature, distanceNm, canDirectTo, validPosition, routeDistance } from '/navlog-model.js';
import { directUnavailable, sendRouteAction } from '/route-execution.js';
import { currentLive, TELEMETRY_EVENT } from '/efficiency-ui.js';
import { createChartWeather } from '/chart-weather.js';
import { buildOfpSigwx, formatIcaoFl } from '/sigwx-model.js';
import {
  VATSIM_PREFS_EVENT,
  createTrafficPoller,
  formatTrafficAltitude,
  trafficHeading,
  getTrafficPrefs,
  isTrafficOnGround,
  setTrafficPrefs,
} from '/vatsim-client.js';
import {
  VATSIM_CTR_DATA_EVENT,
  VATSIM_CTR_PREFS_EVENT,
  getCachedCtrSectors,
  getCtrPrefs,
  setCtrPrefs,
  subscribeCtrFeed,
  tuneCom1Standby,
} from '/vatsim-ctr-client.js';

const $ = id => document.getElementById(id);
const panel = $('chart-view');
const layerPanel = $('chart-layers');
const routePanel = $('chart-route');
const layerToggle = $('chart-layers-toggle');
const layerCount = $('chart-layers-count');
const routeToggle = $('chart-route-toggle');
const routeEditor = $('chart-route-editor');
const routeInput = $('chart-route-input');
const routeMessage = $('chart-route-message');
const presetButtons = [...layerPanel.querySelectorAll('[data-preset]')];
const followToggle = $('chart-follow');
const headingToggle = $('chart-heading');
const trackToggle = $('chart-track');
const clearTrackButton = $('chart-track-clear');
const ringsToggle = $('chart-rings');
const symbolToggle = $('chart-aircraft-style');
const symbolMenu = $('chart-symbol-menu');
const layerWarning = $('chart-data-state');
const layerAirac = $('chart-airac');
const inspectCard = $('chart-inspect');
const inspectBadge = $('chart-inspect-badge');
const inspectTitle = $('chart-inspect-title');
const inspectSub = $('chart-inspect-sub');
const inspectRows = $('chart-inspect-rows');
const inspectActions = $('chart-inspect-actions');
const inspectClose = $('chart-inspect-close');
const routeWeather = createChartWeather($('chart-weather'));
const checkboxes = [...layerPanel.querySelectorAll('.chart-layer-grid input[value]')];
const rwyFilterInput = $('chart-rwy-filter');
const rwyFilterBadge = $('chart-rwy-badge');
const sigwxToggle = $('chart-sigwx-toggle');
const radarToggle = $('chart-radar-toggle');
const vatsimCtrToggle = $('chart-vatsim-ctr-toggle');
const radarCredit = $('chart-radar-credit');
const gfsCredit = $('chart-gfs-credit');
const trafficModes = [...layerPanel.querySelectorAll('[data-traffic-mode]')];
const trafficCountBadge = $('chart-traffic-count');
const settingsPresetSelect = $('settings-chart-preset');
const settingsRwyFilter = $('settings-runway-filter');
const settingsRwyMode = $('settings-runway-mode');
const settingsRwyBadge = $('settings-runway-badge');
const settingsMapSua = $('settings-map-sua');
const settingsMapSigwx = $('settings-map-sigwx');
const settingsMapRadar = $('settings-map-radar');
const settingsMapVatsimCtr = $('settings-map-vatsim-ctr');
const settingsMapTrack = $('settings-map-track');
const settingsMapRings = $('settings-map-rings');
const settingsMapTraffic = $('settings-map-traffic');
const settingsMapTrafficDetail = $('settings-map-traffic-detail');
const settingsResetMap = $('settings-reset-map');
const settingsSysState = $('settings-sys-state');
const defaultMapState = createDefaultMapState();
const preferences = readChartPreferences(checkboxes.map(input => input.value));
let activePreset = preferences.preset, enabled = preferences.enabled, latestAirac = null;
let showSigwx = defaultMapState.sigwx;
try {
  const savedSigwx = localStorage.getItem('akiefb-chart-sigwx');
  if (savedSigwx === 'false') showSigwx = false;
  else if (savedSigwx === 'true') showSigwx = true;
} catch { /* Default SIGWX on. */ }
let showRadar = defaultMapState.radar;
try {
  const savedRadar = localStorage.getItem('akiefb-chart-radar');
  if (savedRadar === 'false') showRadar = false;
  else if (savedRadar === 'true') showRadar = true;
} catch { /* Default Radar on. */ }
for (const input of checkboxes) input.checked = enabled.has(input.value);
function syncLayerCount() {
  if (layerCount) layerCount.textContent = String(enabled.size +
    [showSigwx, showRadar, getCtrPrefs().enabled, getTrafficPrefs().enabled].filter(Boolean).length);
}
syncLayerCount();
let plan = null, baseRoute = [], route = [], fitPending = true, routeOpen = false;
let editedRoute = null, routeRequest = null;
let editorPlan, modifiedDistance;
let terminals = {};
let executionPlan, executionFlightId, executionSignature, executionLog;
let waypoints = [], waypoint = null, nearby = [], submitting = false, waypointError = '';
const directError = $('chart-direct-error');
const quick = $('chart-waypoint'), choices = $('chart-waypoint-choices');
const directStatus = $('chart-direct-status');
const logFixes = () => executionPlan?.planned?.navlog ?? [];
let data = {}, lastLoaded, timer, controller;
const radar = createChartRadar({
  box: $('chart-map'),
  canvas: $('chart-radar'),
  panel,
  onStatus({ enabled: active, mode, label }) {
    // A new radar frame normally has the same attribution.
    const rain = active && mode === 'rainviewer';
    const gfs = active && mode === 'gfs';
    if (rain && radarCredit.textContent !== label) radarCredit.textContent = label;
    if (radarCredit.hidden !== !rain) radarCredit.hidden = !rain;
    if (gfsCredit.hidden !== !gfs) gfsCredit.hidden = !gfs;
  },
});
const map = createChartMap({
  box: $('chart-map'), base: $('chart-base'), canvas: $('chart-canvas'), panel,
  scale: $('chart-scale'),
  onView: scheduleLayers,
  onTransform: view => radar.syncView(view, { settled: false }),
  onSettle: view => radar.syncView(view, { settled: true }),
  onFollow(following, adjusted) {
    followToggle.setAttribute('aria-pressed', String(following));
    $('chart-recenter').hidden = !adjusted;
  },
  onHeading(requested, active) {
    headingToggle.setAttribute('aria-pressed', String(requested));
    headingToggle.toggleAttribute('data-waiting', requested && !active);
    headingToggle.textContent = active ? 'HDG ↑' : requested ? 'N ↑ · No heading' : 'N ↑';
    headingToggle.title = active ? 'Heading up · Switch to north up'
      : requested ? 'North up · Waiting for true heading' : 'North up · Switch to heading up';
  },
  onInspect: showInspectCard,
  onWaypointTap: tapWaypoint,
  onWaypointMove: positionWaypoint,
  onGestureStart: closeWaypoint,
});
setChartTheme(preferences.theme, false);
map.setPreset(activePreset);
panel.dataset.vfr = String(activePreset === 'vfr');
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
$('chart-recenter').onclick = () => map.recenter();
const headingKey = 'akiefb-chart-heading-up';
try { map.setHeadingUp(localStorage.getItem(headingKey) === 'true'); } catch { /* Default north up. */ }
headingToggle.onclick = () => {
  const enabled = headingToggle.getAttribute('aria-pressed') !== 'true';
  map.setHeadingUp(enabled);
  try { localStorage.setItem(headingKey, String(enabled)); } catch { /* Session only. */ }
};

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
    resetClearTrackConfirm();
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
    map.appendTrackPoint(summary, trackCount);
    trackSeq = summary.seq;
    trackCount = summary.count;
  }
}

trackToggle.onclick = () => {
  setTrackVisible(!showTrack);
};

function setTrackVisible(visible, broadcast = true) {
  showTrack = Boolean(visible);
  trackToggle.setAttribute('aria-pressed', String(showTrack));
  if (settingsMapTrack) settingsMapTrack.checked = showTrack;
  map.setShowTrack(showTrack);
  if (broadcast) {
    try { localStorage.setItem('akiefb-chart-track-visible', String(showTrack)); } catch { /* Session-only. */ }
    document.dispatchEvent(new CustomEvent('akiefb:track-prefs', { detail: { visible: showTrack } }));
  }
}
document.addEventListener('akiefb:track-prefs', event => {
  if (typeof event.detail?.visible === 'boolean') setTrackVisible(event.detail.visible, false);
});

let clearTrackConfirmTimer = null;
function resetClearTrackConfirm() {
  clearTimeout(clearTrackConfirmTimer);
  clearTrackConfirmTimer = null;
  if (!clearTrackButton) return;
  delete clearTrackButton.dataset.confirm;
  clearTrackButton.textContent = 'Clear Track';
}

clearTrackButton.onclick = async () => {
  if (trackClearBusy || clearTrackButton.disabled) return;
  if (clearTrackButton.dataset.confirm !== 'true') {
    clearTrackButton.dataset.confirm = 'true';
    clearTrackButton.textContent = 'Confirm Clear Track';
    clearTimeout(clearTrackConfirmTimer);
    clearTrackConfirmTimer = setTimeout(resetClearTrackConfirm, 4000);
    return;
  }
  resetClearTrackConfirm();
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
if (settingsMapRings) settingsMapRings.checked = showRings;
if (settingsMapTrack) settingsMapTrack.checked = showTrack;
map.setShowRings(showRings);
function setRingsVisible(visible) {
  showRings = Boolean(visible);
  ringsToggle.setAttribute('aria-pressed', String(showRings));
  if (settingsMapRings) settingsMapRings.checked = showRings;
  map.setShowRings(showRings);
  try { localStorage.setItem('akiefb-chart-rings-visible', String(showRings)); } catch { /* Session-only. */ }
}
ringsToggle.onclick = () => setRingsVisible(!showRings);

let runwayFilterEnabled = true;
let runwayFilterMode = 'auto';
try {
  if (localStorage.getItem('akiefb-chart-runway-filter') === 'false') runwayFilterEnabled = false;
  const savedMode = localStorage.getItem('akiefb-chart-runway-mode');
  if (['auto', 'heavy', 'medium'].includes(savedMode)) runwayFilterMode = savedMode;
} catch { /* Keep default Auto runway filter enabled. */ }

function syncAirportFilter() {
  const aircraft = plan?.flight?.aircraft ?? null;
  const profile = aircraftRunwayProfile(aircraft, runwayFilterMode);
  const shortLen = `${(profile.minLengthFt / 1000).toFixed(profile.minLengthFt % 1000 ? 1 : 0)}k`;
  const compactLabel = runwayFilterEnabled ? `${profile.label} ≥${shortLen} ft` : 'Off';
  const fullLabel = runwayFilterEnabled
    ? `${profile.label} · ≥ ${profile.minLengthFt.toLocaleString('en-US')} × ${profile.minWidthFt} ft`
    : 'Off (All airports)';
  if (rwyFilterInput) rwyFilterInput.checked = runwayFilterEnabled;
  if (rwyFilterBadge) rwyFilterBadge.textContent = compactLabel;
  if (settingsRwyFilter) settingsRwyFilter.checked = runwayFilterEnabled;
  if (settingsRwyMode) {
    settingsRwyMode.value = runwayFilterMode;
    settingsRwyMode.disabled = !runwayFilterEnabled;
  }
  if (settingsRwyBadge) settingsRwyBadge.textContent = fullLabel;
  map.setAirportFilter({ enabled: runwayFilterEnabled, mode: runwayFilterMode, aircraft });
}
syncAirportFilter();

function setRunwayFilter(enabledFlag, mode = runwayFilterMode) {
  runwayFilterEnabled = Boolean(enabledFlag);
  if (['auto', 'heavy', 'medium'].includes(mode)) runwayFilterMode = mode;
  try {
    localStorage.setItem('akiefb-chart-runway-filter', String(runwayFilterEnabled));
    localStorage.setItem('akiefb-chart-runway-mode', runwayFilterMode);
  } catch { /* Session-only. */ }
  syncAirportFilter();
}
if (rwyFilterInput) rwyFilterInput.onchange = () => setRunwayFilter(rwyFilterInput.checked);
if (settingsRwyFilter) settingsRwyFilter.onchange = () => setRunwayFilter(settingsRwyFilter.checked);
if (settingsRwyMode) settingsRwyMode.onchange = () => setRunwayFilter(runwayFilterEnabled, settingsRwyMode.value);
if (settingsMapTrack) settingsMapTrack.onchange = () => setTrackVisible(settingsMapTrack.checked);
if (settingsMapRings) settingsMapRings.onchange = () => setRingsVisible(settingsMapRings.checked);
if (settingsPresetSelect) {
  settingsPresetSelect.value = activePreset;
  settingsPresetSelect.onchange = () => {
    if (Object.hasOwn(CHART_PRESETS, settingsPresetSelect.value)) applyPreset(settingsPresetSelect.value);
  };
}
if (settingsMapSua) {
  settingsMapSua.checked = enabled.has('sua');
  settingsMapSua.onchange = () => {
    const suaBox = checkboxes.find(input => input.value === 'sua');
    if (suaBox) {
      suaBox.checked = settingsMapSua.checked;
      updateLayers();
    }
  };
}
if (settingsResetMap) {
  settingsResetMap.onclick = () => {
    const defaults = createDefaultMapState();
    applyPreset(defaults.preset);
    setChartTheme(defaults.theme);
    setTrackVisible(defaults.track);
    setRingsVisible(defaults.rings);
    setSigwxVisible(defaults.sigwx);
    setRadarVisible(defaults.radar);
    setCtrPrefs({ enabled: defaults.vatsimCtr });
    setRunwayFilter(defaults.runwayFilter, defaults.runwayFilterMode);
    setTrafficPrefs({ enabled: true, detailed: false });
    if (settingsSysState) settingsSysState.textContent = 'Map defaults restored.';
  };
}

// MAP intentionally excludes SIGMET hazard polygons (`includeSigmets: false`) so the
// enroute navigation chart stays uncluttered by advisory polygons. Only non-SIGMET OFP
// upper-air forecast elements (jet streams, tropopause boxes, and navlog wind-shear CAT
// corridors) are passed to the MAP renderer; all SIGMET overlays are handled exclusively
// by the WX view (`public/wx-ui.js` & `public/wx-map.js`).
function syncOfpSigwx() {
  map.setSigwx(plan ? buildOfpSigwx(plan, { includeSigmets: false }) : null);
}

function setSigwxVisible(visible, persist = true) {
  showSigwx = Boolean(visible);
  if (sigwxToggle) sigwxToggle.checked = showSigwx;
  if (settingsMapSigwx) settingsMapSigwx.checked = showSigwx;
  syncLayerCount();
  map.setShowSigwx(showSigwx);
  if (persist) {
    try { localStorage.setItem('akiefb-chart-sigwx', String(showSigwx)); } catch { /* Session-only. */ }
  }
  if (showSigwx) syncOfpSigwx();
}
if (sigwxToggle) sigwxToggle.onchange = () => setSigwxVisible(sigwxToggle.checked);
if (settingsMapSigwx) settingsMapSigwx.onchange = () => setSigwxVisible(settingsMapSigwx.checked);
setSigwxVisible(showSigwx, false);

function setRadarVisible(visible, persist = true) {
  showRadar = Boolean(visible);
  if (radarToggle) radarToggle.checked = showRadar;
  if (settingsMapRadar) settingsMapRadar.checked = showRadar;
  syncLayerCount();
  radar.setEnabled(showRadar);
  if (showRadar) radar.syncView(map.getView(), { settled: true });
  if (persist) {
    try { localStorage.setItem('akiefb-chart-radar', String(showRadar)); } catch { /* Session-only. */ }
  }
}
if (radarToggle) radarToggle.onchange = () => setRadarVisible(radarToggle.checked);
if (settingsMapRadar) settingsMapRadar.onchange = () => setRadarVisible(settingsMapRadar.checked);
setRadarVisible(showRadar, false);

let ctrUnsubscribe = null;
function syncVatsimCtr() {
  const { enabled: ctrOn } = getCtrPrefs();
  if (vatsimCtrToggle) vatsimCtrToggle.checked = ctrOn;
  if (settingsMapVatsimCtr) settingsMapVatsimCtr.checked = ctrOn;
  syncLayerCount();
  const { sectors } = getCachedCtrSectors();
  map.setVatsimCtr(ctrOn ? sectors : [], ctrOn);
  if (!panel.hidden && ctrOn) {
    if (!ctrUnsubscribe) ctrUnsubscribe = subscribeCtrFeed(30_000);
  } else if (ctrUnsubscribe) {
    ctrUnsubscribe();
    ctrUnsubscribe = null;
  }
}
if (vatsimCtrToggle) vatsimCtrToggle.onchange = () => setCtrPrefs({ enabled: vatsimCtrToggle.checked });
if (settingsMapVatsimCtr) settingsMapVatsimCtr.onchange = () => setCtrPrefs({ enabled: settingsMapVatsimCtr.checked });
document.addEventListener(VATSIM_CTR_PREFS_EVENT, syncVatsimCtr);
document.addEventListener(VATSIM_CTR_DATA_EVENT, () => {
  if (getCtrPrefs().enabled) map.setVatsimCtr(getCachedCtrSectors().sectors, true);
});
syncVatsimCtr();

let trafficAnimTimer = null;
const trafficPoller = createTrafficPoller({
  getBounds: () => map.getBounds(),
  getCallsign: () => plan?.flight?.airline?.callsign || plan?.flight?.number || '',
  limit: 350,
  onUpdate(tracker) {
    renderTrafficFrame(tracker);
    syncTrafficAnim();
  },
});

function renderTrafficFrame(tracker = trafficPoller.tracker) {
  const { enabled: trafficOn } = getTrafficPrefs();
  const pilots = trafficOn ? tracker.sample(Date.now()) : [];
  map.setTraffic(pilots);
  if (trafficCountBadge) {
    const airborneCount = trafficOn ? pilots.filter(p => !isTrafficOnGround(p)).length : 0;
    if (trafficCountBadge.textContent !== String(airborneCount)) trafficCountBadge.textContent = String(airborneCount);
    trafficCountBadge.hidden = !trafficOn;
  }
}

function syncTrafficAnim() {
  const shouldRun = !panel.hidden && getTrafficPrefs().enabled && trafficPoller.tracker.hasMotion();
  if (shouldRun && !trafficAnimTimer) {
    trafficAnimTimer = setInterval(() => {
      if (panel.hidden || !getTrafficPrefs().enabled) {
        clearInterval(trafficAnimTimer);
        trafficAnimTimer = null;
        return;
      }
      renderTrafficFrame();
    }, 200);
  } else if (!shouldRun && trafficAnimTimer) {
    clearInterval(trafficAnimTimer);
    trafficAnimTimer = null;
  }
}

function syncTrafficControls() {
  const { enabled: trafficOn, detailed } = getTrafficPrefs();
  const mode = trafficOn ? 'on' : 'off';
  for (const button of trafficModes) button.setAttribute('aria-pressed', String(button.dataset.trafficMode === mode));
  syncLayerCount();
  if (settingsMapTraffic) settingsMapTraffic.checked = trafficOn;
  if (settingsMapTrafficDetail) {
    settingsMapTrafficDetail.checked = detailed;
    settingsMapTrafficDetail.disabled = !trafficOn;
  }
  trafficPoller.setActive(!panel.hidden && trafficOn);
  renderTrafficFrame();
  syncTrafficAnim();
}

for (const button of trafficModes) {
  const mode = button.dataset.trafficMode;
  button.onclick = () => setTrafficPrefs({ enabled: mode === 'on' });
}
if (settingsMapTraffic) settingsMapTraffic.onchange = () => setTrafficPrefs({ enabled: settingsMapTraffic.checked });
if (settingsMapTrafficDetail) settingsMapTrafficDetail.onchange = () => setTrafficPrefs({ detailed: settingsMapTrafficDetail.checked });
document.addEventListener(VATSIM_PREFS_EVENT, syncTrafficControls);
syncTrafficControls();

function updateAircraft() {
  if (panel.hidden) return;
  const { snapshot, fresh } = currentLive();
  syncExecution(snapshot);
  if (waypoint) updateWaypoint();
  syncTrack(snapshot?.track);
  const latest = fresh ? snapshot?.latest : null;
  const lat = latest?.latitude, lon = latest?.longitude;
  const available = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  followToggle.disabled = !available;
  panel.dataset.aircraft = String(available);
  map.setAircraft(available ? {
    lat, lon, progress: editedRoute ? null : executionLog?.progress,
    heading: Number.isFinite(latest.trueHeadingDeg) ? latest.trueHeadingDeg : null,
    altitudeFt: Number.isFinite(latest.elevationM) ? latest.elevationM / .3048 : null,
    speedKt: Number.isFinite(latest.groundSpeedMps) ? latest.groundSpeedMps * 3600 / 1852 : null,
  } : null);
}
document.addEventListener(TELEMETRY_EVENT, updateAircraft);

// The recorder indexes LOG rows, whereas MAP also contains display-only
// airports and procedure connectors. Only use an acknowledged matching log.
export function setChartExecution(active, flightId) {
  if (executionPlan?.modification?.text !== active?.modification?.text) editedRoute = null;
  executionPlan = active;
  modifiedDistance = active?.modification ? routeDistance(active) : null;
  executionFlightId = flightId;
  directError.textContent = '';
  executionSignature = navlogSignature(active);
  executionLog = null;
  closeWaypoint();
  renderRoute();
  if (!panel.hidden) updateAircraft();
}

function syncExecution(snapshot) {
  const log = executionPlan && snapshot?.flightId === executionFlightId &&
    snapshot?.navlog?.flightKey === navlogKey(executionPlan) &&
    snapshot.navlog.signature === executionSignature ? snapshot.navlog : null;
  const previous = executionLog;
  executionLog = log;
  const changed = previous?.revision !== log?.revision || previous?.targetIndex !== log?.targetIndex ||
    previous?.route?.direct?.id !== log?.route?.direct?.id || !!previous !== !!log;
  if (changed) {
    if (previous?.route?.direct?.id !== log?.route?.direct?.id) closeWaypoint();
    // Temporarily hide an unsaved preview during a Direct To from another display.
    if (editedRoute && !!previous?.route?.direct !== !!log?.route?.direct) {
      if (previous?.route?.direct && log?.records?.[previous.route.direct.targetIndex]?.sensed) editedRoute = null;
      renderRoute();
    } else refreshExecution();
  }
  showRouteDistance(snapshot);
}

function showRouteDistance(snapshot) {
  const remaining = executionLog && (!editedRoute || executionLog.route?.direct) ? snapshot?.routeEstimates?.remainingNm : null;
  const distance = Number.isFinite(remaining) ? Math.round(remaining) + ' NM left'
    : !editedRoute && Number.isFinite(modifiedDistance) ? Math.round(modifiedDistance) + ' NM LOG'
    : Number.isFinite(plan?.flight?.distanceNm) ? Math.round(plan.flight.distanceNm) + ' NM OFP' : '';
  const label = $('chart-route-distance');
  if (label.textContent !== distance) label.textContent = distance;
}

function refreshExecution() {
  const direct = executionLog?.route?.direct;
  const log = editedRoute && !direct ? null : executionLog;
  const target = logFixes()[direct?.targetIndex];
  directStatus.hidden = !target;
  if (!target) directError.textContent = '';
  if (target) {
    directStatus.textContent = 'EFB DCT · ' + (direct.targetIndex + 1) + '. ' + target.ident + '  ×';
    if (!routeEditor.hidden) closeRouteEditor();
  }
  $('chart-route-modify').disabled = !!direct || !plan?.flight?.origin || !plan.flight.destination;
  for (const row of $('chart-route-points').querySelectorAll('button')) {
    const index = route[row.dataset.point]?.logIndex;
    const skipped = index != null && log?.route?.skipped?.[index];
    const active = index != null && log?.targetIndex === index;
    row.dataset.execution = skipped ? 'skipped' : active ? 'active' : '';
    row.lastElementChild.textContent = skipped ? 'SKIPPED' : active ? (direct ? 'DCT' : 'NEXT') : '';
  }
  map.setExecution(log, target);
}

function closeWaypoint() {
  waypoint = null;
  nearby = [];
  quick.hidden = true;
}

function positionWaypoint(project, width, height, aircraft) {
  if (!waypoint) return;
  const position = waypointPlacement(project(waypoint), width, height, quick.offsetWidth, quick.offsetHeight,
    aircraft && project(aircraft));
  if (!position) return closeWaypoint();
  const transform = 'translate(' + position[0] + 'px, ' + position[1] + 'px)';
  if (quick.style.transform !== transform) quick.style.transform = transform;
}

function tapWaypoint(x, y, project) {
  closeWaypoint();
  if (!executionPlan || !waypoints.length) return false;
  nearby = waypointHits(waypoints, project, x, y, logFixes(), executionLog);
  if (!nearby.length) return false;
  closeInspectCard(false);
  choices.hidden = nearby.length === 1;
  choices.replaceChildren(...nearby.map(p => new Option('#' + (p.logIndex + 1) + ' · ' + p.ident, p.logIndex)));
  quick.hidden = false;
  selectWaypoint(nearby[0]);
  return true;
}

function selectWaypoint(point) {
  waypoint = point;
  $('chart-waypoint-name').textContent = point.ident + ' · ' + (point.logIndex + 1);
  waypointError = '';
  updateWaypoint();
}

function updateWaypoint() {
  if (!waypoint) return;
  const { snapshot, fresh } = currentLive();
  const log = executionLog, index = waypoint.logIndex;
  if (log && !canDirectTo(logFixes(), index, log.records, log.route, log.progress)) return closeWaypoint();
  const sample = fresh && validPosition(snapshot?.latest) && !snapshot.latest.replay ? snapshot.latest : null;
  const nm = distanceNm(sample, logFixes()[index]);
  $('chart-waypoint-distance').textContent = nm == null ? '— NM' : nm.toFixed(1) + ' NM';
  const reason = !log ? 'Waiting for flight data' : directUnavailable(snapshot) || (!fresh ? 'No live position' : '');
  const button = $('chart-waypoint-direct');
  button.disabled = submitting || !!reason;
  $('chart-waypoint-message').textContent = reason || waypointError;
  map.positionWaypoint();
}

async function changeDirect(action) {
  if (submitting || (action === 'direct' && !waypoint)) return;
  const selected = action === 'direct' ? waypoint : null;
  directError.textContent = waypointError = '';
  const flightId = executionFlightId;
  submitting = true;
  directStatus.disabled = true;
  $('chart-waypoint-direct').disabled = true;
  try {
    await sendRouteAction({ plan: executionPlan, flightId, snapshot: currentLive().snapshot, action, index: selected?.logIndex });
    if (!selected || waypoint === selected) closeWaypoint();
  } catch (error) {
    if (flightId !== executionFlightId) return;
    if (selected && waypoint === selected) waypointError = error.message;
    else if (action === 'resume' && !directStatus.hidden) directError.textContent = error.message;
  } finally {
    submitting = false;
    directStatus.disabled = false;
    if (waypoint) updateWaypoint();
  }
}

choices.onchange = () => selectWaypoint(nearby[choices.selectedIndex]);
$('chart-waypoint-info').onclick = () => {
  if (!waypoint) return;
  const { ident, lat, lon } = waypoint;
  showInspectCard({ kind: 'route-fix', ident, lat, lon, meta: waypoint });
  closeWaypoint();
};
$('chart-waypoint-close').onclick = closeWaypoint;
$('chart-waypoint-center').onclick = () => { if (waypoint) map.focus(waypoint); closeWaypoint(); };
$('chart-waypoint-direct').onclick = () => changeDirect('direct');
directStatus.onclick = () => changeDirect('resume');

function closeInspectCard(clearMap = true) {
  if (!inspectCard) return;
  inspectCard.hidden = true;
  if (clearMap) map.clearInspection();
}

function showInspectCard(feature) {
  if (!inspectCard) return;
  if (!feature) {
    inspectCard.hidden = true;
    return;
  }
  const rows = [];
  let badge = '', tone = '', title = '', sub = '', actionIcao = null, tuneFrequency = null;
  const meta = feature.meta ?? {};

  if (feature.kind === 'airport') {
    badge = meta.mil ? 'MIL' : 'APT';
    title = feature.ident;
    sub = meta.name || '';
    if (Number.isFinite(meta.elevFt)) rows.push(['Elevation', `${meta.elevFt.toLocaleString('en-US')} ft`]);
    if (Number.isFinite(meta.rwyLenFt)) {
      const wid = Number.isFinite(meta.rwyWidFt) && meta.rwyWidFt > 0 ? ` × ${meta.rwyWidFt}` : '';
      const hdg = Number.isFinite(meta.rwyHdg) ? ` · ${String(meta.rwyHdg % 360 || 360).padStart(3, '0')}°` : '';
      rows.push(['Longest RWY', `${meta.rwyLenFt.toLocaleString('en-US')}${wid} ft${hdg}`]);
    }
    if (meta.ils) rows.push(['Approaches', 'ILS equipped']);
    const coord = formatCoord(feature.lat, feature.lon);
    if (coord) rows.push(['Position', coord]);
    if (/^[A-Z0-9]{4}$/u.test(feature.ident)) actionIcao = feature.ident;
  } else if (feature.kind === 'vor') {
    const labels = { vor: 'VOR', vordme: 'VOR/DME', vortac: 'VORTAC', tacan: 'TACAN' };
    badge = labels[meta.kind] || 'VOR';
    tone = 'vor';
    title = feature.ident;
    sub = meta.name || '';
    if (meta.freq) rows.push(['Frequency', `${meta.freq} MHz`]);
    if (meta.ch) rows.push(['Channel', meta.ch]);
    const coord = formatCoord(feature.lat, feature.lon);
    if (coord) rows.push(['Position', coord]);
  } else if (feature.kind === 'ndb') {
    badge = 'NDB';
    tone = 'ndb';
    title = feature.ident;
    sub = meta.name || '';
    if (meta.freq) rows.push(['Frequency', `${meta.freq} kHz`]);
    const coord = formatCoord(feature.lat, feature.lon);
    if (coord) rows.push(['Position', coord]);
  } else if (feature.kind === 'traffic') {
    badge = 'VATSIM';
    tone = 'traffic';
    title = meta.callsign || feature.ident;
    const depArr = meta.departure || meta.arrival ? `${meta.departure || '—'} → ${meta.arrival || '—'}` : '';
    sub = [meta.aircraft, depArr].filter(Boolean).join(' · ') || 'VATSIM Pilot';
    const altText = formatTrafficAltitude(meta.altitude);
    const filed = meta.filedAltitude ? ` (Filed ${/^\d+$/u.test(meta.filedAltitude) && Number(meta.filedAltitude) >= 18000 ? 'FL' + Math.round(Number(meta.filedAltitude) / 100) : meta.filedAltitude})` : '';
    rows.push(['Altitude', `${altText}${filed}`]);
    rows.push(['Speed / Hdg', `${meta.groundspeed ?? 0} kt · ${trafficHeading(meta.heading) || '—'}`]);
    if (meta.transponder) rows.push(['Squawk', meta.transponder]);
    if (meta.cid) rows.push(['Pilot', meta.name ? `${meta.name} (${meta.cid})` : `CID ${meta.cid}`]);
    if (meta.route) rows.push(['Route', meta.route.length > 96 ? meta.route.slice(0, 96) + '…' : meta.route]);
    const coord = formatCoord(feature.lat, feature.lon);
    if (coord) rows.push(['Position', coord]);
  } else if (feature.kind === 'ils') {
    badge = 'ILS';
    tone = 'ils';
    title = feature.ident || 'ILS';
    sub = 'Localizer';
    if (meta.freqMHz) rows.push(['Frequency', `${meta.freqMHz} MHz`]);
    if (Number.isFinite(meta.locHeading)) rows.push(['Course', `${String(meta.locHeading % 360 || 360).padStart(3, '0')}°`]);
  } else if (feature.kind === 'holding') {
    badge = 'HOLD';
    tone = 'holding';
    title = feature.ident;
    sub = meta.airport ? `${meta.airport} published holding` : 'Published holding';
    if (Number.isFinite(meta.course)) {
      rows.push(['Inbound', `${String(meta.course % 360 || 360).padStart(3, '0')}° · ${meta.turn === 'L' ? 'Left' : 'Right'} turns`]);
    }
    if (meta.legNm) rows.push(['Leg', `${meta.legNm} NM`]);
    else if (meta.legMin) rows.push(['Leg', `${meta.legMin} min`]);
    if (meta.minAlt || meta.maxAlt) {
      const band = meta.minAlt && meta.maxAlt
        ? `${meta.minAlt.toLocaleString('en-US')}–${meta.maxAlt.toLocaleString('en-US')} ft`
        : meta.minAlt ? `${meta.minAlt.toLocaleString('en-US')} ft+` : `≤ ${meta.maxAlt.toLocaleString('en-US')} ft`;
      rows.push(['Altitude', band]);
    }
    if (meta.speed) rows.push(['Max speed', `${meta.speed} kt`]);
  } else if (feature.kind === 'airway') {
    badge = feature.layer === 'high' ? 'HI AWY' : 'LO AWY';
    tone = 'airway';
    title = feature.ident;
    sub = feature.layer === 'high' ? 'Upper / High Enroute' : 'Lower / Low Enroute';
    rows.push(['Flow', meta.dir === 'F' || meta.dir === 'B' ? 'One-way' : 'Bidirectional']);
    const band = formatAirwayMea(meta.minAlt, meta.maxAlt);
    if (band) rows.push(['MEA / Band', band]);
  } else if (feature.kind === 'sigwx') {
    badge = 'SIGWX';
    tone = 'sigwx';
    if (meta.kind === 'jet') {
      title = meta.fl ? `Jet Stream · FL${String(meta.fl).padStart(3, '0')}` : 'Jet Stream Core';
      sub = meta.source || 'SimBrief OFP';
      if (Number.isFinite(meta.maxSpeedKt)) rows.push(['Core wind', `${String(meta.directionDeg ?? 0).padStart(3, '0')}° / ${meta.maxSpeedKt} kt`]);
      if (Number.isFinite(meta.fl)) rows.push(['Max wind level', `FL${String(meta.fl).padStart(3, '0')}`]);
      if (Number.isFinite(meta.flowDeg)) rows.push(['Axis flow', `${String(meta.flowDeg).padStart(3, '0')}° T`]);
    } else if (meta.kind === 'tropopause') {
      title = `Tropopause · FL${String(meta.fl).padStart(3, '0')}`;
      sub = meta.ident ? `Near ${meta.ident} · SimBrief OFP` : 'SimBrief OFP';
      if (Number.isFinite(meta.tropopauseFt)) rows.push(['Height', `${meta.tropopauseFt.toLocaleString('en-US')} ft`]);
      if (Number.isFinite(meta.oatC)) rows.push(['Route OAT', `${meta.oatC}°C`]);
    } else {
      const tag = meta.kind === 'cb'
        ? `${meta.coverage || 'OCNL'} ${meta.cloudType || 'CB'}`
        : meta.kind === 'cat'
          ? `${meta.severity === 'severe' ? 'SEV' : 'MOD'} CAT`
          : (meta.hazard || 'SIGWX');
      title = [tag, meta.series].filter(Boolean).join(' · ');
      sub = [meta.fir, meta.source].filter(Boolean).join(' · ') || 'SimBrief OFP';
      const top = formatIcaoFl(meta.topFl), base = formatIcaoFl(meta.baseFl);
      rows.push(['Levels', `FL${top} / ${base === 'XXX' ? 'XXX' : 'FL' + base}`]);
      if (meta.waypoints) rows.push(['Segment', meta.waypoints]);
      if (meta.maxShear) rows.push(['Wind shear', `Index ${meta.maxShear}`]);
      const fmtUtc = iso => {
        const ms = Date.parse(iso ?? '');
        return Number.isFinite(ms) ? new Date(ms).toISOString().slice(11, 16) + 'Z' : '';
      };
      const valid = [fmtUtc(meta.validFrom), fmtUtc(meta.validTo)].filter(Boolean).join(' – ');
      if (valid) rows.push(['Valid', valid]);
      if (meta.movement) rows.push(['Movement', meta.movement]);
      if (meta.rawText) rows.push(['Advisory', meta.rawText.length > 160 ? meta.rawText.slice(0, 160) + '…' : meta.rawText]);
    }
  } else if (feature.kind === 'vatsim-ctr') {
    badge = feature.callsign?.endsWith('_FSS') ? 'FSS' : 'CTR';
    tone = 'vatsim-ctr';
    title = feature.callsign || 'CTR';
    sub = [feature.firName || feature.firId, feature.frequency ? `${feature.frequency} MHz` : ''].filter(Boolean).join(' · ');
    if (feature.frequency) {
      rows.push(['Frequency', `${feature.frequency} MHz`]);
      tuneFrequency = feature.frequency;
    }
    if (feature.name) rows.push(['Controller', feature.cid ? `${feature.name} (${feature.cid})` : feature.name]);
    if (feature.firId) rows.push(['Sector / FIR', feature.firId]);
    const atisText = Array.isArray(feature.textAtis) ? feature.textAtis.join(' · ').trim() : '';
    if (atisText) rows.push(['ATIS', atisText.length > 220 ? atisText.slice(0, 220) + '…' : atisText]);
  } else if (feature.kind === 'airspace') {
    const sua = feature.layer === 'sua' ? suaCategory(feature.type) : null;
    badge = sua ? sua.code : feature.layer.toUpperCase();
    tone = sua ? 'sua' : '';
    title = sua?.code && meta.desig ? `${sua.code}-${meta.desig}` : feature.name || badge;
    sub = sua ? (feature.name || sua.label) : (feature.type ? `Class / Type ${feature.type}` : '');
    const limits = formatAirspaceLimits(meta);
    if (limits) rows.push(['Vertical', limits]);
    if (meta.comFreq) rows.push(['COM', meta.comType ? `${meta.comFreq} MHz (${meta.comType})` : `${meta.comFreq} MHz`]);
  } else {
    badge = feature.kind === 'route-fix' ? 'ROUTE' : meta.missed ? 'MAP' : 'FIX';
    title = feature.ident || 'Waypoint';
    sub = meta.viaAirway ? `Via ${meta.viaAirway}` : meta.rnav === false ? 'VHF waypoint' : 'RNAV waypoint';
    if (meta.flyover) rows.push(['Type', 'Fly-over']);
    if (Number.isFinite(meta.altitudeFt) && meta.altitudeFt > 0) rows.push(['Planned', `${meta.altitudeFt.toLocaleString('en-US')} ft`]);
    if (Number.isFinite(meta.trackMagDeg)) rows.push(['Track', `${String(Math.round(meta.trackMagDeg) % 360 || 360).padStart(3, '0')}° M`]);
    if (Number.isFinite(meta.distanceNm) && meta.distanceNm > 0) rows.push(['Leg dist', `${Math.round(meta.distanceNm)} NM`]);
    if (meta.limits?.length) rows.push(['Limits', meta.limits.join(' · ')]);
    const coord = formatCoord(feature.lat, feature.lon);
    if (coord) rows.push(['Position', coord]);
  }

  inspectBadge.textContent = badge;
  if (tone) inspectBadge.dataset.tone = tone;
  else delete inspectBadge.dataset.tone;
  inspectTitle.textContent = title;
  inspectSub.textContent = sub;
  inspectRows.replaceChildren(...rows.flatMap(([k, v]) => {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    return [dt, dd];
  }));
  inspectActions.replaceChildren();
  if (actionIcao) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = `Open ${actionIcao} airport map`;
    btn.onclick = () => document.dispatchEvent(new CustomEvent('akiefb:open-ground', { detail: actionIcao }));
    inspectActions.append(btn);
    inspectActions.hidden = false;
  } else if (tuneFrequency) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chart-tune-btn';
    btn.textContent = `Tune COM1 STBY (${tuneFrequency})`;
    const msg = document.createElement('small');
    msg.className = 'chart-inspect-tune-msg';
    msg.hidden = true;
    btn.onclick = async () => {
      if (btn.disabled) return;
      btn.disabled = true;
      delete btn.dataset.state;
      msg.hidden = true;
      btn.textContent = `Tuning ${tuneFrequency}…`;
      try {
        await tuneCom1Standby(tuneFrequency);
        btn.dataset.state = 'tuned';
        btn.textContent = `Tuned ${tuneFrequency} ✓`;
      } catch (error) {
        btn.dataset.state = 'error';
        btn.textContent = `Tune COM1 STBY (${tuneFrequency})`;
        msg.textContent = error.message || 'Unable to tune COM1';
        msg.hidden = false;
      } finally {
        btn.disabled = false;
      }
    };
    inspectActions.append(btn, msg);
    inspectActions.hidden = false;
  } else {
    inspectActions.hidden = true;
  }
  inspectCard.hidden = false;
}
if (inspectClose) inspectClose.onclick = () => closeInspectCard(true);

const credits = panel.querySelector('.chart-credit');
function fitLayerPanel() {
  const available = credits.getBoundingClientRect().top - layerPanel.getBoundingClientRect().top - 8;
  layerPanel.style.setProperty('--layer-space', `${Math.max(0, Math.floor(available))}px`);
}
const layerResize = new ResizeObserver(fitLayerPanel);
function openLayers(open) {
  layerPanel.hidden = !open;
  layerToggle.setAttribute('aria-expanded', String(open));
  if (open) {
    if (!inspectCard.hidden) closeInspectCard();
    fitLayerPanel();
    layerResize.observe(panel);
    layerResize.observe(credits);
    layerResize.observe(layerToggle);
  } else {
    layerResize.disconnect();
    resetClearTrackConfirm();
  }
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

function closeRouteEditor(restoreFocus = false) {
  routeRequest?.abort();
  routeRequest = null;
  routeEditor.hidden = true;
  if (restoreFocus) (routeOpen ? $('chart-route-modify') : routeToggle).focus();
}

function applyMapRoute(edit) {
  editedRoute = edit;
  renderRoute();
  map.refit();
  closeRouteEditor(true);
}

$('chart-route-modify').onclick = () => {
  if (window.matchMedia('(max-width: 650px)').matches) openRoute(false);
  editorPlan = executionPlan;
  routeInput.value = editedRoute?.text ?? executionPlan?.modification?.text ?? plan?.flight?.route ?? '';
  $('chart-route-reset').textContent = editedRoute ? 'Discard preview' : 'Revert to OFP';
  $('chart-route-reset').disabled = !editedRoute && !executionPlan?.modification;
  routeInput.removeAttribute('aria-invalid');
  routeMessage.textContent = '';
  routeEditor.hidden = false;
  routeInput.focus();
};
$('chart-route-cancel').onclick = () => closeRouteEditor(true);
$('chart-route-reset').onclick = () => editedRoute ? applyMapRoute(null) : saveMapRoute(true);
$('chart-route-apply').onclick = () => saveMapRoute(false);
async function saveMapRoute(revert) {
  const text = routeInput.value.trim().toUpperCase().replace(/\s+/gu, ' ');
  if (!revert && !text) {
    routeInput.setAttribute('aria-invalid', 'true');
    routeMessage.textContent = 'Enter a route';
    return;
  }
  if (!editorPlan || editorPlan !== executionPlan) {
    routeMessage.textContent = 'Route changed. Reopen Modify.';
    return;
  }
  const original = text === plan.flight.route?.trim().toUpperCase().replace(/\s+/gu, ' ');
  if (original && !editorPlan.modification) return applyMapRoute(null);
  routeRequest?.abort();
  const request = routeRequest = new AbortController();
  routeInput.removeAttribute('aria-invalid');
  routeMessage.textContent = 'Updating LOG…';
  for (const control of routeEditor.elements) control.disabled = true;
  try {
    await sendRouteAction({ plan: editorPlan, flightId: executionFlightId, snapshot: currentLive().snapshot,
      action: revert || original ? 'revert' : 'modify', text });
    if (!request.signal.aborted) applyMapRoute(null);
  } catch (error) {
    if (request.signal.aborted) return;
    routeInput.setAttribute('aria-invalid', 'true');
    routeMessage.textContent = error.message || 'Check the Bridge connection';
  } finally {
    for (const control of routeEditor.elements) control.disabled = false;
    $('chart-route-reset').disabled = !editedRoute && !executionPlan?.modification;
    if (routeRequest === request) routeRequest = null;
  }
}
routeEditor.onkeydown = event => {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeRouteEditor(true);
  }
};
routeEditor.onsubmit = async event => {
  event.preventDefault();
  const flight = plan.flight;
  const text = routeInput.value.trim().toUpperCase().replace(/\s+/g, ' ');
  routeRequest?.abort();
  if (!text) {
    routeInput.setAttribute('aria-invalid', 'true');
    routeMessage.textContent = 'Enter a route or revert to the OFP';
    return;
  }
  if (text === (executionPlan?.modification?.text ?? flight.route)?.trim().toUpperCase().replace(/\s+/g, ' ')) {
    applyMapRoute(null);
    return;
  }
  const request = new AbortController();
  routeRequest = request;
  routeInput.removeAttribute('aria-invalid');
  routeMessage.textContent = 'Resolving route…';
  try {
    const { origin, destination } = flight;
    const query = new URLSearchParams({ route: enrouteText(flight, text), origin, destination });
    const response = await fetch('/api/chart/route?' + query, { signal: request.signal });
    const result = await response.json();
    if (request.signal.aborted) return;
    if (!response.ok || result.status !== 'ready') {
      throw new Error(result.error || (result.status === 'missing' ? 'Install Little Navmap navdata' : 'Could not resolve the route'));
    }
    const fixes = result.points.map(({ ident, lat, lon, viaAirway }) => ({ ident, latitude: lat, longitude: lon, viaAirway }));
    applyMapRoute({ text, fixes });
  } catch (error) {
    if (request.signal.aborted) return;
    routeInput.setAttribute('aria-invalid', 'true');
    routeMessage.textContent = error instanceof SyntaxError ? 'Could not read Little Navmap navdata' : error.message;
  } finally {
    if (routeRequest === request) routeRequest = null;
  }
};

function routePoints(flightPlan) {
  const flight = flightPlan?.flight;
  if (!flight) return [];
  const fixes = [...(flightPlan.planned?.navlog ?? [])];
  if (flight.origin && fixes[0]?.ident !== flight.origin) {
    fixes.unshift({ synthetic: true, ident: flight.origin, latitude: flight.originLatitude, longitude: flight.originLongitude });
  }
  if (flight.destination && fixes.at(-1)?.ident !== flight.destination) {
    fixes.push({ synthetic: true, ident: flight.destination, latitude: flight.destinationLatitude, longitude: flight.destinationLongitude });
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
        flyover: leg.flyover, limits: procedureLimits(leg) });
    }
  }
  if (threshold && !points.some(point => point.ident === threshold.ident)) {
    if (side === 'departure') points.unshift(threshold);
    else points.push(threshold);
  }
  return points;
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
  const dep = terminalPoints(terminals.departure, 'departure');
  const arr = terminalPoints(terminals.arrival, 'arrival');
  const planned = Object.fromEntries(Object.entries(terminals)
    .map(([side, entry]) => [side, replacedProcedureNames(entry)]));
  closeWaypoint();
  const preview = executionLog?.route?.direct ? null : editedRoute;
  const modification = preview ?? executionPlan?.modification;
  const points = modification ? routePoints(withEnroute(plan, modification, executionPlan?.departure, executionPlan?.arrival)) : baseRoute;
  const linked = joinMapRoute(points, dep, arr, planned);
  const { located } = linked;
  route = linked.route;
  const shapes = Object.fromEntries(Object.entries(terminals).map(([side, entry]) => [side, entry.result]));
  const alternates = (plan?.alternates ?? [])
    .filter(a => a?.icao)
    .map(a => ({ icao: a.icao, lat: a.latitude, lon: a.longitude }));
  waypoints = preview || !executionPlan ? [] : linkWaypoints(linked, shapes, logFixes());
  map.setRoute(located, shapes, alternates, baseRoute.filter(point => point.airport));
  $('chart-empty').hidden = located.length > 0 || dep.length > 0 || arr.length > 0;
  $('chart-route-title').textContent = flight?.origin && flight.destination
    ? `${flight.origin} → ${flight.destination}` : 'Flight plan';
  showRouteDistance(currentLive().snapshot);
  $('chart-route-preview').hidden = !modification;
  $('chart-route-preview').textContent = preview ? 'Preview · Open Modify to apply to LOG' : 'Applied to LOG';
  $('chart-route-text').textContent = modification?.text ?? flight?.route ?? '';
  $('chart-route-modify').disabled = !flight?.origin || !flight?.destination;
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
    const state = document.createElement('small');
    state.className = 'chart-route-status';
    button.append(ident, via, altitude, state);
    row.append(button);
    return row;
  }));
  refreshExecution();
}

export function setChartClearances(departure, arrival) {
  const next = {};
  for (const [side, clearance] of Object.entries({ departure, arrival })) {
    const selection = terminalSelection(side, clearance, plan?.flight);
    const current = terminals[side];
    if (selection?.query !== current?.query) current?.request?.abort();
    if (selection) next[side] = selection.query === current?.query ? Object.assign(current, selection) : selection;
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

const CORE_CHART_LAYERS = new Set(['high', 'low', 'airports', 'fixes', 'vor', 'ndb', 'fir', 'acc', 'tma', 'ctr']);

function setLayerWarning(message) {
  if (layerWarning.textContent !== message) layerWarning.textContent = message;
}

function scheduleLayers(bounds) {
  if (panel.hidden) return;
  trafficPoller.scheduleViewportRefresh();
  clearTimeout(timer);
  controller?.abort();
  if (!enabled.size) {
    setLayerWarning('');
    lastLoaded = undefined;
    data = {};
    return;
  }
  const layers = [...enabled];
  const query = new URLSearchParams({ ...bounds, layers: layers.join(',') }).toString();
  if (query === lastLoaded?.query) {
    setLayerWarning(lastLoaded.warning);
    return;
  }
  timer = setTimeout(() => loadLayers(bounds, layers, query), 170);
}

async function loadLayers(bounds, layers, query) {
  const request = new AbortController();
  controller = request;
  try {
    let response = await fetch('/api/chart?' + query, { signal: request.signal });
    let degraded = false;
    if (response.status === 400 && layers.some(layer => !CORE_CHART_LAYERS.has(layer))) {
      const core = layers.filter(layer => CORE_CHART_LAYERS.has(layer));
      if (!core.length) throw new Error('Restart AkiEFB Bridge for MORA / SUA / Holdings');
      const fallbackQuery = new URLSearchParams({ ...bounds, layers: core.join(',') }).toString();
      const fallbackResponse = await fetch('/api/chart?' + fallbackQuery, { signal: request.signal });
      if (fallbackResponse.ok) {
        response = fallbackResponse;
        degraded = true;
      }
    }
    if (!response.ok) throw new Error(chartError(response));
    const result = await response.json();
    if (request.signal.aborted) return;
    const airac = result.status === 'ready' && result.airac ? result.airac : null;
    if (latestAirac !== airac) {
      latestAirac = airac;
      layerAirac.textContent = airac ? 'AIRAC ' + airac : '';
    }
    if (result.status !== 'ready') {
      setLayerWarning('Install Little Navmap navdata to show layers');
      lastLoaded = undefined;
      data = {};
    } else {
      data = result.layers;
      const warning = degraded ? 'Restart AkiEFB Bridge for MORA / SUA / Holdings' : '';
      setLayerWarning(warning);
      lastLoaded = { query, warning };
    }
    map.setLayers(data, enabled);
  } catch (error) {
    if (request.signal.aborted) return;
    setLayerWarning(error.message === 'Failed to fetch' ? 'EFB service connection lost' : error.message);
  } finally {
    if (controller === request) controller = undefined;
  }
}

export function getChartAirac() { return latestAirac; }

export function setChartPlan(next, departure, arrival) {
  if (next === plan) return;
  closeRouteEditor();
  editedRoute = null;
  executionPlan = executionLog = null;
  plan = next;
  syncAirportFilter();
  syncOfpSigwx();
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
  trafficPoller.setActive(true);
  renderTrafficFrame();
  syncTrafficAnim();
  syncVatsimCtr();
  if (showSigwx) syncOfpSigwx();
  radar.onVisibilityChange(true);
}

export function suspendChart() {
  closeWaypoint();
  clearTimeout(timer);
  controller?.abort();
  trafficPoller.setActive(false);
  if (ctrUnsubscribe) { ctrUnsubscribe(); ctrUnsubscribe = null; }
  radar.onVisibilityChange(false);
  if (trafficAnimTimer) { clearInterval(trafficAnimTimer); trafficAnimTimer = null; }
  routeWeather.show(false);
  for (const entry of Object.values(terminals)) {
    entry.request?.abort();
    entry.request = undefined;
    entry.error = undefined;
  }
  openLayers(false);
  closeRouteEditor();
  openSymbols(false);
  closeInspectCard(true);
}

layerToggle.onclick = () => openLayers(layerPanel.hidden);
routeToggle.onclick = () => openRoute(!routeOpen);
function setChartTheme(theme, persist = true) {
  const button = $('chart-theme');
  const night = theme === 'night';
  panel.dataset.theme = theme;
  const label = button.querySelector('.chart-theme-label');
  if (label) label.textContent = night ? 'Day' : 'Night';
  else button.textContent = night ? 'Day' : 'Night';
  const moon = button.querySelector('[data-icon="moon"]');
  const sun = button.querySelector('[data-icon="sun"]');
  moon?.toggleAttribute('hidden', night);
  sun?.toggleAttribute('hidden', !night);
  button.setAttribute('aria-pressed', String(night));
  if (persist) saveChartTheme(theme);
  map.draw();
  radar.redraw();
}
$('chart-theme').onclick = () => setChartTheme(panel.dataset.theme === 'night' ? 'day' : 'night');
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
  const preset = CHART_PRESETS[id];
  const set = new Set(preset.layers);
  for (const checkbox of checkboxes) checkbox.checked = set.has(checkbox.value);
  updateLayers();
}
function updateLayers() {
  enabled = new Set(checkboxes.filter(input => input.checked).map(input => input.value));
  syncLayerCount();
  activePreset = saveChartLayers(enabled);
  const vfr = activePreset === 'vfr';
  panel.dataset.vfr = String(vfr);
  if (settingsPresetSelect) settingsPresetSelect.value = activePreset;
  if (settingsMapSua) settingsMapSua.checked = enabled.has('sua');
  for (const btn of presetButtons) btn.setAttribute('aria-pressed', String(btn.dataset.preset === activePreset));
  map.setPreset(activePreset);
  map.setLayers(data, enabled);
  map.refresh();
}
layerPanel.onchange = event => {
  if (event.target === rwyFilterInput || event.target === sigwxToggle || event.target === radarToggle || event.target === vatsimCtrToggle) return;
  updateLayers();
};
for (const btn of presetButtons) {
  btn.onclick = () => applyPreset(btn.dataset.preset);
}
document.addEventListener('pointerdown', event => {
  if (waypoint && !quick.contains(event.target) && !event.target.closest('#chart-map, #chart-zoom-in, #chart-zoom-out, #chart-heading, #chart-theme')) closeWaypoint();
  if (!layerPanel.hidden && !event.target.closest('.chart-layers')) openLayers(false);
  if (!symbolMenu.hidden && !event.target.closest('.chart-symbol-picker')) openSymbols(false);
});
document.addEventListener('keydown', event => {
  if (panel.hidden || event.defaultPrevented || event.key !== 'Escape') return;
  if (waypoint) closeWaypoint();
  else if (!symbolMenu.hidden) {
    openSymbols(false);
    symbolToggle.focus();
  } else if (!layerPanel.hidden) {
    openLayers(false);
    layerToggle.focus();
  } else if (inspectCard && !inspectCard.hidden) {
    closeInspectCard(true);
  } else if (routeOpen) {
    openRoute(false);
    routeToggle.focus();
  }
});
