import { distanceNm, flightKey } from './efficiency.mjs';
import { OutDetector, enginesShutDown } from './flight-events.mjs';
const finite=Number.isFinite;

// Use the OFP date with UTC seconds from the simulator, then unwrap midnight.
export class FlightClock {
  constructor(anchorUnix) {this.anchor=anchorUnix;this.previous=null;}
  read(s) {
    if(!finite(s.zuluTimeSec) || s.zuluTimeSec<0 || s.zuluTimeSec>=86400 || !finite(this.anchor))return null;
    const previous=this.previous;
    let unix;
    if(!previous) {
      const day=Math.floor(this.anchor/86400)*86400;
      unix=day+s.zuluTimeSec;
      unix+=Math.round((this.anchor-unix)/86400)*86400;
    } else {
      let delta=s.zuluTimeSec-previous.zulu;
      if(delta < -43200)delta+=86400;
      if(delta < -2 || s.simTimeSec<previous.simTimeSec)return null;
      unix=previous.unix+Math.max(0,delta);
    }
    this.previous={zulu:s.zuluTimeSec,unix,simTimeSec:s.simTimeSec};
    return unix;
  }
}

export class LiveFlight {
  constructor(plan, timeSource='simulator', simulator='xplane') {
    this.plan=plan;this.key=flightKey(plan);this.clock=new FlightClock(plan.planned.times.offBlockUnix);
    this.timeSource=timeSource;
    this.clockLabel=simulator==='msfs2024'?'MSFS UTC + OFP date':'XP UTC + OFP date';
    this.events={out:null,off:null,on:null,in:null};
    this.previous=null;this.latest=null;this.outDetector=new OutDetector();this.onCandidate=null;this.armed=false;this.warning=null;
  }
  gap() {
    this.previous=null;this.outDetector.clearRoll();this.onCandidate=null;
    if(this.latest)this.warning='Events during the connection gap cannot be recovered';
  }
  setTimeSource(source) {
    if(!['simulator','real'].includes(source))throw new Error('Invalid time source');
    this.timeSource=source;
    for(const event of [...Object.values(this.events),this.onCandidate?.event]) {
      if(event)event.unix=source==='real'?event.realUnix:event.simulatorUnix;
    }
    this.unix=source==='real'?this.realUnix:this.simulatorUnix;
  }
  event(s,source='sensed') {return {unix:this.unix,simulatorUnix:this.simulatorUnix,realUnix:this.realUnix,simTimeSec:s.simTimeSec,fuelKg:s.fuelKg,massKg:s.totalMassKg,source};}
  markOut(s) {if(!s.onGround || this.events.off || this.unix==null)throw new Error('Cannot mark OUT now');this.events.out=this.event(s,'manual');}
  serialize() {
    return {
      timeSource: this.timeSource,
      events: {
        out: this.events.out ? { ...this.events.out } : null,
        off: this.events.off ? { ...this.events.off } : null,
        on: this.events.on ? { ...this.events.on } : null,
        in: this.events.in ? { ...this.events.in } : null,
      },
      armed: this.armed,
      warning: this.warning,
      unix: this.unix ?? null,
      simulatorUnix: this.simulatorUnix ?? null,
      realUnix: this.realUnix ?? null,
      clockPrevious: this.clock.previous ? { ...this.clock.previous } : null,
    };
  }
  restore(saved) {
    if (!saved || typeof saved !== 'object') return;
    if (['simulator', 'real'].includes(saved.timeSource)) this.timeSource = saved.timeSource;
    const validEvent = e => e && typeof e === 'object' && finite(e.unix)
      ? {
          unix: e.unix,
          simulatorUnix: finite(e.simulatorUnix) ? e.simulatorUnix : e.unix,
          realUnix: finite(e.realUnix) ? e.realUnix : e.unix,
          simTimeSec: finite(e.simTimeSec) ? e.simTimeSec : null,
          fuelKg: finite(e.fuelKg) ? e.fuelKg : null,
          massKg: finite(e.massKg) ? e.massKg : null,
          source: typeof e.source === 'string' ? e.source : 'sensed',
        }
      : null;
    this.events = {
      out: validEvent(saved.events?.out),
      off: validEvent(saved.events?.off),
      on: validEvent(saved.events?.on),
      in: validEvent(saved.events?.in),
    };
    this.armed = Boolean(saved.armed || this.events.out || this.events.off || this.events.on);
    this.warning = typeof saved.warning === 'string' ? saved.warning : null;
    this.unix = finite(saved.unix) ? saved.unix : null;
    this.simulatorUnix = finite(saved.simulatorUnix) ? saved.simulatorUnix : null;
    this.realUnix = finite(saved.realUnix) ? saved.realUnix : null;
    if (saved.clockPrevious && [saved.clockPrevious.zulu, saved.clockPrevious.unix, saved.clockPrevious.simTimeSec].every(finite)) {
      this.clock.previous = {
        zulu: saved.clockPrevious.zulu,
        unix: saved.clockPrevious.unix,
        simTimeSec: saved.clockPrevious.simTimeSec,
      };
    }
    this.previous = null;
    this.outDetector.reset();
    this.onCandidate = null;
  }
  update(s) {
    this.latest=s;
    this.simulatorUnix=this.clock.read(s);
    this.realUnix=(s.receivedAtMs ?? Date.now())/1000;
    this.unix=this.timeSource==='real'?this.realUnix:this.simulatorUnix;
    if(this.unix==null){this.gap();this.warning='Simulator UTC changed or is unavailable. Start a new record.';return;}
    if(s.paused || s.replay) {
      this.previous={...s};
      this.outDetector.clearRoll();
      if(s.replay || !s.onGround)this.onCandidate=null;
      return;
    }
    const prev=this.previous;this.previous={...s};
    const f=this.plan.flight;
    const originDistance=[f.originLatitude,f.originLongitude].every(finite)?distanceNm(s.latitude,s.longitude,f.originLatitude,f.originLongitude):null;
    if((!prev || prev.paused || prev.replay) && s.onGround && originDistance!=null && originDistance<10 && !this.events.off)this.armed=true;
    if(!this.armed)return;
    if(!this.events.out && !this.events.off) {
      const outEvent=this.outDetector.update(s,sample=>this.event(sample,'inferred'));
      if(outEvent) this.events.out=outEvent;
    }
    if(!this.events.off && prev?.onGround && !prev.paused && !prev.replay && !s.onGround)this.events.off=this.event(s);
    if(!this.events.off || this.events.in)return;
    if(!s.onGround) {
      this.events.on=null;this.events.in=null;this.onCandidate=null;
      return;
    }
    if(!this.events.on) {
      if(!this.onCandidate)this.onCandidate={event:this.event(s),seconds:0};
      else if(prev?.onGround && !prev.paused && !prev.replay)this.onCandidate.seconds+=s.simTimeSec-prev.simTimeSec;
      if(this.onCandidate.seconds>=3)this.events.on=this.onCandidate.event;
    }
    const distance=this.distance(s);
    // IN is the first engine shutdown inside the destination: as soon as every engine is
    // below 3% N1 the aircraft is on blocks, so there is nothing left to wait for. Ground
    // speed is not consulted, because a parked aircraft keeps reporting a fraction of a knot.
    if(this.events.on && distance!=null && distance<5 && enginesShutDown(s)) this.events.in ??= this.event(s,'inferred');
  }
  distance(s) {
    const f=this.plan.flight;
    return [f.destinationLatitude,f.destinationLongitude,s?.latitude,s?.longitude].every(finite)?distanceNm(s.latitude,s.longitude,f.destinationLatitude,f.destinationLongitude):null;
  }
  result() {
    const s=this.latest, t=this.plan.planned.times, distance=this.distance(s);
    const atDestination=this.events.on && distance!=null && distance<5;
    const taxiIn=t.taxiInSeconds ?? (finite(t.estimatedOnBlockUnix) && finite(t.estimatedLandingUnix)?t.estimatedOnBlockUnix-t.estimatedLandingUnix:null);
    const block=finite(t.estimatedOnBlockUnix) && finite(t.estimatedOffBlockUnix ?? t.offBlockUnix)?t.estimatedOnBlockUnix-(t.estimatedOffBlockUnix ?? t.offBlockUnix):null;
    let etaUnix=t.estimatedOnBlockUnix ?? t.onBlockUnix,etaSource='SimBrief';
    if(this.events.in) {etaUnix=this.events.in.unix;etaSource='Actual IN';}
    else if(atDestination) {etaUnix=finite(taxiIn)?this.events.on.unix+taxiIn:null;etaSource='ON + OFP taxi-in';}
    else if(this.events.on) {etaUnix=null;etaSource='Diverted';}
    else if(this.events.off) {etaUnix=finite(t.enrouteSeconds) && finite(taxiIn)?this.events.off.unix+t.enrouteSeconds+taxiIn:null;etaSource='OFF + OFP airborne / taxi-in';}
    else if(this.events.out) {etaUnix=finite(block)?this.events.out.unix+block:null;etaSource='OUT + OFP block';}
    // An elapsed forecast cannot be presented as a new arrival prediction.
    const estimateExpired=!this.events.in && finite(etaUnix) && finite(this.unix) && etaUnix<this.unix;
    if(estimateExpired || s?.replay || s && this.unix==null)etaUnix=null;
    const scheduledArrival=t.onBlockUnix;
    return {flightKey:this.key,clockSource:this.timeSource==='real'?'Computer UTC':this.clockLabel,timeSource:this.timeSource,clockUnix:this.unix ?? null,simulatorUnix:this.simulatorUnix ?? null,realUnix:this.realUnix ?? null,warning:this.warning,events:this.events,
      zfwKg:s && finite(s.totalMassKg) && finite(s.fuelKg)?s.totalMassKg-s.fuelKg:null,
      towKg:this.events.off?.massKg ?? (this.armed && !this.warning && s?.onGround && !this.events.on?s.totalMassKg:null),
      lwKg:this.events.on?.massKg ?? null,
      etdUnix:this.events.out?.unix ?? t.estimatedOffBlockUnix ?? t.offBlockUnix,etdSource:this.events.out?'Actual OUT':'SimBrief',etaUnix,etaSource,estimateExpired,distanceNm:distance,
      delaySeconds:etaUnix!=null && finite(scheduledArrival)?scheduledArrival-etaUnix:null,
      // Positive means early, negative means late, as requested by the user.
      scheduledArrivalUnix:scheduledArrival,
    };
  }
}

