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
    // Preserve the last confirmed ground observation until OOOI accepts liftoff.
    if (snapshot.live?.detection?.state === 'liftoff') return false;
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
  const cruise = .6 * fraction(altitudeFt / 35000) + .4 * fraction((speedKt - 100) / 350);
  // Stay on the detailed basemap at cruise, with a closer view near the airport.
  return 10.5 - 4.5 * cruise;
}

export function easeAircraftZoom(current, target, elapsed) {
  return Math.abs(target - current) < .025 ? target
    : current + (target - current) * (1 - Math.exp(-elapsed / 230));
}

// The caller has already checked that this is exactly the next sequence number.
// If the count did not grow, the server evicted one point from the oldest segment.
export function appendTrackDelta(segments, summary, previousCount) {
  const point = summary.last;
  if (!Array.isArray(point) || point.length < 2) return false;
  if (summary.break || !segments.length) segments.push([point]);
  else segments.at(-1).push(point);
  if (summary.count === previousCount) {
    if (segments[0].length === 1) segments.shift();
    else segments[0].shift();
  }
  return true;
}
