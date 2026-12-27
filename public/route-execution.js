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
export async function sendRouteAction({ plan, flightId, snapshot, action, index, text }) {
  const { fresh, snapshot: current } = currentLive();
  const log = snapshot?.navlog;
  const signature = navlogSignature(plan);
  const modify = action === 'modify' || action === 'revert';
  const sameFlight = value => value?.flightId === flightId && value.simulator === snapshot.simulator &&
    value.navlog?.flightKey === navlogKey(plan);
  const matches = value => sameFlight(value) && value.navlog.signature === signature;
  if (!plan || !flightId || !log || !matches(snapshot) || !matches(current))
    throw new Error(modify ? 'Route changed. Reopen Modify.' : 'Route changed. Reopen the waypoint.');
  if (modify) {
    if (current.navlog.route?.direct) throw new Error('Cancel Direct to before modifying the route');
  } else if (action === 'direct') {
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
      routeSignature: signature, expectedDirectId: log.route?.direct?.id ?? null, action, index,
      ...(modify && { expectedRevision: current.navlog.revision, text }) }),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Unable to update the EFB route');
  const latest = currentLive().snapshot;
  const valid = modify ? sameFlight : matches;
  if (!valid(result) || !valid(latest)) throw new Error('Route changed. Check LOG.');
  if (modify && (result.navlog.modification?.text ?? null) !== (action === 'revert' ? null : text)) {
    throw new Error('Restart the updated Bridge to modify the route.');
  }
  // The telemetry stream may have delivered this change and newer samples
  // while the bridge was saving. Never rewind to an older acknowledgement.
  if (latest.navlog.revision > result.navlog.revision ||
      (latest.navlog.revision === result.navlog.revision &&
       latest.latest?.receivedAtMs > result.latest?.receivedAtMs)) return;
  applyLiveSnapshot(result);
}
