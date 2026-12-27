import { currentLive, TELEMETRY_EVENT } from '/efficiency-ui.js';
import { directUnavailable, sendRouteAction } from '/route-execution.js';
import { markXp, simulatorLabel } from '/data-source.js';
import { formatLocalTime } from '/local-time.js';
import { navlogKey, navlogSignature, navlogSource, navlogRows, navlogEstimates, canDirectTo, validPosition, actualNavlogValues, effectiveRecord, coordinate, kgToPlan, planToKg } from '/navlog-model.js';
import { arrivalSummary } from '/navlog-procedures.js';
const $=id=>document.getElementById(id),finite=Number.isFinite;
const esc=value=>String(value ?? '—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=(value,digits=0)=>finite(value)?value.toFixed(digits):'—';
const mass=value=>finite(value)?(value/1000).toFixed(1):'—';
const signed=(value,digits=1)=>finite(value)?`${value>0?'+':''}${value.toFixed(digits)}`:'—';
const utc=value=>finite(value)?new Date(value*1000).toISOString().slice(11,16).replace(':',''):'—';
const minutes=seconds=>finite(seconds)?String(Math.round(seconds/60)):'—';
const withUnit=(value,unit)=>value==='—'?value:`<span>${value}<em class="log-unit-text">${unit}</em></span>`;
const delta=seconds=>finite(seconds)?`${seconds>0?'+':seconds<0?'−':''}${Math.round(Math.abs(seconds)/60)}m`:'—';
const fl=altitude=>finite(altitude)?`<span class="log-fl"><small>FL</small><b>${String(Math.round(altitude/100)).padStart(3,'0')}</b></span>`:'—';
const visible=()=>!$('plan-view').hidden;
let plan=null,rows=[],nodes=[],selected=-1,edit=false,follow=true,lastTarget=-1,editing=null,saving=false;
let directSnapshot, flightId, routeSignature, lastRevision, lastActive, lastFresh;
const duration=seconds=>{
  if(!finite(seconds))return '—';
  const total=Math.round(seconds/60);
  return `${Math.floor(total/60)}:${String(total%60).padStart(2,'0')}`;
};

function state() {
  const {snapshot,fresh}=currentLive(),key=navlogKey(plan);
  const matches=key && (!flightId || snapshot?.flightId===flightId) && snapshot?.navlog?.flightKey===key && snapshot.navlog.signature===routeSignature;
  return {snapshot,matches,fresh:!!matches && fresh && validPosition(snapshot.latest) && !snapshot.latest.replay,records:matches?snapshot.navlog.records:{},route:matches?snapshot.navlog.route ?? {}:{},
    live:matches && snapshot?.live?.flightKey===key?snapshot.live:null,source:snapshot?.timeSource ?? 'simulator'};
}
function currentTarget(s) {
  const target=s.route.direct?.targetIndex ?? (s.fresh ? s.snapshot.navlog.targetIndex : null);
  return Number.isInteger(target) && target>=0 && target<rows.length?target:-1;
}
function centerRow(index) {
  const node=nodes[index],scroll=$('log-scroll');
  if(node)scroll.scrollTo({top:Math.max(0,node.offsetTop-scroll.clientHeight/2+node.offsetHeight/2),behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
}
function cellContent(row,s,target) {
  const values=actualNavlogValues(row,s.snapshot?.latest,s.fresh,target,plan.planned.weightUnit);
  const predicted=!finite(values.fuel) && !row.skipped && finite(row.predictedFuel);
  const displayedFuel=predicted?row.predictedFuel:values.fuel;
  const active=row.index===target;
  const direct=active && s.route.direct;
  const leg=direct || finite(row.remainingLegNm) ? row.remainingLegNm : row.distanceNm;
  const tag=active?(direct?'DCT':'NEXT'):row.actual?.source==='sensed'?'PASSED':'';
  const name=row.skipped?'SKIPPED':direct?`OFP ${number(row.distanceNm)} NM`:row.name && row.name!==row.ident?row.name:row.stage;
  const fuelDelta=finite(row.actualFuel) && finite(row.fuelRemaining)?(row.actualFuel-row.fuelRemaining)/1000:null;
  const actualTime=row.actual?.[s.source==='real'?'realUnix':'simulatorUnix'];
  const displayedTime=finite(actualTime)?actualTime:row.correctedUnix;
  const timeStatus=finite(actualTime)?row.actual.source==='manual'?'MAN':'ACT':finite(displayedTime)?'EST':'';
  const wind=finite(row.windDirectionDeg) && finite(row.windSpeedKt)?`${String(Math.round(row.windDirectionDeg)).padStart(3,'0')}/${String(Math.round(row.windSpeedKt)).padStart(3,'0')}`:'—';
  return `<div class="log-group log-waypoint"><strong>${esc(row.ident)}${tag?`<i class="log-next">${tag}</i>`:''}</strong><span>${esc(name)}</span><small>${esc(row.viaAirway)}</small></div>
    <div class="log-group log-performance"><span>${fl(row.altitudeFt)}<small>${number(finite(row.moraFt)?row.moraFt/100:null)}</small></span><span>${withUnit(number(row.trackMagDeg),'°')}<small>${minutes(row.timeTotalSeconds)}</small></span><span title="OFP leg ${number(row.distanceNm)} NM">${withUnit(number(leg),'NM')}<small>${number(row.distanceToGoNm)}</small>${finite(row.cumulativeNm)?`<small class="log-sum" title="Distance from present position in NM">Σ ${number(row.cumulativeNm)}</small>`:''}</span><span><b class="log-speed" data-xp="${finite(values.gsKt)}">${withUnit(number(values.gsKt),'kt')}</b><small data-xp="${finite(values.tasKt)}">${number(values.tasKt)}</small></span></div>
    <div class="log-group log-pair log-position-group">
      <div class="log-position"><span>${coordinate(row.latitude,true)}</span><span>${coordinate(row.longitude,false)}</span></div>
      <div class="log-weather"><span>${wind}</span><small data-xp="${finite(values.weight)}">${mass(values.weight)}</small></div>
    </div>
    <div class="log-group log-pair log-fuel-group">
      <div class="log-fuel"><span>${mass(row.fuelRemaining)}</span><small>${mass(row.minimumFuel)}</small></div>
      <div class="log-actual"><button data-log-record="${row.index}" data-xp="${finite(displayedFuel)}" aria-label="Record ${esc(row.ident)} fuel and time">${mass(displayedFuel)}${finite(displayedFuel)?`<em>${predicted?'EST':values.basis}</em>`:''}</button><small class="log-delta" data-xp="${finite(fuelDelta)}" data-sign="${fuelDelta<0?'negative':'positive'}">${signed(fuelDelta)}</small></div>
    </div>
    <div class="log-group log-pair log-time-group">
      <div class="log-time"><span>${withUnit(utc(row.plannedUnix),'z')}</span><small class="log-local-time" title="${esc(row.timeZone)}">${formatLocalTime(row.plannedUnix,row.timeZone)}</small><small class="log-leg-time">${withUnit(minutes(row.timeLegSeconds),'m')}</small></div>
      <div class="log-corrected"><button data-log-record="${row.index}" data-xp="${finite(displayedTime)}" aria-label="Record ${esc(row.ident)} time">${utc(displayedTime)}<small>${timeStatus}</small></button><small class="log-delta" data-xp="${finite(row.deltaSeconds)}">${delta(row.deltaSeconds)}</small></div>
    </div>`;
}
export function setLogPlan(next, id) {
  flightId=id;plan=next;rows=navlogRows(plan);selected=-1;lastTarget=-1;nodes=[];
  routeSignature=navlogSignature(plan);
  $('log-rows').replaceChildren();
  $('log-scroll').scrollTop=0;
  if(!rows.length) {
    const empty=document.createElement('p');empty.className='log-empty';empty.textContent=plan?'No route waypoints':'Load a flight plan';$('log-rows').append(empty);
  }
  const {rwy,sid,trans}=plan?.departure ?? {};
  const arrival=arrivalSummary(plan?.arrival);
  let section;
  for(const row of rows) {
    const departure=!row.fir && plan?.departure && (row.stage==='SID' || row.stage==='TRANS');
    const arriving=arrival && ['STAR TRANS','STAR','APP VIA','APP','RWY','ARR'].includes(row.stage);
    const group=arriving?'Arrival · '+arrival:departure?'Departure'+(rwy?' · RWY '+rwy:''):
      row.fir?`FIR   ${row.fir}${row.firName?'  '+row.firName:''} FIR`:'FIR   —';
    if(group!==section) {
      const heading=document.createElement('div');heading.className='log-fir';
      heading.textContent=group;$('log-rows').append(heading);section=group;
    }
    const node=document.createElement('div');node.className='log-columns log-row';node.dataset.index=row.index;
    node.setAttribute('role','listitem');node.tabIndex=0;nodes.push(node);$('log-rows').append(node);
  }
  const via=[sid==='NONE'?'NO SID':sid,trans!=='NONE' && trans].filter(Boolean).join(' ');
  $('log-route').textContent=plan?[plan.flight.origin,via,plan.modification && 'MAP',arrival,plan.flight.destination].filter(Boolean).join(' → '):'—';
  $('log-unit').textContent=plan?.planned.weightUnit==='kg'?'NM · KT · T':plan?.planned.weightUnit==='lb'?'NM · KT · klb':'NM · KT';
  if($('log-record-dialog').open)$('log-record-dialog').close();editing=null;
  if($('log-direct-dialog').open)$('log-direct-dialog').close();
  $('log-direct-open').disabled=!plan || !rows.length;
  render();
}
function render() {
  const s=state(),key=navlogKey(plan);
  const estimates=(s.matches && s.snapshot.routeEstimates) ||
    navlogEstimates(plan,rows,s.records,s.live,s.source,s.route,s);
  const target=currentTarget(s);
  lastActive=target;
  lastFresh=s.fresh;
  lastRevision=s.snapshot?.navlog?.revision;
  for(const row of estimates.rows) {
    const node=nodes[row.index],html=cellContent(row,s,target);
    if(node.dataset.content!==html){node.innerHTML=html;node.dataset.content=html;}
    node.classList.toggle('is-selected',selected===row.index);
    node.classList.toggle('is-passed',!!s.records[row.index] && row.index!==target);
    node.classList.toggle('is-current',target===row.index);
    if(target===row.index)node.setAttribute('aria-current','step');else node.removeAttribute('aria-current');
    node.classList.toggle('is-skipped',row.skipped);
  }
  $('log-edit').setAttribute('aria-pressed',String(edit));$('log-follow').setAttribute('aria-pressed',String(follow));
  $('log-state').textContent=s.fresh?`${simulatorLabel(s.snapshot,true)} LIVE · ${s.source==='real'?'REAL':'SIM'}`:navlogSource(plan);
  $('log-state').dataset.live=String(s.fresh);
  const direct=s.route.direct;
  $('log-direct-status').hidden=!direct;
  $('log-direct-status').textContent=direct?`EFB DCT ${direct.targetIndex+1}. ${rows[direct.targetIndex]?.ident ?? '—'} ×`:'';
  $('log-direct-status').title='Cancel direct-to and resume the route';
  const moras=rows.map(row=>row.moraFt).filter(finite);
  $('log-mora').textContent=moras.length?`${number(Math.max(...moras)/100)}00 ft`:'—';
  const checks=rows.map(row=>({row,record:effectiveRecord(s.records[row.index])})).filter(check=>finite(check.record?.fuelKg));
  checks.sort((a,b)=>(a.record.recordedAtMs ?? 0)-(b.record.recordedAtMs ?? 0));
  const last=checks.at(-1),fuelDelta=last && finite(last.row.fuelRemaining)?kgToPlan(last.record.fuelKg,plan?.planned.weightUnit)-last.row.fuelRemaining:null;
  const age=last && finite(last.record.recordedAtMs)?`${Math.max(0,Math.floor((Date.now()-last.record.recordedAtMs)/60000))}m`:'—';
  $('log-last-check').textContent=last?`${last.row.ident} · ${age}`:'—';
  markXp('log-last-check',!!last);
  $('log-fuel-delta').textContent=finite(fuelDelta)?signed(fuelDelta/1000):'—';
  $('log-fuel-delta').dataset.sign=fuelDelta<0?'negative':'positive';
  markXp('log-fuel-delta',finite(fuelDelta));
  $('log-trend').textContent=s.fresh?mass(kgToPlan(s.snapshot.navlog.trendKgPerHour,plan?.planned.weightUnit)):'—';
  markXp('log-trend',s.fresh && finite(s.snapshot.navlog.trendKgPerHour));
  $('log-remaining').hidden=!direct && !finite(estimates.remainingNm);
  $('log-remaining-value').textContent=`${number(estimates.remainingNm)} NM · ${duration(estimates.remainingSeconds)}`;
  markXp('log-remaining-value',finite(estimates.remainingNm));
  $('log-efob').textContent=mass(estimates.efob);
  markXp('log-efob',finite(estimates.efob));
  $('log-landing').textContent=finite(estimates.landingUnix)?utc(estimates.landingUnix)+'Z':'—';
  markXp('log-landing',finite(estimates.landingUnix));
  $('log-current').disabled=target<0;
  if($('log-direct-dialog').open)renderDirectState(s);
  if(editing)$('log-record-direct').disabled=!canSend(s,editing.index,editing.snapshot);
  if(visible() && follow && target>=0 && target!==lastTarget){centerRow(target);lastTarget=target;}
  if(editing && editing.key!==key){$('log-record-dialog').close();editing=null;}
}
export function refreshLog() {render();}
function openRecord(index) {
  if(!plan || !rows[index])return;
  selected=index;render();
  const s=state(),record=effectiveRecord(s.records[index]);
  editing={index,key:navlogKey(plan),source:s.source,simulator:s.snapshot?.simulator,snapshot:s.snapshot};
  $('log-record-title').textContent=rows[index].ident;
  $('log-fuel-input-unit').textContent=plan.planned.weightUnit==='kg'?' · T':plan.planned.weightUnit==='lb'?' · klb':'';
  const clockKey=s.source==='real'?'realUnix':'simulatorUnix';
  const unix=record?.[clockKey],anchor=finite(unix)?unix:s.live?.clockUnix ?? plan.planned.times.takeoffUnix ?? plan.planned.times.offBlockUnix;
  $('log-record-date').value=finite(anchor)?new Date(anchor*1000).toISOString().slice(0,10):'';
  $('log-record-time').value=finite(unix)?new Date(unix*1000).toISOString().slice(11,16):'';
  const fuel=kgToPlan(record?.fuelKg,plan.planned.weightUnit);
  $('log-record-fuel').value=finite(fuel)?(fuel/1000).toFixed(3):'';
  for(const id of ['log-record-date','log-record-time'])markXp(id,record?.source==='sensed' && finite(unix));
  markXp('log-record-fuel',record?.source==='sensed' && finite(fuel));
  $('log-record-source').textContent=`${s.source==='real'?'Real time':'Simulator time'} · ${record?record.source==='manual'?'Manual check':'Sensed at waypoint':'No check recorded'}`;
  $('log-record-message').textContent='';
  $('log-record-reset').disabled=!s.records[index]?.manual;
  $('log-record-now').disabled=!s.fresh || s.snapshot.latest.paused || s.snapshot.latest.replay;
  $('log-record-direct').disabled=!canSend(s,index,s.snapshot);
  $('log-record-direct').textContent=`DCT TO ${index+1}. ${rows[index].ident} · EFB only`;
  $('log-record-save').disabled=!!s.route.skipped?.[index];
  $('log-record-dialog').showModal();
}
$('log-rows').addEventListener('click',event=>{
  const node=event.target.closest('.log-row');if(!node)return;
  selected=Number(node.dataset.index);
  if(edit || event.target.closest('[data-log-record]'))openRecord(selected);else render();
});
$('log-rows').addEventListener('keydown',event=>{
  if(event.target.matches('.log-row') && event.key==='Enter'){event.preventDefault();openRecord(Number(event.target.dataset.index));}
});
$('log-edit').onclick=()=>{edit=!edit;render();};
$('log-follow').onclick=()=>{follow=!follow;lastTarget=-1;render();};
$('log-current').onclick=()=>{const target=currentTarget(state());selected=target;centerRow(target);render();};
// A deliberate user scroll pauses auto-follow; the Follow control restores it.
for(const type of ['wheel','touchmove'])$('log-scroll').addEventListener(type,()=>{follow=false;$('log-follow').setAttribute('aria-pressed','false');},{passive:true});
$('log-record-close').onclick=()=>$('log-record-dialog').close();
$('log-record-dialog').addEventListener('close',()=>{editing=null;});
$('log-record-now').onclick=()=>{
  const s=state();
  if(!s.fresh || !editing || s.snapshot.latest.paused || s.snapshot.latest.replay)return;
  if(s.source!==editing.source || s.snapshot?.simulator!==editing.simulator){$('log-record-message').textContent='Source changed. Reopen this check.';return;}
  const unix=s.live?.clockUnix,fuel=kgToPlan(s.snapshot.latest.fuelKg,plan.planned.weightUnit);
  if(finite(unix)){$('log-record-date').value=new Date(unix*1000).toISOString().slice(0,10);$('log-record-time').value=new Date(unix*1000).toISOString().slice(11,16);}
  $('log-record-fuel').value=finite(fuel)?(fuel/1000).toFixed(3):'';
  for(const id of ['log-record-date','log-record-time'])markXp(id,finite(unix));
  markXp('log-record-fuel',finite(fuel));
};
for(const id of ['log-record-date','log-record-time','log-record-fuel'])$(id).addEventListener('input',()=>markXp(id,false));
async function saveRecord(reset=false) {
  if(!editing || saving)return;
  const selected={...editing},s=state();
  if(s.source!==selected.source || s.snapshot?.simulator!==selected.simulator){$('log-record-message').textContent='Source changed. Reopen this check.';return;}
  const time=$('log-record-time').value,date=$('log-record-date').value;
  const timeUnix=time && date?Date.parse(`${date}T${time}Z`)/1000:null;
  const entered=$('log-record-fuel').value;
  const fuelKg=entered===''?null:planToKg(Number(entered)*1000,plan.planned.weightUnit);
  saving=true;$('log-record-save').disabled=true;$('log-record-reset').disabled=true;
  try {
    const response=await fetch('/api/xplane/navlog',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({simulator:selected.simulator,flightKey:selected.key,routeSignature:navlogSignature(plan),index:selected.index,timeSource:selected.source,timeUnix,fuelKg,reset})});
    const result=await response.json();if(!response.ok)throw new Error(result.error);
    if(editing?.key===selected.key && editing?.index===selected.index)$('log-record-dialog').close();
    render();
  } catch(error) {$('log-record-message').textContent=error.message;}
  finally {saving=false;$('log-record-save').disabled=false;if(editing)$('log-record-reset').disabled=!state().records[editing.index]?.manual;}
}
$('log-record-form').onsubmit=event=>{event.preventDefault();saveRecord();};
$('log-record-reset').onclick=()=>saveRecord(true);
function canSend(s,index,opened) {
  return !saving && s.fresh && !directUnavailable(s.snapshot) &&
    s.snapshot.simulator===opened?.simulator && s.route.direct?.id===opened?.navlog?.route?.direct?.id &&
    canDirectTo(rows,index,s.records,s.route,s.snapshot.navlog.progress);
}
async function routeAction(action,index,snapshot=state().snapshot) {
  if(!plan || saving)return;
  saving=true;
  const submitted=plan;
  try {
    await sendRouteAction({plan,flightId,snapshot,action,index});
    if(plan!==submitted)return;
    if($('log-record-dialog').open)$('log-record-dialog').close();
    if($('log-direct-dialog').open)$('log-direct-dialog').close();
    render();
  } catch(error) {
    if(plan!==submitted)return;
    if($('log-direct-dialog').open)$('log-direct-message').textContent=error.message;
    else if($('log-record-dialog').open)$('log-record-message').textContent=error.message;
    else $('log-state').textContent=error.message;
  } finally {saving=false;}
}
$('log-record-direct').onclick=()=>{if(editing)routeAction('direct',editing.index,editing.snapshot);};
$('log-direct-status').onclick=()=>routeAction('resume');
function renderDirectState(s) {
  const select=$('log-direct-target');
  const reason=directUnavailable(s.snapshot) || (!s.fresh?'No live position':'');
  const allowed=select.value!=='' && canSend(s,Number(select.value),directSnapshot);
  $('log-direct-apply').disabled=!allowed;
  $('log-direct-state').textContent=reason || (!select.options.length?'No waypoints ahead':!allowed && !saving?'Route changed · Reopen Direct to':
    `${simulatorLabel(s.snapshot,true)} · FMS unchanged`);
}
$('log-direct-target').onchange=()=>renderDirectState(state());
$('log-direct-open').onclick=()=>{
  const s=state(),select=$('log-direct-target');
  directSnapshot=s.snapshot;
  const options=rows.filter(row=>canDirectTo(rows,row.index,s.records,s.route,s.snapshot?.navlog?.progress));
  select.replaceChildren(...options.map(row=>new Option(`${row.index+1}. ${row.ident}`,String(row.index))));
  const preferred=selected>=0 ? selected : currentTarget(s);
  if(options.some(row=>row.index===preferred))select.value=String(preferred);
  $('log-direct-message').textContent='';renderDirectState(s);$('log-direct-dialog').showModal();
};
$('log-direct-close').onclick=()=>$('log-direct-dialog').close();
$('log-direct-dialog').addEventListener('close',()=>{directSnapshot=null;});
$('log-direct-form').onsubmit=event=>{event.preventDefault();if(!$('log-direct-apply').disabled)routeAction('direct',Number($('log-direct-target').value),directSnapshot);};
// Route actions (including another tablet's edits) are immediate. The rest
// of the log, including time and fuel, keeps its one-second refresh cadence.
document.addEventListener(TELEMETRY_EVENT,()=>{
  if(!visible())return;
  const s=state();
  if(s.snapshot?.navlog?.revision!==lastRevision || currentTarget(s)!==lastActive || s.fresh!==lastFresh)render();
});
setInterval(()=>{if(visible())render();},1000);
