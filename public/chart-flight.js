export function createTakeoffDetector() {
  let simulator, onGround, groundSince, departed = false;
  return ({ snapshot, fresh }) => {
    const sample = snapshot?.latest;
    if (simulator !== snapshot?.simulator) {
      simulator = snapshot?.simulator;
      departed = false;
      onGround = groundSince = undefined;
    }
    if (!fresh || sample?.paused || sample?.replay || typeof sample?.onGround !== 'boolean') {
      onGround = groundSince = undefined;
      return false;
    }
    const now = sample.receivedAtMs;
    if (sample.onGround) {
      groundSince ??= now;
      if (now - groundSince >= 10000) departed = false;
    } else groundSince = undefined;
    const takeoff = !departed && onGround === true && !sample.onGround;
    onGround = sample.onGround;
    departed ||= takeoff;
    return takeoff;
  };
}

const fraction = value => Math.max(0, Math.min(1, value));

export function aircraftZoom({ altitudeFt, speedKt }) {
  if (!Number.isFinite(altitudeFt) || !Number.isFinite(speedKt)) return null;
  return 10 - 5 * (.6 * fraction(altitudeFt / 35000) + .4 * fraction((speedKt - 100) / 350));
}

export function easeAircraftZoom(current, target, elapsed) {
  return Math.abs(target - current) < .025 ? target
    : current + (target - current) * (1 - Math.exp(-elapsed / 230));
}
