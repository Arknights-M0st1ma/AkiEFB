import { randomUUID } from 'node:crypto';
import { routeProgress } from '../public/route-progress.js';
import { canDirectTo, distanceNm, navlogKey, navlogSignature, nextWaypointIndex, validPosition } from '../public/navlog-model.js';
import { withProcedures } from '../public/navlog-procedures.js';
import { remapNavlog } from './navlog-procedures.mjs';
const finite=Number.isFinite;
const DEG_TO_RAD=Math.PI/180;
const G_MPS2=9.80665;
const FLYBY_BANK_RAD=22*DEG_TO_RAD;
const FLYBY_MAX_RADIUS_NM=8;

// Project geographic coordinates into a local NM frame centered at `origin` (x = east, y = north).
function localNm(origin, point) {
  const dLon=((point.longitude-origin.longitude+540)%360)-180;
  return [
    dLon*60*Math.cos(origin.latitude*DEG_TO_RAD),
    (point.latitude-origin.latitude)*60,
  ];
}

// Compute fly-by turn capture geometry for a route waypoint given its predecessor and successor.
// Standard ARINC 424 fly-by turns begin before the fix and cut inside the corner; a fixed 1 NM
// capture radius misses sharp turns (e.g., 90 deg at 250-450 kt) and falsely marks the fix skipped.
function flybyPassFraction(prevPos, currPos, fix, beforeFix, afterFix, groundSpeedMps) {
  if (!beforeFix || !afterFix) return null;
  if (![beforeFix.latitude, beforeFix.longitude, afterFix.latitude, afterFix.longitude].every(finite)) return null;
  const [bx, by] = localNm(fix, beforeFix);
  const [ax, ay] = localNm(fix, afterFix);
  const inLen = Math.hypot(bx, by);
  const outLen = Math.hypot(ax, ay);
  if (inLen < 0.2 || outLen < 0.2) return null;
  // Unit inbound vector (from beforeFix -> fix) and unit outbound vector (from fix -> afterFix).
  const inUx = -bx / inLen, inUy = -by / inLen;
  const outUx = ax / outLen, outUy = ay / outLen;
  const cosTurn = Math.max(-1, Math.min(1, inUx * outUx + inUy * outUy));
  const turnRad = Math.acos(cosTurn);
  // Straight or near-straight legs use the standard 1 NM capture radius.
  if (turnRad < 15 * DEG_TO_RAD || turnRad > 165 * DEG_TO_RAD) return null;

  // Forward direction along the turn bisector normal: inbound -> outbound.
  const fwdX = inUx + outUx, fwdY = inUy + outUy;
  const fwdLen = Math.hypot(fwdX, fwdY);
  if (fwdLen < 1e-6) return null;
  const fnX = fwdX / fwdLen, fnY = fwdY / fwdLen;

  // Inside-of-turn direction points from fix into the interior of the corner (toward beforeFix & afterFix).
  const inCornerX = bx / inLen + ax / outLen;
  const inCornerY = by / inLen + ay / outLen;
  const inCornerLen = Math.hypot(inCornerX, inCornerY);
  if (inCornerLen < 1e-6) return null;
  const icX = inCornerX / inCornerLen, icY = inCornerY / inCornerLen;

  const [px, py] = localNm(fix, prevPos);
  const [sx, sy] = localNm(fix, currPos);
  const pAlong = px * fnX + py * fnY;
  const sAlong = sx * fnX + sy * fnY;
  // Must cross the turn bisector plane in the forward direction (inbound side -> outbound side).
  if (pAlong > 0 || sAlong <= 0 || sAlong <= pAlong) return null;
  const t = -pAlong / (sAlong - pAlong);
  const cx = px + (sx - px) * t;
  const cy = py + (sy - py) * t;
  const crossDistNm = Math.hypot(cx, cy);
  // Must cut on the inside of the turn (not flying past on the outside).
  const insideDot = cx * icX + cy * icY;
  if (insideDot <= 0) return null;

  // Turn-radius-derived fly-by CPA distance: R * (1/cos(turn/2) - 1), with realistic FMS rollout margin.
  const speedMps = finite(groundSpeedMps) && groundSpeedMps > 30 ? groundSpeedMps : 130; // ~250 kt fallback
  const turnRadiusNm = (speedMps * speedMps) / (G_MPS2 * Math.tan(FLYBY_BANK_RAD) * 1852);
  const clampedHalf = Math.min(turnRad / 2, 67.5 * DEG_TO_RAD);
  const expectedCpaNm = turnRadiusNm * (1 / Math.cos(clampedHalf) - 1);
  const minLegNm = Math.min(inLen, outLen);
  const captureRadiusNm = Math.min(
    FLYBY_MAX_RADIUS_NM,
    0.55 * minLegNm,
    Math.max(1.5, 1.8 * expectedCpaNm + 1.2),
  );
  return crossDistNm <= captureRadiusNm ? t : null;
}

export class NavlogRecorder {
  constructor(plan,saved=null,onChange=()=>{}) {
    this.plan=plan;this.key=navlogKey(plan);
    this.ofpSignature=navlogSignature(plan);
    if(saved?.departure || saved?.arrival || saved?.modification) {
      const valid=entry=>!entry || Array.isArray(entry.fixes) &&
        entry.fixes.every(f=>f?.ident && validPosition(f));
      if(saved.ofpSignature!==this.ofpSignature || !valid(saved.departure) || !valid(saved.arrival) ||
        !valid(saved.modification) || saved.modification && typeof saved.modification.text!=='string' ||
        navlogSignature(withProcedures(plan,saved.departure,saved.arrival,saved.modification))!==saved.signature)saved=null;
    }
    this.setRoute(saved?.departure ?? null,saved?.arrival ?? null,saved?.modification ?? null);
    this.records=saved?.signature===this.signature?saved.records ?? {}:{};
    this.route=saved?.signature===this.signature?saved.route ?? {skipped:{}}:{skipped:{}};
    this.route.skipped ??= {};
    this.revision=0;this.onChange=onChange;this.previous=null;this.samples=[];this.trendKgPerHour=null;this.progress=null;
    const d=this.route.direct;
    if(d && (!validPosition(d) || !Number.isInteger(d.targetIndex) || !validPosition(this.fixes[d.targetIndex]) ||
      !Number.isInteger(d.fromIndex) || d.fromIndex<0 || d.fromIndex>d.targetIndex ||
      !finite(d.fromProgress) || !d.id))this.cancelDirect(false);
  }
  setRoute(departure,arrival=this.arrival,modification=this.modification) {
    const plan=withProcedures(this.plan,departure,arrival,modification);
    const fixes=plan.planned.navlog ?? [];
    const signature=navlogSignature(plan);
    if(this.fixes && this.signature!==signature) {
      if(modification && signature.length>50000)throw new Error('Route too long for LOG');
      const {records,route}=remapNavlog(this.fixes,fixes,this.records,this.route,arrival!==this.arrival || modification!==this.modification);
      this.records=records;this.route=route;
      this.previous=null;this.progress=null;this.projectedProgress=null;this.lastObservedIndex=null;
    }
    this.modification=modification;
    this.departure=departure;this.arrival=arrival;this.fixes=fixes;this.signature=signature;
    this.points=this.fixes.map((f,index)=>({lat:f.latitude,lon:f.longitude,index})).filter(p=>validPosition(fixes[p.index]));
    const origin={latitude:plan.flight.originLatitude,longitude:plan.flight.originLongitude};
    if(this.points.length && validPosition(origin) && distanceNm(origin,{latitude:this.points[0].lat,longitude:this.points[0].lon})>.001)this.points.unshift({lat:origin.latitude,lon:origin.longitude,index:-1});
  }
  export() {
    return {signature:this.signature,records:this.records,route:this.route,
      ...((this.departure || this.arrival || this.modification) && {ofpSignature:this.ofpSignature}),
      ...(this.modification && {modification:this.modification}),
      ...(this.departure && {departure:this.departure}),...(this.arrival && {arrival:this.arrival})};
  }
  changed() {this.revision++;this.onChange(this.export());}
  gap() {this.previous=null;this.samples=[];this.trendKgPerHour=null;this.progress=null;this.lastObservedIndex=null;}
  result() {
    const targetIndex=nextWaypointIndex(this.fixes,this.progress,this.records,this.route);
    return {flightKey:this.key,signature:this.signature,departure:this.departure,arrival:this.arrival,modification:this.modification,
      records:this.records,route:this.route,targetIndex,revision:this.revision,progress:this.progress,trendKgPerHour:this.trendKgPerHour};
  }
  update(s,clock) {
    if(s.replay || !validPosition(s) || ![s.simTimeSec,s.fuelKg].every(finite)) {this.gap();return;}
    const direct=this.route.direct;
    if(direct) {
      const target=this.fixes[direct.targetIndex];
      const fraction=routeProgress([{lat:direct.latitude,lon:direct.longitude},{lat:target.latitude,lon:target.longitude}],s);
      if(fraction!=null)this.progress=direct.fromProgress+(direct.targetIndex-direct.fromProgress)*fraction;
    } else {
      // Once a rejoin fix has actually been captured, crossing the old route
      // must not project us onto a skipped leg. Keep the original fix indexes.
      const anchor=this.route.holdUntilIndex;
      if(this.records[anchor]?.sensed && this.points[0]?.index<anchor) {
        this.points=this.points.filter(point=>point.index>=anchor);
        this.projectedProgress=null;
      }
      const rawProgress=routeProgress(this.points,s,this.projectedProgress);
      this.projectedProgress=rawProgress;
      if(rawProgress!=null) {
        const from=Math.floor(rawProgress),to=Math.min(this.points.length-1,from+1);
        this.progress=this.points[from].index+(this.points[to].index-this.points[from].index)*(rawProgress-from);
      }
    }
    if(s.paused){this.previous=null;this.samples=[];this.trendKgPerHour=null;this.lastObservedIndex=null;return;}
    const current={...s,simulatorUnix:clock.simulatorUnix,realUnix:clock.realUnix};
    const prev=this.previous;this.previous=current;
    if(!prev)return;
    const dt=s.simTimeSec-prev.simTimeSec,wall=(s.receivedAtMs-prev.receivedAtMs)/1000;
    if(dt===0){this.previous=prev;return;}
    const moved=distanceNm(prev,s);
    if(dt<=0 || dt>30 || finite(wall) && (wall>10 || wall<0) || moved>Math.max(2,Math.max(s.groundSpeedMps,prev.groundSpeedMps)*dt*3/1852)) {
      this.samples=[];this.trendKgPerHour=null;this.lastObservedIndex=null;return;
    }
    if(s.onGround || s.fuelKg>prev.fuelKg+5) {this.samples=[];this.trendKgPerHour=null;}
    else {
      this.samples.push(current);
      while(this.samples.length>1 && s.simTimeSec-this.samples[0].simTimeSec>120)this.samples.shift();
      const first=this.samples[0],seconds=s.simTimeSec-first.simTimeSec;
      this.trendKgPerHour=seconds>=15 && first.fuelKg>=s.fuelKg?(first.fuelKg-s.fuelKg)*3600/seconds:null;
    }
    if(s.onGround || prev.onGround){this.lastObservedIndex=null;return;}
    if(moved<.001)return;
    const sampleLeg=[{lat:prev.latitude,lon:prev.longitude},{lat:s.latitude,lon:s.longitude}];
    let dirty=false;
    this.fixes.forEach((fix,index)=>{
      const skip=this.route.skipped[index];
      const pending=direct && skip?.directId===direct.id;
      if(direct ? !pending && index!==direct.targetIndex : finite(this.progress) && index>Math.ceil(this.progress))return;
      if(skip && !pending || this.records[index]?.sensed || !validPosition(fix))return;
      if(pending && distanceNm(s,fix)>moved+1)return;
      const fraction=routeProgress(sampleLeg,{latitude:fix.latitude,longitude:fix.longitude});
      if(fraction==null)return;
      const lonDelta=((s.longitude-prev.longitude+540)%360)-180;
      const projected={latitude:prev.latitude+(s.latitude-prev.latitude)*fraction,longitude:prev.longitude+lonDelta*fraction};
      // Normal LOG capture can start inside 0.5 NM. A shortcut must not
      // complete that early: wait for passage, contact or an observed fly-by.
      const passed=fraction<.999 && distanceNm(projected,fix)<=1 &&
        (!direct || fraction>0 || distanceNm(prev,fix)<=.01);
      const entered=distanceNm(s,fix)<=(direct ? .01 : .5) && distanceNm(prev,fix)>distanceNm(s,fix);
      if(pending) {
        // Flying over an omitted point does not create an ATA. Commit that
        // part of the shortcut so a later cancel cannot bring it forward.
        if(!entered && !passed)return;
        for(let i=direct.fromIndex;i<=index;i++) {
          const entry=this.route.skipped[i];
          if(entry?.directId===direct.id)delete entry.directId;
        }
        direct.fromIndex=index+1;
        dirty=true;
        return;
      }
      let flybyT=null;
      if(!passed && !entered) {
        const beforeFix=direct ?? (index>0
          ? this.fixes[index-1]
          : {latitude:this.plan.flight?.originLatitude,longitude:this.plan.flight?.originLongitude});
        const afterFix=index+1<this.fixes.length
          ? this.fixes[index+1]
          : {latitude:this.plan.flight?.destinationLatitude,longitude:this.plan.flight?.destinationLongitude};
        const gs=finite(s.groundSpeedMps) && finite(prev.groundSpeedMps)
          ? (s.groundSpeedMps+prev.groundSpeedMps)/2
          : (s.groundSpeedMps ?? prev.groundSpeedMps);
        flybyT=flybyPassFraction(prev,s,fix,beforeFix,afterFix,gs);
      }
      if(!passed && !entered && flybyT==null)return;
      const t=passed?fraction:flybyT!=null?flybyT:1;
      const interpolate=key=>finite(prev[key]) && finite(current[key])?prev[key]+(current[key]-prev[key])*t:null;
      this.records[index]={...this.records[index],sensed:{simulatorUnix:interpolate('simulatorUnix'),realUnix:interpolate('realUnix'),fuelKg:interpolate('fuelKg'),groundSpeedMps:interpolate('groundSpeedMps'),trueAirspeedKt:interpolate('trueAirspeedKt'),massKg:interpolate('totalMassKg'),recordedAtMs:s.receivedAtMs}};
      if(this.lastObservedIndex!=null && index>this.lastObservedIndex+1) {
        for(let i=this.lastObservedIndex+1;i<index;i++)if(!this.records[i] && !this.route.skipped[i])this.route.skipped[i]={reason:'bypassed',recordedAtMs:s.receivedAtMs};
        this.route.holdUntilIndex=index;
      }
      this.lastObservedIndex=index;
      if(direct) {
        this.records[index].sensed.direct=true;
        this.route.direct=null;
        this.progress=index;
        this.projectedProgress=null;
      }
      dirty=true;
    });
    if(dirty)this.changed();
  }
  directTo(index,s) {
    if(!validPosition(s) || s.onGround || s.paused || s.replay)throw new Error('Set Direct to while airborne with pause and replay disabled');
    if(!canDirectTo(this.fixes,index,this.records,this.route,this.progress))throw new Error('Select a waypoint ahead that has not been passed');
    if(this.route.direct?.targetIndex===index)return;
    const passed=Object.keys(this.records).map(Number).filter(i=>this.records[i]?.sensed || this.records[i]?.manual);
    const last=passed.length?Math.max(...passed):-1;
    this.cancelDirect(false);
    const fromIndex=last+1,id=randomUUID();
    const previousHoldUntilIndex=this.route.holdUntilIndex;
    this.route.direct={id,targetIndex:index,fromIndex,fromProgress:Math.min(index,this.progress ?? fromIndex),latitude:s.latitude,longitude:s.longitude,previousHoldUntilIndex};
    for(let i=fromIndex;i<index;i++)if(!this.records[i])this.route.skipped[i]??={reason:'direct',directId:id,recordedAtMs:s.receivedAtMs};
    this.route.holdUntilIndex=index;this.changed();
  }
  cancelDirect(notify=true) {
    const direct=this.route.direct;if(!direct)return;
    for(const [index,skip] of Object.entries(this.route.skipped))if(direct.id && skip.directId===direct.id)delete this.route.skipped[index];
    if(finite(this.progress))this.progress=Math.max(direct.fromProgress,direct.fromIndex-1);
    this.route.holdUntilIndex=direct.previousHoldUntilIndex;this.route.direct=null;
    if(notify)this.changed();
  }
  edit({index,timeSource,timeUnix,fuelKg,reset=false}) {
    if(!Number.isInteger(index) || index<0 || index>=this.fixes.length)throw new Error('Invalid waypoint');
    const entry=this.records[index] ?? {};
    if(reset) {
      if(!entry.manual)return;
      if(entry.sensed)this.records[index]={sensed:entry.sensed};else delete this.records[index];
    } else {
      if(this.route.skipped?.[index])throw new Error('This waypoint was skipped. Cancel the current Direct to first.');
      if(!['simulator','real'].includes(timeSource))throw new Error('Invalid time source');
      if(timeUnix!==null && (!finite(timeUnix) || timeUnix<0 || timeUnix>4102444800))throw new Error('Invalid UTC time');
      if(fuelKg!==null && (!finite(fuelKg) || fuelKg<0 || fuelKg>1000000))throw new Error('Invalid fuel quantity');
      if(timeUnix==null && fuelKg==null)throw new Error('Enter a time or fuel quantity');
      this.records[index]={...entry,manual:{...entry.manual,[timeSource==='real'?'realUnix':'simulatorUnix']:timeUnix,fuelKg,recordedAtMs:Date.now()}};
    }
    this.changed();
  }
}
