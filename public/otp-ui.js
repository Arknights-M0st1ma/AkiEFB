import { TILE, WAYPOINT_LABEL_ZOOM, project, unproject, wrapNear } from '/map-projection.js';
import { bindMapGestures } from '/map-gestures.js';
import { effectiveRecord, navlogSignature, navlogSource } from '/navlog-model.js';
import { markXp, simulatorLabel } from '/data-source.js';
import { routeProgress } from '/route-progress.js';
import { zoneOffset } from '/local-time.js';
import { currentLive, applyLiveSnapshot } from '/efficiency-ui.js';

// OTP detail page. Visual reference: dark flight-ops console — left map, right
// communications rail, waypoint timeline underneath.
const $ = id => document.getElementById(id);

const TRACK_KEY = 'akiefb-otp-progress-v2';
const NS = 'http://www.w3.org/2000/svg';


let plan = null;
let points = [];
let stamp = null;
let flightId;
const sameFlight = snapshot => stamp != null && (!flightId || snapshot?.flightId === flightId);
let crossed = {};
let legacyCrossed = {};
let routeState = {};
let routeEstimates;
let view = null;

let size = { w: 0, h: 0 };
let progress = null;
let timeSource = 'simulator';
let live = null;
let lastLiveUnix = null;
let lastUpdateAt = null;
let selectedIndex = -1;
let windowCentre = 0;
let idleTimer = null;
let axisDrag = null;
const IDLE_MS = 15000;
let channel = 'ioc';
let showRoute = true;
let editingLeg = null;
let editBusy = false;
let editError = '';

const finite = Number.isFinite;
const safeRead = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const visible = () => !$('otp-view').hidden;

const utcText = unix => finite(unix) ? new Date(unix * 1000).toISOString().slice(11, 16).replace(':', '') : '—';
const utcColonText = unix => finite(unix) ? new Date(unix * 1000).toISOString().slice(11, 16) : '';
const oooiSourceOf = ev => (ev && finite(ev.unix) ? (ev.source === 'manual' ? 'manual' : 'auto') : null);

function deltaText(seconds) {
  if (!finite(seconds)) return '—';
  const minutes = Math.round(seconds / 60);
  return minutes === 0 ? '0 mins' : `${minutes > 0 ? '+' : '-'}${Math.abs(minutes)}mins`;
}

function svgNode(tag, attrs) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function measure() {
  const box = $('otp-map');
  size = { w: box.clientWidth, h: box.clientHeight };
}

// ── map ────────────────────────────────────────────────────────────────────
function centerPixel() { return project(view.lat, view.lon, view.zoom); }

function screenOf(lat, lon) {
  const center = centerPixel();
  const point = project(lat, lon, view.zoom);
  return { x: point.x - center.x + size.w / 2, y: point.y - center.y + size.h / 2 };
}

function fitView() {
  if (!points.length || !size.w || !size.h) return;
  const lats = points.map(p => p.lat);
  const lons = points.map(p => p.lon);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLon = Math.min(...lons), maxLon = Math.max(...lons);
  let zoom = 2;
  for (let z = 12; z >= 2; z -= 1) {
    const a = project(minLat, minLon, z);
    const b = project(maxLat, maxLon, z);
    if (Math.abs(b.x - a.x) <= size.w * 0.82 && Math.abs(b.y - a.y) <= size.h * 0.78) { zoom = z; break; }
  }
  const a = project(minLat, minLon, zoom);
  const b = project(maxLat, maxLon, zoom);
  view = { ...unproject((a.x + b.x) / 2, (a.y + b.y) / 2, zoom), zoom };
}

function renderBasemap() {
  if (!view || !size.w || !size.h) return;
  const svg = $('otp-basemap');
  const scale = 2 ** view.zoom;
  const center = centerPixel();
  const left = (center.x - size.w / 2) / scale;
  const top = (center.y - size.h / 2) / scale;
  const width = size.w / scale;
  const height = size.h / scale;
  svg.setAttribute('viewBox', `${left} ${top} ${width} ${height}`);

  const firstWorld = Math.floor(left / TILE);
  const lastWorld = Math.floor((left + width) / TILE);
  const range = `${firstWorld}:${lastWorld}`;
  if (svg.dataset.worldRange === range) return;
  svg.dataset.worldRange = range;
  const worlds = [];
  for (let world = firstWorld; world <= lastWorld; world++) {
    worlds.push(svgNode('use', { href: '/otp-basemap.svg#world', x: world * TILE }));
  }
  svg.replaceChildren(...worlds);
}
function renderOverlay() {
  const svg = $('otp-overlay');
  if (!view || !size.w) { svg.replaceChildren(); return; }
  svg.setAttribute('viewBox', `0 0 ${size.w} ${size.h}`);
  const frag = document.createDocumentFragment();
  if (showRoute && points.length > 1) {
    const path = points.map((point, i) => {
      const at = screenOf(point.lat, point.lon);
      return `${i === 0 ? 'M' : 'L'}${at.x.toFixed(1)} ${at.y.toFixed(1)}`;
    }).join(' ');
    frag.append(svgNode('path', { d: path, class: 'otp-track' }));

  }

  if (showRoute) {
    const visiblePoints = points.map((point, index) => ({
      point, index, at: screenOf(point.lat, point.lon),
    })).filter(({ at }) => at.x >= -5 && at.x <= size.w + 5 && at.y >= -5 && at.y <= size.h + 5);
    const labelBounds = [];
    for (const { point, index: i, at } of visiblePoints) {
      const skipped=!!routeState.skipped?.[point.sourceIndex];
      const done = !skipped && crossed[i] != null;
      const r = 4.2;
      frag.append(svgNode('path', {
        d: `M${at.x.toFixed(1)} ${(at.y - r).toFixed(1)} L${(at.x + r).toFixed(1)} ${at.y.toFixed(1)} L${at.x.toFixed(1)} ${(at.y + r).toFixed(1)} L${(at.x - r).toFixed(1)} ${at.y.toFixed(1)} Z`,
        class: 'otp-wp' + (skipped?' is-skipped':'') + (done ? ' is-passed' : '') + (i === selectedIndex ? ' is-selected' : ''),
      }));
      if (view.zoom < WAYPOINT_LABEL_ZOOM || point.ident === '—') continue;
      const x = at.x + 9;
      const y = at.y + 4;
      const width = point.ident.length * 7.5;
      if (x < 0 || x + width > size.w || y < 14 || y > size.h - 4) continue;
      if (labelBounds.some(box => x < box.right && x + width > box.x && Math.abs(y - box.y) < 16)) continue;
      const label = svgNode('text', { x, y, class: 'otp-wp-label' });
      label.textContent = point.ident;
      frag.append(label);
      labelBounds.push({ x, y, right: x + width + 4 });
    }
  }

  if (live && finite(live.latitude) && finite(live.longitude)) {
    const at = screenOf(live.latitude, wrapNear(live.longitude, view.lon));
    const direct=routeState.direct,target=direct && points.find(point=>point.sourceIndex===direct.targetIndex);
    if(showRoute && target) {
      const to=screenOf(target.lat,target.lon);
      frag.append(svgNode('path',{d:`M${at.x} ${at.y} L${to.x} ${to.y}`,class:'otp-direct-line'}));
    }
    const bearing = finite(live.trueHeadingDeg) ? live.trueHeadingDeg : 0;
    frag.append(svgNode('path', {
      d: 'M0 -14 L2 -11 L2 -3 L12 3 L12 6 L2 2 L2 8 L6 11 L6 13 L0 11 L-6 13 L-6 11 L-2 8 L-2 2 L-12 6 L-12 3 L-2 -3 L-2 -11 Z',
      class: 'otp-aircraft',
      transform: `translate(${at.x.toFixed(1)} ${at.y.toFixed(1)}) rotate(${bearing.toFixed(1)})`,
    }));
  }
  svg.replaceChildren(frag);
}

// ── timeline ───────────────────────────────────────────────────────────────
function renderAxis() {
  const svg = $('otp-axis');
  const width = svg.clientWidth;
  const height = svg.clientHeight;
  svg.replaceChildren();
  if (!width || !height) return;
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  renderPtsState();
  const addText = (x, y, content, className) => {
    const label = svgNode('text', { x, y, class: className });
    label.textContent = content;
    svg.append(label);
  };
  if (!points.length) {
    addText(8, height / 2, plan ? 'No route waypoints' : 'Load a flight plan', 'otp-axis-empty');
    return;
  }
  const spacing = axisSpacing(width);
  const centre = clampCentre(windowCentre);
  const first = Math.max(0, Math.ceil(centre - (width / 2 - 38) / spacing));
  const last = Math.min(points.length - 1, Math.floor(centre + (width / 2 - 38) / spacing));
  const baseline = Math.round(height * .47);
  const xOf = index => width / 2 + (index - centre) * spacing;
  svg.append(svgNode('path', { d: `M0 ${baseline - 4} L${xOf(first)} ${baseline} H${Math.min(width, xOf(last) + spacing / 2)}`, class: 'otp-axis-line' }));
  for (let i = first; i <= last; i++) {
    const point = points[i];
    const record = crossed[i];
    const skipped=!!routeState.skipped?.[point.sourceIndex];
    const actual = skipped?null:typeof record==='number'?(timeSource==='simulator'?record:null):record?.[timeSource];
    const row = routeEstimates?.rows[point.sourceIndex];
    const projected = actual == null && finite(row?.remainingLegNm) && finite(row.correctedUnix);
    const time = actual ?? (projected ? row.correctedUnix : point.plannedUnix);
    const x = xOf(i);
    const suffix = actual != null ? ' is-passed' : '';
    const difference = actual != null && point.plannedUnix != null ? `  ${deltaText(actual - point.plannedUnix)}` : '';
    svg.append(svgNode('line', { x1: x, y1: baseline - 5, x2: x, y2: baseline + 5, class: 'otp-axis-tick' }));
    addText(x, baseline + 22, skipped?'SKIP':time == null ? '—' : `${projected ? '≈' : ''}${utcText(time)}z${difference}`, 'otp-axis-time' + suffix);
    addText(x, baseline + 42, `· ${point.ident}`, 'otp-axis-name' + (i === selectedIndex ? ' is-selected' : suffix));
  }
  const index = progress ?? -1;
  const x = xOf(index);
  if (index >= 0 && lastLiveUnix != null && x >= 35 && x <= width - 35) {
    svg.append(svgNode('line', { x1: x, y1: 31, x2: x, y2: height - 4, class: 'otp-axis-cursor' }));
    svg.append(svgNode('circle', { cx: x, cy: 31, r: 4, fill: '#fff' }));
    addText(x, 20, `${utcText(lastLiveUnix)}z`, 'otp-axis-clock');
  }
}

function axisSpacing(width) {
  return Math.max(116, width * .165);
}

function clampCentre(value) {
  const min = 0;
  const max = Math.max(0, points.length - 1);
  return Math.min(max, Math.max(min, value));
}


// Snap the window back onto the aircraft when the operator stops dragging.
function scheduleRecentre() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    tick();
  }, IDLE_MS);
}

function renderPtsState() {
  const el = $('otp-axis-state');
  if (!el) return;
  el.textContent = plan && lastUpdateAt != null
    ? `Last update: ${Math.max(0, Math.floor((Date.now() - lastUpdateAt) / 60000))} mins ago`
    : points.some(point => point.plannedUnix != null) ? 'OFP · Planned' : 'OFP · Waypoint times unavailable';
}

function createSourceBadge(source) {
  const badge = document.createElement('span');
  badge.className = 'oooi-src';
  badge.dataset.source = source;
  badge.textContent = source === 'manual' ? 'MAN' : 'AUTO';
  badge.title = source === 'manual'
    ? 'Manually entered by pilot'
    : 'Auto-detected from simulator telemetry';
  return badge;
}

async function submitOooiEdit(payload) {
  if (editBusy) return;
  editBusy = true;
  editError = '';
  try {
    const response = await fetch('/api/xplane/oooi', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, flightKey: stamp }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Unable to update OOOI time');
    editingLeg = null;
    editBusy = false;
    applyLiveSnapshot(data);
    renderComm({ force: true });
  } catch (error) {
    editBusy = false;
    editError = error.message || 'Invalid UTC time';
    renderComm({ force: true });
  }
}

// ── communications rail ────────────────────────────────────────────────────
function renderComm({ force = false } = {}) {
  if (editingLeg && !force) return;
  const date = $('otp-comm-date');
  const body = $('otp-comm-body');
  const times = plan?.planned?.times;
  const flight = plan?.flight;
  const off = times?.offBlockUnix;
  date.textContent = finite(off) ? new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', year: 'numeric', month: 'short', day: '2-digit',
  }).format(new Date(off * 1000)).split(' ').reverse().join(' ').toUpperCase() : '—';

  const { snapshot, fresh } = currentLive();
  const liveMatch = sameFlight(snapshot) && snapshot?.live?.flightKey === stamp ? snapshot.live : null;
  const status = fresh && liveMatch ? liveMatch : null;
  const events = liveMatch?.events;
  const autoAvailable = liveMatch?.autoAvailable ?? {};
  const eta = status ? status.etaUnix : times?.estimatedOnBlockUnix ?? times?.onBlockUnix;
  const timeLabel = unix => finite(unix) ? utcText(unix) + 'z' : '—';
  const sections = {
    public: ['Flight plan', [
      ['Flight', flight?.airline?.callsign ?? flight?.number],
      ['From', flight?.origin], ['To', flight?.destination],
      ['Alternate', flight?.alternate], ['Waypoints', points.length],
    ]],
    eng: ['Aircraft', [
      ['Type', flight?.aircraft], ['REG', flight?.registration],
      ['Cruise', finite(flight?.cruiseAltitudeFt) ? 'FL' + Math.round(flight.cruiseAltitudeFt / 100) : null],
    ]],
    ioc: ['Flight status', [
      ['OUT', timeLabel(events?.out?.unix ?? (finite(times?.estimatedOffBlockUnix) ? times.estimatedOffBlockUnix : null)), events?.out ? 'ACT' : 'OFP', 'out', events?.out ?? null, finite(times?.estimatedOffBlockUnix) ? times.estimatedOffBlockUnix : null],
      ['OFF', timeLabel(events?.off?.unix ?? (finite(times?.estimatedTakeoffUnix) ? times.estimatedTakeoffUnix : null)), events?.off ? 'ACT' : 'OFP', 'off', events?.off ?? null, finite(times?.estimatedTakeoffUnix) ? times.estimatedTakeoffUnix : null],
      ['ON', timeLabel(events?.on?.unix ?? (finite(times?.estimatedLandingUnix) ? times.estimatedLandingUnix : null)), events?.on ? 'ACT' : 'OFP', 'on', events?.on ?? null, finite(times?.estimatedLandingUnix) ? times.estimatedLandingUnix : null],
      ['IN', timeLabel(events?.in?.unix ?? (finite(times?.estimatedOnBlockUnix) ? times.estimatedOnBlockUnix : null)), events?.in ? 'ACT' : 'OFP', 'in', events?.in ?? null, finite(times?.estimatedOnBlockUnix) ? times.estimatedOnBlockUnix : null],
      ['ETA', timeLabel(eta), status ? 'EST' : 'OFP', null, null, null],
    ]],
  };
  const [title, rows] = sections[channel];
  const heading = document.createElement('div');
  heading.className = 'otp-brief-heading';
  const label = document.createElement('strong');
  label.textContent = title;
  const source = document.createElement('small');
  source.textContent = channel === 'ioc' && status ? `${simulatorLabel(snapshot,true)} / OFP` : 'OFP';
  heading.append(label, source);
  const list = document.createElement('dl');
  list.className = 'otp-brief';
  for (const [name, value, basis, leg, actualEvent, plannedUnix] of rows) {
    const row = document.createElement('div');
    if (leg) row.dataset.oooiLeg = leg;
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = name;

    if (leg && editingLeg === leg && plan) {
      row.classList.add('is-editing');
      const form = document.createElement('form');
      form.className = 'otp-oooi-editor';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'otp-oooi-input';
      input.inputMode = 'numeric';
      input.maxLength = 6;
      input.placeholder = 'HH:MM';
      input.setAttribute('aria-label', `${name} UTC time (HH:MM)`);
      input.value = utcColonText(actualEvent?.unix ?? plannedUnix);

      const actions = document.createElement('span');
      actions.className = 'otp-oooi-actions';

      const nowBtn = document.createElement('button');
      nowBtn.type = 'button';
      nowBtn.className = 'otp-oooi-act';
      nowBtn.textContent = 'Now';
      nowBtn.title = 'Fill current UTC time';
      nowBtn.onclick = () => {
        const nowUnix = finite(liveMatch?.clockUnix) ? liveMatch.clockUnix : Math.floor(Date.now() / 1000);
        input.value = utcColonText(nowUnix);
        input.focus();
      };

      const saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'otp-oooi-act is-save';
      saveBtn.textContent = '✓';
      saveBtn.title = 'Save manual UTC time';
      saveBtn.disabled = editBusy;

      actions.append(nowBtn, saveBtn);

      if (actualEvent) {
        const canRestoreAuto = Boolean(autoAvailable[leg] && actualEvent.source === 'manual');
        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'otp-oooi-act is-reset';
        resetBtn.textContent = canRestoreAuto ? 'Auto' : 'Clear';
        resetBtn.title = canRestoreAuto ? 'Restore auto-detected simulator time' : 'Clear this OOOI timestamp';
        resetBtn.disabled = editBusy;
        resetBtn.onclick = () => void submitOooiEdit({ leg, action: canRestoreAuto ? 'reset' : 'clear' });
        actions.append(resetBtn);
      }

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'otp-oooi-act';
      cancelBtn.textContent = '×';
      cancelBtn.title = 'Cancel';
      cancelBtn.onclick = () => { editingLeg = null; editError = ''; renderComm({ force: true }); };
      actions.append(cancelBtn);

      form.onsubmit = event => {
        event.preventDefault();
        void submitOooiEdit({ leg, action: 'set', time: input.value });
      };
      input.onkeydown = event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          editingLeg = null;
          editError = '';
          renderComm({ force: true });
        }
      };

      form.append(input, actions);
      if (editError) {
        const err = document.createElement('small');
        err.className = 'otp-oooi-error';
        err.textContent = editError;
        form.append(err);
      }
      detail.append(form);
      queueMicrotask(() => { input.focus(); input.select(); });
    } else if (leg && plan) {
      const prov = oooiSourceOf(actualEvent);
      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'otp-oooi-trigger';
      trigger.title = `Click to edit ${name} UTC time`;
      const timeSpan = document.createElement('span');
      timeSpan.className = 'otp-oooi-val';
      timeSpan.textContent = value ?? '—';
      markXp(timeSpan, value != null && value !== '—' && prov === 'auto');
      trigger.append(timeSpan);
      if (prov) {
        trigger.append(createSourceBadge(prov));
      } else if (basis) {
        const unit = document.createElement('small');
        unit.textContent = basis;
        trigger.append(unit);
      }
      const editHint = document.createElement('span');
      editHint.className = 'otp-oooi-edit-icon';
      editHint.setAttribute('aria-hidden', 'true');
      editHint.textContent = '✎';
      trigger.append(editHint);
      trigger.onclick = () => {
        editingLeg = leg;
        editError = '';
        renderComm({ force: true });
      };
      detail.append(trigger);
    } else {
      detail.textContent = value ?? '—';
      markXp(detail, value != null && value !== '—' && (basis === 'ACT' || basis === 'EST' && status?.etaSource !== 'SimBrief'));
      if (basis && status) {
        const unit = document.createElement('small');
        unit.textContent = basis;
        detail.append(unit);
      }
    }
    row.append(term, detail);
    list.append(row);
  }
  body.replaceChildren(heading, list);
  document.querySelectorAll('.otp-channel').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.channel === channel));
  });
}

function renderZonesLine() {
  const flight = plan?.flight;
  const times = plan?.planned?.times;
  const dep = zoneOffset(times?.estimatedOffBlockUnix ?? times?.offBlockUnix, flight?.originTimeZone);
  const arr = zoneOffset(times?.estimatedOnBlockUnix ?? times?.onBlockUnix, flight?.destinationTimeZone);
  const diff = dep && arr ? (arr.minutes - dep.minutes) / 60 : null;
  const el = $('otp-zones-detail');
  if (!el) return;
  el.textContent = plan
    ? `${flight?.originIata || flight?.origin || '—'} ${dep?.label ?? '—'}   ${diff == null ? '—' : `${diff >= 0 ? '+' : ''}${diff} h`}   ${flight?.destinationIata || flight?.destination || '—'} ${arr?.label ?? '—'}`
    : '—';
}

// ── render entry points ────────────────────────────────────────────────────
function renderAll() {
  if (!visible()) return;
  measure();
  if (!size.w || !size.h) return;
  if (!view) fitView();

  renderBasemap();
  renderOverlay();
  renderAxis();
  renderComm();
  renderZonesLine();
}

export function refreshOtp() {
  if (!visible()) return;
  measure();
  if (!size.w || !size.h) return;
  if (!view) fitView();
  tick();
  if (!gestures.active) renderBasemap();
  renderComm();
  renderZonesLine();
}

function tick() {
  if (!visible()) return;
  const state = currentLive();
  const next = state.snapshot?.latest;
  const wasLive = live != null;
  live = state.fresh && finite(next?.latitude) && finite(next?.longitude) ? next : null;
  const matchesPlan = sameFlight(state.snapshot) && state.snapshot?.live?.flightKey === stamp;
  if (live && !wasLive && !gestures.active) {
    const position = view && screenOf(live.latitude, wrapNear(live.longitude, view.lon));
    if (!position || position.x < 0 || position.x > size.w || position.y < 0 || position.y > size.h) {
      view = { lat: live.latitude, lon: live.longitude, zoom: view?.zoom ?? 7 };
    }
  }
  $('otp-map-source').textContent = live ? `${simulatorLabel(state.snapshot,true)} LIVE` : navlogSource(plan);
  if (live && matchesPlan) {
    const status=state.snapshot.live;
    timeSource=state.snapshot.timeSource ?? 'simulator';
    const unix = status.clockUnix;
    lastLiveUnix = unix;
    if (unix != null) {
      lastUpdateAt = next.receivedAtMs ?? Date.now();
    }

  }
  const matchingLog=sameFlight(state.snapshot) && state.snapshot?.navlog?.flightKey===stamp && state.snapshot.navlog.signature===navlogSignature(plan);
  routeState=matchingLog?state.snapshot.navlog.route ?? {}:{};
  routeEstimates=matchingLog?state.snapshot.routeEstimates:null;
  crossed={...legacyCrossed};
  if(matchingLog) {
    points.forEach((point,index)=>{
      const record=effectiveRecord(state.snapshot.navlog.records[point.sourceIndex]);
      if(record && (finite(record.simulatorUnix) || finite(record.realUnix)))crossed[index]={simulator:record.simulatorUnix,real:record.realUnix};
    });
  }
  // While the operator is idle the window follows the aircraft.
  progress=matchesPlan && live?routeProgress(points,live,progress):null;
  const recordedProgress=matchingLog && live?state.snapshot.navlog.progress:null;
  if(finite(recordedProgress) && points.length) {
    progress=points.length-1;
    if(recordedProgress<=points[0].sourceIndex)progress=0;
    else for(let i=1;i<points.length;i++)if(recordedProgress<=points[i].sourceIndex){progress=i-1+(recordedProgress-points[i-1].sourceIndex)/(points[i].sourceIndex-points[i-1].sourceIndex);break;}
  }
  if (!live || !matchesPlan)lastLiveUnix=null;
  if (progress!=null && !axisDrag?.moved && idleTimer == null) {
    windowCentre = clampCentre(progress);
  }
  if (!gestures.active) renderOverlay();
  renderAxis();
}

export function setOtpPlan(next, id) {
  gestures.finish();
  plan = next;
  flightId = id;
  const flight = plan?.flight;
  const times = plan?.planned?.times;
  const base = times?.takeoffUnix ?? times?.estimatedOffBlockUnix ?? times?.offBlockUnix ?? null;
  let previousLongitude = null;
  points = (plan?.planned?.navlog ?? [])
    .map((fix,index)=>({...fix,sourceIndex:index}))
    .filter(fix => finite(fix.latitude) && finite(fix.longitude))
    .map(fix => {
      const longitude = previousLongitude == null ? fix.longitude : wrapNear(fix.longitude, previousLongitude);
      previousLongitude = longitude;
      return {
        ident: fix.ident ?? '—',
        sourceIndex: fix.sourceIndex,
        lat: fix.latitude,
        lon: longitude,
        plannedUnix: finite(fix.timeTotalSeconds) && finite(base) ? base + fix.timeTotalSeconds : null,
      };
    });
  stamp = plan ? `${flight?.airline?.callsign ?? flight?.number}:${times?.offBlockUnix}` : null;
  const saved = safeRead(TRACK_KEY);
  legacyCrossed = navlogSource(plan) === 'OFP' && saved && saved.stamp === stamp && saved.crossed ? saved.crossed : {};
  crossed = {...legacyCrossed};
  progress = null;
  routeState = {};
  routeEstimates = null;
  view = null;
  selectedIndex = -1;
  windowCentre = Math.min(2, Math.max(0, (points.length - 1) / 2));
  clearTimeout(idleTimer);
  idleTimer = null;
  axisDrag = null;
  lastLiveUnix = null;
  lastUpdateAt = null;
  editingLeg = null;
  editError = '';
  renderAll();
}

export function resetOtpView() {
  gestures.finish();
  view = null;
  if (visible()) renderAll();
}

// ── interactions ───────────────────────────────────────────────────────────
$('otp-fullscreen').onclick = () => {
  gestures.finish();
  const box = $('otp-map');
  const expanded = box.classList.toggle('is-expanded');
  $('otp-fullscreen').setAttribute('aria-pressed', String(expanded));
  refreshOtp();
};

$('otp-route-toggle').onclick = event => {
  showRoute = !showRoute;
  event.currentTarget.classList.toggle('is-on', showRoute);
  event.currentTarget.setAttribute('aria-pressed', String(showRoute));
  renderOverlay();
};

document.querySelectorAll('.otp-channel').forEach(button => {
  button.onclick = () => { channel = button.dataset.channel; editingLeg = null; editError = ''; renderComm({ force: true }); };
});

// Axis: drag to pan the window, tap to select a node, idle to re-centre on the aircraft.
const axisBox = $('otp-axis');

function axisWidth() {
  return axisBox.clientWidth || axisBox.getBoundingClientRect?.().width || 0;
}

function axisNodeX(index, width) {
  const spacing = axisSpacing(width);

  return width / 2 + (index - windowCentre) * spacing;
}

function selectNearest(clientX) {
  if (!points.length) return;
  const rect = axisBox.getBoundingClientRect();
  const width = rect.width || axisWidth();
  const x = clientX - rect.left;
  let nearest = -1, best = Infinity;
  points.forEach((point, i) => {
    const distance = Math.abs(axisNodeX(i, width) - x);
    if (distance < best) { best = distance; nearest = i; }
  });
  selectedIndex = nearest === selectedIndex ? -1 : nearest;
  renderAxis();
  renderOverlay();
}

axisBox.addEventListener('pointerdown', event => {
  if (!points.length || axisDrag || event.button !== 0) return;
  axisDrag = { id: event.pointerId, x: event.clientX, moved: false };
  axisBox.setPointerCapture?.(event.pointerId);
  if (idleTimer != null) scheduleRecentre();
});

axisBox.addEventListener('pointermove', event => {
  if (axisDrag?.id !== event.pointerId || !points.length) return;
  const dx = event.clientX - axisDrag.x;
  if (!axisDrag.moved && Math.abs(dx) < 4) return;
  if (!axisDrag.moved) axisDrag.centre = windowCentre;
  axisDrag.moved = true;
  const width = axisWidth();
  const spacing = axisSpacing(width);
  windowCentre = clampCentre(axisDrag.centre - dx / spacing);
  renderAxis();
});

const endAxisDrag = event => {
  const info = axisDrag;
  if (info?.id !== event.pointerId) return;
  axisDrag = null;
  if (!info.moved && event.type === 'pointerup') selectNearest(event.clientX);
  if (info.moved || idleTimer != null) scheduleRecentre();
};
axisBox.addEventListener('pointerup', endAxisDrag);
axisBox.addEventListener('pointercancel', endAxisDrag);
axisBox.addEventListener('lostpointercapture', endAxisDrag);

const mapBox = $('otp-map');
const gestures = bindMapGestures(mapBox, {
  minZoom: 2, maxZoom: 13,
  getView: () => view,
  drawView(next) {
    view = next;
    renderBasemap();
    renderOverlay();
  },
});
mapBox.addEventListener('dblclick', () => resetOtpView());
