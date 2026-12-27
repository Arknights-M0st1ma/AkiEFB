import { navlogKey, navlogSignature } from './navlog-model.js';
import { arrivalSelection, arrivalSummary, departureSelection, withProcedures } from './navlog-procedures.js';

const sides = {
  departure: { select: departureSelection, fields: ['rwy', 'sid', 'trans'], name: 'DEP' },
  arrival: { select: arrivalSelection, fields: ['rwy', 'star', 'trans', 'app', 'via'], name: 'ARR' },
};

function mismatch(side, selected, active) {
  if (!selected || !active) return '';
  const departure = side === 'departure';
  const label = departure ? active.sid : active.star;
  if (selected.runway === active.rwy && selected.procedure === label && selected.transition === active.trans &&
      (departure || selected.approach === active.app && selected.via === active.via)) return '';
  const current = departure ? label : arrivalSummary(active);
  return 'LOG still uses ' + current + ' · Check the ' + sides[side].name + ' clearance';
}

// Serialize bridge edits, but supersede only pending edits to the same end of this flight.
export function createNavlogSync({ show, warn, apply, fetcher = fetch }) {
  let plan, flightId, simulator, clearances, displayed, pending;
  let queue = Promise.resolve();

  function select(side, next) {
    if (!plan) return;
    clearances[side] = next;
    const clearance = Object.fromEntries(sides[side].fields.map(field => [field, next[field]]));
    const body = { action: side, flightId, simulator, clearance,
      flightKey: navlogKey(plan), routeSignature: navlogSignature(plan) };
    warn('', side);
    pending[side] = body;
    queue = queue.then(async () => {
      if (pending[side] !== body) return;
      try {
        const response = await fetcher('/api/xplane/navlog', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
        });
        const result = await response.json();
        if (pending[side] !== body) return;
        if (!response.ok) throw new Error(result.error);
        if (simulator && result.simulator !== simulator) return;
        if (result.flightId !== flightId || result.navlog?.flightKey !== body.flightKey) return;
        apply(result);
      } catch (error) {
        if (pending[side] === body) warn('LOG unchanged · ' + (error.message || 'Check the bridge connection'), side);
      } finally {
        if (pending[side] === body) delete pending[side];
      }
    });
    return queue;
  }

  function observe(snapshot) {
    const log = snapshot?.navlog;
    if (!plan || snapshot?.flightId !== flightId || log?.flightKey !== navlogKey(plan)) return;
    const connected = simulator !== snapshot.simulator;
    const keys = { departure: JSON.stringify(log.departure || null), arrival: JSON.stringify(log.arrival || null),
      modification: log.modification?.text, signature: log.signature };
    const previous = displayed;
    if (connected || !previous || keys.departure !== previous.departure || keys.arrival !== previous.arrival ||
        keys.modification !== previous.modification || keys.signature !== previous.signature) {
      const active = withProcedures(plan, log.departure, log.arrival, log.modification);
      if (navlogSignature(active) !== log.signature) return;
      if (connected && simulator) pending = {};
      simulator = snapshot.simulator;
      displayed = keys;
      show(active, flightId);
      for (const [side, config] of Object.entries(sides)) {
        if (pending[side] || !connected && previous?.[side] === keys[side]) continue;
        const selected = config.select(plan.flight, clearances[side]);
        // Restore a pre-upgrade local clearance only if the bridge has no revision on this side.
        if (connected && !log[side] && selected) select(side, clearances[side]);
        else warn(mismatch(side, selected, log[side]), side);
      }
    }
  }

  return {
    select, observe,
    setFlight(next, id, saved, snapshot) {
      pending = {};
      plan = next;
      flightId = id;
      clearances = { ...saved };
      simulator = null;
      displayed = null;
      for (const side of Object.keys(sides)) warn('', side);
      observe(snapshot);
      if (!displayed) show(plan, flightId);
    },
  };
}
