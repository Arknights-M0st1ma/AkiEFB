import { distanceNm, flightKey } from './efficiency.mjs';
import { OutDetector, engineShutdownState } from './flight-events.mjs';
const finite=Number.isFinite;
// Match OPS' airborne interval for mid-flight joins and go-arounds.
const AIRBORNE_SECONDS = 3;
const TOUCHDOWN_SECONDS = 3;
// Allow one X-Plane REST retry (5 s plus the failed poll and reconnect).
const CONTACT_GAP_SECONDS = 10;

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
    this.phase='waiting';this.airCandidate=null;this.sawSustainedFlight=false;
  }
  gap() {
    this.previous=null;this.outDetector.reset();this.airCandidate=null;
    this.phase=this.resumePhase();
    if(this.latest) {
      this.warning='Events during the connection gap cannot be recovered';
    }
  }
  resumePhase() {
    if (this.autoEvents.in) return 'complete';
    if (this.autoEvents.on) return 'taxi-in';
    return this.onCandidate ? 'touchdown' : 'waiting';
  }
  setTimeSource(source) {
    if(!['simulator','real'].includes(source))throw new Error('Invalid time source');
    this.timeSource=source;
    for(const event of [...Object.values(this.events),...Object.values(this.autoEvents),this.outDetector.candidate,this.outDetector.motion?.event,this.airCandidate?.event,this.onCandidate?.event]) {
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
      onCandidate: this.onCandidate ? { ...this.onCandidate, event: { ...this.onCandidate.event } } : null,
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
    this.sawSustainedFlight = Boolean(saved.sawSustainedFlight || this.autoEvents.off || this.autoEvents.on);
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
    this.airCandidate = null;
    const contact = saved.onCandidate;
    const event = validEvent(contact?.event);
    this.onCandidate = !this.autoEvents.on && event && [contact.seconds, contact.lastSim, contact.lastReal].every(finite)
      ? { event, seconds: contact.seconds, lastSim: contact.lastSim, lastReal: contact.lastReal } : null;
    this.phase = this.resumePhase();
  }
  update(s) {
    this.latest = s;
    if (s.paused || s.replay) {
      // Paused time never counts. A replay cannot supply either side of a transition.
      this.previous = s.replay || !this.previous ? null : s;
      this.outDetector.reset();
      this.airCandidate = null;
      if (this.phase === 'liftoff') this.phase = this.resumePhase();
      if (s.replay) {
        this.onCandidate = null;
        if (this.phase !== 'touchdown') this.phase = this.resumePhase();
      }
      return;
    }

    this.simulatorUnix = this.clock.read(s);
    if (this.simulatorUnix == null && finite(s.zuluTimeSec) && s.zuluTimeSec >= 0 && s.zuluTimeSec < 86400 && finite(this.clock.anchor)) {
      // A UTC adjustment alone does not invalidate a witnessed air/ground transition.
      if (s.simTimeSec < this.clock.previous?.simTimeSec) this.gap();
      this.clock = new FlightClock(this.clock.anchor);
      this.simulatorUnix = this.clock.read(s);
      this.warning = 'Simulator UTC changed. Check recorded times.';
    }
    this.realUnix = (s.receivedAtMs ?? Date.now()) / 1000;
    this.unix = this.timeSource === 'real' ? this.realUnix : this.simulatorUnix;
    if (!finite(this.unix) || !finite(s.simTimeSec) || typeof s.onGround !== 'boolean') {
      this.gap();
      this.warning = 'Simulator UTC or flight telemetry unavailable.';
      return;
    }
    if (this.autoEvents.in) return;
    const prev = this.previous;
    this.previous = s;
    if (!s.onGround) {
      this.observeAir(s, prev);
      return;
    }

    // A join can reach OPS' airborne threshold on the very first contact frame.
    if (this.phase === 'liftoff' && !this.autoEvents.on && prev && !prev.onGround && this.airCandidate
        && prev.simTimeSec > this.airCandidate.event.simTimeSec
        && s.simTimeSec - this.airCandidate.event.simTimeSec >= AIRBORNE_SECONDS) {
      this.confirmAirborne();
    }
    this.airCandidate = null;
    if (this.phase === 'airborne' || this.phase === 'touchdown') {
      this.observeContact(s, prev);
      if (this.phase === 'touchdown') return;
    }
    if (this.events.on || this.autoEvents.on) {
      this.phase = 'taxi-in';
      const distance = this.distance(s);
      if (distance != null && distance < 5 && engineShutdownState(s) === 'off') {
        this.recordAutoEvent('in', this.event(s, 'inferred'));
        this.phase = 'complete';
      }
      return;
    }

    this.phase = 'ground';
    if (this.sawSustainedFlight || this.events.off) return;
    const f = this.plan.flight;
    if (![f.originLatitude, f.originLongitude].every(finite) ||
        distanceNm(s.latitude, s.longitude, f.originLatitude, f.originLongitude) < 10) this.armed = true;
    if (this.armed && !this.autoEvents.out) {
      const out = this.outDetector.update(s, sample => this.event(sample, 'inferred'));
      if (out) this.recordAutoEvent('out', out);
    }
  }

  observeAir(s, prev) {
    this.outDetector.reset();
    this.onCandidate = null;
    // A bounce, or a known flight reconnecting in air, needs no second takeoff.
    if (this.phase === 'airborne' || this.phase === 'touchdown' || (this.phase === 'waiting' && this.sawSustainedFlight)) {
      this.phase = 'airborne';
      return;
    }
    if (!this.airCandidate) {
      const takeoff = this.phase === 'ground' && prev?.onGround && !prev.paused && this.armed && !this.sawSustainedFlight;
      this.airCandidate = { event: this.event(s), takeoff };
      this.phase = 'liftoff';
      return;
    }
    const elapsed = s.simTimeSec - this.airCandidate.event.simTimeSec;
    if (this.airCandidate.takeoff ? elapsed > 0 : elapsed >= AIRBORNE_SECONDS) this.confirmAirborne();
  }

  confirmAirborne() {
    if (this.airCandidate.takeoff) this.recordAutoEvent('off', this.airCandidate.event);
    this.airCandidate = null;
    this.sawSustainedFlight = this.armed = true;
    this.phase = 'airborne';
    // Confirmed go-around. Manual edits remain authoritative.
    this.autoEvents.on = null;
    if (this.events.on?.source !== 'manual') this.events.on = null;
  }

  observeContact(s, prev) {
    const contact = this.onCandidate;
    if (!contact) {
      this.onCandidate = { event: this.event(s), seconds: 0, lastSim: s.simTimeSec, lastReal: this.realUnix };
      this.phase = 'touchdown';
      return;
    }
    if (!prev) {
      // Only an observed contact can survive a short disconnect. Never charge the gap.
      const gaps = [s.simTimeSec - contact.lastSim, this.realUnix - contact.lastReal];
      if (gaps.some(dt => dt < 0 || dt > CONTACT_GAP_SECONDS)) {
        this.onCandidate = null;
        this.phase = 'ground';
        return;
      }
    } else if (!prev.paused) {
      contact.seconds += Math.max(0, s.simTimeSec - prev.simTimeSec);
    }
    contact.lastSim = s.simTimeSec;
    contact.lastReal = this.realUnix;
    if (contact.seconds >= TOUCHDOWN_SECONDS) {
      this.recordAutoEvent('on', contact.event);
      this.onCandidate = null;
      this.phase = 'taxi-in';
    }
  }

  detection() {
    const s = this.latest;
    const state = this.phase;
    const status = reason => ({ state, reason, outDisplacementM: this.outDetector.motion?.distanceM ?? null });
    if (state === 'complete') return status('IN recorded');
    if (s?.replay) return status('Replay · Detection suspended');
    if (s?.paused) return status('Paused · Detection suspended');
    if (!this.previous) return status('Waiting for live telemetry');
    if (state === 'airborne') return status('Airborne · Awaiting touchdown');
    if (state === 'liftoff') return status(this.airCandidate?.takeoff ? 'Confirming liftoff' : 'Confirming airborne flight');
    if (state === 'touchdown') return status('Confirming touchdown');
    if (state === 'taxi-in') {
      const distance = this.distance(s);
      if (distance == null) return status('IN · Destination position unavailable');
      if (distance >= 5) return status('IN · Outside destination area');
      const shutdown = engineShutdownState(s);
      if (shutdown === 'unavailable') return status('IN · Engine data unavailable');
      if (shutdown === 'disagree') return status('IN · Engine signals disagree');
      return status('IN · Awaiting engine shutdown');
    }
    if (this.sawSustainedFlight || this.events.off) return status('Touchdown not observed · Enter ON manually');
    if (!this.armed) return status('OUT · Outside departure area');
    if (this.events.out || this.autoEvents.out) {
      const method = this.outDetector.method;
      return status(method ? 'OUT recorded by ' + method + ' · Awaiting liftoff' : 'OUT recorded · Awaiting liftoff');
    }
    if (this.outDetector.candidate) return status('OUT · Confirming brake release roll');
    if (this.outDetector.motion) return status('OUT · Confirming ground displacement');
    if (!finite(s.parkingBrake)) return status('OUT · Brake unavailable · Watching ground movement');
    return status('OUT · Awaiting sustained ground movement');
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
    return {flightKey:this.key,clockSource:this.timeSource==='real'?'Computer UTC':this.clockLabel,timeSource:this.timeSource,clockUnix:this.unix ?? null,simulatorUnix:this.simulatorUnix ?? null,realUnix:this.realUnix ?? null,warning:this.warning,events:this.events,autoAvailable,detection:this.detection(),
      zfwKg:s && finite(s.totalMassKg) && finite(s.fuelKg)?s.totalMassKg-s.fuelKg:null,
      towKg:this.events.off?.massKg ?? (this.armed && !this.sawSustainedFlight && !this.warning && s?.onGround && !this.events.on?s.totalMassKg:null),
      lwKg:this.events.on?.massKg ?? null,
      etdUnix:this.events.out?.unix ?? t.estimatedOffBlockUnix ?? t.offBlockUnix,etdSource:this.events.out?'Actual OUT':'SimBrief',etaUnix,etaSource,estimateExpired,distanceNm:distance,
      delaySeconds:etaUnix!=null && finite(scheduledArrival)?scheduledArrival-etaUnix:null,
      // Positive means early, negative means late, as requested by the user.
      scheduledArrivalUnix:scheduledArrival,
    };
  }
}

