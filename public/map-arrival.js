// One arrival per leg in this tablet tab. A clock correction or a new connection
// must not turn an already-consumed ON into another request to change the view.
export function createMapArrival() {
  const storageKey = 'akiefb-map-arrival';
  let id, key, destination, leg, mode, restoreGround;
  function save(next) {
    if (!leg || mode === next) return;
    mode = next;
    try { sessionStorage.setItem(storageKey, JSON.stringify({ leg, mode })); } catch { /* In memory. */ }
  }
  return {
    setFlight(flightId, flightKey, airport) {
      id = flightId;
      key = flightKey;
      destination = /^[A-Z][A-Z0-9]{3}$/.test(airport ?? '') && airport !== 'ZZZZ' ? airport : '';
      const next = id && key ? key + '/' + destination : '';
      if (next === leg) return;
      leg = next;
      mode = '';
      restoreGround = false;
      try {
        const saved = JSON.parse(sessionStorage.getItem(storageKey));
        if (leg && saved?.leg === leg) {
          mode = saved.mode;
          restoreGround = mode === 'ground';
        }
      } catch { /* In memory. */ }
    },
    observe(snapshot) {
      if (!leg || snapshot?.flightId !== id || snapshot.live?.flightKey !== key) return;
      const { events, autoAvailable, detection } = snapshot.live;
      if (mode === 'ground' || mode === 'chart') return;
      if (events?.on && events.on.source !== 'manual' && autoAvailable?.on && destination) {
        save('pending');
      } else if (events?.off || events?.on || ['airborne', 'touchdown'].includes(detection?.state)) {
        save('departed');
      }
    },
    takeArrival(enteringMap = false) {
      if (mode !== 'pending' && !(enteringMap && restoreGround)) return;
      restoreGround = false;
      save('ground');
      return { autoArrival: destination };
    },
    select(view) {
      restoreGround = false;
      if (mode === 'ground' || mode === 'chart') save(view);
    },
    get mode() { return mode; },
  };
}
