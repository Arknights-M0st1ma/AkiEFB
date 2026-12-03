export const OUT_SPEED_MPS=1.5*1852/3600;
// "Stopped" as the cabin and OPS read it: a parked aircraft reports a fraction of a knot of
// ground-velocity noise, so the tolerance is a knot rather than a tenth.
export const STOP_SPEED_MPS=1*1852/3600;
export const IN_CONFIRM_SECONDS=60;
export const isOutMovement=s=>s.onGround && s.groundSpeedMps>OUT_SPEED_MPS;
// Engines count as shut down once every engine is below 3% N1, which is the first instant an
// arrival is on blocks. Aircraft that do not report N1 (turboprops) fall back to the boolean
// engine-running flags.
export function enginesShutDown(s) {
  if (s.engineN1?.length) return s.engineN1.every(value => Number.isFinite(value) && value >= 0 && value < 3);
  if (s.engineRunning?.length) return s.engineRunning.every(value => value === 0 || value === false);
  return false;
}
