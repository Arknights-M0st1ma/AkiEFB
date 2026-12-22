import { navlogKey, navlogSignature } from './navlog-model.js';
import { departureSelection, withDeparture } from './navlog-departure.js';

// Crew edits are serialized. A slow lookup must not win over a subsequent selection or Undo.
export function createNavlogSync({ show, warn, apply, fetcher = fetch }) {
  let plan, flightId, simulator, clearance, displayed, pending, sequence = 0;
  let queue = Promise.resolve();

  function select(next) {
    if (!plan) return;
    clearance = next;
    const token = ++sequence;
    const { rwy, sid, trans } = next;
    const body = { action: 'departure', flightId, simulator, clearance: { rwy, sid, trans },
      flightKey: navlogKey(plan), routeSignature: navlogSignature(plan) };
    warn('');
    pending = true;
    queue = queue.then(async () => {
      if (token !== sequence) return;
      try {
        const response = await fetcher('/api/xplane/navlog', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
        });
        const result = await response.json();
        if (token !== sequence) return;
        if (!response.ok) throw new Error(result.error);
        if (simulator && result.simulator !== simulator) return;
        if (result.flightId !== flightId || result.navlog?.flightKey !== body.flightKey) return;
        apply(result);
      } catch (error) {
        if (token === sequence) warn('LOG unchanged · ' + (error.message || 'Check the bridge connection'));
      } finally {
        if (token === sequence) pending = false;
      }
    });
    return queue;
  }

  function observe(snapshot) {
    const log = snapshot?.navlog;
    if (!plan || snapshot?.flightId !== flightId || log?.flightKey !== navlogKey(plan)) return;
    const connected = simulator !== snapshot.simulator;
    simulator = snapshot.simulator;
    const departure = log.departure;
    const key = departure ? JSON.stringify(departure) : '';
    if (displayed !== key) {
      const active = withDeparture(plan, departure);
      if (navlogSignature(active) !== log.signature) return;
      displayed = key;
      show(active);
      if (!pending) {
        const selected = departureSelection(plan.flight, clearance);
        const mismatch = selected && departure && (selected.runway !== departure.rwy ||
          selected.procedure !== departure.sid || selected.transition !== departure.trans);
        warn(mismatch ? 'LOG still uses ' + departure.sid + ' · Check the DEP clearance' : '');
      }
    }
    // Restore pre-upgrade local clearances only when the bridge has no revised route.
    if (connected && !pending && !departure && departureSelection(plan.flight, clearance)) select(clearance);
  }

  return {
    select, observe,
    setFlight(next, id, saved, snapshot) {
      sequence++;
      pending = false;
      plan = next;
      flightId = id;
      clearance = saved;
      simulator = null;
      displayed = null;
      warn('');
      observe(snapshot);
      if (displayed === null) {
        displayed = '';
        show(plan);
      }
    },
  };
}
