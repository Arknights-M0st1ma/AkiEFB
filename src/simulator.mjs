import { EventEmitter } from 'node:events';
import { EfficiencyTracker } from './efficiency.mjs';
import { LiveFlight } from './live-flight.mjs';
import { NavlogRecorder } from './navlog.mjs';
import { resolveArrival, resolveDeparture, resolveModification } from './navlog-procedures.mjs';
import { FlightTrack } from './flight-track.mjs';
import { IcingDetector } from './icing-detector.mjs';
import { navlogSignature } from '../public/navlog-model.js';

export class SimulatorService extends EventEmitter {
  constructor(simulator, navlogRecords) {
    super();
    this.simulator=simulator;this.navlogRecords=navlogRecords;
    this.connection='idle';this.error=null;this.latest=null;this.tracker=null;
    this.track=new FlightTrack();
    this.icing=new IcingDetector();
    this.generation=0;this.timeSource='simulator';
  }
  state() { return { simulator:this.simulator, navlog:this.navlog?.result() ?? null, timeSource:this.timeSource, connection: this.connection, transport:this.transport, error: this.error, latest: this.latest, efficiency: this.tracker?.result() ?? null, live:this.live?.result() ?? null, track:this.track.summary(), icing:this.icing.result() }; }
  setTimeSource(source) {
    if(!['simulator','real'].includes(source))throw new Error('Invalid time source');
    this.timeSource=source;this.live?.setTimeSource(source);this.publish();
  }
  setPlan(plan) {
    const key=`${plan.flight.airline.callsign ?? plan.flight.number}:${plan.planned.times.offBlockUnix}`;
    if(this.live?.key===key && this.navlog?.ofpSignature===navlogSignature(plan)){
      this.plan=plan;this.live.plan=plan;this.navlog.plan=plan;this.navlog.setRoute(this.navlog.departure);return;
    }
    this.plan=plan;this.live=new LiveFlight(plan,this.timeSource,this.simulator);this.tracker=null;
    this.track.reset(key);
    const storageKey=this.simulator==='xplane'?key:`${this.simulator}:${key}`;
    this.navlog=new NavlogRecorder(plan,this.navlogRecords[storageKey],record=>{
      this.navlogRecords[storageKey]=record;
      const keys=Object.keys(this.navlogRecords);
      if(keys.length>30)delete this.navlogRecords[keys.find(k=>k!==storageKey)];
      this.emit('navlog',this.navlogRecords);
    });
    if(this.latest && this.connection==='connected')this.accept(this.latest);
    this.publish();
  }
  restoreSession({ plan, timeSource, live, tracker, track }) {
    if (['simulator', 'real'].includes(timeSource)) this.timeSource = timeSource;
    const key = `${plan.flight.airline.callsign ?? plan.flight.number}:${plan.planned.times.offBlockUnix}`;
    this.plan = plan;
    this.live = new LiveFlight(plan, this.timeSource, this.simulator);
    if (live) this.live.restore(live);
    // A recovered flight may predate a change to the global record clock.
    if (this.live.timeSource !== this.timeSource) this.live.setTimeSource(this.timeSource);
    this.track.reset(key);
    if (track) this.track.restore(track);
    const storageKey = this.simulator === 'xplane' ? key : `${this.simulator}:${key}`;
    this.navlog = new NavlogRecorder(plan, this.navlogRecords[storageKey], record => {
      this.navlogRecords[storageKey] = record;
      const keys = Object.keys(this.navlogRecords);
      if (keys.length > 30) delete this.navlogRecords[keys.find(k => k !== storageKey)];
      this.emit('navlog', this.navlogRecords);
    });
    if (tracker && typeof tracker === 'object') {
      try {
        this.tracker = new EfficiencyTracker(plan, tracker.references || {});
      } catch {
        this.tracker = new EfficiencyTracker(plan);
      }
      this.tracker.restore(tracker);
    } else {
      this.tracker = null;
    }
    if (this.latest && this.connection === 'connected') this.accept(this.latest);
    this.publish();
  }
  clearTrack() {
    this.track.clear();
    this.publish();
  }
  accept(s) {
    if(s.totalMassKg<=0)throw new Error('Aircraft weight is unavailable. Wait for the flight to load.');
    const first=this.connection!=='connected';
    const prevIcingActive=this.icing.active;
    this.latest=s;this.connection='connected';this.error=null;
    this.icing.update(s);
    this.live?.update(s);
    this.track.record(s);
    if(this.live)this.navlog?.update(s,this.live.result());
    if(this.plan && !this.tracker && s.onGround && !s.paused && !s.replay) {
      const tracker=new EfficiencyTracker(this.plan);tracker.update(s);
      if(!tracker.invalidReason)this.tracker=tracker;
    } else this.tracker?.update(s);
    this.emit('sample', s, this.live);
    if(first || prevIcingActive!==this.icing.active || !this.lastPublished || Date.now()-this.lastPublished>=900){this.lastPublished=Date.now();this.publish();}
  }
  gap(reason) {
    this.tracker?.invalidate(reason);
    this.live?.gap();
    this.navlog?.gap();
    this.track.breakSegment();
    this.icing.gap();
    this.emit('gap');
  }
  interrupt(reason) {
    this.gap(reason);
    if (this.live && !(this.live.events.out || this.live.events.off || this.live.autoEvents.off || this.live.events.on || this.live.sawSustainedFlight)) {
      this.live.armed = false;
    }
  }
  publish() { this.emit('state',this.state()); }
  editNavlog(body) {
    if(!this.navlog || body.flightKey!==this.navlog.key)throw new Error('The flight plan changed. Refresh LOG.');
    // Both clearance edits reference the original OFP. Indexed edits require the displayed route.
    const procedure=body.action==='departure' || body.action==='arrival';
    const signature=procedure?this.navlog.ofpSignature:this.navlog.signature;
    if(body.routeSignature!==signature)throw new Error('The route changed. Refresh LOG.');
    // A delayed tap from another tablet must not cancel or replace a newer shortcut.
    if((body.action==='direct' || body.action==='resume') && body.expectedDirectId!==undefined &&
      body.expectedDirectId!==(this.navlog.route.direct?.id ?? null))throw new Error('Direct to changed. Check the active route.');
    if(procedure) {
      if(body.action==='arrival')this.navlog.setRoute(this.navlog.departure,resolveArrival(this.plan.flight,body.clearance));
      else this.navlog.setRoute(resolveDeparture(this.plan.flight,body.clearance));
      this.navlog.changed();
    } else if(body.action==='modify' || body.action==='revert') {
      if(this.navlog.route.direct)throw new Error('Cancel Direct to before modifying the route');
      if(body.expectedRevision!==this.navlog.revision)throw new Error('LOG changed. Reopen Modify.');
      const edit=body.action==='modify'?resolveModification(this.plan.flight,body.text):null;
      this.navlog.setRoute(this.navlog.departure,this.navlog.arrival,edit);
      this.navlog.changed();
    } else if(body.action==='direct') {
      const age=Date.now()-this.latest?.receivedAtMs;
      if(this.connection!=='connected' || !Number.isFinite(this.latest?.receivedAtMs) || age<0 || age>5000)throw new Error('Connect to the simulator first');
      if(this.latest.onGround!==false)throw new Error('Set Direct to while airborne');
      this.navlog.directTo(body.index,this.latest);
    } else if(body.action==='resume')this.navlog.cancelDirect();
    else this.navlog.edit(body);
    this.publish();
  }
  start(plan,references) {
    if (this.connection!=='connected' || !this.latest || Date.now()-this.latest.receivedAtMs>5000) throw new Error('Connect to the simulator first');
    if (!this.latest.onGround || this.latest.paused || this.latest.replay) throw new Error('Start recording before takeoff with pause and replay disabled');
    const tracker = new EfficiencyTracker(plan,references);
    tracker.update(this.latest);
    if (tracker.invalidReason) throw new Error(tracker.invalidReason);
    if(this.live?.warning || this.live?.events.in) {
      this.live=new LiveFlight(plan,this.timeSource,this.simulator);
      this.live.update(this.latest);
    }
    this.tracker=tracker; this.publish();
  }
  markOut() {
    if (this.connection!=='connected' || !this.tracker || !this.latest || Date.now()-this.latest.receivedAtMs>5000) throw new Error('No live flight record is available');
    this.tracker.markOut(this.latest); this.publish();
    this.live?.markOut(this.latest);this.publish();
  }
  editOooi(body) {
    if (!this.live) throw new Error('Confirm a flight plan first.');
    if (body?.flightKey && body.flightKey !== this.live.key) throw new Error('The flight plan changed. Refresh OTP.');
    const leg = String(body?.leg ?? '').trim().toLowerCase();
    const action = String(body?.action ?? 'set').trim().toLowerCase();
    if (action === 'set') {
      this.live.setManualEvent(leg, { unix: body?.unix, time: body?.time });
    } else if (action === 'reset') {
      this.live.resetEvent(leg, { toAuto: true });
    } else if (action === 'clear') {
      this.live.resetEvent(leg, { toAuto: false });
    } else {
      throw new Error('Unknown OOOI action');
    }
    this.publish();
  }
  async tuneCom1Standby() {
    throw new Error('COM1 standby tuning is unavailable for this simulator.');
  }
}
