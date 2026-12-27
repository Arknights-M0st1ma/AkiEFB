const finite=Number.isFinite;
export const navlogSource=plan=>[plan?.departure && 'DEP',plan?.modification && 'MAP',plan?.arrival && 'ARR'].filter(Boolean).join(' + ') || 'OFP';
export const navlogKey=plan=>plan?`${plan.flight.airline.callsign ?? plan.flight.number}:${plan.planned.times.offBlockUnix}`:null;
export const navlogSignature=plan=>JSON.stringify((plan?.planned.navlog ?? []).map(f=>[f.ident,f.latitude,f.longitude]));
export const nominationKey=plan=>'akiefb-enroute:'+JSON.stringify([navlogKey(plan),plan?.generatedUnix,navlogSignature(plan)]);
export const effectiveRecord=entry=>entry?{...entry.sensed,...entry.manual,source:entry.manual?'manual':'sensed'}:null;
export function validPosition(point) {
  return finite(point?.latitude) && Math.abs(point.latitude) <= 90 &&
    finite(point.longitude) && Math.abs(point.longitude) <= 180;
}

// An in-progress shortcut can be retargeted. Only its own provisional skips
// can become targets again, never a completed skip or a logged passage.
export function canDirectTo(fixes,index,records={},route={},progress=null) {
  if (!Number.isInteger(index) || index < 0 || !validPosition(fixes[index])) return false;
  const skip = route.skipped?.[index];
  if (skip && (!route.direct?.id || skip.directId !== route.direct.id)) return false;
  const start = route.direct?.fromProgress ?? progress;
  if (finite(start) && index < start - 1e-6) return false;
  return !Object.keys(records).some(i => Number(i) >= index && (records[i]?.sensed || records[i]?.manual));
}

export function nextWaypointIndex(fixes,progress,records={},route={}) {
  const valid=i=>Number.isInteger(i) && i>=0 && i<fixes.length && validPosition(fixes[i]) && !route.skipped?.[i];
  if(valid(route.direct?.targetIndex))return route.direct.targetIndex;
  if(!finite(progress))return null;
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
export function routeDistance(plan, rows = navlogRows(plan)) {
  const first = rows[0];
  return finite(first?.distanceNm) && finite(first.distanceToGoNm) ? first.distanceNm + first.distanceToGoNm : null;
}

// Keep the OFP columns intact. Unchanged legs retain their filed durations and
// burns. Only new legs need an estimate from the original trip averages.
function projectModification(plan, estimate, live, clockKey, base) {
  const { rows } = estimate;
  const { times, fuel = {} } = plan.planned;
  const nm = plan.flight.distanceNm > 0 ? plan.flight.distanceNm
    : routeDistance({ flight: plan.flight, planned: { navlog: plan.filedNavlog } });
  const trip = fuel.trip ?? (finite(fuel.takeoff) && finite(fuel.landing) ? fuel.takeoff - fuel.landing : null);
  const secondsPerNm = nm > 0 && times.enrouteSeconds > 0 ? times.enrouteSeconds / nm : null;
  const burnPerNm = nm > 0 && trip > 0 ? trip / nm : null;
  const off = live?.events?.off?.unix ?? times.estimatedTakeoffUnix ?? base;
  let time = off, elapsed = 0;
  let remaining = fuel.takeoff ?? (finite(fuel.landing) && trip > 0 ? fuel.landing + trip : null);
  let previousFuel = remaining;
  for (const row of rows) {
    const distance = row.distanceNm;
    const filed = !row.revisedLeg;
    const seconds = filed && finite(row.timeLegSeconds) ? row.timeLegSeconds
      : distance === 0 ? 0 : finite(distance) && finite(secondsPerNm) ? distance * secondsPerNm : null;
    const burn = filed && finite(previousFuel) && finite(row.fuelRemaining) && previousFuel >= row.fuelRemaining
      ? previousFuel - row.fuelRemaining : distance === 0 ? 0 : finite(distance) && finite(burnPerNm) ? distance * burnPerNm : null;
    row.routeSeconds = seconds;
    elapsed = finite(elapsed) && finite(seconds) ? elapsed + seconds : null;
    time = row.actual?.[clockKey] ?? (finite(time) && finite(seconds) ? time + seconds : null);
    remaining = row.actualFuel ?? (finite(remaining) && finite(burn) ? remaining - burn : null);
    previousFuel = row.fuelRemaining;
    row.correctedUnix = row.skipped ? null : time;
    row.predictedFuel = row.skipped ? null : remaining;
    row.deltaSeconds = finite(row.correctedUnix) && finite(row.plannedUnix) ? row.correctedUnix - row.plannedUnix : null;
  }
  estimate.landingUnix = time;
  estimate.efob = remaining;
  estimate.remainingNm = routeDistance(plan, rows);
  estimate.remainingSeconds = elapsed;
}

// Work exclusively on the estimated row copies. DIS and cumulative distance
// start at the current aircraft, never at the original point of diversion.
function projectRemaining(plan, estimate, route, live, clockKey, execution) {
  const { snapshot, fresh } = execution ?? {};
  const sample = snapshot?.latest, log = snapshot?.navlog;
  const target = route.direct?.targetIndex ?? log?.targetIndex;
  const { rows } = estimate;
  if (!fresh || !validPosition(sample) || sample.onGround || sample.replay || live?.events?.on || live?.events?.in ||
      !Number.isInteger(target) || !validPosition(rows[target]) || rows[target].skipped) return;

  const { times, weightUnit, fuel } = plan.planned;
  // New procedure points can have a sensed passage but no OFP time/fuel
  // anchor. Keep projecting until a check with a filed comparison takes over.
  const afterDirect = rows[route.holdUntilIndex]?.actual?.direct;
  const projectTime = plan.modification || route.direct || (afterDirect && !finite(estimate.landingUnix));
  const projectFuel = plan.modification || route.direct || (afterDirect && !finite(estimate.efob));
  const now = live?.[clockKey] ?? live?.clockUnix;
  const speed = sample.groundSpeedMps;
  const secondsFor = nm => nm === 0 ? 0 : finite(nm) && finite(speed) && speed > 0 ? nm * 1852 / speed : null;
  const trend = kgToPlan(log?.trendKgPerHour, weightUnit);
  const burnPerSecond = trend > 0 ? trend / 3600
    : fuel?.trip > 0 && times?.enrouteSeconds > 0 ? fuel.trip / times.enrouteSeconds : null;
  let distance = 0, elapsed = 0, remainingFuel = kgToPlan(sample.fuelKg, weightUnit);
  const add = (a, b) => finite(a) && finite(b) ? a + b : null;
  // Use current speed and burn for the shortcut. Keep the OFP durations and
  // fuel differences on unchanged legs, including any final leg to landing.
  function advance(nm, seconds, previous, nextFuel) {
    distance = add(distance, nm);
    elapsed = add(elapsed, seconds);
    const previousFuel = previous?.fuelRemaining;
    const burn = finite(previousFuel) && finite(nextFuel) && previousFuel >= nextFuel
      ? previousFuel - nextFuel
      : seconds === 0 ? 0 : finite(burnPerSecond) && finite(seconds) ? seconds * burnPerSecond : null;
    remainingFuel = finite(remainingFuel) && finite(burn) ? remainingFuel - burn : null;
  }
  let previous;
  for (let i = target; i < rows.length; i++) {
    const row = rows[i];
    if (row.skipped) continue;
    const unchanged = previous && previous.index === i - 1;
    const nm = unchanged ? row.distanceNm : distanceNm(previous ?? sample, row);
    const filed = unchanged && !row.revisedLeg;
    const seconds = filed && finite(row.timeLegSeconds) ? row.timeLegSeconds
      : unchanged && finite(row.routeSeconds) ? row.routeSeconds : secondsFor(nm);
    advance(nm, seconds, filed ? previous : null, row.fuelRemaining);
    row.remainingLegNm = nm;
    row.cumulativeNm = distance;
    row.remainingSeconds = elapsed;
    if (projectTime) {
      row.correctedUnix = row.actual?.[clockKey] ?? add(now, elapsed);
      row.deltaSeconds = finite(row.correctedUnix) && finite(row.plannedUnix) ? row.correctedUnix - row.plannedUnix : null;
    }
    if (projectFuel) row.predictedFuel = row.actualFuel ?? remainingFuel;
    previous = row;
  }
  const tail = previous.distanceToGoNm;
  const filedSeconds = finite(times?.enrouteSeconds) && finite(previous.timeTotalSeconds)
    ? times.enrouteSeconds - previous.timeTotalSeconds : null;
  advance(tail, tail && filedSeconds > 0 ? filedSeconds : secondsFor(tail), previous, fuel?.landing);
  estimate.remainingNm = distance;
  if (projectFuel) estimate.efob = remainingFuel;
  if (projectTime) estimate.landingUnix = add(now, elapsed);
  estimate.remainingSeconds = finite(estimate.landingUnix) && finite(now) ? Math.max(0, estimate.landingUnix - now) : elapsed;
}

export function navlogEstimates(plan,rows,records={},live=null,timeSource='simulator',route={},execution=null) {
  const times=plan?.planned.times ?? {},clockKey=timeSource==='real'?'realUnix':'simulatorUnix';
  const base=times.takeoffUnix ?? (finite(times.offBlockUnix) && finite(times.taxiSeconds)?times.offBlockUnix+times.taxiSeconds:null);
  let timeAnchor=null,fuelAnchor=null;
  let allowOff=true;
  const result=rows.map(row=>{
    if(row.index===route.holdUntilIndex || row.index===route.direct?.targetIndex){timeAnchor=null;fuelAnchor=null;allowOff=false;}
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
  const estimate = { rows: result, efob, landingUnix, remainingNm: null, remainingSeconds: null };
  if (plan?.modification && result.length && !route.direct && !live?.events?.on && !live?.events?.in) {
    projectModification(plan, estimate, live, clockKey, base);
  }
  if (execution) projectRemaining(plan, estimate, route, live, clockKey, execution);
  return estimate;
}
