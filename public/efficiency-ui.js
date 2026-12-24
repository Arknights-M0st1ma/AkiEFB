import { renderLive } from '/live-ui.js';
import { markXp, simulatorLabel } from '/data-source.js';
import { withRouteSummary } from '/route-summary.js';
const $ = id => document.getElementById(id);
let plan=null, pilotId=null, snapshot=null, streamLive=false, message='';
const key = () => plan ? `${plan.flight.airline.callsign ?? plan.flight.number}:${plan.planned.times.offBlockUnix}` : null;
let flightId, summary;
export function setEfficiencyPlan(p,id,flight) { plan=p;pilotId=id;flightId=flight;summary=null;render(); }
const format = (v,d=1) => v==null ? '—' : `${v>0?'+':''}${v.toFixed(d)}`;
const value = (v,unit) => v==null ? '—' : `${v.toFixed(1)} ${unit}`;
function render() {
  const { snapshot: display, fresh } = currentLive();
  renderLive(plan,display,fresh);
  if(snapshot && !$('time-source').disabled)$('time-source').value=snapshot.timeSource ?? 'simulator';
  const e=snapshot?.efficiency?.flightKey===key() ? snapshot.efficiency : null;
  const trip=plan?.planned.fuel.trip;
  const ofpTrip=trip!=null && ['kg','lb'].includes(plan?.planned.weightUnit) ? trip*(plan.planned.weightUnit==='lb' ? .45359237 : 1) : null;
  const ready=fresh && e && !e.invalidReason;
  const label=!streamLive?'Bridge offline':snapshot?.connection==='connected'?(fresh?'Connected':'Stale'):snapshot?.connection==='error'?'Connection failed':snapshot?.connection==='connecting'?'Connecting':'Offline';
  $('efficiency-state').textContent=`${simulatorLabel(snapshot,true)} · ${ready?e.phase:label}`;
  markXp('efficiency-state',ready);
  for(const [id,n,d] of [['taxi-extra',ready?e.taxiExtraMinutes:null,1],['fuel-delta',ready?e.fuelDeltaKg:null,0],['asma-extra',ready?e.asmaExtraMinutes:null,1]]) {
    $(id).textContent=format(n,d);$(id).dataset.sign=n==null?'empty':n>0?'positive':'negative';
    markXp(id,n!=null);
  }
  $('xp-state').textContent=message || snapshot?.error || e?.invalidReason || `${label} · ${snapshot?.transport || 'Auto'}${e?' · '+e.phase:''}`;
  const rows=[['Flight',plan?.flight.airline.callsign || '—'],['Taxi out',value(ready?e.taxiMinutes:null,'min')],['Taxi / OFP Δ',`${format(ready?e.taxiPlanDeltaMinutes:null)} min`],['ASMA · 40 NM',value(ready?e.asmaMinutes:null,'min')],['Airborne fuel used',value(ready?e.actualTripKg:null,'kg')],['OFP Trip',value(ofpTrip,'kg')],['OUT source',e?.events.out?.source==='manual'?'Manual':e?.events.out?'Movement (inferred)':'—'],['Reference',e?.references.source || '—']];
  if(e?.fuelInvalid)rows.push(['Fuel status','Fuel increased. Fuel deviation is unavailable.']);
  const measured=new Set(['Taxi out','Taxi / OFP Δ','ASMA · 40 NM','Airborne fuel used']);
  $('efficiency-details').replaceChildren(...rows.flatMap(([a,b])=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=a;dd.textContent=b;markXp(dd,ready && measured.has(a) && !b.startsWith('—'));return[dt,dd];}));
  $('efficiency-start').disabled=!fresh || !plan;
  $('efficiency-out').disabled=!ready || !snapshot.latest.onGround || snapshot.latest.paused || snapshot.latest.replay || !!e.events.takeoff;
  const local=snapshot?.simulator==='msfs2024';
  for(const id of ['xp-host','xp-port']) {
    $(id).disabled=local;$(id).parentElement.hidden=local;
  }
  const status=document.querySelector('.sim-status');status.title=`${simulatorLabel(snapshot)} · ${label}`;status.dataset.connected=String(fresh);
}
async function action(path,body={}) {
  message='';
  try {const r=await fetch(`/api/xplane/${path}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({simulator:snapshot?.simulator,...body})});const data=await r.json();if(!r.ok)throw new Error(data.error);snapshot=data;}catch(e){message=e.message;} render();
}
$('time-source').onchange=async()=>{
  const control=$('time-source');control.disabled=true;
  $('time-source-state').textContent='Saving…';
  try {
    const response=await fetch('/api/xplane/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({timeSource:control.value})});
    const data=await response.json();if(!response.ok)throw new Error(data.error);
    snapshot=data;$('time-source-state').textContent='Saved';
  } catch(e) {$('time-source-state').textContent=e.message;}
  finally {control.disabled=false;render();}
};
// The DASH Efficiency card is a readout only: nothing on it responds to a click or a key.
$('efficiency-close').onclick=()=>$('efficiency-dialog').close();
$('xp-connect-form').onsubmit=e=>{e.preventDefault();action('connect',$('xp-host').disabled?{}:{host:$('xp-host').value.trim(),port:Number($('xp-port').value)});};
$('xp-disconnect').onclick=()=>action('disconnect');
$('efficiency-start-form').onsubmit=e=>{e.preventDefault();const minutes=id=>$(id).value===''?null:Number($(id).value);action('start',{pilotId,flightKey:key(),references:{taxiMinutes:minutes('taxi-reference'),asmaMinutes:minutes('asma-reference'),source:$('reference-source').value}});};
$('efficiency-out').onclick=()=>action('out');
const events=new EventSource('/api/xplane/events?client=efb');
export const TELEMETRY_EVENT = 'akiefb:telemetry';
function renderTelemetry() {
  render();
  document.dispatchEvent(new Event(TELEMETRY_EVENT));
}
events.onmessage=e=>{snapshot=JSON.parse(e.data);streamLive=true;renderTelemetry();};
events.onerror=()=>{streamLive=false;renderTelemetry();};
setInterval(renderTelemetry,2000);

// Read-only access for sibling pages that need the same telemetry without a second stream.
export function currentLive() {
  const fresh = streamLive && snapshot?.connection==='connected' && Date.now()-(snapshot.latest?.receivedAtMs ?? 0)<5000;
  if (!fresh) {
    summary = null;
    return { snapshot, fresh };
  }
  // A new bridge message replaces the snapshot. Reuse its predictions across
  // the page listeners and discard them immediately when telemetry goes stale.
  if (summary?.raw !== snapshot) summary = { raw: snapshot, display: withRouteSummary(plan, flightId, snapshot, fresh) };
  return { snapshot: summary.display, fresh };
}

export function applyLiveSnapshot(next) {
  if (!next || typeof next !== 'object') return;
  snapshot = next;
  renderTelemetry();
}
