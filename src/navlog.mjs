import { routeProgress } from '../public/route-progress.js';
import { distanceNm, navlogKey, navlogSignature, nextWaypointIndex } from '../public/navlog-model.js';
const finite=Number.isFinite;

export class NavlogRecorder {
  constructor(plan,saved=null,onChange=()=>{}) {
    this.plan=plan;this.key=navlogKey(plan);this.fixes=plan.planned.navlog ?? [];
    this.signature=navlogSignature(plan);
    this.records=saved?.signature===this.signature?saved.records ?? {}:{};
    this.route=saved?.signature===this.signature?saved.route ?? {skipped:{}}:{skipped:{}};
    this.revision=0;this.onChange=onChange;this.previous=null;this.samples=[];this.trendKgPerHour=null;this.progress=null;
    this.points=this.fixes.map((f,index)=>({lat:f.latitude,lon:f.longitude,index})).filter(p=>[p.lat,p.lon].every(finite));
    const origin={latitude:plan.flight.originLatitude,longitude:plan.flight.originLongitude};
    if(this.points.length && [origin.latitude,origin.longitude].every(finite) && distanceNm(origin,{latitude:this.points[0].lat,longitude:this.points[0].lon})>.001)this.points.unshift({lat:origin.latitude,lon:origin.longitude,index:-1});
  }
  export() {return {signature:this.signature,records:this.records,route:this.route};}
  changed() {this.revision++;this.onChange(this.export());}
  gap() {this.previous=null;this.samples=[];this.trendKgPerHour=null;this.progress=null;this.lastObservedIndex=null;}
  result() {
    const targetIndex=nextWaypointIndex(this.fixes,this.progress,this.records,this.route);
    return {flightKey:this.key,signature:this.signature,records:this.records,route:this.route,targetIndex,revision:this.revision,progress:this.progress,trendKgPerHour:this.trendKgPerHour};
  }
  update(s,clock) {
    if(s.replay || ![s.latitude,s.longitude,s.simTimeSec,s.fuelKg].every(finite)) {this.gap();return;}
    const rawProgress=routeProgress(this.points,s,this.projectedProgress);
    this.projectedProgress=rawProgress;
    if(rawProgress!=null) {
      const from=Math.floor(rawProgress),to=Math.min(this.points.length-1,from+1);
      this.progress=this.points[from].index+(this.points[to].index-this.points[from].index)*(rawProgress-from);
    }
    const direct=this.route.direct;
    if(direct) {
      const target=this.fixes[direct.targetIndex];
      const fraction=routeProgress([{lat:direct.latitude,lon:direct.longitude},{lat:target.latitude,lon:target.longitude}],s);
      if(fraction!=null)this.progress=direct.fromProgress+(direct.targetIndex-direct.fromProgress)*fraction;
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
      if(direct && index!==direct.targetIndex || !direct && finite(this.progress) && index>Math.ceil(this.progress))return;
      if(this.route.skipped?.[index] || this.records[index]?.sensed || ![fix.latitude,fix.longitude].every(finite))return;
      const fraction=routeProgress(sampleLeg,{latitude:fix.latitude,longitude:fix.longitude});
      if(fraction==null)return;
      const lonDelta=((s.longitude-prev.longitude+540)%360)-180;
      const projected={latitude:prev.latitude+(s.latitude-prev.latitude)*fraction,longitude:prev.longitude+lonDelta*fraction};
      // Require an observed pass close to the fix, or entry into a 0.5 NM capture radius.
      const passed=fraction<.999 && distanceNm(projected,fix)<=1;
      const entered=distanceNm(s,fix)<=.5 && distanceNm(prev,fix)>distanceNm(s,fix);
      if(!passed && !entered)return;
      const t=passed?fraction:1;
      const interpolate=key=>finite(prev[key]) && finite(current[key])?prev[key]+(current[key]-prev[key])*t:null;
      this.records[index]={...this.records[index],sensed:{simulatorUnix:interpolate('simulatorUnix'),realUnix:interpolate('realUnix'),fuelKg:interpolate('fuelKg'),groundSpeedMps:interpolate('groundSpeedMps'),trueAirspeedKt:interpolate('trueAirspeedKt'),massKg:interpolate('totalMassKg'),recordedAtMs:s.receivedAtMs}};
      if(this.lastObservedIndex!=null && index>this.lastObservedIndex+1) {
        for(let i=this.lastObservedIndex+1;i<index;i++)if(!this.records[i] && !this.route.skipped[i])this.route.skipped[i]={reason:'bypassed',recordedAtMs:s.receivedAtMs};
        this.route.holdUntilIndex=index;
      }
      this.lastObservedIndex=index;
      if(this.route.direct?.targetIndex===index)this.route.direct=null;
      dirty=true;
    });
    if(dirty)this.changed();
  }
  directTo(index,s) {
    if(!Number.isInteger(index) || index<0 || index>=this.fixes.length || ![this.fixes[index].latitude,this.fixes[index].longitude].every(finite))throw new Error('Invalid direct-to target');
    if(!s || s.onGround || s.paused || s.replay || ![s.latitude,s.longitude].every(finite))throw new Error('Set Direct to while airborne with pause and replay disabled');
    const passed=Object.keys(this.records).map(Number).filter(i=>this.records[i]?.sensed || this.records[i]?.manual);
    const last=passed.length?Math.max(...passed):-1;
    if(index<=last)throw new Error('Select a waypoint ahead that has not been passed');
    const fromIndex=last+1,id=`${s.receivedAtMs}:${this.revision}`;
    if(index<fromIndex)throw new Error('Select a waypoint ahead of the current position');
    this.cancelDirect(false);
    const previousHoldUntilIndex=this.route.holdUntilIndex;
    this.route.direct={id,targetIndex:index,fromIndex,fromProgress:Math.min(index,this.progress ?? fromIndex),latitude:s.latitude,longitude:s.longitude,previousHoldUntilIndex};
    for(let i=fromIndex;i<index;i++)if(!this.records[i])this.route.skipped[i]={reason:'direct',directId:id,recordedAtMs:s.receivedAtMs};
    delete this.route.skipped[index];
    this.route.holdUntilIndex=index;this.changed();
  }
  cancelDirect(notify=true) {
    const direct=this.route.direct;if(!direct)return;
    for(const [index,skip] of Object.entries(this.route.skipped))if(skip.directId===direct.id)delete this.route.skipped[index];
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
