// Watches the departure and arrival METARs and shows the same kind of prompt the
// OOOI phase detection uses. The rules live in metar-watch.js; this file owns the
// polling and the card.
import { currentLive } from '/efficiency-ui.js';
import { distanceNm } from '/navlog-model.js';
import { DEPARTURE_RANGE_NM, MetarWatch, metarTime } from '/metar-watch.js';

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

export function startMetarAlerts({ flight, refreshMs = REFRESH_MS, fetcher = (...args) => fetch(...args) }) {
  const dialog = $('metar-dialog');
  const watch = new MetarWatch();
  let timer, animation, flightKey = null, polling = false;

  function close() { if (dialog.open) dialog.close(); }

  function show({ role, icao, report, previous, rangeNm }) {
    $('metar-title').textContent = role === 'arrival' ? 'Arrival METAR Updated' : 'Departure METAR Updated';
    $('metar-airport').textContent = icao;
    $('metar-role').textContent = role === 'arrival' ? `Within ${Math.round(rangeNm)} NM` : 'Before departure';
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
      const events = snapshot?.live?.events ?? null;
      const departed = Boolean(events?.off || events?.on || events?.in);
      const originRange = live && Number.isFinite(live.latitude) && Number.isFinite(live.longitude)
        ? distanceNm(
          { latitude: live.latitude, longitude: live.longitude },
          { latitude: path.originLatitude, longitude: path.originLongitude })
        : null;
      const watchDeparture = !departed && live?.onGround !== false
        && !(Number.isFinite(originRange) && originRange > DEPARTURE_RANGE_NM);
      const [departure, arrival] = await Promise.all([
        watchDeparture ? readMetar(path.origin) : Promise.resolve(null),
        path.destination ? readMetar(path.destination) : Promise.resolve(null),
      ]);
      const departureHit = watch.observe({
        role: 'departure',
        icao: path.origin,
        report: departure,
        onGround: live?.onGround === true,
        departed,
        originRangeNm: originRange,
      });
      if (departureHit) show(departureHit);
      if (path.destination) {
        const range = live && Number.isFinite(live.latitude) && Number.isFinite(live.longitude)
          ? distanceNm(
            { latitude: live.latitude, longitude: live.longitude },
            { latitude: path.destinationLatitude, longitude: path.destinationLongitude })
          : null;
        const arrivalHit = watch.observe({ role: 'arrival', icao: path.destination, report: arrival, rangeNm: range });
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
