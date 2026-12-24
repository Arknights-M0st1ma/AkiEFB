import { currentLive, TELEMETRY_EVENT } from '/efficiency-ui.js';
import { departureClearance } from '/departure-ui.js';
import { arrivalClearance } from '/arrival-ui.js';
import { createGroundMap } from '/ground-map.js';
import { standIdent, taxiwayName } from '/ground-model.js';
import { classifyAirportTraffic } from '/traffic-display.js';
import {
  VATSIM_PREFS_EVENT,
  createTrafficPoller,
  formatTrafficAltitude,
  isTrafficOnGround,
  trafficHeading,
  getTrafficPrefs,
  setTrafficPrefs,
} from '/vatsim-client.js';

const $ = id => document.getElementById(id);
const finite = Number.isFinite;
const icaoPattern = /^[A-Z0-9]{4}$/u;
const visible = () => !$('ground-view').hidden;

let plan = null, airport = '', role = '', customAirport = '', data = null, loading = false, request = 0, loadError = '';
let autoPicked = false, autoFollowed = false, linkedBay = '', manualStand = '', touchdown = null;
let detailRequest = null;
let arrivalFollow = false;

const map = createGroundMap({
  box: $('gm-map'), canvas: $('gm-canvas'),
  onUserMove: () => { autoFollowed = true; },
  onFollow(following, adjusted) {
    $('gm-follow').setAttribute('aria-pressed', String(following));
    $('gm-recenter').hidden = !adjusted;
  },
  onInspect: showTrafficInspect,
  onStand(stand) {
    autoFollowed = true;
    touchdown = null;
    manualStand = $('gm-stand').value = standIdent(stand.name);
    showStand(stand, manualStand, 'Stand');
  },
  onHeading(requested, active) {
    const button = $('gm-heading');
    button.setAttribute('aria-pressed', String(requested));
    button.toggleAttribute('data-waiting', requested && !active);
    button.textContent = active ? 'HDG ↑' : 'N ↑';
    button.title = active ? 'Heading up · Switch to north up'
      : requested ? 'North up · Waiting for true heading' : 'North up · Switch to heading up';
  },
});

const headingKey = 'akiefb-ground-heading-up';
try { map.setHeadingUp(localStorage.getItem(headingKey) === 'true'); } catch { /* Session only. */ }
$('gm-heading').onclick = () => {
  const enabled = $('gm-heading').getAttribute('aria-pressed') !== 'true';
  map.setHeadingUp(enabled);
  try { localStorage.setItem(headingKey, String(enabled)); } catch { /* Session only. */ }
};

const gmTrackToggle = $('gm-track');
const gmTrafficToggle = $('gm-traffic');
const gmTrafficDetailToggle = $('gm-traffic-detail');
const gmInspect = $('gm-inspect');
const gmInspectBadge = gmInspect?.querySelector('.gm-inspect-badge');
const gmInspectTitle = $('gm-inspect-title');
const gmInspectSub = $('gm-inspect-sub');
const gmInspectRows = $('gm-inspect-rows');
const gmInspectClose = $('gm-inspect-close');
const gmTrafficLegend = $('gm-traffic-legend');
const gmInfo = $('gm-info');

function dismissMapInfo(event) {
  if (gmInfo.open && !gmInfo.contains(event.target)) gmInfo.open = false;
}
document.addEventListener('pointerdown', dismissMapInfo, true);
document.addEventListener('focusin', dismissMapInfo);
document.addEventListener('wheel', dismissMapInfo, { passive: true });
document.addEventListener('keydown', event => {
  if (!gmInfo.open || event.key !== 'Escape') return;
  gmInfo.open = false;
  $('gm-info-toggle').focus();
  event.preventDefault();
});
gmInfo.ontoggle = () => {
  if (gmInfo.open && !gmInspect.hidden) gmInspectClose.click();
};

function showTrafficInspect(pilot) {
  if (!gmInspect) return;
  if (!pilot) { gmInspect.hidden = true; return; }
  if (gmInspectBadge) {
    const role = classifyAirportTraffic(pilot, data?.icao ?? data?.airport?.icao, { groundElevationFt: data?.airport?.elevationFt });
    gmInspectBadge.dataset.role = role;
    gmInspectBadge.textContent = role === 'departure' ? 'DEP' : role === 'arrival' ? 'ARR' : 'VATSIM';
  }
  gmInspectTitle.textContent = pilot.callsign;
  const depArr = pilot.departure || pilot.arrival ? `${pilot.departure || '—'} → ${pilot.arrival || '—'}` : '';
  gmInspectSub.textContent = [pilot.aircraft, depArr].filter(Boolean).join(' · ') || 'VATSIM Pilot';
  const rows = [];
  if (!isTrafficOnGround(pilot, { groundElevationFt: data?.airport?.elevationFt })) {
    rows.push(['Altitude', formatTrafficAltitude(pilot.altitude)]);
  }
  rows.push(['Speed / Hdg', `${pilot.groundspeed ?? 0} kt · ${trafficHeading(pilot.heading) || '—'}`]);
  if (pilot.transponder) rows.push(['Squawk', pilot.transponder]);
  if (pilot.cid) rows.push(['Pilot', pilot.name ? `${pilot.name} (${pilot.cid})` : `CID ${pilot.cid}`]);
  gmInspectRows.replaceChildren(...rows.flatMap(([k, v]) => {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    return [dt, dd];
  }));
  gmInspect.hidden = false;
}
if (gmInspectClose) {
  gmInspectClose.onclick = () => {
    gmInspect.hidden = true;
    map.clearInspection();
  };
}

let gmTrafficAnimTimer = null;
const gmTrafficPoller = createTrafficPoller({
  getBounds() {
    if (!visible()) return null;
    const apt = data?.airport;
    if (!apt || !finite(apt.lat) || !finite(apt.lon)) return null;
    const dLat = 0.14;
    const dLon = Math.min(0.4, 0.14 / Math.max(0.2, Math.cos(apt.lat * Math.PI / 180)));
    return {
      west: Math.max(-180, apt.lon - dLon),
      east: Math.min(180, apt.lon + dLon),
      south: Math.max(-85, apt.lat - dLat),
      north: Math.min(85, apt.lat + dLat),
    };
  },
  getCallsign: () => plan?.flight?.airline?.callsign || plan?.flight?.number || '',
  limit: 150,
  onUpdate(tracker) {
    renderGroundTraffic(tracker);
    syncGroundTrafficAnim();
  },
});

function renderGroundTraffic(tracker = gmTrafficPoller.tracker) {
  const { enabled, detailed } = getTrafficPrefs();
  map.setTraffic(enabled ? tracker.sample(Date.now()) : [], detailed);
}

function syncGroundTrafficAnim() {
  const shouldRun = visible() && getTrafficPrefs().enabled && gmTrafficPoller.tracker.hasMotion();
  if (shouldRun && !gmTrafficAnimTimer) {
    gmTrafficAnimTimer = setInterval(() => {
      if (!visible() || !getTrafficPrefs().enabled) {
        clearInterval(gmTrafficAnimTimer);
        gmTrafficAnimTimer = null;
        return;
      }
      renderGroundTraffic();
    }, 250);
  } else if (!shouldRun && gmTrafficAnimTimer) {
    clearInterval(gmTrafficAnimTimer);
    gmTrafficAnimTimer = null;
  }
}

function syncGroundTrafficControls() {
  const { enabled, detailed } = getTrafficPrefs();
  if (gmTrafficToggle) gmTrafficToggle.setAttribute('aria-pressed', String(enabled));
  if (gmTrafficDetailToggle) {
    gmTrafficDetailToggle.setAttribute('aria-pressed', String(detailed));
    gmTrafficDetailToggle.disabled = !enabled;
  }
  if (gmTrafficLegend) gmTrafficLegend.hidden = !(enabled && data?.status === 'ready');
  if (!enabled) showTrafficInspect(null);
  gmTrafficPoller.setActive(visible() && Boolean(data?.airport) && enabled);
  renderGroundTraffic();
  syncGroundTrafficAnim();
}

let gmShowTrack = true;
try {
  if (localStorage.getItem('akiefb-chart-track-visible') === 'false') gmShowTrack = false;
} catch { /* Default to showing track. */ }
let gmTrackVersion = null, gmTrackSeq = 0, gmTrackCount = 0, gmTrackLoading = false;

function applyGroundTrackVisible(on, broadcast = false) {
  gmShowTrack = Boolean(on);
  if (gmTrackToggle) gmTrackToggle.setAttribute('aria-pressed', String(gmShowTrack));
  map.setShowTrack(gmShowTrack);
  if (broadcast) {
    try { localStorage.setItem('akiefb-chart-track-visible', String(gmShowTrack)); } catch { /* Session-only. */ }
    document.dispatchEvent(new CustomEvent('akiefb:track-prefs', { detail: { visible: gmShowTrack } }));
  }
}
if (gmTrackToggle) gmTrackToggle.onclick = () => applyGroundTrackVisible(!gmShowTrack, true);
document.addEventListener('akiefb:track-prefs', event => {
  if (typeof event.detail?.visible === 'boolean') applyGroundTrackVisible(event.detail.visible, false);
});
applyGroundTrackVisible(gmShowTrack, false);

async function loadGroundTrack() {
  if (gmTrackLoading) return;
  gmTrackLoading = true;
  try {
    const response = await fetch('/api/flight-track', { cache: 'no-store' });
    if (!response.ok) return;
    const result = await response.json();
    gmTrackVersion = result.version ?? null;
    gmTrackSeq = result.seq ?? 0;
    gmTrackCount = result.count ?? 0;
    map.setTrack(result.segments ?? []);
  } catch { /* Retry on next telemetry sync. */ }
  finally { gmTrackLoading = false; }
}

function syncGroundTrack(summary) {
  if (!summary) return;
  if (summary.count === 0) {
    if (gmTrackCount !== 0 || gmTrackVersion !== summary.version) {
      gmTrackVersion = summary.version;
      gmTrackSeq = 0;
      gmTrackCount = 0;
      map.setTrack([]);
    }
    return;
  }
  if (gmTrackVersion !== summary.version || summary.count < gmTrackCount || summary.seq > gmTrackSeq + 1) {
    void loadGroundTrack();
    return;
  }
  if (summary.seq === gmTrackSeq + 1 && summary.last) {
    map.appendTrackPoint(summary, gmTrackCount);
    gmTrackSeq = summary.seq;
    gmTrackCount = summary.count;
  }
}

if (gmTrafficToggle) gmTrafficToggle.onclick = () => setTrafficPrefs({ enabled: !getTrafficPrefs().enabled });
if (gmTrafficDetailToggle) gmTrafficDetailToggle.onclick = () => setTrafficPrefs({ detailed: !getTrafficPrefs().detailed });
document.addEventListener(VATSIM_PREFS_EVENT, syncGroundTrafficControls);
syncGroundTrafficControls();

function distanceNm(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180, dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(a)));
}

function liveAircraft() {
  const { snapshot, fresh } = currentLive();
  const latest = fresh ? snapshot?.latest : null;
  if (!latest || !finite(latest.latitude) || !finite(latest.longitude)) return null;
  return {
    lat: latest.latitude, lon: latest.longitude, headingTrue: finite(latest.trueHeadingDeg) ? latest.trueHeadingDeg : null,
    label: plan?.flight?.airline?.callsign || plan?.flight?.number || 'OWN',
  };
}

function stations() {
  const f = plan?.flight;
  const list = [
    { icao: f?.origin, role: 'DEP', lat: f?.originLatitude, lon: f?.originLongitude },
    { icao: f?.destination, role: 'ARR', lat: f?.destinationLatitude, lon: f?.destinationLongitude },
    { icao: f?.alternate, role: 'ALTN' },
  ].filter(station => icaoPattern.test(station.icao ?? ''));
  if (customAirport && !list.some(station => station.icao === customAirport)) list.push({ icao: customAirport, role: '' });
  return list;
}

function renderStations() {
  $('gm-stations').replaceChildren(...stations().map(station => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.icao = station.icao;
    button.dataset.role = station.role;
    button.setAttribute('aria-pressed', String(station.icao === airport && station.role === role));
    if (station.role) {
      const small = document.createElement('small');
      small.textContent = station.role;
      button.append(small);
    }
    button.append(station.icao);
    return button;
  }));
}

/** The airport the aircraft is at (within 8 nm of a flight airport), else the departure airport. */
function defaultStation() {
  const aircraft = liveAircraft();
  const list = stations();
  if (aircraft) {
    const near = list.filter(item => finite(item.lat) && finite(item.lon))
      .map(item => ({ ...item, distance: distanceNm(aircraft.lat, aircraft.lon, item.lat, item.lon) }))
      .sort((a, b) => a.distance - b.distance)[0];
    if (near && near.distance < 8) return near;
  }
  return list[0];
}

// Only a new airport or a successfully loaded layout changes these sources.
function renderSources() {
  $('gm-state').textContent = [airport, data.airport.name].filter(Boolean).join(' · ');
  const osm = data.layoutSource === 'osm';
  const hasNavdata = data.runways?.length || (data.stands?.length && data.standSource === 'littlenavmap');
  const nav = data.airac ? `Little Navmap AIRAC ${data.airac}` : hasNavdata ? 'Little Navmap' : '—';
  const sources = { osm: 'OpenStreetMap', littlenavmap: 'Little Navmap', navigraph: 'Navigraph' };
  const hasTaxiIds = data.layout?.taxiwayguidanceline?.some(item => taxiwayName(item.p?.idlin));
  $('gm-source').textContent = nav;
  $('gm-taxi-source').textContent = hasTaxiIds ? sources[data.layoutSource] ?? '—' : '—';
  $('gm-stand-source').textContent = data.stands?.length ? sources[data.standSource] ?? '—' : '—';
  const credit = $('gm-attribution');
  const label = data.tileDetail ? '© OpenStreetMap · © OpenMapTiles'
    : osm ? '© OpenStreetMap contributors'
    : sources[data.layoutSource] ?? (data.airac || hasNavdata ? 'Little Navmap' : '—');
  if (credit.textContent !== label) credit.textContent = label;
  $('gm-osm-credit').hidden = !osm;
  $('gm-tile-credit').hidden = $('gm-schema-credit').hidden = !data.tileDetail;
}

function renderState() {
  const empty = $('gm-empty');
  const ready = data?.status === 'ready';
  empty.hidden = ready;
  if (gmInfo.hidden !== !ready) gmInfo.hidden = !ready;
  if (gmTrafficLegend) gmTrafficLegend.hidden = !(ready && getTrafficPrefs().enabled);
  if (ready) return;
  gmInfo.open = false;
  empty.textContent = !airport ? 'Select a flight airport or enter an ICAO code.' : loading ? `Loading ${airport}…`
    : data?.status === 'navdata-missing' ? `No local airport data for ${airport}. Load navdata on this PC.`
      : loadError ? `Unable to load ${airport} · ${loadError}` : `No map data for ${airport}.`;
}

// A slow or unavailable tile service must never hold up the local runway map.
async function addDetail() {
  if (!visible() || !data?.detailAvailable || data.layout || detailRequest) return;
  const controller = detailRequest = new AbortController();
  const base = data;
  const hint = setTimeout(() => { if (!controller.signal.aborted) $('gm-detail-state').hidden = false; }, 500);
  try {
    const response = await fetch(`/api/ground-map?icao=${encodeURIComponent(airport)}&detail=1`, {
      cache: 'no-store', signal: controller.signal,
    });
    if (!response.ok) return;
    const detail = await response.json();
    if (controller.signal.aborted || base !== data || !visible() || !detail.layout ||
        detail.icao !== airport || detail.airac !== base.airac) return;
    data = { ...base, layout: detail.layout, layoutSource: 'osm', tileDetail: true };
    map.setData(data, { preserveView: true });
    renderSources();
  } catch { /* The basic map is already usable offline. */ }
  finally {
    clearTimeout(hint);
    if (detailRequest === controller) {
      detailRequest = null;
      $('gm-detail-state').hidden = true;
    }
  }
}

async function load(icao) {
  const id = ++request;
  suspendGround();
  airport = icao;
  data = null;
  loadError = '';
  loading = Boolean(icao);
  $('gm-stand-state').hidden = true;
  map.setData(null);
  autoFollowed = false;
  updateAircraft();
  renderStations();
  renderState();
  if (!icao) return;
  try {
    const response = await fetch(`/api/ground-map?icao=${encodeURIComponent(icao)}`, { cache: 'no-store' });
    const body = await response.json();
    if (id !== request) return;
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    data = body;
  } catch (error) {
    if (id !== request) return;
    data = null;
    loadError = error.message;
  } finally {
    if (id === request) loading = false;
  }
  if (id !== request) return;
  map.setData(data?.status === 'ready' ? data : null);
  if (data?.status === 'ready') renderSources();
  showTrafficInspect(null);
  applyFocus();
  updateAircraft();
  renderState();
  if (visible() && data?.airport && getTrafficPrefs().enabled) {
    gmTrafficPoller.setActive(true);
  }
  void addDetail();
}

function savedBay() {
  return (role === 'DEP' ? departureClearance().bay : role === 'ARR' ? arrivalClearance().bay : '').trim();
}

function applyStand() {
  const out = $('gm-stand-state');
  if (data?.status !== 'ready') { out.hidden = true; return; }
  const bay = savedBay();
  if (bay !== linkedBay) {
    linkedBay = bay;
    manualStand = $('gm-stand').value = '';
  }
  const query = manualStand || bay;
  const prefix = manualStand ? 'Stand' : `${role} bay`;
  const focus = !arrivalFollow || Boolean(manualStand);
  const stand = map.focusStand(query, { partial: Boolean(manualStand), focus });
  showStand(stand, query, prefix);
  if (focus && stand) autoFollowed = true;
}

function showStand(stand, query, prefix) {
  const out = $('gm-stand-state');
  out.hidden = !query;
  out.dataset.state = stand ? 'found' : 'missing';
  out.textContent = stand ? `${prefix} ${standIdent(stand.name)}` : `${prefix} ${query.toUpperCase()} · No match`;
}

function applyFocus() {
  map.focusTouchdown(touchdown);
  if (touchdown) {
    autoFollowed = true;
    $('gm-stand-state').hidden = true;
  } else applyStand();
}

function selectStation(station, marker = null, followArrival = false) {
  arrivalFollow = followArrival;
  if (followArrival) autoFollowed = false;
  const icao = station?.icao ?? '';
  role = station?.role ?? '';
  autoPicked = true;
  touchdown = marker;
  manualStand = $('gm-stand').value = '';
  if (icao !== airport || (!loading && data?.status !== 'ready')) {
    load(icao);
    return;
  }
  renderStations();
  map.fit();
  void addDetail();
  applyFocus();
  updateAircraft();
}

function updateAircraft() {
  const { snapshot } = currentLive();
  syncGroundTrack(snapshot?.track);
  const aircraft = liveAircraft();
  const follow = $('gm-follow');
  follow.disabled = !aircraft || data?.status !== 'ready';
  map.setAircraft(aircraft);
  if (!follow.disabled && !autoFollowed && map.contains(aircraft.lat, aircraft.lon)) {
    autoFollowed = true;
    map.follow(true);
  }
  follow.setAttribute('aria-pressed', String(!follow.disabled && map.following));
}
document.addEventListener(TELEMETRY_EVENT, () => { if (visible()) updateAircraft(); });

$('gm-stations').onclick = event => {
  const button = event.target.closest('button[data-icao]');
  if (button) selectStation(button.dataset);
};
$('gm-airport-form').onsubmit = event => {
  event.preventDefault();
  const icao = $('gm-icao').value.trim().toUpperCase();
  if (!icaoPattern.test(icao)) return;
  const station = stations().find(item => item.icao === icao);
  if (!station) customAirport = icao;
  $('gm-icao').value = '';
  selectStation(station ?? { icao });
};
$('gm-stand-form').onsubmit = event => {
  event.preventDefault();
  touchdown = null;
  manualStand = $('gm-stand').value.trim();
  applyFocus();
};
$('gm-follow').onclick = () => $('gm-follow').setAttribute('aria-pressed', String(map.follow(!map.following)));
$('gm-recenter').onclick = () => map.recenter();
$('gm-fit').onclick = () => { map.fit(); $('gm-follow').setAttribute('aria-pressed', 'false'); };
$('gm-zoom-in').onclick = () => map.zoomBy(1);
$('gm-zoom-out').onclick = () => map.zoomBy(-1);
setInterval(() => { if (visible()) updateAircraft(); }, 1000);

export function suspendGround() {
  gmInfo.open = false;
  detailRequest?.abort();
  detailRequest = null;
  $('gm-detail-state').hidden = true;
  gmTrafficPoller.stop();
  clearInterval(gmTrafficAnimTimer);
  gmTrafficAnimTimer = null;
}

export function refreshGround(airportRole) {
  syncGroundTrafficControls();
  if (gmTrackVersion === null) void loadGroundTrack();
  if (airportRole?.autoArrival) {
    const arrival = stations().find(item => item.role === 'ARR' && item.icao === airportRole.autoArrival);
    if (arrival) selectStation(arrival, null, true);
    return;
  }
  if (typeof airportRole === 'string' && icaoPattern.test(airportRole)) {
    const station = stations().find(item => item.icao === airportRole);
    if (!station) customAirport = airportRole;
    selectStation(station ?? { icao: airportRole });
    return;
  }
  if (airportRole?.autoGround) {
    const near = defaultStation();
    if (near && (near.icao !== airport || !autoPicked)) {
      selectStation(near);
      return;
    }
    autoFollowed = false;
    updateAircraft();
    renderStations();
    renderState();
    map.redraw();
    void addDetail();
    return;
  }
  if (airportRole?.icao) {
    const station = stations().find(item => item.icao === airportRole.icao);
    if (!station) customAirport = airportRole.icao;
    selectStation(station ?? airportRole, airportRole);
    return;
  }
  const station = airportRole && stations().find(item => item.role === airportRole);
  if (station || !autoPicked) { selectStation(station || defaultStation()); return; }
  if (airport && !data && !loading) { load(airport); return; }
  if (!touchdown && savedBay() !== linkedBay) applyStand();
  renderStations();
  renderState();
  map.redraw();
  void addDetail();
}

export function setGroundPlan(next) {
  const changed = ['origin', 'destination', 'alternate'].some(key => next?.flight?.[key] !== plan?.flight?.[key]);
  if (next !== plan && touchdown) { touchdown = null; map.focusTouchdown(null); }
  plan = next;
  if (changed) autoPicked = false;
  if (visible()) refreshGround();
  else renderStations();
}
