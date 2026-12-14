// Watches the departure and arrival METARs and shows the same kind of prompt the
// OOOI phase detection uses. The rules live in metar-watch.js; this file owns the
// polling and the card.
import { currentLive } from '/efficiency-ui.js';
import { distanceNm } from '/navlog-model.js';
import { DEFAULT_TRANSITION_ALT_FT, MetarWatch, metarTime } from '/metar-watch.js';

const $ = id => document.getElementById(id);
const REFRESH_MS = 60_000;
const SHOW_MS = 15_000;

/** HHMM Z for today's reports, MM-DD HHMM Z for older ones. */
export function metarClock(report) {
  const stamp = metarTime(report);
  if (!stamp) return '—';
  const date = new Date(stamp * 1000);
  const time = `${String(date.getUTCHours()).padStart(2, '0')}${String(date.getUTCMinutes()).padStart(2, '0')}Z`;
  const today = new Date().toISOString().slice(0, 10);
  return date.toISOString().slice(0, 10) === today ? time : `${date.toISOString().slice(5, 10)} ${time}`;
}

export function startMetarAlerts({ flight, onDeparture, refreshMs = REFRESH_MS, fetcher = (...args) => fetch(...args) }) {
  const dialog = $('metar-dialog');
  const watch = new MetarWatch();
  const navdataTaCache = new Map();
  let timer, animation, flightKey = null, polling = false;

  function close() { if (dialog.open) dialog.close(); }

  function show({ role, icao, report, previous, rangeNm, onGround, transitionAltitudeFt }) {
    $('metar-title').textContent = role === 'arrival' ? 'Arrival METAR Updated' : 'Departure METAR Updated';
    $('metar-airport').textContent = icao;
    $('metar-role').textContent = role === 'arrival'
      ? `Within ${Math.round(rangeNm)} NM`
      : onGround === false
        ? `Below TA (${Math.round(transitionAltitudeFt ?? DEFAULT_TRANSITION_ALT_FT)} ft)`
        : 'Before departure';
    $('metar-new-time').textContent = metarClock(report);
    $('metar-new-text').textContent = report?.text ?? '';
    const oldText = previous?.text ?? '';
    $('metar-old-block').hidden = !oldText;
    $('metar-old-time').textContent = oldText ? metarClock(previous) : '';
    $('metar-old-text').textContent = oldText;
    dialog.showModal();
    animation = $('metar-progress').animate?.(
      [{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: SHOW_MS, fill: 'forwards' });
    timer = setTimeout(close, SHOW_MS);
  }

  async function readMetar(icao) {
    const response = await fetcher('/api/airport-weather?icao=' + encodeURIComponent(icao), { cache: 'no-store' });
    if (!response.ok) return null;
    const data = await response.json();
    return data?.metar ?? null;
  }

  async function resolveDepartureTransitionAltFt(path) {
    if (Number.isFinite(path?.originTransitionAltitudeFt) && path.originTransitionAltitudeFt > 0) {
      return path.originTransitionAltitudeFt;
    }
    const icao = path?.origin;
    if (!icao) return DEFAULT_TRANSITION_ALT_FT;
    if (navdataTaCache.has(icao)) return navdataTaCache.get(icao);
    try {
      const response = await fetcher('/api/airport-runways?icao=' + encodeURIComponent(icao), { cache: 'no-store' });
      if (response.ok) {
        const data = await response.json();
        const ta = data?.brief?.transitionAltitudeFt;
        const resolved = Number.isFinite(ta) && ta > 0 ? ta : DEFAULT_TRANSITION_ALT_FT;
        navdataTaCache.set(icao, resolved);
        return resolved;
      }
    } catch { /* Fall back to default transition altitude if navdata lookup fails. */ }
    return DEFAULT_TRANSITION_ALT_FT;
  }

  async function poll() {
    if (polling || document.hidden) return;
    const plan = flight();
    const path = plan?.flight;
    if (!path?.origin) {
      flightKey = null;
      watch.reset();
      return;
    }
    const key = `${path.airline?.callsign ?? path.number}:${plan.planned?.times?.offBlockUnix}`;
    if (key !== flightKey) {
      flightKey = key;
      watch.reset();
    }
    polling = true;
    try {
      const { snapshot } = currentLive();
      const live = snapshot?.latest ?? null;
      const events = snapshot?.live?.flightKey === key ? snapshot.live.events : null;
      const departed = Boolean(events?.off || events?.on || events?.in);
      const landed = Boolean(events?.on || events?.in);
      const altitudeFt = live && Number.isFinite(live.elevationM) ? live.elevationM / 0.3048 : null;
      const originRange = live && Number.isFinite(live.latitude) && Number.isFinite(live.longitude)
        ? distanceNm(
          { latitude: live.latitude, longitude: live.longitude },
          { latitude: path.originLatitude, longitude: path.originLongitude })
        : null;
      const destRange = path.destination && live && Number.isFinite(live.latitude) && Number.isFinite(live.longitude)
        ? distanceNm(
          { latitude: live.latitude, longitude: live.longitude },
          { latitude: path.destinationLatitude, longitude: path.destinationLongitude })
        : null;
      const transitionAltitudeFt = await resolveDepartureTransitionAltFt(path);
      const watchDeparture = watch.shouldWatchDeparture({
        onGround: live?.onGround,
        departed,
        landed,
        altitudeFt,
        transitionAltitudeFt,
        originRangeNm: originRange,
      });
      const watchArrival = Boolean(path.destination) && watch.shouldWatchArrival({
        onGround: live?.onGround,
        departed,
        landed,
        rangeNm: destRange,
      });
      const [departure, arrival] = await Promise.all([
        watchDeparture ? readMetar(path.origin) : Promise.resolve(null),
        watchArrival ? readMetar(path.destination) : Promise.resolve(null),
      ]);
      if (flight() !== plan) return;
      if (watchDeparture) onDeparture?.(path.origin, departure);
      const departureHit = watch.observe({
        role: 'departure',
        icao: path.origin,
        report: departure,
        onGround: live?.onGround,
        departed,
        landed,
        altitudeFt,
        transitionAltitudeFt,
        originRangeNm: originRange,
      });
      if (departureHit) show(departureHit);
      if (path.destination) {
        const arrivalHit = watch.observe({
          role: 'arrival',
          icao: path.destination,
          report: arrival,
          onGround: live?.onGround,
          departed,
          landed,
          rangeNm: destRange,
        });
        if (arrivalHit) show(arrivalHit);
      }
    } catch {
      // Weather is best effort: a failed refresh is retried on the next tick.
    } finally {
      polling = false;
    }
  }

  $('metar-close').onclick = close;

  dialog.addEventListener('close', () => {
    clearTimeout(timer);
    animation?.cancel();
  });

  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const { top, right, bottom, left } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
  });

  const interval = setInterval(poll, refreshMs);
  void poll();
  return { poll, stop() { clearInterval(interval); close(); } };
}
