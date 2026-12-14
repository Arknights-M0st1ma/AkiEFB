import { distanceNm, flightKey } from './efficiency.mjs';
import { OutDetector, enginesShutDown } from './flight-events.mjs';
const finite=Number.isFinite;

export const OOOI_LEGS = Object.freeze(['out', 'off', 'on', 'in']);

export function oooiProvenance(event) {
  if (!event || !finite(event.unix)) return null;
  return event.source === 'manual' ? 'manual' : 'auto';
}

/**
 * Parse a pilot-entered UTC timestamp ("HH:MM", "HHMM", "HH:MMZ", "HHMMZ") into a Unix timestamp
 * in seconds, anchored to the nearest UTC day around `anchorUnix` (unwrapping midnight cleanly).
 */
export function parseOooiTimeInput(text, anchorUnix) {
  const raw = String(text ?? '').trim().toUpperCase().replace(/Z$/u, '');
  const match = raw.match(/^([01]\d|2[0-3]):?([0-5]\d)$/u);
  if (!match) throw new Error('Enter UTC time as HH:MM (00:00–23:59)');
  const secondsOfDay = Number(match[1]) * 3600 + Number(match[2]) * 60;
  const anchor = finite(anchorUnix) ? anchorUnix : Math.floor(Date.now() / 1000);
  const day = Math.floor(anchor / 86400) * 86400;
  let unix = day + secondsOfDay;
  unix += Math.round((anchor - unix) / 86400) * 86400;
  return unix;
}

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
    this.autoEvents={out:null,off:null,on:null,in:null};
    this.previous=null;this.latest=null;this.outDetector=new OutDetector();this.onCandidate=null;this.armed=false;this.warning=null;
    this.airborneSec=0;this.sawSustainedFlight=false;this.awaitingAirborneAfterGap=false;
  }
  gap() {
    this.previous=null;this.outDetector.clearRoll();this.onCandidate=null;this.airborneSec=0;
    if(this.latest) {
      this.warning='Events during the connection gap cannot be recovered';
      if(!this.autoEvents.on && !this.events.on) this.awaitingAirborneAfterGap=true;
    }
  }
  setTimeSource(source) {
    if(!['simulator','real'].includes(source))throw new Error('Invalid time source');
    this.timeSource=source;
    for(const event of [...Object.values(this.events),...Object.values(this.autoEvents),this.onCandidate?.event]) {
      if(event && event.source!=='manual')event.unix=source==='real'?event.realUnix:event.simulatorUnix;
    }
    this.unix=source==='real'?this.realUnix:this.simulatorUnix;
  }
  event(s,source='sensed') {return {unix:this.unix,simulatorUnix:this.simulatorUnix,realUnix:this.realUnix,simTimeSec:s.simTimeSec,fuelKg:s.fuelKg,massKg:s.totalMassKg,source};}
  plannedAnchorFor(leg) {
    const t = this.plan?.planned?.times;
    const byLeg = {
      out: t?.estimatedOffBlockUnix ?? t?.offBlockUnix,
      off: t?.estimatedTakeoffUnix ?? t?.takeoffUnix ?? t?.offBlockUnix,
      on: t?.estimatedLandingUnix ?? t?.landingUnix ?? t?.onBlockUnix ?? t?.offBlockUnix,
      in: t?.estimatedOnBlockUnix ?? t?.onBlockUnix ?? t?.offBlockUnix,
    };
    return finite(byLeg[leg]) ? byLeg[leg] : (finite(this.unix) ? this.unix : Math.floor(Date.now() / 1000));
  }
  recordAutoEvent(leg, ev) {
    if (!ev) return;
    this.autoEvents[leg] = { ...ev };
    if (this.events[leg]?.source !== 'manual') this.events[leg] = ev;
  }
  markOut(s) {if(!s.onGround || this.events.off || this.unix==null)throw new Error('Cannot mark OUT now');this.events.out=this.event(s,'manual');}
  setManualEvent(leg, { unix, time } = {}) {
    if (!OOOI_LEGS.includes(leg)) throw new Error('Unknown OOOI leg');
    const resolvedUnix = finite(unix) ? Math.round(unix) : parseOooiTimeInput(time, this.plannedAnchorFor(leg));
    if (!finite(resolvedUnix) || resolvedUnix <= 0) throw new Error('Invalid OOOI timestamp');
    const existing = this.events[leg] ?? this.autoEvents[leg];
    this.events[leg] = {
      unix: resolvedUnix,
      simulatorUnix: resolvedUnix,
      realUnix: resolvedUnix,
      simTimeSec: finite(existing?.simTimeSec) ? existing.simTimeSec : (finite(this.latest?.simTimeSec) ? this.latest.simTimeSec : null),
      fuelKg: finite(existing?.fuelKg) ? existing.fuelKg : (finite(this.latest?.fuelKg) ? this.latest.fuelKg : null),
      massKg: finite(existing?.massKg) ? existing.massKg : (finite(this.latest?.totalMassKg) ? this.latest.totalMassKg : null),
      source: 'manual',
    };
    if (leg !== 'in') this.armed = true;
    return this.events[leg];
  }
  resetEvent(leg, { toAuto = true } = {}) {
    if (!OOOI_LEGS.includes(leg)) throw new Error('Unknown OOOI leg');
    if (toAuto && this.autoEvents[leg]) {
      const restored = { ...this.autoEvents[leg] };
      restored.unix = this.timeSource === 'real' ? restored.realUnix : restored.simulatorUnix;
      this.events[leg] = restored;
    } else {
      this.events[leg] = null;
    }
    return this.events[leg];
  }
  serialize() {
    return {
      timeSource: this.timeSource,
      events: {
        out: this.events.out ? { ...this.events.out } : null,
        off: this.events.off ? { ...this.events.off } : null,
        on: this.events.on ? { ...this.events.on } : null,
        in: this.events.in ? { ...this.events.in } : null,
      },
      autoEvents: {
        out: this.autoEvents.out ? { ...this.autoEvents.out } : null,
        off: this.autoEvents.off ? { ...this.autoEvents.off } : null,
        on: this.autoEvents.on ? { ...this.autoEvents.on } : null,
        in: this.autoEvents.in ? { ...this.autoEvents.in } : null,
      },
      armed: this.armed,
      sawSustainedFlight: this.sawSustainedFlight,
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
    this.autoEvents = {
      out: validEvent(saved.autoEvents?.out) ?? (this.events.out?.source !== 'manual' ? (this.events.out ? { ...this.events.out } : null) : null),
      off: validEvent(saved.autoEvents?.off) ?? (this.events.off?.source !== 'manual' ? (this.events.off ? { ...this.events.off } : null) : null),
      on: validEvent(saved.autoEvents?.on) ?? (this.events.on?.source !== 'manual' ? (this.events.on ? { ...this.events.on } : null) : null),
      in: validEvent(saved.autoEvents?.in) ?? (this.events.in?.source !== 'manual' ? (this.events.in ? { ...this.events.in } : null) : null),
    };
    this.armed = Boolean(saved.armed || this.events.out || this.events.off || this.autoEvents.off || this.events.on || saved.sawSustainedFlight);
    this.sawSustainedFlight = Boolean(saved.sawSustainedFlight || this.events.off || this.autoEvents.off || this.events.on || this.autoEvents.on);
    this.airborneSec = 0;
    this.awaitingAirborneAfterGap = Boolean(!this.events.on && !this.autoEvents.on && this.sawSustainedFlight);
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
    const readSimUnix=this.clock.read(s);
    let clockReset=false;
    if(readSimUnix==null && finite(s.zuluTimeSec) && s.zuluTimeSec>=0 && s.zuluTimeSec<86400 && finite(this.clock.anchor)) {
      // Simulator time jumped backwards (e.g. MSFS time slider adjusted or flight restarted).
      // Re-anchor so subsequent samples stay usable instead of blocking OOOI for the rest of the flight.
      clockReset=true;
      this.clock=new FlightClock(this.clock.anchor);
      this.simulatorUnix=this.clock.read(s);
    } else {
      this.simulatorUnix=readSimUnix;
    }
    this.realUnix=(s.receivedAtMs ?? Date.now())/1000;
    this.unix=this.timeSource==='real'?this.realUnix:this.simulatorUnix;
    if(this.unix==null || (clockReset && this.timeSource==='simulator')) {
      this.gap();
      this.warning='Simulator UTC changed or is unavailable. Start a new record.';
      return;
    }
    if(s.paused || s.replay) {
      this.previous={...s};
      this.outDetector.clearRoll();
      this.airborneSec=0;
      if(s.replay || !s.onGround)this.onCandidate=null;
      return;
    }
    const prev=this.previous;this.previous={...s};
    const f=this.plan.flight;
    const originDistance=[f.originLatitude,f.originLongitude].every(finite)?distanceNm(s.latitude,s.longitude,f.originLatitude,f.originLongitude):null;
    if(!s.onGround) {
      this.awaitingAirborneAfterGap=false;
      if(prev && !prev.onGround && !prev.paused && !prev.replay) {
        const dt=s.simTimeSec-prev.simTimeSec;
        if(dt>0 && dt<=30) this.airborneSec+=dt;
      } else {
        this.airborneSec=0;
      }
      if(this.airborneSec>=5) {
        this.sawSustainedFlight=true;
        this.armed=true;
      }
    } else {
      this.airborneSec=0;
      const nearOrigin=originDistance==null || originDistance<10;
      if(nearOrigin && !this.events.off && !this.autoEvents.off && !this.sawSustainedFlight) this.armed=true;
    }
    if(!this.armed)return;
    if(!this.autoEvents.out && !this.autoEvents.off && !this.events.off && !this.sawSustainedFlight) {
      const outEvent=this.outDetector.update(s,sample=>this.event(sample,'inferred'));
      if(outEvent) this.recordAutoEvent('out', outEvent);
    }
    if(!this.autoEvents.off && !this.sawSustainedFlight && prev?.onGround && !prev.paused && !prev.replay && !s.onGround) {
      this.recordAutoEvent('off', this.event(s));
    }
    const flightUnderway=Boolean(this.events.off || this.autoEvents.off || this.sawSustainedFlight || this.events.on || this.autoEvents.on);
    if(!flightUnderway || this.autoEvents.in)return;
    if(!s.onGround) {
      this.autoEvents.on=null;this.autoEvents.in=null;this.onCandidate=null;
      if(this.events.on?.source!=='manual') this.events.on=null;
      if(this.events.in?.source!=='manual') this.events.in=null;
      return;
    }
    if(!this.autoEvents.on && !this.awaitingAirborneAfterGap) {
      if(!this.onCandidate)this.onCandidate={event:this.event(s),seconds:0};
      else if(prev?.onGround && !prev.paused && !prev.replay) {
        const dt=s.simTimeSec-prev.simTimeSec;
        if(dt>0) this.onCandidate.seconds+=dt;
      }
      if(this.onCandidate.seconds>=3)this.recordAutoEvent('on', this.onCandidate.event);
    }
    const distance=this.distance(s);
    // IN is the first engine shutdown inside the destination: as soon as every engine is
    // below 3% N1 the aircraft is on blocks, so there is nothing left to wait for. Ground
    // speed is not consulted, because a parked aircraft keeps reporting a fraction of a knot.
    if((this.events.on || this.autoEvents.on) && distance!=null && distance<5 && enginesShutDown(s) && !this.autoEvents.in) {
      this.recordAutoEvent('in', this.event(s,'inferred'));
    }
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
    const autoAvailable = {
      out: Boolean(this.autoEvents.out),
      off: Boolean(this.autoEvents.off),
      on: Boolean(this.autoEvents.on),
      in: Boolean(this.autoEvents.in),
    };
    return {flightKey:this.key,clockSource:this.timeSource==='real'?'Computer UTC':this.clockLabel,timeSource:this.timeSource,clockUnix:this.unix ?? null,simulatorUnix:this.simulatorUnix ?? null,realUnix:this.realUnix ?? null,warning:this.warning,events:this.events,autoAvailable,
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

