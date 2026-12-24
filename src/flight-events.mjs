import { distanceNm } from '../public/navlog-model.js';

// The brake-release path needs two distinct rolling samples above 0.75 kt.
export const OUT_SPEED_MPS = 0.75 * 1852 / 3600;
export const OUT_ROLL_FRAMES = 2;
export const PARKING_BRAKE_ON = 0.5;
const PARKED_SECONDS = 2;
const PARKED_RADIUS_M = 0.75;
const MAX_ROLL_GAP_SECONDS = 5;
const POSITION_GRACE_SECONDS = 2;
const MIN_PROGRESS_M = 0.25;
// "Stopped" as the cabin and OPS read it: a parked aircraft reports a fraction of a knot of
// ground-velocity noise, so the tolerance is a knot rather than a tenth.
export const STOP_SPEED_MPS = 1 * 1852 / 3600;
export const IN_CONFIRM_SECONDS = 60;

// Anti-collision beacon light ON when telemetry provides it; falls back to true when omitted.
export function beaconActive(s) {
  if (typeof s?.beaconLightsOn === 'boolean') return s.beaconLightsOn;
  return true;
}

export function parkingBrakeEngaged(s) {
  return Number.isFinite(s?.parkingBrake) && s.parkingBrake >= PARKING_BRAKE_ON;
}

export const isOutMovement = s => Boolean(
  s?.onGround
  && Number.isFinite(s.parkingBrake)
  && !parkingBrakeEngaged(s)
  && beaconActive(s)
  && Number.isFinite(s.groundSpeedMps)
  && s.groundSpeedMps > OUT_SPEED_MPS
);

// The fast path and displacement path share continuity checks, but each captures
// its own first qualifying frame (including fuel and both clocks).
export class OutDetector {
  constructor() {
    this.reset();
  }

  reset() {
    this.previous = null;
    this.brakeReleased = false;
    this.seenStopped = false;
    this.method = null;
    this.clearRoll();
  }

  clearRoll() {
    this.rollFrames = 0;
    this.candidate = null;
    this.parked = null;
    this.motion = null;
  }

  /**
   * Feeds a telemetry sample and an optional factory that builds the OUT event payload on the
   * first rolling frame. Returns the committed payload when the roll gate confirms, else null.
   */
  update(s, makeEvent = () => s) {
    if (s?.onGround !== true || s.paused || s.replay || !Number.isFinite(s.simTimeSec)) {
      this.reset();
      return null;
    }
    const dt = s.simTimeSec - this.previous?.simTimeSec;
    if (dt === 0) return null;
    // A long gap breaks both the brake transition and displacement evidence.
    // Keep this frame as the first observation of the new sequence.
    if (dt > MAX_ROLL_GAP_SECONDS) this.reset();
    const prev = this.previous;
    const stepM = (distanceNm(prev, s) ?? 0) * 1852;
    // Catch stand changes and short teleports below the service's flight-wide jump limit.
    const speed = Math.max(0, s.groundSpeedMps ?? 0, prev?.groundSpeedMps ?? 0);
    const maxStepM = Math.min(30, 2 * speed + 4) * Math.max(1, Math.min(dt, MAX_ROLL_GAP_SECONDS));
    if (dt < 0 || stepM > maxStepM) {
      this.reset();
      return null;
    }
    this.previous = s;
    if (!Number.isFinite(s.parkingBrake) || parkingBrakeEngaged(s)) this.brakeReleased = false;
    else if (this.seenStopped && parkingBrakeEngaged(prev)) this.brakeReleased = true;
    // A brake toggle while joining a moving aircraft is not a release from the stand.
    if (s.groundSpeedMps <= OUT_SPEED_MPS) this.seenStopped = true;
    if (this.brakeReleased && isOutMovement(s)) {
      if (this.rollFrames === 0) this.candidate = makeEvent(s);
      this.rollFrames += 1;
      if (this.rollFrames >= OUT_ROLL_FRAMES) {
        this.method = 'brake release';
        return this.candidate;
      }
    } else {
      this.rollFrames = 0;
      this.candidate = null;
    }

    return this.observeDisplacement(s, prev, makeEvent);
  }

  // Add-ons can drive the tug outside the simulator's brake, beacon or speed variables.
  // Require a parked baseline, repeated physical movement and independent corroboration.
  observeDisplacement(s, prev, makeEvent) {
    const rolling = s.groundSpeedMps > OUT_SPEED_MPS;
    if (!this.motion) {
      // Compare with a fixed anchor. At high sample rates even a moving aircraft
      // may advance only centimetres between individual samples.
      const parked = this.parked;
      if (!rolling && (!parked || distanceNm(parked, s) * 1852 <= PARKED_RADIUS_M)) {
        this.parked ??= s;
        return null;
      }
      this.parked = null;
      if (!parked || prev.simTimeSec - parked.simTimeSec < PARKED_SECONDS) return null;
      this.motion = { origin: parked, start: s.simTimeSec, event: makeEvent(s),
        progressAt: s.simTimeSec, distanceM: 0, advances: 0 };
    }
    const motion = this.motion;
    // Position may update later and less often than speed. Count only net progress
    // away from the stand, so short tugs and oscillating GPS noise cannot accumulate.
    const distanceM = (distanceNm(motion.origin, s) ?? 0) * 1852;
    if (distanceM - motion.distanceM >= MIN_PROGRESS_M) {
      motion.advances++;
      motion.progressAt = s.simTimeSec;
      motion.distanceM = distanceM;
    }
    if (s.simTimeSec - motion.progressAt > POSITION_GRACE_SECONDS) {
      this.motion = null;
      if (!rolling) this.parked = s;
      return null;
    }
    const cue = this.brakeReleased || s.beaconLightsOn === true || engineShutdownState(s) === 'running';
    if (!rolling && !cue) return null;
    const supported = rolling && cue;
    if (motion.advances < 3 || s.simTimeSec - motion.start < (supported ? 3 : 5)
        || distanceM < (supported ? 6 : 10)) return null;
    this.method = 'displacement';
    return motion.event;
  }
}

// Either signal can be absent, but a reported running engine or spinning turbine vetoes IN.
export function engineShutdownState(s) {
  const n1 = s.engineN1, running = s.engineRunning;
  if (!n1?.length && !running?.length) return 'unavailable';
  const spooledDown = n1?.length ? n1.every(value => Number.isFinite(value) && value >= 0 && value < 3) : null;
  const stopped = running?.length ? running.every(value => value === 0 || value === false) : null;
  if (spooledDown != null && stopped != null && spooledDown !== stopped) return 'disagree';
  return (spooledDown ?? stopped) ? 'off' : 'running';
}

export const enginesShutDown = s => engineShutdownState(s) === 'off';
