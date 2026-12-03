import { currentLive } from '/efficiency-ui.js';
import { departureClearance } from '/departure-ui.js';
import { arrivalClearance } from '/arrival-ui.js';
import { createGroundMap } from '/ground-map.js';
import { standIdent } from '/ground-model.js';

const $ = id => document.getElementById(id);
const finite = Number.isFinite;
const icaoPattern = /^[A-Z0-9]{4}$/u;
const visible = () => !$('ground-view').hidden;

let plan = null, airport = '', role = '', customAirport = '', data = null, loading = false, request = 0, loadError = '';
let autoPicked = false, autoFollowed = false, linkedBay = '', manualStand = '', touchdown = null;

const map = createGroundMap({
  box: $('gm-map'), canvas: $('gm-canvas'),
  onUserMove: () => {
    autoFollowed = true;
    $('gm-follow').setAttribute('aria-pressed', 'false');
  },
});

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
    lat: latest.latitude, lon: latest.longitude, headingTrue: finite(latest.trueHeadingDeg) ? latest.trueHeadingDeg : 0,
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

function renderState() {
  const empty = $('gm-empty');
  const ready = data?.status === 'ready';
  empty.hidden = ready;
  $('gm-info').hidden = !ready;
  if (ready) {
    $('gm-state').textContent = [airport, data.airport.name].filter(Boolean).join(' · ');
    $('gm-source').textContent = data.airac ? `Little Navmap AIRAC ${data.airac}` : 'Little Navmap';
    $('gm-source').hidden = Boolean(data.layout) && !data.airac;
    $('gm-osm-credit').hidden = data.layoutSource !== 'osm';
    return;
  }
  empty.textContent = !airport ? 'Select a flight airport or enter an ICAO code.' : loading ? `Loading ${airport}…`
    : data?.status === 'navdata-missing' ? `No local airport data for ${airport}. Load navdata on this PC.`
      : loadError ? `Unable to load ${airport} · ${loadError}` : `No map data for ${airport}.`;
}

async function load(icao) {
  const id = ++request;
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
  applyFocus();
  updateAircraft();
  renderState();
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
  const stand = map.focusStand(query, { partial: Boolean(manualStand) });
  out.hidden = !query;
  out.dataset.state = stand ? 'found' : 'missing';
  out.textContent = stand ? `${prefix} ${standIdent(stand.name)}` : `${prefix} ${query.toUpperCase()} · No match`;
  if (stand) {
    autoFollowed = true;
    $('gm-follow').setAttribute('aria-pressed', 'false');
  }
}

function applyFocus() {
  map.focusTouchdown(touchdown);
  if (touchdown) {
    autoFollowed = true;
    $('gm-stand-state').hidden = true;
  } else applyStand();
}

function selectStation(station, marker = null) {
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
  applyFocus();
  updateAircraft();
}

function updateAircraft() {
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
$('gm-fit').onclick = () => { map.fit(); $('gm-follow').setAttribute('aria-pressed', 'false'); };
$('gm-zoom-in').onclick = () => map.zoomBy(1);
$('gm-zoom-out').onclick = () => map.zoomBy(-1);
setInterval(() => { if (visible()) updateAircraft(); }, 1000);

export function refreshGround(airportRole) {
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
}

export function setGroundPlan(next) {
  const changed = ['origin', 'destination', 'alternate'].some(key => next?.flight?.[key] !== plan?.flight?.[key]);
  if (next !== plan && touchdown) { touchdown = null; map.focusTouchdown(null); }
  plan = next;
  if (changed) autoPicked = false;
  if (visible()) refreshGround();
  else renderStations();
}
