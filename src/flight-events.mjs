// Roll gate after dynamic parking brake release: 0.75 kt (middle of 0.5–1.0 kt band)
// sustained for 2 consecutive frames.
export const OUT_SPEED_MPS = 0.75 * 1852 / 3600;
export const OUT_ROLL_FRAMES = 2;
export const PARKING_BRAKE_ON = 0.5;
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
  && !parkingBrakeEngaged(s)
  && beaconActive(s)
  && Number.isFinite(s.groundSpeedMps)
  && s.groundSpeedMps > OUT_SPEED_MPS
);

/**
 * Real-world ACARS OOOI OUT state machine:
 * 1. Anti-collision beacon light must be ON (`beaconLightsOn === true` when reported).
 * 2. Parking brake must experience a dynamic transition from Engaged (>= 0.5) to Released (< 0.5).
 *    Spawning with parking brake already off will not trigger OUT until cycled ON -> OFF.
 * 3. Instant roll gate: groundspeed > 0.75 kt for 2 consecutive frames after brake release.
 */
export class OutDetector {
  constructor() {
    this.reset();
  }

  reset() {
    this.brakeWasEngaged = false;
    this.brakeReleased = false;
    this.rollFrames = 0;
    this.candidate = null;
  }

  clearRoll() {
    this.rollFrames = 0;
    this.candidate = null;
  }

  /**
   * Feeds a telemetry sample and an optional factory that builds the OUT event payload on the
   * first rolling frame. Returns the committed payload when the roll gate confirms, else null.
   */
  update(s, makeEvent = () => s) {
    if (!s || !s.onGround || s.paused || s.replay || !Number.isFinite(s.parkingBrake)) {
      this.clearRoll();
      return null;
    }
    if (parkingBrakeEngaged(s)) {
      this.brakeWasEngaged = true;
      this.brakeReleased = false;
      this.clearRoll();
      return null;
    }
    if (this.brakeWasEngaged) {
      this.brakeReleased = true;
      this.brakeWasEngaged = false;
    }
    const rolling = Number.isFinite(s.groundSpeedMps) && s.groundSpeedMps > OUT_SPEED_MPS;
    if (this.brakeReleased && beaconActive(s) && rolling) {
      if (this.rollFrames === 0) this.candidate = makeEvent(s);
      this.rollFrames += 1;
      if (this.rollFrames >= OUT_ROLL_FRAMES) {
        const committed = this.candidate;
        this.clearRoll();
        return committed;
      }
      return null;
    }
    this.clearRoll();
    return null;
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
