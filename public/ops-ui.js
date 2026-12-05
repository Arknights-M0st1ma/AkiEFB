import { currentLive, TELEMETRY_EVENT } from '/efficiency-ui.js';
import { airlineLogoPath } from '/airline-logos.js';
import { drawOpsTraces, hasOpsTraces, icaoRunwayMarkings } from '/ops-charts.js';

const $ = id => document.getElementById(id);
const finite = Number.isFinite;
const svgNS = 'http://www.w3.org/2000/svg';
const phases = {
  idle: 'Confirm a flight plan to record a flight conclusion.',
  recording: 'The desktop bridge will record the approach and landing.',
  landed: 'Landing recorded. The conclusion will be ready after parking and shutdown.',
  shutdown: 'Confirming parking and main engine shutdown…',
  'engine-data': 'Waiting for main engine telemetry to confirm shutdown.',
  complete: 'Completed flight',
};
let report = null, request = 0, statusKey = '';

function element(tag, text) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  return node;
}

function fields(target, values) {
  $(target).replaceChildren(...values.map(([label, value]) => {
    const field = element('div');
    field.append(element('dt', label), element('dd', value));
    return field;
  }));
}

const utc = time => finite(time) ? new Date(time * 1000).toISOString().slice(11, 16) : '—';
const fpm = value => finite(value) ? `${Math.round(value)} fpm` : '—';
const g = value => finite(value) ? `${value.toFixed(2)} G` : '—';
function formatDurationSec(seconds) {
  if (!finite(seconds) || seconds < 0) return '—';
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
function duration(start, end) {
  if (!finite(start) || !finite(end) || end < start) return '—';
  const minutes = Math.floor((end - start) / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const integer = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
const signed = new Intl.NumberFormat('en-GB', { signDisplay: 'exceptZero', maximumFractionDigits: 0 });
const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });

function svg(tag, attrs) {
  const node = document.createElementNS(svgNS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

function timingRows(planned, actual) {
  $('ops-times').replaceChildren(...['out', 'off', 'on', 'in'].map(key => {
    const card = element('div');
    card.className = 'time';
    const head = element('div');
    head.className = 'time-head';
    const delta = finite(actual[key]) && finite(planned[key]) ? Math.round((actual[key] - planned[key]) / 60) : null;
    card.dataset.status = delta == null ? 'unknown' : delta <= 5 ? 'on-time' : delta < 15 ? 'minor' : 'major';
    const difference = delta == null ? '—' : delta === 0 ? 'On time' : `${signed.format(delta)} min`;
    const label = element('span', difference);
    label.className = 'delta';
    head.append(element('strong', key.toUpperCase()), label);
    card.append(head, element('b', utc(actual[key])), element('small', `Plan ${utc(planned[key])}`));
    return card;
  }));
}

function renderFuel(fuel) {
  $('ops-fuel-section').hidden = !fuel || !Object.values(fuel).some(row => finite(row.actual) || finite(row.planned));
  if (!fuel) return;
  const maximum = Math.max(1, ...Object.values(fuel).flatMap(row => [row.actual, row.planned]).filter(finite));
  $('ops-fuel').replaceChildren(...[['Taxi out', fuel.taxiOut], ['Airborne', fuel.airborne],
    ['Taxi in', fuel.taxiIn], ['Block', fuel.block]].map(([label, { actual, planned }]) => {
    const row = element('div');
    row.className = 'fuel-row';
    const head = element('div');
    head.className = 'fuel-head';
    const values = element('span');
    values.className = 'fuel-values';
    const display = value => finite(value) ? integer.format(value) : '—';
    values.append(element('strong', display(actual)), element('small', `/ ${display(planned)}`));
    if (finite(actual) && finite(planned)) {
      const delta = element('span', `${signed.format(Math.round(actual - planned))} kg`);
      delta.className = 'fuel-delta';
      delta.title = 'Actual minus planned';
      values.append(delta);
    }
    head.append(element('span', label), values);
    const bars = element('div');
    bars.className = 'fuel-bars';
    bars.setAttribute('aria-hidden', 'true');
    for (const [name, value] of [['actual', actual], ['plan', planned]]) {
      if (!(value > 0)) continue;
      const bar = element('i');
      bar.className = name;
      bar.style.width = `${100 * value / maximum}%`;
      bars.append(bar);
    }
    row.append(head, bars);
    return row;
  }));
}

function runwayDiagram(location) {
  const plot = $('ops-runway');
  plot.hidden = !location?.runway || !finite(location.thresholdM) || !finite(location.offsetM);
  if (plot.hidden) return;
  const pxPerM = .46;
  const x = distance => 195 + (distance - location.thresholdM) * pxPerM;
  const displacedM = finite(location.displacedM) && location.displacedM > 0 ? location.displacedM : 0;
  const start = Math.max(0, x(0));
  const dispStart = Math.max(0, x(-displacedM));
  const end = Math.min(390, x(location.lengthM ?? Infinity));
  const y = 48 + 74 * location.offsetM / (location.widthM ?? 45);
  plot.replaceChildren(
    svg('rect', { width: 390, height: 113, fill: '#272f35' }),
    ...(displacedM > 0 && start > dispStart ? [
      svg('rect', { x: dispStart, y: 11, width: start - dispStart, height: 74, fill: '#2f383f' }),
      svg('path', { d: `M${dispStart} 11H${start} M${dispStart} 85H${start}`, stroke: '#9aa7b0', 'stroke-width': 1.2 }),
    ] : []),
    svg('rect', { x: start, y: 11, width: Math.max(0, end - start), height: 74, fill: '#38434a' }),
    svg('path', { d: `M${start} 11H${end} M${start} 85H${end}`, stroke: '#f2f1e9', 'stroke-width': 1.5 }),
    svg('path', { d: `M${start} 48H${end}`, stroke: '#f2f1e9', 'stroke-width': 2, 'stroke-dasharray': '17 9' }),
  );
  // Draw threshold piano-key stripes at x(0) when visible in the viewport.
  const thrX = x(0);
  if (thrX >= -24 && thrX <= 390) {
    for (const top of [16, 23, 30, 37, 56, 63, 70, 77]) {
      plot.append(svg('rect', { x: thrX + 2, y: top, width: 14, height: 3.5, fill: '#f2f1e9' }));
    }
  }
  const { aimingM, aimingLenM, tdz } = icaoRunwayMarkings(location.lengthM);
  for (const distance of tdz) {
    for (const [top, height] of [[21, 3], [70, 3]]) {
      plot.append(svg('rect', { x: x(distance), y: top, width: 12, height, fill: '#f2f1e9' }));
    }
  }
  if (aimingM < (location.lengthM ?? Infinity)) {
    const aimW = Math.round(aimingLenM * pxPerM);
    for (const [top, height] of [[19, 10], [67, 10]]) {
      plot.append(svg('rect', { x: x(aimingM), y: top, width: aimW, height, fill: '#f2f1e9' }));
    }
    const aimCenterX = x(aimingM) + aimW / 2;
    if (aimCenterX > 118 && aimCenterX < 285) {
      const aimTag = svg('text', { x: aimCenterX, y: 102, fill: '#b8c4ce', 'font-size': 10, 'text-anchor': 'middle' });
      aimTag.textContent = `Aim ${aimingM} m`;
      plot.append(aimTag);
    }
  }
  const scale = svg('text', { x: 69, y: 102, fill: '#f2f1e9', 'font-size': 11 });
  scale.textContent = '100 m';
  const direction = svg('text', { x: 373, y: 102, fill: '#f2f1e9', 'font-size': 11, 'text-anchor': 'end' });
  direction.textContent = 'Landing direction →';
  plot.append(svg('circle', { cx: 195, cy: y, r: 6, fill: '#84e1ff', stroke: '#20333b', 'stroke-width': 2 }),
    svg('path', { d: 'M16 98h46 m-46 -3v6 m46 -6v6', stroke: '#f2f1e9' }), scale, direction);
}

function renderWind(wind) {
  $('ops-wind').hidden = ![wind?.headwindKt, wind?.crosswindKt].every(finite);
  if ($('ops-wind').hidden) return;
  const head = Math.round(wind.headwindKt), cross = Math.round(wind.crosswindKt);
  $('ops-wind-values').replaceChildren(...[
    [head < 0 ? 'Tailwind' : 'Headwind', head < 0 ? '→' : '←', head],
    [cross === 0 ? 'Crosswind' : cross > 0 ? 'From right' : 'From left', cross === 0 ? '·' : cross > 0 ? '↑' : '↓', cross],
  ].map(([label, arrow, speed]) => {
    const card = element('div');
    card.className = 'wind-card';
    const value = element('dd');
    const icon = element('span', arrow);
    icon.className = 'wind-icon';
    icon.setAttribute('aria-hidden', 'true');
    const reading = element('span', Math.abs(speed) + ' ');
    reading.className = 'wind-speed';
    reading.append(element('small', 'kt'));
    value.append(icon, reading);
    card.append(element('dt', label), value);
    return card;
  }));
}

function redraw() {
  drawOpsTraces($('ops-traces'), report?.landing);
}

function renderLanding(landing) {
  const first = landing?.contacts[0], location = landing?.location;
  $('ops-metrics').hidden = !first;
  $('ops-contacts').hidden = (landing?.contacts.length ?? 0) < 2;
  $('ops-landing-state').textContent = !first ? 'No touchdown samples were captured.' : [
    first.method === 'pre-contact-fit' ? 'Pre-contact fit' : first.method ? 'Last airborne sample · estimate' : 'Raw vertical speed unavailable',
    finite(first.sampleHz) ? `${first.sampleHz.toFixed(1)} Hz near touchdown` : null,
    landing.interrupted ? 'Telemetry interrupted' : null,
  ].filter(Boolean).join(' · ');
  if (first) fields('ops-metrics', [
    ['First contact', fpm(first.rateFpm)], ['Peak load', g(first.peakG)], ['Bounces', String(landing.contacts.length - 1)],
    ...(finite(first.surfaceFpm) ? [['MSFS surface normal', fpm(first.surfaceFpm)]] : []),
  ]);
  $('ops-runway-section').hidden = !location?.runway && !opsTouchdown();
  $('ops-runway-title').textContent = location?.runway ? `Runway ${location.runway}` : 'Touchdown position';
  $('ops-airport-map').hidden = !opsTouchdown();
  runwayDiagram(location);
  const offset = location?.offsetM;
  const side = !finite(offset) ? '' : Math.abs(offset) < .5 ? 'On centerline'
    : `${Math.abs(offset).toFixed(1)} m ${offset > 0 ? 'right' : 'left'}`;
  const threshold = finite(location?.thresholdM)
    ? `${Math.round(Math.abs(location.thresholdM))} m ${location.thresholdM < 0 ? 'before' : 'past'} threshold` : '';
  const coordinates = opsTouchdown();
  $('ops-location').textContent = $('ops-runway').hidden
    ? coordinates ? `${coordinates.lat.toFixed(5)}, ${coordinates.lon.toFixed(5)}` : ''
    : [threshold, side, 'Schematic'].filter(Boolean).join(' · ');
  renderWind(location?.wind);
  $('ops-contact-rows').replaceChildren(...(landing?.contacts ?? []).map((contact, index) => {
    const row = element('tr');
    row.append(element('td', index ? `Bounce ${index}` : 'First'), element('td', `${contact.offsetSec.toFixed(2)} s`),
      element('td', fpm(contact.rateFpm)), element('td', g(contact.peakG)));
    return row;
  }));
  const traces = hasOpsTraces(landing);
  $('ops-plots').hidden = !traces;
  $('ops-trace-state').textContent = traces ? '' : 'No approach traces were captured.';
  $('ops-trace-key').replaceChildren(...(traces ? landing.contacts.slice(0, 2).filter(c => c.offsetSec <= 5).map(({ offsetSec }, index) => {
    const label = element('span');
    const line = element('i');
    if (index) line.className = 'recontact';
    line.setAttribute('aria-hidden', 'true');
    label.append(line, index ? `Second contact +${Number(offsetSec.toFixed(2))} s` : 'First contact 0 s');
    return label;
  }) : []));
  redraw();
}

function renderLogo(airline) {
  const logo = $('ops-logo');
  const tone = document.documentElement.dataset.themeTone ?? 'night';
  const path = airlineLogoPath(airline, tone);
  logo.hidden = !path;
  if (!path) return;
  logo.alt = airline;
  logo.dataset.airline = airline;
  if (logo.getAttribute('src') !== path) logo.src = path;
}

function renderFlight() {
  const { flight, planned, actual } = report;
  $('ops-number').textContent = flight.number || '';
  $('ops-aircraft').textContent = flight.aircraftName || flight.aircraft || '';
  $('ops-registration').textContent = flight.registration || '';
  $('ops-origin').textContent = flight.origin;
  $('ops-destination').textContent = flight.destination;
  $('ops-origin-name').textContent = flight.originName || '';
  $('ops-destination-name').textContent = flight.destinationName || '';
  const timestamp = actual.out ?? report.completedUnix;
  $('ops-date').textContent = date.format(new Date(timestamp * 1000));
  $('ops-date').dateTime = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const airborne = duration(actual.off, actual.on);
  $('ops-airborne').replaceChildren(element('strong', airborne), ' ', element('span', 'airborne'));
  renderLogo(flight.airline);
  const durations = report.plannedDurations;
  $('ops-totals').replaceChildren(...[
    ['Block', 'out', 'in', durations?.blockSec],
    ['Airborne', 'off', 'on', durations?.airborneSec],
  ].map(([label, start, end, plannedSec]) => {
    const field = element('div');
    const value = element('dd', duration(actual[start], actual[end]));
    const planLabel = finite(plannedSec) ? formatDurationSec(plannedSec) : duration(planned[start], planned[end]);
    value.append(' ', element('small', `/ ${planLabel} plan`));
    field.append(element('dt', label), value);
    return field;
  }));
  timingRows(planned, actual);
  renderFuel(report.fuel);
}

export function opsTouchdown() {
  const landing = report?.landing;
  const first = landing?.contacts[0];
  return landing?.location?.icao && finite(first?.latitude) && finite(first.longitude)
    ? { icao: landing.location.icao, lat: first.latitude, lon: first.longitude } : null;
}

export async function refreshOps() {
  const id = ++request;
  try {
    const response = await fetch('/api/ops', { cache: 'no-store' });
    if (!response.ok) throw new Error('OPS is unavailable');
    const data = await response.json();
    if (id !== request) return;
    report = data.report;
    $('ops-state').textContent = phases[data.phase] ?? phases.idle;
    $('ops-report').hidden = !report;
    if (!report) return;
    renderFlight();
    renderLanding(report.landing);
  } catch {
    if (id !== request) return;
    $('ops-state').textContent = 'Could not load the flight conclusion. Open OPS again to retry.';
  }
}

document.addEventListener(TELEMETRY_EVENT, () => {
  if ($('ops-view').hidden) return;
  const { snapshot } = currentLive();
  if (!snapshot?.ops) return;
  const key = [snapshot.bridgeId, snapshot.flightId, snapshot.ops.phase, snapshot.ops.reportId].join('|');
  if (key !== statusKey) { statusKey = key; void refreshOps(); }
});

$('ops-logo').addEventListener('error', () => { $('ops-logo').hidden = true; });
new ResizeObserver(redraw).observe($('ops-traces'));
document.addEventListener('akiefb-theme', () => {
  if (!report || $('ops-view').hidden) return;
  renderLogo(report.flight.airline);
  redraw();
});
