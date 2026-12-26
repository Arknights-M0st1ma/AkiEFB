import { setWxPlan, refreshWx } from '/wx-ui.js';
import { bindAirlineTheme } from '/airline-theme.js';
import { setNotamPlan, refreshNotam } from '/notam-ui.js';
import { setEnroutePlan, refreshEnroute } from '/enroute-ui.js';
import { refreshAircraft } from '/aircraft-ui.js';
import { cabinSettings } from '/cabin-status.js';
import { setLogPlan, refreshLog } from '/log-ui.js';
import { createNavlogSync } from '/navlog-sync.js';
import { setDeparturePlan, refreshDeparture, departureClearance, appendDepartureNote } from '/departure-ui.js';
import { bindDcl } from '/dcl-ui.js';
import { CLEARANCE_EVENT, departureProcedures, arrivalProcedures } from '/clearance-procedures.js';
import { setArrivalPlan, setArrivalNavlog, refreshArrival, arrivalClearance } from '/arrival-ui.js';
import { setGroundPlan, refreshGround, suspendGround } from '/ground-ui.js';
import { setChartPlan, setChartExecution, setChartClearances, refreshChart, suspendChart, getChartAirac } from '/chart-ui.js';
import '/crew-ui.js';
import { formatLocalTime } from '/local-time.js';
import { applyLiveSnapshot, currentLive, setEfficiencyPlan, TELEMETRY_EVENT } from '/efficiency-ui.js';
import { createTakeoffDetector } from '/chart-flight.js';
import { createMapArrival } from '/map-arrival.js';
import { liveFlightKey } from '/live-ui.js';
import { createVersionMonitor, formatVersionUpdateMessage, performCacheBypassReload } from '/version-check.js';
import { bindUpdateTour } from '/update-tour.js';
import { bindBackupUI } from '/backup-ui.js';
import { simulatorLabel } from '/data-source.js';
import { setOtpPlan, refreshOtp } from '/otp-ui.js';
import { opsTouchdown, refreshOps } from '/ops-ui.js';
import { restorePlanUnits } from '/plan-units.js';
import { refreshDocs } from '/docs-ui.js';
import { setChecklistPlan, refreshChecklist } from '/checklist-ui.js';
import { bindFlightSetup, showAirlineSymbol } from '/flight-setup.js';
import { setOooiFlight } from '/oooi-ui.js';
import { startMetarAlerts } from '/metar-alert.js';
import { bindDeice } from '/deice-ui.js';
const $ = id => document.getElementById(id);
const text = (id, value) => { $(id).textContent = value ?? '—'; };
const esc = v => String(v ?? '—').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const num = v => v == null ? '—' : v.toLocaleString('en-US');
const mass = v => v == null ? '—' : (v / 1000).toFixed(1);
const utc = v => v == null ? '—' : new Date(v * 1000).toISOString().slice(11,16).replace(':','');
const hhmm = v => v == null ? '—' : `${String(Math.floor(v / 3600)).padStart(2,'0')}${String(Math.floor(v % 3600 / 60)).padStart(2,'0')}`;
const safeRead = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const safeWrite = (key,data) => { try {localStorage.setItem(key,JSON.stringify(data));return true;} catch{return false;} };
const updateTour = bindUpdateTour({ read: safeRead, write: safeWrite, currentLive });
const deice = bindDeice({ read: safeRead, write: safeWrite, currentLive });
document.addEventListener(TELEMETRY_EVENT, deice.refresh);
// The mark has a dark-background variant, so a tone change re-resolves it.
document.addEventListener('akiefb-theme', () => showAirlineSymbol('brand', plan?.flight.airline.icao));
const setAirlineTheme = bindAirlineTheme($('airline-theme-mode'), safeRead('akiefb-airline-theme'),
  mode => safeWrite('akiefb-airline-theme', mode));
const field = (label,value,wide=false,note=null) => `<div class="fmc-field${wide?' wide':''}"${note?` title="${esc(note.title)}"`:''}><small>${esc(label)}${note?` <i class="fmc-tag">${esc(note.tag)}</i>`:''}</small><b>${esc(value)}</b></div>`;
// A crew-entered DEP or ARR clearance replaces the OFP value; the tag keeps the change visible.
const clearanceNote = (procedure,page) => procedure.source==='clearance'
  ? { tag: page, title: `From the ${page} clearance · OFP ${procedure.planned ?? '—'}` } : null;

// ICAO ATS message: strip the outer parentheses, then isolate the route block
// (field 15 start "‑<ADEP><HHMM>" through "‑<ADES><HHMM> [altn]").
const ATSPEED = /^[NKM]\d{3,4}[FSAM]\d{2,4}$/u;
const ATS_DEPARTURE = /^-[A-Z]{4}\d{4}$/u;
const ATS_ARRIVAL = /^-[A-Z]{4}\d{4}(?:\s|$)/u;
function splitAts(text) {
  if (!text) return null;
  let body = text.trim();
  if (body.startsWith('(')) body = body.slice(1);
  if (body.endsWith(')')) body = body.slice(0, -1);
  const lines = body.split(/\r?\n/u);
  const departure = lines.findIndex(line => ATS_DEPARTURE.test(line.trim()));
  let arrival = -1;
  if (departure >= 0) {
    for (let i = departure + 1; i < lines.length; i += 1) {
      if (ATS_ARRIVAL.test(lines[i].trim())) { arrival = i; break; }
    }
  }
  const found = departure >= 0 && arrival > departure;
  return {
    body, lines, departure, arrival, found,
    route: found ? lines.slice(departure, arrival + 1).join('\n') : null,
  };
}

// Route fields in cross-check order: aerodrome/time, then every route element.
// The cruise speed/level token belongs to field 15 but is not a route element,
// and the destination alternate after the arrival aerodrome is left out.
let atsTokens = [];
let atsRouteText = '';
let atsSignature = null;
let markedCount = 0;
const HIGHLIGHT_KEY = 'akiefb-route-check-v1';

function atsHash(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function atsBlock(text) {
  const pre = document.createElement('pre');
  pre.textContent = text;
  return pre;
}

function atsRouteBlock(parts) {
  const pre = document.createElement('pre');
  pre.className = 'ats-route';
  const tokens = [];
  for (let i = parts.departure; i <= parts.arrival; i += 1) {
    if (i > parts.departure) pre.append('\n');
    const line = parts.lines[i];
    const leading = line.startsWith('-');
    if (leading) pre.append('-');
    const body = leading ? line.slice(1) : line;
    let seenToken = false;
    for (const chunk of body.split(/(\s+)/u)) {
      if (!chunk) continue;
      if (!chunk.trim()) { pre.append(chunk); continue; }
      const isFirst = !seenToken;
      seenToken = true;
      const arrivalTail = i === parts.arrival && !isFirst;
      const cruiseLevel = i !== parts.departure && i !== parts.arrival && ATSPEED.test(chunk);
      if (arrivalTail || cruiseLevel) { pre.append(chunk); continue; }
      const span = document.createElement('span');
      span.className = 'ats-token';
      span.textContent = chunk;
      pre.append(span);
      tokens.push(span);
    }
  }
  atsTokens = tokens;
  return pre;
}

function markRouteFields() {
  atsTokens.forEach((token, index) => token.classList.toggle('is-marked', index < markedCount));
  // Cyan while cross-checking; the whole route turns green once every field is confirmed.
  $('ats-plan').classList.toggle('is-complete', atsTokens.length > 0 && markedCount >= atsTokens.length);
}

function renderAts(text) {
  const box = $('ats-plan');
  box.replaceChildren();
  atsTokens = [];
  atsRouteText = '';
  const parts = splitAts(text);
  if (!parts) { box.textContent = '—'; atsSignature = null; markedCount = 0; return; }
  if (!parts.found) {
    box.append(atsBlock(parts.body));
    atsRouteText = parts.body;
    atsSignature = null;
    markedCount = 0;
    return;
  }
  const head = parts.lines.slice(0, parts.departure).join('\n');
  const tail = parts.lines.slice(parts.arrival + 1).join('\n');
  if (head) box.append(atsBlock(head));
  box.append(atsRouteBlock(parts));
  if (tail) box.append(atsBlock(tail));
  atsRouteText = parts.route;
  atsSignature = atsHash(parts.body);
  const saved = safeRead(HIGHLIGHT_KEY);
  markedCount = saved && saved.hash === atsSignature ? Math.min(Number(saved.count) || 0, atsTokens.length) : 0;
  markRouteFields();
}
let pilotId = null, plan = null;

function finishLoading() {
  const loader = $('app-loader');
  if (!loader || loader.classList.contains('is-done')) return;
  loader.classList.add('is-done');
  setTimeout(() => { loader.remove(); updateTour.check(); }, 400);
}
function state(type,message) {
  $('data-state').dataset.state = type;
  $('data-state').textContent = {ready:'●',loading:'◌',stale:'◐',error:'!'}[type] || '○';
  $('data-state').title = message;
  $('data-state').setAttribute('aria-label',message);
}
function brand() {
  const airline = plan?.flight.airline.icao;
  setAirlineTheme(airline);
  showAirlineSymbol('brand', airline);
}
function noteKey() {return plan ? `akiefb-note-${pilotId}-${plan.flight.airline.callsign}-${plan.planned.times.offBlockUnix}` : null;}
// FMC & ATS Plan grid (DASH card and detail page). Runways and procedures follow the DEP and ARR clearances once entered.
function renderFmc() {
  const f=plan.flight, fuel=plan.planned.fuel;
  const departure=departureProcedures(f,departureClearance()), arrival=arrivalProcedures(f,arrivalClearance());
  const fmcFields = [
    ['Aircraft Type',f.aircraft],['REG',f.registration],['Fuel Factor',f.fuelFactor?.toFixed(2)],['MEL/CDL Pen','—'],
    ['FMS Route',`${f.origin}${f.destination}`],['Total Distance',num(f.distanceNm)],
    ['TOC',f.cruiseAltitudeFt == null ? null : `${f.cruiseAltitudeFt/100}`],['TOC Temp',f.topOfClimbTemperatureC],
    ['Cruise Schedule',f.cruiseProfile,true],
    ['Reserve',mass(fuel.reserve)],['ALTN Fuel',`${f.alternate || '—'} ${mass(fuel.alternate)}`],
    ['Avg Wind',f.averageWindComponentKt == null ? null : `${f.averageWindComponentKt >= 0 ? 'T' : 'H'}${String(Math.abs(f.averageWindComponentKt)).padStart(3,'0')}`],['Avg Fuel Flow',mass(f.averageFuelFlow)],
    ['Highest Trip MSA','—'],['EOG Margin','—'],
    ['Dep Rwy',departure.runway.value,false,clearanceNote(departure.runway,'DEP')],['Arr Rwy',arrival.runway.value,false,clearanceNote(arrival.runway,'ARR')],
    ['SID',departure.sid.value,false,clearanceNote(departure.sid,'DEP')],['STAR',arrival.star.value,false,clearanceNote(arrival.star,'ARR')],
  ].map(([label,v,wide,note])=>field(label,v,wide,note)).join('');
  $('fmc-grid').innerHTML = fmcFields;
  $('fmc-grid-detail').innerHTML = fmcFields;
}
const logSync = createNavlogSync({
  apply: applyLiveSnapshot,
  show(active, flightId) {
    setChartExecution(active, flightId);
    setLogPlan(active, flightId);
    setOtpPlan(active, flightId);
    setEnroutePlan(active, plan);
    setArrivalNavlog(active);
  },
  warn(message, side) {
    for (const id of [side === 'arrival' ? 'arr-log-warning' : 'dep-log-warning', 'log-' + side + '-warning']) {
      $(id).hidden = !message;
      $(id).textContent = message;
    }
  },
});
document.addEventListener(TELEMETRY_EVENT, () => logSync.observe(currentLive().snapshot));
document.addEventListener(CLEARANCE_EVENT, ({ detail }) => {
  if (plan) renderFmc();
  setChartClearances(departureClearance(), arrivalClearance());
  if (detail.edited) logSync.select(detail.page, detail.page === 'arrival' ? arrivalClearance() : departureClearance());
});
function render(p, flightId) {
  p=restorePlanUnits(p);
  plan = p;
  const f=p.flight, fuel=p.planned.fuel, weights=p.planned.weights, t=p.planned.times;
  const unit=p.planned.weightUnit?.toUpperCase() || '?';
  text('callsign',f.airline.callsign || f.number);
  const d=t.offBlockUnix == null ? null : new Date(t.offBlockUnix*1000);
  text('day',d?.getUTCDate()); text('month',d?.toLocaleDateString('en-GB',{timeZone:'UTC',weekday:'short'}));
  text('from',f.origin);text('to',f.destination);text('from-iata',f.originIata);text('to-iata',f.destinationIata);text('offblock',utc(t.offBlockUnix)+'Z');text('onblock',utc(t.onBlockUnix)+'Z');text('departure-local',formatLocalTime(t.offBlockUnix,f.originTimeZone));text('arrival-local',formatLocalTime(t.onBlockUnix,f.destinationTimeZone));
  const planBlockSec = t.estimatedBlockSeconds
    ?? (t.estimatedOnBlockUnix != null && t.estimatedOffBlockUnix != null ? t.estimatedOnBlockUnix - t.estimatedOffBlockUnix : null)
    ?? (t.onBlockUnix != null && t.offBlockUnix != null ? t.onBlockUnix - t.offBlockUnix : null);
  text('duration',hhmm(t.enrouteSeconds));text('block-header',hhmm(planBlockSec));text('unit-label',`× 1,000 ${unit}`);text('unit-full',`× 1,000 ${unit}`);
  const massSuffix=unit==='KG'?'T':unit==='LB'?'klb':'';
  text('final-fuel',mass(fuel.ramp));text('final-fuel-unit',massSuffix);text('alternate',f.alternate);text('load-zfw',mass(weights.zeroFuel));text('load-zfw-unit',massSuffix);text('release',p.release);
  text('cruise',f.cruiseAltitudeFt == null ? null : `FL${f.cruiseAltitudeFt/100}`);text('airac',p.airac);
  renderFmc();
  text('ats-state',p.atcFlightPlan ? `${f.origin} → ${f.destination}` : 'Load flight to refresh');
  renderAts(p.atcFlightPlan);
  const rows=[
    ['Taxi',fuel.taxi,t.taxiSeconds],['Trip Fuel',fuel.trip,t.enrouteSeconds],['Cont',fuel.contingency,t.contingencySeconds],
    ['ETOPS',fuel.etops,t.etopsSeconds],['Additional',fuel.extra,t.extraSeconds],
    [f.alternate || 'ALTN',fuel.alternate,null],['Reserve',fuel.reserve,t.reserveSeconds],
    ['Fuel Reqs',fuel.requirements,t.requiredFuelSeconds,true],['Tankering',fuel.tankering,t.tankeringSeconds],['Extra',fuel.discretionaryExtra,t.discretionaryExtraSeconds],['Total Fuel',fuel.ramp,t.enduranceSeconds,true],
  ];
  $('fuel-rows').innerHTML = rows.map(([label,v,time,total])=>`<tr class="${total?'total':''}"><td>${label===f.alternate?`<span class="altn-fuel-label"><small>ALTN</small>${esc(label)}</span>`:esc(label)}</td><td>${mass(v)}</td><td></td><td>${hhmm(time)}</td></tr>`).join('');
  $('weight-rows').innerHTML = [
    ['ZFW',weights.zeroFuel,weights.maxZeroFuel],['TOW',weights.takeoff,weights.maxTakeoff],['LW',weights.landing,weights.maxLanding],
  ].map(([label,v,limit])=>`<tr><td>${label}</td><td>${mass(v)}</td><td><span id="actual-${label}"${label==='ZFW'?' class="actual-weight-empty"':''}>—</span></td><td id="margin-${label}" title="OFP − limit">${mass(v != null && limit != null ? v-limit : null)}</td></tr>`).join('');
  text('load-aircraft',f.aircraft);text('passengers',`${num(f.passengers)} PAX`);text('cost-index',`CI ${num(f.costIndex)}`);
  $('load-rows').innerHTML=`<tr><td>Crew</td><td>—</td><td title="Roster: ${num(p.crew?.flightDeckCount)} flight deck + ${num(p.crew?.cabinCount)} cabin; dispatch excluded">${num(p.crew?.totalCount)}</td><td>—</td></tr><tr><td>PAX</td><td title="Passenger count × per-passenger weight; excludes baggage">${mass(weights.passengers)}</td><td>${num(f.passengers)}</td><td>—</td></tr>`;
  text('airport-destination',f.destination);text('airport-efob',mass(fuel.landing));
  const alternateEfob=fuel.landing!=null && fuel.alternate!=null ? fuel.landing-fuel.alternate : null;
  $('airport-rows').innerHTML=`<tr class="alternate"><td>${esc(f.alternate)}</td><td id="airport-alternate-efob">${mass(alternateEfob)}</td><td>${esc(p.weather[2]?.runway)}</td><td>—</td><td>—</td></tr>`;
  text('route-text',f.route);
  setWxPlan(p);setNotamPlan(p);
  setDeparturePlan(p,pilotId);
  setArrivalPlan(p,pilotId);
  setGroundPlan(p);
  setChartPlan(p, departureClearance(), arrivalClearance());
  setChecklistPlan(p);
  $('notepad').value=safeRead(noteKey()) || '';
  brand();setEfficiencyPlan(p,pilotId,flightId);
  deice.setPlan(p);
}
function clearPlan() {
  plan=null;
  deice.setPlan(null);
  setEfficiencyPlan(null,pilotId);
  setDeparturePlan(null,pilotId);
  setArrivalPlan(null,pilotId);
  setWxPlan(null);setNotamPlan(null);setGroundPlan(null);setChartPlan(null);setChecklistPlan(null);
  for(const id of ['callsign','day','month','from','to','from-iata','to-iata','offblock','onblock','departure-local','arrival-local','duration','block-header','final-fuel','final-fuel-unit','alternate','cruise','airac','load-zfw','load-zfw-unit','release','load-aircraft','passengers','cost-index','route-text','unit-label','unit-full','airport-destination','airport-efob'])text(id,'—');
  for(const id of ['fmc-grid','fmc-grid-detail','fuel-rows','weight-rows','load-rows','airport-rows'])$(id).replaceChildren();
  $('ats-plan').textContent='—';text('ats-state','—');
  atsTokens=[];atsRouteText='';atsSignature=null;markedCount=0;
  $('notepad').value='';brand();
}
const mapArrival = createMapArrival();
const dcl = bindDcl({ saveNote: appendDepartureNote, toast });
const flightSetup = bindFlightSetup({
  changeFlight(flight, seenEvents) {
    pilotId = flight?.pilotId ?? null;
    mapArrival.setFlight(flight?.id, flight && liveFlightKey(flight.plan), flight?.plan.flight.destination);
    if (flight) render(flight.plan, flight.id);
    else clearPlan();
    dcl.setFlight(flight);
    logSync.setFlight(plan, flight?.id, { departure: departureClearance(), arrival: arrivalClearance() }, currentLive().snapshot);
    setOooiFlight(flight, seenEvents);
    queueMicrotask(syncMapArrival);
  },
  setStatus: state,
});
void flightSetup.startup.finally(finishLoading);
$('settings').onclick = $('brand').onclick = flightSetup.openSettings;
bindBackupUI();
// Categorized Settings sub-pages and live status hydration.
{
  const tabs = [...document.querySelectorAll('[data-settings-tab]')];
  const panes = [...document.querySelectorAll('.settings-pane')];
  const selectSettingsTab = name => {
    for (const tab of tabs) {
      const active = tab.dataset.settingsTab === name;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    for (const pane of panes) pane.hidden = pane.id !== `settings-pane-${name}`;
    document.querySelector('.settings-content').scrollTop = 0;
    if (name === 'backup') $('settings-tab-backup').scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  for (const tab of tabs) {
    tab.onclick = () => selectSettingsTab(tab.dataset.settingsTab);
    tab.onkeydown = event => {
      const idx = tabs.indexOf(tab);
      if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
        event.preventDefault();
        const next = tabs[(idx + 1) % tabs.length];
        selectSettingsTab(next.dataset.settingsTab);
        next.focus();
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
        event.preventDefault();
        const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
        selectSettingsTab(prev.dataset.settingsTab);
        prev.focus();
      }
    };
  }
  const hydrateSettings = async () => {
    const sysState = $('settings-sys-state');
    if (sysState) sysState.textContent = '';
    const { snapshot, fresh } = currentLive();
    text('settings-sim-name', simulatorLabel(snapshot));
    text('settings-sim-state', fresh ? 'Connected' : snapshot?.connection === 'connecting' ? 'Connecting' : 'Offline');
    const f = plan?.flight;
    text('settings-sys-flight', f ? `${f.airline?.callsign || f.number} · ${f.origin} → ${f.destination}` : 'None');
    text('settings-sys-aircraft', f ? [f.aircraft, f.registration].filter(Boolean).join(' · ') : '—');
    text('settings-sys-airac', getChartAirac() || plan?.airac || '—');
    try {
      const r = await fetch('/api/bridge-settings', { cache: 'no-store' });
      if (r.ok) {
        const b = await r.json();
        text('settings-simbrief-id', b.simbriefPilotId || 'Not set');
        text('settings-hoppie-state', b.hoppieConfigured ? 'Configured' : 'Not set');
        text('settings-vatsim-cid', b.vatsimCid || 'Not set');
      }
    } catch { /* Keep previous readout. */ }
    try {
      const r = await fetch('/api/cabin', { cache: 'no-store' });
      if (r.ok) {
        const c = await r.json();
        const { pack, mode, status } = cabinSettings(c);
        text('settings-cabin-pack', pack);
        text('settings-cabin-mode', mode);
        text('settings-cabin-status', status);
      }
    } catch { /* Keep previous readout. */ }
  };
  document.addEventListener('akiefb:settings-open', () => {
    void hydrateSettings();
  });
  document.addEventListener('akiefb:open-settings-tab', event => {
    const { tab, focusId } = event.detail || {};
    flightSetup.openSettings();
    if (tab) selectSettingsTab(tab);
    if (focusId) queueMicrotask(() => $(focusId)?.focus());
  });
  const openEff = $('settings-open-efficiency');
  if (openEff) openEff.onclick = () => { $('settings-dialog').close(); $('efficiency-dialog').showModal(); };
  const openCabin = $('settings-open-cabin');
  if (openCabin) openCabin.onclick = () => { $('settings-dialog').close(); showView('aircraft'); };
}
$('refresh').onclick = flightSetup.importFlight;
$('data-state').onclick = () => { if ($('data-state').dataset.state !== 'ready') flightSetup.importFlight(); };
// DASH detail pages keep the DASH tab active.
let activeView='overview',viewAnimation=null;
function showView(view, airportRole) {
  const changed=view!==activeView;
  const viewIds={overview:'workspace',fmc:'fmc-view',otp:'otp-view',aircraft:'aircraft-view',departure:'departure-view',plan:'plan-view',weather:'weather-view',notam:'notam-view',enroute:'enroute-view',arrival:'arrival-view',chart:'chart-view',ground:'ground-view',ops:'ops-view',docs:'docs-view',checklist:'checklist-view'};
  const order=['overview','departure','plan','weather','notam','enroute','arrival','chart','ground','ops','fmc','otp','aircraft','docs','checklist'];
  const direction=order.indexOf(view)>=order.indexOf(activeView)?1:-1;
  const tab=['fmc','otp','aircraft','docs','checklist'].includes(view)?'overview':view==='ground'?'chart':view;
  document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===tab));
  $('workspace').hidden=view!=='overview';$('fmc-view').hidden=view!=='fmc';$('otp-view').hidden=view!=='otp';
  $('departure-view').hidden=view!=='departure';$('plan-view').hidden=view!=='plan';$('weather-view').hidden=view!=='weather';
  $('notam-view').hidden=view!=='notam';
  $('aircraft-view').hidden=view!=='aircraft';
  $('enroute-view').hidden=view!=='enroute';
  $('arrival-view').hidden=view!=='arrival';
  $('chart-view').hidden=view!=='chart';
  $('ground-view').hidden=view!=='ground';
  $('ops-view').hidden=view!=='ops';
  $('docs-view').hidden=view!=='docs';
  $('checklist-view').hidden=view!=='checklist';
  if(view==='docs')refreshDocs();
  if(view==='checklist')refreshChecklist();
  if(view==='enroute')refreshEnroute();
  if(view==='ground')refreshGround(airportRole);
  else if(activeView==='ground')suspendGround();
  if(view==='chart')refreshChart();
  else if(activeView==='chart')suspendChart();
  if(view==='weather')refreshWx();
  if(view==='notam')refreshNotam();
  if(view==='aircraft')refreshAircraft();
  if(view==='departure')refreshDeparture();
  if(view==='arrival')refreshArrival();
  if(view==='otp')refreshOtp();
  if(view==='ops')void refreshOps();
  if(view==='plan')refreshLog();
  if(changed) {
    viewAnimation?.cancel();
    const target=$(viewIds[view]);
    if(target?.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const slideDirection = view === 'chart' && activeView !== 'overview' ? -1
        : activeView === 'chart' && view !== 'overview' ? 1 : direction;
      viewAnimation=target.animate([{opacity:0,transform:`translate3d(${slideDirection*10}px,4px,0)`},{opacity:1,transform:'none'}],{duration:220,easing:'cubic-bezier(.2,.75,.25,1)'});
    }
    activeView=view;
  }
}
const bottomNav = document.querySelector('.bottom-nav');
bottomNav.querySelector('[data-view="overview"]').after(bottomNav.querySelector('[data-view="chart"]'));
function isAircraftOnGround() {
  const { snapshot, fresh } = currentLive();
  return Boolean(fresh && snapshot?.latest?.onGround === true);
}
document.querySelectorAll('[data-view]').forEach(button => {
  button.onclick = () => {
    const target = button.dataset.view;
    if (target === 'chart' && activeView !== 'chart' && activeView !== 'ground') {
      const arrival = mapArrival.takeArrival(true);
      if (arrival) return openGround(arrival);
      if (mapArrival.mode === 'ground') return openGround();
      if (!mapArrival.mode && isAircraftOnGround()) return openGround({ autoGround: true });
    }
    if (target === 'chart') mapArrival.select('chart');
    showView(target);
  };
});
$('fmc-open').onclick=()=>showView('fmc');
$('fmc-back').onclick=()=>showView('overview');
$('otp-open').onclick=()=>showView('otp');
$('otp-back').onclick=()=>showView('overview');
$('aircraft-open').onclick=()=>showView('aircraft');
$('aircraft-back').onclick=()=>showView('overview');
$('docs-open').onclick=()=>showView('docs');
$('docs-back').onclick=()=>{showView('overview');$('docs-open').focus();};
$('checklist-open').onclick=()=>showView('checklist');
$('checklist-back').onclick=()=>{showView('overview');$('checklist-open').focus();};
refreshDocs({ localOnly: true });
$('airport-open').onclick=()=>showView('arrival');
function openGround(airportRole) {
  mapArrival.select('ground');
  showView('ground',airportRole);
  $('gm-chart').focus();
}
$('chart-airport').onclick=()=>openGround();
document.addEventListener('akiefb:open-ground',event=>openGround(event.detail));
$('dep-airport-map').onclick=()=>openGround('DEP');
$('arr-airport-map').onclick=()=>openGround('ARR');
$('ops-airport-map').onclick=()=>{const touchdown=opsTouchdown();if(touchdown)openGround(touchdown);};
$('gm-chart').onclick=()=>{mapArrival.select('chart');showView('chart');$('chart-airport').focus();};
const detectMapTakeoff = createTakeoffDetector();
function syncMapArrival() {
  mapArrival.observe(currentLive().snapshot);
  if (document.hidden || (activeView !== 'chart' && activeView !== 'ground')) return;
  const arrival = mapArrival.takeArrival();
  if (arrival) showView('ground', arrival);
}
document.addEventListener('visibilitychange', syncMapArrival);
document.addEventListener(TELEMETRY_EVENT, () => {
  if (detectMapTakeoff(currentLive()) && activeView === 'ground') {
    mapArrival.select('chart');
    showView('chart');
  }
  syncMapArrival();
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || $('settings-dialog').open || $('flight-setup-dialog').open || $('flight-recovery-dialog').open || $('oooi-dialog').open || $('checklist-reminder-dialog')?.open) return;
  if (!$('otp-view').hidden && $('otp-map').classList.contains('is-expanded')) {
    $('otp-fullscreen').click();
  } else if (!$('docs-view').hidden && !event.defaultPrevented) {
    $('docs-back').click();
  } else if (!$('checklist-view').hidden && !event.defaultPrevented) {
    $('checklist-back').click();
  } else if (!$('fmc-view').hidden || !$('otp-view').hidden || !$('aircraft-view').hidden) {
    showView('overview');
  }
});
setInterval(()=>{if(!$('otp-view').hidden)refreshOtp();},1000);

let toastTimer;
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 1800);
}

// iOS Safari only exposes navigator.clipboard in a secure context, so the plain
// HTTP address used on the LAN falls back to a selection copy.
function copyText(value) {
  const fallback = () => {
    try {
      const area = document.createElement('textarea');
      area.value = value;
      area.setAttribute('readonly', '');
      area.style.cssText = 'position:fixed;top:-1000px;left:0;opacity:0';
      document.body.append(area);
      area.select();
      area.setSelectionRange(0, value.length);
      const copied = document.execCommand('copy');
      area.remove();
      return copied;
    } catch { return false; }
  };
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(value).then(() => true, fallback);
  }
  return Promise.resolve(fallback());
}

$('copy-routes').onclick = async () => {
  const value = atsRouteText || $('ats-plan').textContent.trim();
  if (!value || value === '—') { toast('No route to copy'); return; }
  toast(await copyText(value) ? 'Route copied' : 'Copy failed');
};
$('highlight-routes').onclick = () => {
  if (!atsTokens.length) { toast('No route to check'); return; }
  if (markedCount >= atsTokens.length) { toast('Route check complete'); return; }
  markedCount += 1;
  markRouteFields();
  safeWrite(HIGHLIGHT_KEY, { hash: atsSignature, count: markedCount });
  const token = atsTokens[markedCount - 1];
  if (token) token.scrollIntoView({ block: 'nearest' });
  if (markedCount === atsTokens.length) toast('Route check complete');
};
// Clears every mark and the "route checked" flag for the current plan.
$('undo-routes').onclick = () => {
  if (!atsTokens.length) { toast('No route to reset'); return; }
  markedCount = 0;
  markRouteFields();
  safeWrite(HIGHLIGHT_KEY, { hash: atsSignature, count: 0 });
  toast('Route check cleared');
};

// ── Frontend version mismatch monitor (iPad / background tabs & PWAs) ──────
{
  try {
    const cleanUrl = new URL(window.location.href);
    if (cleanUrl.searchParams.has('_akiefb_v')) {
      cleanUrl.searchParams.delete('_akiefb_v');
      window.history.replaceState(null, '', cleanUrl.toString());
    }
  } catch { /* Keep current URL if history API is restricted. */ }

  const monitor = createVersionMonitor();
  const banner = $('version-update-banner');
  const label = $('version-update-text');
  const reloadBtn = $('version-update-reload');
  const dismissBtn = $('version-update-dismiss');

  const syncBanner = st => {
    if (!banner || !label) return;
    if (st.shouldPrompt) {
      label.textContent = formatVersionUpdateMessage(st.serverVersion);
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  };

  const observeVersion = (version, bootId) => {
    if (!version) return;
    const state = monitor.observe({ version, bootId });
    syncBanner(state);
    updateTour.observe(state);
  };

  let polling = false;
  const pollStatus = async () => {
    if (polling) return;
    polling = true;
    try {
      const response = await fetch('/api/status', { cache: 'no-store' });
      const headerVersion = response.headers.get('X-AkiEFB-Version');
      const headerBootId = response.headers.get('X-AkiEFB-Boot-Id');
      if (response.ok) {
        const data = await response.json().catch(() => null);
        observeVersion(data?.version || headerVersion, data?.bootId || headerBootId);
      } else if (headerVersion) {
        observeVersion(headerVersion, headerBootId);
      }
    } catch { /* Bridge may be restarting during an update; SSE or next poll will catch it. */ }
    finally { polling = false; }
  };

  if (reloadBtn) {
    reloadBtn.onclick = () => {
      reloadBtn.disabled = true;
      reloadBtn.textContent = 'Reloading…';
      void performCacheBypassReload({ version: monitor.state().serverVersion });
    };
  }
  if (dismissBtn) {
    dismissBtn.onclick = () => {
      syncBanner(monitor.dismiss());
    };
  }

  document.addEventListener(TELEMETRY_EVENT, () => {
    const { snapshot } = currentLive();
    if (snapshot?.appVersion) observeVersion(snapshot.appVersion, snapshot.bootId);
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void pollStatus();
  });
  window.addEventListener('focus', () => { void pollStatus(); });
  setInterval(() => { if (!document.hidden) void pollStatus(); }, 60_000);
  void pollStatus();
}
$('notepad-nav').onclick=()=>{if(plan)$('notepad-dialog').showModal();};
$('close-notepad').onclick=()=>$('notepad-dialog').close();
$('notepad').oninput=()=>{text('note-state',safeWrite(noteKey(),$('notepad').value)?'Saved':'Save failed');};

// Watch the departure and arrival METARs for changes worth a prompt.
startMetarAlerts({ flight: () => plan, onDeparture: deice.onDeparture });
