import { formatLocalTime, zoneOffset } from './local-time.js';
import { markXp, simulatorLabel } from './data-source.js';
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
  renderOtp(p,live);
}
function renderFlightStatus(p,snapshot,live,active,fresh) {
  const simName=simulatorLabel(snapshot,true);
  const conn=snapshot?.connection==='connected'?(fresh?'Live':'Stale'):snapshot?.connection==='connecting'?'Connecting':snapshot?.connection==='error'?'Error':'Offline';
  text('flight-status-link',`${simName} · ${conn}`);
  markXp('flight-status-link',active);
  text('flight-status-phase',flightPhase(p,live,snapshot?.latest,active));
  markXp('flight-status-phase',active);
  const distNm=active && Number.isFinite(live.distanceNm)?Math.round(live.distanceNm):null;
  text('flight-status-dist',distNm!=null?`${distNm.toLocaleString('en-US')} NM`:'—');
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
  const f=p?.flight,t=p?.planned.times;
  return [
    ['OUT','out',t?.offBlockUnix,f?.originTimeZone],
    ['OFF','off',t?.takeoffUnix,f?.originTimeZone],
    ['ON','on',t?.landingUnix ?? t?.estimatedLandingUnix,f?.destinationTimeZone],
    ['IN','in',t?.onBlockUnix ?? t?.estimatedOnBlockUnix,f?.destinationTimeZone],
  ];
}
function renderOtp(p,live) {
  const f=p?.flight,t=p?.planned.times;
  $('time-rows').replaceChildren(...oooiTimes(p).map(([label,event,scheduled,zone])=>{
    const actual=live?.events[event];
    const row=document.createElement('tr');
    const heading=document.createElement('th');
    heading.scope='row';
    heading.textContent=label;
    row.append(heading);
    const values=[utc(scheduled),formatLocalTime(scheduled,zone),utc(actual?.unix),formatLocalTime(actual?.unix,zone)];
    for(const value of values)row.insertCell().textContent=value;
    if(actual) {
      row.classList.add('actual');
      row.cells[3].title=row.cells[4].title=`Actual (${actual.source}) · ${live.clockSource}`;
      markXp(row.cells[3],actual.unix!=null);markXp(row.cells[4],actual.unix!=null);
    }
    return row;
  }));
  if(!p){text('otp-zones','—');return;}
  const dep=zoneOffset(live?.events.out?.unix ?? t.offBlockUnix,f.originTimeZone),arr=zoneOffset(live?.events.in?.unix ?? t.onBlockUnix,f.destinationTimeZone);
  const diff=dep && arr?(arr.minutes-dep.minutes)/60:null;
  text('otp-zones',`${f.originIata || f.origin} ${dep?.label ?? '—'}  ${diff==null?'—':`${diff>=0?'+':''}${diff}h`}  ${f.destinationIata || f.destination} ${arr?.label ?? '—'}`);
}
