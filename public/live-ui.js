import { formatLocalTime, zoneOffset } from './local-time.js';
import { markXp, simulatorLabel } from './data-source.js';
import { RunwayIncursionTracker } from './runway-alert.js';
import {
  CtrEntryAlertTracker,
  formatCtrEntryTitle,
  getCachedCtrSectors,
  shouldRunCtrEntryAlerts,
  subscribeCtrFeed,
  tuneCom1Standby,
} from './vatsim-ctr-client.js';
const $=id=>document.getElementById(id);
const text=(id,v)=>{if($(id))$(id).textContent=v ?? '—';};
export const liveFlightKey=p=>`${p.flight.airline.callsign ?? p.flight.number}:${p.planned.times.offBlockUnix}`;
const utc=v=>v==null?'—':new Date(v*1000).toISOString().slice(11,16).replace(':','');
export function delayText(seconds) {
  if(!Number.isFinite(seconds))return '—';
  const minutes=Math.round(Math.abs(seconds)/60);
  return `${minutes===0?'':seconds>0?'+':'-'}${String(Math.floor(minutes/60)).padStart(2,'0')}:${String(minutes%60).padStart(2,'0')}`;
}
export function weightMargin(planned,actual,limit) {
  const weight=Number.isFinite(actual)?actual:planned;
  return Number.isFinite(weight) && Number.isFinite(limit) && limit>0?weight-limit:null;
}
export const marginAlert=margin=>Number.isFinite(margin) && (Math.abs(margin)<5000 || margin>0);
export function flightPhase(p, live, latest, active) {
  if (!p) return '—';
  if (!active) return 'Planned';
  if (latest?.replay) return 'Replay';
  if (latest?.paused) return 'Paused';
  if (live?.events?.in) return 'On Blocks';
  if (live?.events?.on) return 'Taxi In';
  if (live?.events?.off || (latest && !latest.onGround)) return 'Airborne';
  if (live?.events?.out) return 'Taxi Out';
  return 'Preflight';
}
export function formatIcingPill(icing) {
  if (!icing?.active) return '';
  const parts = ['ICING CONDITIONS'];
  if (icing.phase === 'ground') {
    if (Number.isFinite(icing.oatC)) parts.push(`OAT ${Math.round(icing.oatC)}°C`);
  } else {
    if (Number.isFinite(icing.tatC)) {
      const sat = Number.isFinite(icing.oatC) ? ` · SAT ${Math.round(icing.oatC)}°C` : '';
      parts.push(`TAT ${Math.round(icing.tatC)}°C${sat}`);
    } else if (Number.isFinite(icing.oatC)) {
      parts.push(`SAT ${Math.round(icing.oatC)}°C`);
    }
  }
  if (Array.isArray(icing.reasons) && icing.reasons.length) {
    parts.push(icing.reasons[0]);
  }
  return parts.join(' · ');
}
export function formatIcingTooltip(icing) {
  if (!icing?.active) return '';
  const items = [icing.phase === 'ground' ? 'Ground environmental icing conditions' : 'In-flight environmental icing conditions'];
  if (Number.isFinite(icing.oatC)) items.push(`OAT/SAT ${icing.oatC.toFixed(1)}°C`);
  if (Number.isFinite(icing.tatC)) items.push(`TAT ${icing.tatC.toFixed(1)}°C`);
  if (icing.inCloud) items.push('In cloud');
  if (icing.precip) items.push(`Precip: ${icing.precip}`);
  if (Number.isFinite(icing.visibilityM)) items.push(`Vis ${icing.visibilityM} m`);
  if (icing.phase === 'ground' && icing.surface) items.push(`Surface: ${icing.surface}`);
  return items.join(' · ');
}
export function formatIcingModalData(icing) {
  if (!icing) return null;
  const isGround = icing.phase === 'ground';
  const moistureParts = [];
  if (icing.inCloud) moistureParts.push('IN CLOUD');
  if (icing.precip) moistureParts.push(icing.precip);
  if (Number.isFinite(icing.visibilityM) && icing.visibilityM <= 1600) moistureParts.push(`VIS ${icing.visibilityM} m`);
  const moisture = moistureParts.length ? moistureParts.join(' · ') : (isGround && icing.surface ? 'Surface only' : 'None');
  return {
    phaseBadge: isGround ? 'GROUND' : 'IN FLIGHT',
    banner: isGround
      ? 'Environmental icing criteria met on ground (OAT ≤ 10°C with visible moisture or surface contamination).'
      : 'Environmental icing criteria met in flight (TAT ≤ 10°C with visible moisture).',
    oat: Number.isFinite(icing.oatC) ? `${icing.oatC.toFixed(1)} °C` : '—',
    tat: Number.isFinite(icing.tatC) ? `${icing.tatC.toFixed(1)} °C` : '—',
    moisture,
    surface: isGround ? (icing.surface || 'DRY / NORMAL') : 'N/A (Airborne)',
    surfaceHighlighted: isGround && Boolean(icing.surface),
    visibility: Number.isFinite(icing.visibilityM) ? `${icing.visibilityM.toLocaleString('en-US')} m` : '—',
    showSurface: isGround,
  };
}
export class IcingAdvisoryState {
  constructor({ popupEnabled = true } = {}) {
    this.popupEnabled = Boolean(popupEnabled);
    this.mutedFlightKey = null;
    this.wasActive = false;
    this.lastPhase = null;
    this.flightKey = null;
  }
  setPopupEnabled(enabled) { this.popupEnabled = Boolean(enabled); }
  setMutedForFlight(muted) { this.mutedFlightKey = muted ? (this.flightKey ?? '__session__') : null; }
  isMutedForFlight() { return this.mutedFlightKey != null && this.mutedFlightKey === (this.flightKey ?? '__session__'); }
  observe(icing, flightKey = null) {
    if (flightKey !== this.flightKey) {
      this.flightKey = flightKey;
      this.mutedFlightKey = null;
    }
    const active = Boolean(icing?.active);
    const phase = icing?.phase ?? null;
    const entered = active && !this.wasActive;
    const phaseChanged = active && this.wasActive && this.lastPhase && phase && phase !== this.lastPhase;
    this.wasActive = active;
    this.lastPhase = active ? phase : null;
    return {
      active,
      shouldPopup: (entered || phaseChanged) && this.popupEnabled && !this.isMutedForFlight(),
    };
  }
}
const ICING_POPUP_STORAGE = 'akiefb-icing-popup';
function readIcingPopupPref() {
  try { return localStorage.getItem(ICING_POPUP_STORAGE) !== 'false'; } catch { return true; }
}
const icingState = new IcingAdvisoryState({ popupEnabled: readIcingPopupPref() });
let lastActiveIcing = null;
let icingUiBound = false;

function populateIcingModal(icing) {
  const data = formatIcingModalData(icing);
  if (!data) return;
  text('icing-modal-phase', data.phaseBadge);
  text('icing-banner-summary', data.banner);
  text('icing-m-phase', data.phaseBadge);
  text('icing-m-oat', data.oat);
  text('icing-m-tat', data.tat);
  text('icing-m-moisture', data.moisture);
  text('icing-m-surface', data.surface);
  text('icing-m-vis', data.visibility);
  const surfaceCell = $('icing-m-surface-cell');
  if (surfaceCell) {
    surfaceCell.hidden = !data.showSurface;
    surfaceCell.dataset.contaminated = String(data.surfaceHighlighted);
  }
  const muteBox = $('icing-mute-flight');
  if (muteBox) muteBox.checked = icingState.isMutedForFlight();
}

function openIcingModal(icing, { force = false } = {}) {
  const dialog = $('icing-dialog');
  if (!dialog || !icing) return;
  populateIcingModal(icing);
  if (dialog.open) return;
  if (!force && document.querySelector('dialog[open]:not(#update-tour)')) return;
  dialog.showModal();
  $('icing-ack')?.focus();
}

function bindIcingUi() {
  if (icingUiBound || typeof document === 'undefined') return;
  icingUiBound = true;
  const dialog = $('icing-dialog');
  const pill = $('icing-pill');
  const ack = $('icing-ack');
  const closeBtn = $('icing-dialog-close');
  const muteBox = $('icing-mute-flight');
  const settingsToggle = $('settings-icing-popup');

  const close = () => { if (dialog?.open) dialog.close(); };
  if (ack) ack.onclick = close;
  if (closeBtn) closeBtn.onclick = close;
  if (muteBox) muteBox.onchange = () => icingState.setMutedForFlight(muteBox.checked);
  if (pill) pill.onclick = () => { if (lastActiveIcing) openIcingModal(lastActiveIcing, { force: true }); };
  if (dialog) {
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const { top, right, bottom, left } = dialog.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) close();
    });
  }
  if (settingsToggle) {
    settingsToggle.checked = icingState.popupEnabled;
    settingsToggle.onchange = () => {
      icingState.setPopupEnabled(settingsToggle.checked);
      try { localStorage.setItem(ICING_POPUP_STORAGE, String(settingsToggle.checked)); } catch { /* Session-only. */ }
    };
  }
}
export function renderLive(p,snapshot,fresh) {
  const live=p && snapshot?.live?.flightKey===liveFlightKey(p)?snapshot.live:null;
  const active=fresh && !!live;
  const unit=p?.planned.weightUnit;
  const kgPerUnit=unit==='kg'?1:unit==='lb' ? .45359237 : null;
  const kgToUnit=v=>v==null || kgPerUnit==null?null:v/kgPerUnit;
  const mass=v=>v==null?'—':(v/1000).toFixed(1);
  const weights=[
    ['ZFW',active?live.zfwKg:null,'maxZeroFuel'],
    ['TOW',active || live?.events.off?live.towKg:null,'maxTakeoff'],
    ['LW',live?.lwKg,'maxLanding'],
  ];
  for(const [label,actualKg,limitKey] of weights) {
    const actual=kgToUnit(actualKg);
    text(`actual-${label}`,mass(actual));
    const cell=$(`actual-${label}`);
    markXp(cell,actual!=null);
    if(cell)cell.title=label==='ZFW'?'Live · total mass − fuel':label==='TOW'?(live?.events.off?'Recorded at OFF':'Live until OFF'):'Recorded at ON';
    const planned=p?.planned.weights[{ZFW:'zeroFuel',TOW:'takeoff',LW:'landing'}[label]],limit=p?.planned.weights[limitKey];
    const margin=$(`margin-${label}`);
    if(margin){margin.textContent=mass(weightMargin(planned,actual,limit));margin.title=`${actual!=null?'Actual':'OFP'} − SimBrief maximum weight`;margin.dataset.alert=String(marginAlert(weightMargin(planned,actual,limit)));}
    markXp(margin,actual!=null && weightMargin(planned,actual,limit)!=null);
  }
  const etd=active?live.etdUnix:p?.planned.times.estimatedOffBlockUnix ?? p?.planned.times.offBlockUnix;
  const eta=active?live.etaUnix:p?.planned.times.estimatedOnBlockUnix ?? p?.planned.times.onBlockUnix;
  const delay=active?live.delaySeconds:eta!=null && p?.planned.times.onBlockUnix!=null?p.planned.times.onBlockUnix-eta:null;
  text('aircraft-etd',etd!=null?utc(etd)+'Z':null);
  text('aircraft-eta',eta!=null?utc(eta)+'Z':null);
  text('aircraft-delay',delayText(delay));
  markXp('aircraft-etd',active && live.etdSource!=='SimBrief' && etd!=null);
  markXp('aircraft-eta',active && live.etaSource!=='SimBrief' && eta!=null);
  markXp('aircraft-delay',active && live.etaSource!=='SimBrief' && delay!=null);
  $('aircraft-delay').dataset.sign=delay!=null?(Math.round(Math.abs(delay)/60)===0?'zero':delay<0?'late':'early'):'empty';
  $('aircraft-eta').title=active?(live.estimateExpired?'OFP forecast elapsed; no new ETA available':live.etaSource):'SimBrief estimate · gate arrival';
  $('aircraft-etd').title=active?live.etdSource:'SimBrief estimate · off-block';
  $('aircraft-delay').title='Scheduled IN − estimated IN · HH:MM';
  const routeFuel=active ? snapshot.routeEstimates?.efob : null;
  const projected=Number.isFinite(routeFuel);
  const plannedFuel=p?.planned.fuel?.landing, alternate=p?.planned.fuel?.alternate;
  const landingFuel=projected ? routeFuel : plannedFuel;
  const alternateFuel=value=>Number.isFinite(value) && Number.isFinite(alternate) ? value-alternate : null;
  for (const [id,amount,planned] of [
    ['airport-efob',landingFuel,plannedFuel],
    ['airport-alternate-efob',alternateFuel(landingFuel),alternateFuel(plannedFuel)],
  ]) {
    const cell=$(id);
    if(!cell || (!projected && cell.dataset.xp !== 'true'))continue;
    const revised=projected && Number.isFinite(amount);
    cell.textContent=mass(amount);
    cell.title=revised ? 'EFB route estimate · OFP ' + mass(planned) : 'OFP estimate';
    markXp(cell,revised);
  }
  const suffix=unit==='kg'?' T':unit==='lb'?' klb':'';
  const fuelKg=active?snapshot.latest.fuelKg:null;
  const fuel=kgToUnit(fuelKg);
  text('actual-fuel',fuel==null?'—':mass(fuel)+suffix);
  markXp('actual-fuel',fuel!=null);
  markXp($('actual-fuel').parentElement,fuel!=null);
  $('actual-fuel').title=`Live fuel · × 1,000 ${p?.planned.weightUnit?.toUpperCase() || '?'}`;
  const ramp=p?.planned.fuel.ramp;
  text('estimated-uplift',ramp!=null && fuel!=null && !live.events.off?mass(Math.max(0,ramp-fuel))+suffix:null);
  markXp('estimated-uplift',ramp!=null && fuel!=null && !live.events.off);
  $('estimated-uplift').title='OFP ramp target − current fuel; before OFF only';
  const preflight=active && snapshot.latest.onGround && !snapshot.latest.replay && !live.events.off;
  renderRefueling(preflight?fuelKg:null,ramp!=null && kgPerUnit!=null?ramp*kgPerUnit:null);
  const auto=document.querySelector('.auto-indicator');auto.dataset.live=String(active);auto.title=active?`Live · ${snapshot.transport}`:`${simulatorLabel(snapshot)} disconnected / stale`;
  renderFlightStatus(p,snapshot,live,active,fresh);
  renderIcingAdvisory(p,snapshot,fresh);
  renderRunwayIncursionAlert(p,snapshot,fresh);
  renderCtrEntryAlert(p,snapshot,fresh);
  renderOtp(p,live);
}
function renderIcingAdvisory(p,snapshot,fresh) {
  bindIcingUi();
  const pill=$('icing-pill'), label=$('icing-pill-text'), dialog=$('icing-dialog');
  if(!pill || !label)return;
  const icing=fresh && snapshot?.icing?.active?snapshot.icing:null;
  lastActiveIcing=icing;
  const key=p?liveFlightKey(p):null;
  const { shouldPopup }=icingState.observe(icing,key);
  pill.hidden=!icing;
  if(!icing){
    label.textContent='';
    pill.removeAttribute('title');
    if(dialog?.open)dialog.close();
    return;
  }
  label.textContent=formatIcingPill(icing);
  pill.setAttribute('aria-label', label.textContent);
  pill.title=`${formatIcingTooltip(icing)} · Click for details`;
  if(shouldPopup) openIcingModal(icing);
  else if(dialog?.open) populateIcingModal(icing);
}

// ---------------------------------------------------------------- Approaching Runway Alert
const RUNWAY_ALERT_DISMISS_MS = 5000;
const runwayTracker = new RunwayIncursionTracker();
const RUNWAY_GROUND_RETRY_MS = 5000;
const runwayGroundCache = new Map(); // icao -> { data } or { retryAfter }
const runwayGroundInflight = new Set();
let runwayAlertTimer = null;
let runwayAlertBound = false;
let runwayAlertFlightKey = null;

function approxKm(lat1, lon1, lat2, lon2) {
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return Infinity;
  const dLat = (lat2 - lat1) * 111.32;
  const dLon = (lon2 - lon1) * 111.32 * Math.max(0.05, Math.cos(((lat1 + lat2) / 2) * Math.PI / 180));
  return Math.hypot(dLat, dLon);
}

function nearestFlightAirportIcao(plan, lat, lon) {
  const f = plan?.flight;
  if (!f || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const candidates = [];
  if (f.origin && Number.isFinite(f.originLatitude) && Number.isFinite(f.originLongitude)) {
    candidates.push({ icao: f.origin.toUpperCase(), km: approxKm(lat, lon, f.originLatitude, f.originLongitude) });
  }
  if (f.destination && Number.isFinite(f.destinationLatitude) && Number.isFinite(f.destinationLongitude)) {
    candidates.push({ icao: f.destination.toUpperCase(), km: approxKm(lat, lon, f.destinationLatitude, f.destinationLongitude) });
  }
  candidates.sort((a, b) => a.km - b.km);
  return candidates[0] && candidates[0].km <= 15 ? candidates[0].icao : null;
}

function ensureGroundDataForRunwayAlert(icao) {
  if (!icao) return null;
  const cached = runwayGroundCache.get(icao);
  if (cached?.data) return cached.data;
  if (cached?.retryAfter > Date.now()) return null;
  if (runwayGroundInflight.has(icao) || typeof fetch !== 'function') return null;
  runwayGroundInflight.add(icao);
  const retryLater = () => runwayGroundCache.set(icao, { retryAfter: Date.now() + RUNWAY_GROUND_RETRY_MS });
  fetch(`/api/ground-map?icao=${encodeURIComponent(icao)}&runways=1`, { cache: 'no-store' })
    .then(r => (r.ok ? r.json() : null))
    .then(data => {
      if (data?.status === 'ready') {
        runwayGroundCache.set(icao, { data });
        runwayTracker.setGroundData(data);
      } else {
        retryLater();
      }
    })
    .catch(retryLater)
    .finally(() => { runwayGroundInflight.delete(icao); });
  return null;
}

function animateBar(element, durationMs) {
  if (!element || typeof element.animate !== 'function') return;
  for (const anim of element.getAnimations?.() ?? []) anim.cancel();
  element.animate(
    [{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }],
    { duration: durationMs, easing: 'linear', fill: 'forwards' },
  );
}

export function hideRunwayAlertBanner() {
  clearTimeout(runwayAlertTimer);
  runwayAlertTimer = null;
  if (typeof document === 'undefined') return;
  const banner = $('runway-alert-banner');
  if (banner) banner.hidden = true;
}

export function showRunwayAlertBanner(alert, durationMs = RUNWAY_ALERT_DISMISS_MS) {
  if (typeof document === 'undefined' || !alert) return;
  const banner = $('runway-alert-banner');
  const title = $('runway-alert-title');
  const bar = $('runway-alert-bar');
  if (!banner || !title) return;
  if (!runwayAlertBound) {
    runwayAlertBound = true;
    banner.addEventListener('click', hideRunwayAlertBanner);
  }
  title.textContent = alert.label || `APPROACHING RWY ${alert.designator || ''}`.trim();
  banner.hidden = false;
  animateBar(bar, durationMs);
  clearTimeout(runwayAlertTimer);
  runwayAlertTimer = setTimeout(hideRunwayAlertBanner, durationMs);
}

function renderRunwayIncursionAlert(p, snapshot, fresh) {
  if (typeof document === 'undefined') return;
  const key = p ? liveFlightKey(p) : null;
  if (key !== runwayAlertFlightKey) {
    runwayAlertFlightKey = key;
    runwayTracker.reset();
    hideRunwayAlertBanner();
  }
  const latest = fresh ? snapshot?.latest : null;
  if (!latest || !latest.onGround || latest.paused || latest.replay) {
    if (latest && !latest.onGround) {
      runwayTracker.observe(latest);
      hideRunwayAlertBanner();
    }
    return;
  }
  const icao = nearestFlightAirportIcao(p, latest.latitude, latest.longitude);
  if (icao) {
    const ground = ensureGroundDataForRunwayAlert(icao);
    if (ground) runwayTracker.setGroundData(ground);
  }
  const alert = runwayTracker.observe(latest, Date.now());
  if (alert) showRunwayAlertBanner(alert);
}

// ---------------------------------------------------------------- VATSIM CTR 5-Minute Entry Popup
const CTR_POPUP_DISMISS_MS = 10_000;
const ctrEntryTracker = new CtrEntryAlertTracker({ lookAheadSec: 300 });
let ctrPopupTimer = null;
let ctrPopupBound = false;
let ctrLiveUnsubscribe = null;
let ctrAlertFlightKey = null;
let activeCtrPopup = null;

export function hideCtrEntryPopup() {
  clearTimeout(ctrPopupTimer);
  ctrPopupTimer = null;
  activeCtrPopup = null;
  if (typeof document === 'undefined') return;
  const popup = $('ctr-entry-popup');
  if (popup) popup.hidden = true;
}

function scheduleCtrPopupDismiss(durationMs) {
  clearTimeout(ctrPopupTimer);
  const bar = $('ctr-entry-bar');
  animateBar(bar, durationMs);
  ctrPopupTimer = setTimeout(hideCtrEntryPopup, durationMs);
}

export function showCtrEntryPopup(prediction, durationMs = CTR_POPUP_DISMISS_MS) {
  if (typeof document === 'undefined' || !prediction?.sector) return;
  const popup = $('ctr-entry-popup');
  const title = $('ctr-entry-title');
  const meta = $('ctr-entry-meta');
  const atis = $('ctr-entry-atis');
  const tuneBtn = $('ctr-entry-tune');
  const status = $('ctr-entry-status');
  const closeBtn = $('ctr-entry-close');
  if (!popup || !title || !tuneBtn) return;

  if (!ctrPopupBound) {
    ctrPopupBound = true;
    closeBtn?.addEventListener('click', hideCtrEntryPopup);
    tuneBtn.addEventListener('click', async () => {
      const current = activeCtrPopup;
      const sector = current?.sector;
      if (!sector?.frequency || tuneBtn.disabled) return;
      clearTimeout(ctrPopupTimer);
      ctrPopupTimer = null;
      for (const animation of $('ctr-entry-bar')?.getAnimations?.() ?? []) animation.pause();
      tuneBtn.disabled = true;
      delete tuneBtn.dataset.state;
      if (status) { status.hidden = true; status.textContent = ''; }
      tuneBtn.textContent = `Tuning ${sector.frequency}…`;
      let failure;
      try {
        await tuneCom1Standby(sector.frequency);
      } catch (error) {
        failure = error?.message || 'Unable to tune COM1';
      }
      if (activeCtrPopup !== current) return;
      tuneBtn.disabled = false;
      if (!failure) {
        tuneBtn.dataset.state = 'tuned';
        tuneBtn.textContent = `Tuned ${sector.frequency} ✓`;
        scheduleCtrPopupDismiss(3500);
      } else {
        tuneBtn.dataset.state = 'error';
        tuneBtn.textContent = `Tune COM1 STBY (${sector.frequency})`;
        if (status) {
          status.textContent = failure;
          status.hidden = false;
        }
        scheduleCtrPopupDismiss(current.durationMs);
      }
    });
  }

  const sector = prediction.sector;
  activeCtrPopup = { sector, durationMs };
  title.textContent = formatCtrEntryTitle(sector);
  if (meta) {
    const etaLabel = Number.isFinite(prediction.etaMinutes) ? `~${prediction.etaMinutes} min` : '≤ 5 min';
    meta.textContent = [sector.firName || sector.firId, etaLabel].filter(Boolean).join(' · ');
  }
  if (atis) {
    const rawAtis = Array.isArray(sector.textAtis) ? sector.textAtis.join(' · ').trim() : '';
    atis.textContent = rawAtis.length > 160 ? rawAtis.slice(0, 160) + '…' : rawAtis;
    atis.hidden = !rawAtis;
  }
  delete tuneBtn.dataset.state;
  tuneBtn.disabled = false;
  tuneBtn.textContent = `Tune COM1 STBY (${sector.frequency})`;
  if (status) { status.hidden = true; status.textContent = ''; }
  popup.hidden = false;
  scheduleCtrPopupDismiss(durationMs);
}

export function planRouteCoords(plan, snapshot) {
  // During a shortcut the sector predictor must not probe the skipped detour.
  const direct = snapshot?.navlog?.route?.direct && snapshot.routeEstimates;
  const navlog = direct
    ? [snapshot.latest, ...direct.rows.filter(row => Number.isFinite(row.remainingLegNm))]
    : plan?.planned?.navlog;
  if (!Array.isArray(navlog) || !navlog.length) return [];
  return navlog
    .filter(fix => Number.isFinite(fix?.latitude) && Number.isFinite(fix?.longitude))
    .map(fix => ({ lat: fix.latitude, lon: fix.longitude }));
}

function renderCtrEntryAlert(p, snapshot, fresh) {
  if (typeof document === 'undefined') return;
  const key = p ? liveFlightKey(p) : null;
  if (key !== ctrAlertFlightKey) {
    ctrAlertFlightKey = key;
    ctrEntryTracker.reset();
  }
  const latest = fresh ? snapshot?.latest : null;
  // 5-minute CTR boundary entry alerting runs independently of the MAP VATSIM CTR overlay toggle.
  const airborne = shouldRunCtrEntryAlerts(latest);

  if (airborne) {
    if (!ctrLiveUnsubscribe) ctrLiveUnsubscribe = subscribeCtrFeed(30_000);
  } else if (ctrLiveUnsubscribe) {
    ctrLiveUnsubscribe();
    ctrLiveUnsubscribe = null;
  }

  if (!airborne) {
    if (latest?.onGround) ctrEntryTracker.observe(latest, [], []);
    return;
  }

  const { sectors } = getCachedCtrSectors();
  if (!sectors.length) return;
  const prediction = ctrEntryTracker.observe(latest, sectors, planRouteCoords(p, snapshot), Date.now());
  if (prediction) showCtrEntryPopup(prediction);
}
function renderFlightStatus(p,snapshot,live,active,fresh) {
  const simName=simulatorLabel(snapshot,true);
  const conn=snapshot?.connection==='connected'?(fresh?'Live':'Stale'):snapshot?.connection==='connecting'?'Connecting':snapshot?.connection==='error'?'Error':'Offline';
  text('flight-status-link',`${simName} · ${conn}`);
  markXp('flight-status-link',active);
  text('flight-status-phase',flightPhase(p,live,snapshot?.latest,active));
  markXp('flight-status-phase',active);
  const remaining=active ? snapshot.routeEstimates?.remainingNm : null;
  const distNm=Number.isFinite(remaining) ? Math.round(remaining)
    : active && Number.isFinite(live.distanceNm) ? Math.round(live.distanceNm) : null;
  text('flight-status-dist',distNm!=null?`${distNm.toLocaleString('en-US')} NM`:'—');
  $('flight-status-dist').title=Number.isFinite(remaining) ? 'EFB route distance remaining' : 'Direct distance to destination';
  markXp('flight-status-dist',distNm!=null);
  const gsKt=active && Number.isFinite(snapshot?.latest?.groundSpeedMps)?Math.round(snapshot.latest.groundSpeedMps*1.943844):null;
  text('flight-status-gs',gsKt!=null?`${gsKt} kt`:'—');
  markXp('flight-status-gs',gsKt!=null);
}
function renderRefueling(fuelKg,targetKg) {
  const bar=$('refuel-progress');
  if(!Number.isFinite(fuelKg) || fuelKg<0 || !Number.isFinite(targetKg) || targetKg<=0) {
    bar.dataset.state='unavailable';
    bar.style.removeProperty('--fuel-progress');
    bar.removeAttribute('aria-valuenow');
    bar.setAttribute('aria-valuetext','Unavailable');
    text('refuel-label','—');
    markXp('refuel-label',false);
    return;
  }
  const toleranceKg=200;
  const aboveTarget=fuelKg>targetKg+toleranceKg;
  const completed=!aboveTarget && fuelKg>=targetKg-toleranceKg;
  const progress=completed?1:Math.min(1,fuelKg/targetKg);
  const label=completed?'Refueling Completed':aboveTarget?'Above OFP Target':'Refueling';
  bar.dataset.state=completed?'completed':aboveTarget?'above':'refueling';
  bar.style.setProperty('--fuel-progress',progress);
  bar.setAttribute('aria-valuenow',Math.floor(progress*100));
  bar.setAttribute('aria-valuetext',`${label} · ${(fuelKg/1000).toFixed(2)} / ${(targetKg/1000).toFixed(2)} t`);
  text('refuel-label',label);
  markXp('refuel-label',true);
}
export function oooiTimes(p) {
  const f=p?.flight,t=p?.planned?.times;
  const estimated=v=>Number.isFinite(v)?v:null;
  return [
    ['OUT','out',estimated(t?.estimatedOffBlockUnix),f?.originTimeZone],
    ['OFF','off',estimated(t?.estimatedTakeoffUnix),f?.originTimeZone],
    ['ON','on',estimated(t?.estimatedLandingUnix),f?.destinationTimeZone],
    ['IN','in',estimated(t?.estimatedOnBlockUnix),f?.destinationTimeZone],
  ];
}
export function otpDeviationSeconds(estimatedUnix,actualUnix) {
  return Number.isFinite(estimatedUnix) && Number.isFinite(actualUnix)?estimatedUnix-actualUnix:null;
}
function renderOtp(p,live) {
  const f=p?.flight,t=p?.planned.times;
  $('time-rows').replaceChildren(...oooiTimes(p).map(([label,event,estimated,zone])=>{
    const actual=live?.events[event];
    const row=document.createElement('tr');
    const heading=document.createElement('th');
    heading.scope='row';
    heading.textContent=label;
    row.append(heading);
    const values=[utc(estimated),formatLocalTime(estimated,zone),utc(actual?.unix),formatLocalTime(actual?.unix,zone)];
    const cells = values.map(value => {
      const cell = row.insertCell();
      cell.textContent = value;
      return cell;
    });
    if(p) {
      cells[0].title=cells[1].title=estimated==null?'OFP estimated time unavailable':'OFP estimated time';
      if(estimated==null) {
        if(cells[0].dataset) cells[0].dataset.unavailable='true';
        if(cells[1].dataset) cells[1].dataset.unavailable='true';
      }
    }
    if(actual) {
      const prov = actual.source === 'manual' ? 'manual' : 'auto';
      const deltaSec = otpDeviationSeconds(estimated,actual.unix);
      row.classList.add('actual');
      row.dataset.oooiSource = prov;
      if(deltaSec!=null) row.dataset.otpDeltaSeconds = String(deltaSec);
      const badge = document.createElement('span');
      badge.className = 'oooi-src oooi-src-dash';
      badge.dataset.source = prov;
      badge.textContent = prov === 'manual' ? 'MAN' : 'AUTO';
      badge.title = prov === 'manual' ? 'Manually entered by pilot' : `Auto-detected (${actual.source}) · ${live.clockSource}`;
      heading.append(badge);
      const baseTitle = prov==='manual'
        ? 'Manual UTC entry'
        : `Actual (${actual.source}) · ${live.clockSource}`;
      cells[2].title=cells[3].title=deltaSec!=null
        ? `${baseTitle} · ${delayText(deltaSec)} vs OFP est`
        : baseTitle;
      markXp(cells[2],prov==='auto' && actual.unix!=null);
      markXp(cells[3],prov==='auto' && actual.unix!=null);
    }
    return row;
  }));
  if(!p){text('otp-zones','—');return;}
  const dep=zoneOffset(live?.events.out?.unix ?? t.estimatedOffBlockUnix ?? t.offBlockUnix,f.originTimeZone),arr=zoneOffset(live?.events.in?.unix ?? t.estimatedOnBlockUnix ?? t.onBlockUnix,f.destinationTimeZone);
  const diff=dep && arr?(arr.minutes-dep.minutes)/60:null;
  text('otp-zones',`${f.originIata || f.origin} ${dep?.label ?? '—'}  ${diff==null?'—':`${diff>=0?'+':''}${diff}h`}  ${f.destinationIata || f.destination} ${arr?.label ?? '—'}`);
}
