const finite=Number.isFinite;
export const navlogSource=plan=>plan?.arrival?(plan.departure?'DEP + ARR':'ARR'):plan?.departure?'DEP':'OFP';
export const navlogKey=plan=>plan?`${plan.flight.airline.callsign ?? plan.flight.number}:${plan.planned.times.offBlockUnix}`:null;
export const navlogSignature=plan=>JSON.stringify((plan?.planned.navlog ?? []).map(f=>[f.ident,f.latitude,f.longitude]));
export const nominationKey=plan=>'akiefb-enroute:'+JSON.stringify([navlogKey(plan),plan?.generatedUnix,navlogSignature(plan)]);
export const effectiveRecord=entry=>entry?{...entry.sensed,...entry.manual,source:entry.manual?'manual':'sensed'}:null;
export function nextWaypointIndex(fixes,progress,records={},route={}) {
  if(!finite(progress))return null;
  const valid=i=>Number.isInteger(i) && i>=0 && i<fixes.length && [fixes[i].latitude,fixes[i].longitude].every(finite) && !route.skipped?.[i];
  if(valid(route.direct?.targetIndex))return route.direct.targetIndex;
  for(let i=Math.max(0,Math.ceil(progress-1e-8));i<fixes.length;i++) {
    if(!valid(i))continue;
    // A capture inside the approach radius does not mean the fix is already behind us.
    if(records[i] && progress>=i-1e-6)continue;
    return i;
  }
  return null;
}
export function distanceNm(a,b) {
  if(![a?.latitude,a?.longitude,b?.latitude,b?.longitude].every(finite))return null;
  const rad=x=>x*Math.PI/180;
  const h=Math.sin(rad(b.latitude-a.latitude)/2)**2+Math.cos(rad(a.latitude))*Math.cos(rad(b.latitude))*Math.sin(rad(b.longitude-a.longitude)/2)**2;
  return 3440.065*2*Math.asin(Math.sqrt(Math.min(1,h)));
}
export const kgToPlan=(kg,unit)=>finite(kg)?unit==='kg'?kg:unit==='lb'?kg/.45359237:null:null;
export const planToKg=(value,unit)=>finite(value)?unit==='kg'?value:unit==='lb'?value*.45359237:null:null;
export function coordinate(value,latitude) {
  if(!finite(value))return '—';
  const total=Math.round(Math.abs(value)*600),degrees=Math.floor(total/600),minutes=(total%600)/10;
  return `${latitude?(value<0?'S':'N'):(value<0?'W':'E')}${String(degrees).padStart(latitude?2:3,'0')} ${minutes.toFixed(1).padStart(4,'0')}`;
}
export function actualNavlogValues(row,latest,fresh,targetIndex,unit) {
  const live=fresh && row.index===targetIndex && !row.skipped && !row.actual;
  const actual=row.actual;
  const gs=actual?.groundSpeedMps ?? (live?latest?.groundSpeedMps:null);
  const tas=actual?.trueAirspeedKt ?? (live?latest?.trueAirspeedKt:null);
  const fuel=actual?.fuelKg ?? (live?latest?.fuelKg:null);
  const weight=actual?.massKg ?? (live?latest?.totalMassKg:null);
  return {fuel:kgToPlan(fuel,unit),weight:kgToPlan(weight,unit),gsKt:finite(gs)?gs*3600/1852:null,tasKt:finite(tas)?tas:null,basis:actual?actual.source==='manual'?'MAN':'ACT':live?'LIVE':''};
}
export function navlogRows(plan) {
  const fixes=plan?.planned.navlog ?? [];
  let previous=plan?.flight?{latitude:plan.flight.originLatitude,longitude:plan.flight.originLongitude}:null;
  const rows=fixes.map((fix,index)=>{
    const distance=finite(fix.distanceNm)?fix.distanceNm:distanceNm(previous,fix);
    const priorTime=index?fixes[index-1].timeTotalSeconds:0;
    const legSeconds=finite(fix.timeLegSeconds)?fix.timeLegSeconds:!fix.revisedLeg && finite(fix.timeTotalSeconds) && finite(priorTime)?Math.max(0,fix.timeTotalSeconds-priorTime):null;
    previous=fix;
    return {...fix,index,distanceNm:distance,timeLegSeconds:legSeconds};
  });
  let remaining=plan?.arrival?.rwy?0:distanceNm(rows.at(-1),plan?.flight?{latitude:plan.flight.destinationLatitude,longitude:plan.flight.destinationLongitude}:null);
  for(let i=rows.length-1;i>=0;i--) {
    rows[i].distanceToGoNm=remaining;
    remaining=finite(remaining) && finite(rows[i].distanceNm)?remaining+rows[i].distanceNm:null;
  }
  return rows;
}
export function navlogEstimates(plan,rows,records={},live=null,timeSource='simulator',route={}) {
  const times=plan?.planned.times ?? {},clockKey=timeSource==='real'?'realUnix':'simulatorUnix';
  const base=times.takeoffUnix ?? (finite(times.offBlockUnix) && finite(times.taxiSeconds)?times.offBlockUnix+times.taxiSeconds:null);
  let timeAnchor=null,fuelAnchor=null;
  let allowOff=true;
  const result=rows.map(row=>{
    if(row.index===route.holdUntilIndex){timeAnchor=null;fuelAnchor=null;allowOff=false;}
    const skipped=!!route.skipped?.[row.index];
    const actual=effectiveRecord(records[row.index]);
    const plannedUnix=finite(base) && finite(row.timeTotalSeconds)?base+row.timeTotalSeconds:null;
    if(finite(actual?.[clockKey]) && finite(row.timeTotalSeconds))timeAnchor={unix:actual[clockKey],seconds:row.timeTotalSeconds};
    const actualFuel=kgToPlan(actual?.fuelKg,plan?.planned.weightUnit);
    if(finite(actualFuel) && finite(row.fuelRemaining))fuelAnchor={fuel:actualFuel,planned:row.fuelRemaining};
    const off=live?.events?.off;
    let correctedUnix=skipped?null:finite(actual?.[clockKey])?actual[clockKey]:timeAnchor && finite(row.timeTotalSeconds)?timeAnchor.unix+row.timeTotalSeconds-timeAnchor.seconds:allowOff && finite(off?.unix) && finite(row.timeTotalSeconds)?off.unix+row.timeTotalSeconds:null;
    const predictedFuel=skipped?null:finite(actualFuel)?actualFuel:fuelAnchor && finite(row.fuelRemaining)?fuelAnchor.fuel-(fuelAnchor.planned-row.fuelRemaining):null;
    return {...row,actual,actualFuel,skipped,plannedUnix,correctedUnix,predictedFuel,deltaSeconds:finite(correctedUnix) && finite(plannedUnix)?correctedUnix-plannedUnix:null};
  });
  const landing=plan?.planned.fuel?.landing;
  const efob=fuelAnchor && finite(landing)?fuelAnchor.fuel-(fuelAnchor.planned-landing):null;
  const landingUnix=timeAnchor && finite(times.enrouteSeconds)?timeAnchor.unix+times.enrouteSeconds-timeAnchor.seconds:null;
  return {rows:result,efob,landingUnix};
}
