import { canDirectTo, navlogKey, navlogSignature, validPosition } from './navlog-model.js';
import { applyLiveSnapshot, currentLive } from './efficiency-ui.js';

export function directUnavailable(snapshot) {
  const sample = snapshot?.latest;
  if (snapshot?.connection !== 'connected' || !Number.isFinite(sample?.receivedAtMs) ||
      Date.now() - sample.receivedAtMs >= 5000 || !validPosition(sample)) return 'No live position';
  if (sample.replay) return 'Replay active';
  if (sample.paused) return 'Simulator paused';
  if (sample.onGround !== false) return 'Airborne only';
  return '';
}

// MAP and LOG both edit the bridge's EFB navlog. The bridge owns the
// authoritative position, skip records and persistence for each simulator.
export async function sendRouteAction({ plan, flightId, snapshot, action, index }) {
  const { fresh, snapshot: current } = currentLive();
  const log = snapshot?.navlog;
  const signature = navlogSignature(plan);
  const matches = value => value?.flightId === flightId && value.simulator === snapshot.simulator &&
    value.navlog?.flightKey === navlogKey(plan) && value.navlog.signature === signature;
  if (!plan || !flightId || !log || !matches(snapshot) || !matches(current))
    throw new Error('Route changed. Reopen the waypoint.');
  if (action === 'direct') {
    const reason = directUnavailable(current);
    if (!fresh || reason) throw new Error(reason || 'No live position');
    if (!canDirectTo(plan.planned.navlog, index, log.records, log.route, log.progress))
      throw new Error('Select a waypoint ahead');
  } else if (action !== 'resume' || !log.route?.direct) {
    throw new Error('No active direct to cancel');
  }
  const response = await fetch('/api/xplane/navlog', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ flightId, simulator: snapshot.simulator, flightKey: log.flightKey,
      routeSignature: signature, expectedDirectId: log.route?.direct?.id ?? null, action, index }),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Unable to update the EFB route');
  const latest = currentLive().snapshot;
  if (!matches(result) || !matches(latest)) throw new Error('Route changed. Check LOG.');
  // The telemetry stream may have delivered this change and newer samples
  // while the bridge was saving. Never rewind to an older acknowledgement.
  if (latest.navlog.revision > result.navlog.revision ||
      (latest.navlog.revision === result.navlog.revision &&
       latest.latest?.receivedAtMs > result.latest?.receivedAtMs)) return;
  applyLiveSnapshot(result);
}
