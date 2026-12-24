import { OutDetector } from './flight-events.mjs';
export const flightKey = p => `${p.flight.airline.callsign ?? p.flight.number}:${p.planned.times.offBlockUnix}`;
const finite = Number.isFinite;
export function distanceNm(lat1, lon1, lat2, lon2) {
  const rad = v => v * Math.PI / 180;
  const a = Math.sin(rad(lat2-lat1)/2)**2 + Math.cos(rad(lat1))*Math.cos(rad(lat2))*Math.sin(rad(lon2-lon1)/2)**2;
  return 3440.065 * 2 * Math.asin(Math.sqrt(Math.min(1,a)));
}

export class EfficiencyTracker {
  constructor(plan, references = {}) {
    this.plan = plan;
    this.key = flightKey(plan);
    for (const k of ['taxiMinutes','asmaMinutes']) {
      const n = references[k];
      if (n != null && (!finite(n) || n < 0 || n > 180)) throw new Error('Reference time must be between 0 and 180 minutes');
    }
    if ((references.taxiMinutes != null || references.asmaMinutes != null) && !references.source?.trim()) throw new Error('Enter the source of the unimpeded reference');
    this.references = { taxiMinutes: references.taxiMinutes ?? null, asmaMinutes: references.asmaMinutes ?? null, source: references.source?.trim() ?? '', origin: plan.flight.origin, destination: plan.flight.destination, departureRunway: plan.flight.departureRunway, arrivalRunway: plan.flight.arrivalRunway };
    this.elapsed = 0;
    this.out = this.takeoff = this.landing = this.touchdownCandidate = this.asmaEntry = null;
    this.outDetector = new OutDetector();
    this.previous = null;
    this.invalidReason = null;
    this.fuelInvalid = false;
    this.seenOutsideAsma = false;
    this.phase = 'READY';
    this.initialized = false;
    this.restoredSimTimeSec = null;
  }
  serialize() {
    return {
      references: {
        taxiMinutes: this.references.taxiMinutes,
        asmaMinutes: this.references.asmaMinutes,
        source: this.references.source,
      },
      elapsed: this.elapsed,
      out: this.out ? { ...this.out } : null,
      takeoff: this.takeoff ? { ...this.takeoff } : null,
      landing: this.landing ? { ...this.landing } : null,
      asmaEntry: finite(this.asmaEntry) ? this.asmaEntry : null,
      invalidReason: this.invalidReason,
      fuelInvalid: this.fuelInvalid,
      seenOutsideAsma: this.seenOutsideAsma,
      phase: this.phase,
      initialized: this.initialized,
      lastSimTimeSec: finite(this.previous?.simTimeSec) ? this.previous.simTimeSec : this.restoredSimTimeSec,
    };
  }
  restore(saved) {
    if (!saved || typeof saved !== 'object') return;
    this.elapsed = finite(saved.elapsed) && saved.elapsed >= 0 ? saved.elapsed : 0;
    const validMark = m => m && typeof m === 'object' && finite(m.time) && finite(m.fuelKg) ? { ...m } : null;
    this.out = validMark(saved.out);
    this.takeoff = validMark(saved.takeoff);
    this.landing = validMark(saved.landing);
    this.asmaEntry = finite(saved.asmaEntry) ? saved.asmaEntry : null;
    this.invalidReason = typeof saved.invalidReason === 'string' ? saved.invalidReason : null;
    this.fuelInvalid = Boolean(saved.fuelInvalid);
    this.seenOutsideAsma = Boolean(saved.seenOutsideAsma);
    this.phase = typeof saved.phase === 'string' ? saved.phase : 'READY';
    this.initialized = Boolean(saved.initialized || this.out || this.takeoff || this.landing || this.elapsed > 0);
    this.restoredSimTimeSec = finite(saved.lastSimTimeSec) ? saved.lastSimTimeSec : null;
    this.previous = null;
    this.outDetector.reset();
    this.touchdownCandidate = null;
    this.takeoffCandidate = null;
  }
  invalidate(reason) { this.invalidReason ||= reason; this.phase = 'INCOMPLETE'; }
  markOut(s) {
    if (this.invalidReason || s?.paused || s?.replay) throw new Error('Record is invalid or the simulator is paused. Start a new record.');
    if (!s || !s.onGround || this.takeoff) throw new Error('OUT can only be marked on the ground before takeoff');
    this.out = { time: this.elapsed, fuelKg: s.fuelKg, source: 'manual' };
    this.outDetector.reset();
    this.phase = 'TAXI';
  }
  update(s) {
    if (!['simTimeSec','latitude','longitude','fuelKg','groundSpeedMps'].every(k=>finite(s[k])) || typeof s.onGround !== 'boolean' || s.fuelKg < 0) {
      this.invalidate('Valid telemetry is unavailable'); return;
    }
    const prev = this.previous;
    if (prev && s.simTimeSec < prev.simTimeSec) this.invalidate('Simulator time reset. Start a new record.');
    if (s.replay) this.invalidate('Replay is excluded from the flight record');
    const paused = s.paused || prev?.paused;
    if (prev && !paused && !s.replay) this.elapsed += Math.max(0,s.simTimeSec-prev.simTimeSec);
    else if (!prev && this.initialized && finite(this.restoredSimTimeSec) && !s.paused && !s.replay) {
      if (s.simTimeSec >= this.restoredSimTimeSec) this.elapsed += s.simTimeSec - this.restoredSimTimeSec;
      this.restoredSimTimeSec = null;
    }
    this.previous = { ...s };
    if (this.invalidReason || s.paused || s.replay) {
      this.outDetector.reset();
      this.takeoffCandidate = null;
      return;
    }
    if (!this.initialized) {
      this.initialized = true;
      if (!s.onGround) this.invalidate('Start recording on the ground before takeoff');
      const f = this.plan.flight;
      if (finite(f.originLatitude) && finite(f.originLongitude) && distanceNm(s.latitude,s.longitude,f.originLatitude,f.originLongitude)>10) this.invalidate('Aircraft position does not match the planned departure airport');
      if (finite(f.destinationLatitude) && finite(f.destinationLongitude)) this.seenOutsideAsma=distanceNm(s.latitude,s.longitude,f.destinationLatitude,f.destinationLongitude)>40;
      if (!this.invalidReason) this.outDetector.update(s, sample => ({ time: this.elapsed, fuelKg: sample.fuelKg, source: 'movement' }));
      return;
    }
    if (!this.out && !this.takeoff) {
      const detected = this.outDetector.update(s, sample => ({ time: this.elapsed, fuelKg: sample.fuelKg, source: 'movement' }));
      if (detected) {
        this.out = detected;
        this.phase = 'TAXI';
      }
    }
    // A restored first sample can establish a parked baseline, never a ground/air edge.
    if (!prev) return;
    if (!this.takeoff) {
      // Missing OUT leaves only taxi metrics unavailable. Require a second airborne
      // observation in that case so a single noisy gate sample cannot end OUT detection.
      if (s.onGround) this.takeoffCandidate = null;
      else if (prev.onGround) this.takeoffCandidate = { time: this.elapsed, fuelKg: s.fuelKg };
      if (this.takeoffCandidate && (this.out || this.elapsed > this.takeoffCandidate.time)) {
        this.takeoff = this.takeoffCandidate;
        this.phase = 'AIRBORNE';
      }
    }
    if (!this.takeoff) return;
    if (!prev.onGround && !s.onGround && s.fuelKg > prev.fuelKg + 5) this.fuelInvalid = true;
    const f = this.plan.flight;
    const hasDestination = finite(f.destinationLatitude) && finite(f.destinationLongitude);
    const distance = hasDestination ? distanceNm(s.latitude,s.longitude,f.destinationLatitude,f.destinationLongitude) : null;
    if (!s.onGround) {
      if (this.landing) { this.landing = null; this.phase = 'AIRBORNE'; }
      this.touchdownCandidate = null;
      if (distance != null && distance <= 40 && this.seenOutsideAsma) this.asmaEntry ??= this.elapsed;
      else { this.asmaEntry = null; if(distance>40)this.seenOutsideAsma=true; }
    } else if (!this.landing) {
      this.touchdownCandidate ??= { time: this.elapsed, fuelKg: s.fuelKg, atDestination: distance != null && distance < 5 };
      // Require three seconds on ground to avoid counting a brief bounce as a completed arrival.
      if (this.elapsed-this.touchdownCandidate.time >= 3) {
        this.landing = this.touchdownCandidate;
        this.phase = this.landing.atDestination ? 'LANDED' : 'DIVERTED';
      }
    }
  }
  result() {
    const valid = !this.invalidReason;
    const taxiMinutes = valid && this.out ? ((this.takeoff?.time ?? this.elapsed)-this.out.time)/60 : null;
    const plannedTaxiMinutes = finite(this.plan.planned.times.taxiSeconds) ? this.plan.planned.times.taxiSeconds/60 : null;
    const asmaMinutes = valid && this.asmaEntry != null ? ((this.landing?.time ?? this.elapsed)-this.asmaEntry)/60 : null;
    const trip = this.plan.planned.fuel.trip;
    const unit = this.plan.planned.weightUnit;
    const plannedTripKg = finite(trip) && ['kg','lb'].includes(unit) ? trip * (unit==='lb' ? .45359237 : 1) : null;
    const used = this.takeoff && this.landing ? this.takeoff.fuelKg-this.landing.fuelKg : null;
    const actualTripKg = valid && this.landing?.atDestination && !this.fuelInvalid && used >= 0 ? used : null;
    return {
      flightKey: this.key, phase: this.phase, invalidReason: this.invalidReason, fuelInvalid: this.fuelInvalid,
      references: this.references, events: { out: this.out, takeoff: this.takeoff, landing: this.landing },
      taxiMinutes, plannedTaxiMinutes,
      taxiPlanDeltaMinutes: taxiMinutes != null && plannedTaxiMinutes != null ? taxiMinutes-plannedTaxiMinutes : null,
      taxiExtraMinutes: this.takeoff && taxiMinutes != null && this.references.taxiMinutes != null ? taxiMinutes-this.references.taxiMinutes : null,
      asmaMinutes,
      asmaExtraMinutes: this.landing?.atDestination && asmaMinutes != null && this.references.asmaMinutes != null ? asmaMinutes-this.references.asmaMinutes : null,
      actualTripKg, plannedTripKg,
      fuelDeltaKg: actualTripKg != null && plannedTripKg != null ? actualTripKg-plannedTripKg : null,
    };
  }
}
