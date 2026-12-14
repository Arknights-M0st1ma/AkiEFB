import { navlogKey } from './navlog-model.js';
import { FLUIDS, SEASON } from './deice-fluids.js';
import { assessWeather, weatherSignature } from './deice-weather.js';
import { assessTreatment, daylightAt, groundState, startUnix, trackTreatment, validRecord } from './deice-model.js';

const STORAGE = 'akiefb-deice-v1';
const utc = unix => new Date(unix * 1000).toISOString().slice(11, 16);
const temp = oatC => oatC.toFixed(1) + '°C';
const range = (low, high) => low === high ? String(low) : low + '–' + high;
const $ = id => document.getElementById('deice-' + id);
function show(id, value) {
  const el = $(id);
  if (el && el.textContent !== value) el.textContent = value;
}
function message(id, value) {
  const el = $(id);
  if (!el) return;
  el.hidden = !value;
  if (el.textContent !== (value || '')) el.textContent = value || '';
}

export function bindDeice({ read, write, currentLive }) {
  const dialog = $('dialog');
  const pill = document.getElementById('hot-pill');
  const departure = document.getElementById('dep-deice');
  const icing = document.getElementById('icing-deice');
  const names = new Map(Array.from($('weather').options, option => [option.value, option.text]));
  const name = code => names.get(code) ?? 'Check weather';
  let plan, key, metar, record, manualSignature, savedMinute;
  let editing = false, timeEdited = false, request = 0, lastFetch = 0;
  let optionsKey = '', choice = null;

  for (const fluid of FLUIDS) $('product').add(new Option(fluid.name, fluid.id));
  show('footnote', 'FAA ' + SEASON + ' · Simulation estimates only. Always check for contamination.');

  function save(next) {
    record = next;
    savedMinute = next && Math.floor(next.checked / 60);
    $('storage').hidden = write(STORAGE, next);
  }

  function resetForm({ keepWeather = false, keepProduct = false } = {}) {
    const savedWeather = keepWeather ? $('weather').value : '';
    const savedProduct = keepProduct ? $('product').value : '';
    for (const field of ['wing', 'weather', 'product', 'start']) $(field).value = '';
    $('weather').value = savedWeather;
    $('product').value = savedProduct;
    $('confirm').checked = false;
    const taxi = plan?.planned?.times?.taxiSeconds;
    $('minutes').value = Number.isFinite(taxi) ? Math.ceil(taxi / 60) : '';
    timeEdited = false;
    choice = null;
    if (!keepWeather) manualSignature = null;
  }

  function onDeparture(station, report) {
    if (station !== plan?.flight.origin) return;
    request++;
    $('refresh').disabled = false;
    metar = report;
    lastFetch = Date.now();
    refresh();
  }

  // Share the normal METAR watch. Fetch on demand only when opening before its next tick.
  async function fetchReport() {
    if (!plan || $('refresh').disabled) return;
    const id = ++request, station = plan.flight.origin;
    $('refresh').disabled = true;
    let report = null;
    try {
      const response = await fetch('/api/airport-weather?icao=' + encodeURIComponent(station), { cache: 'no-store' });
      if (response.ok) report = (await response.json())?.metar ?? null;
    } catch { /* Manual observations remain available in offline simulator sessions. */ }
    if (id === request) onDeparture(station, report);
  }

  function drawOptions(result) {
    const signature = JSON.stringify([$('product').value, result.options, result.preferred]);
    if (optionsKey !== signature) {
      optionsKey = signature;
      $('options').replaceChildren(...result.options.map(option => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.mix = option.mix;
        const mix = document.createElement('b'), minutes = document.createElement('span');
        mix.textContent = option.mix;
        minutes.textContent = range(option.low, option.high);
        button.append(mix, minutes);
        if (option.mix === result.preferred) {
          const hint = document.createElement('small');
          hint.textContent = 'Suggested';
          button.append(hint);
        }
        button.onclick = () => { choice = option.mix; refresh(); };
        return button;
      }));
    }
    for (const button of $('options').children)
      button.setAttribute('aria-pressed', String(button.dataset.mix === choice));
  }

  function renderPlan(ground, weather, nowMs) {
    const preflight = Boolean(ground.preflight && !record);
    const oatC = preflight ? weather.metarTempC : ground.sample?.oatC;
    const { clock, source } = ground;
    const wing = $('wing').value, product = $('product').value;
    if (!ground.error && !timeEdited && document.activeElement !== $('start')) $('start').value = utc(clock);
    const start = preflight || ground.error
      ? null
      : startUnix($('start').value, clock, { exactNow: !timeEdited });
    const minutes = $('minutes').valueAsNumber;
    const elapsed = preflight ? 0 : (start == null ? NaN : (clock - start) / 60);
    const blocked = Boolean(ground.error && !preflight);
    const result = blocked
      ? { title: 'Check flight status', detail: ground.error, caution: true, options: [] }
      : assessTreatment({ wing, code: weather.code, product, oatC,
        confirmed: $('confirm').checked, minutes, elapsed, nowMs });
    $('config').hidden = Boolean(blocked || !wing || weather.needsReview || weather.code === 'none' || !Number.isFinite(oatC) || oatC > 0);
    $('decision').dataset.state = result.caution ? 'review' : 'active';
    show('result', result.title);
    show('detail', result.detail);
    const actual = result.options.find(item => item.mix === choice);
    if (!actual) choice = null;
    message('warning', result.warning || (actual && minutes + elapsed >= actual.low ? 'Expected wait reaches the selected lower HOT limit.' : ''));
    $('application').hidden = !result.options.length;
    $('back').hidden = !record;
    drawOptions(result);
    if (!result.options.length) return null;
    if (preflight) {
      show('clock', 'Final spray start · UTC');
      $('start').disabled = true;
      message('time-error', 'Preflight preview only. Connect live simulator telemetry at the gate to start HOT.');
      $('record').disabled = true;
      return null;
    }
    $('start').disabled = false;
    show('clock', 'Final spray start · ' + (source === 'real' ? 'PC' : 'SIM') + ' UTC');
    const error = start == null ? 'Enter a past or current UTC time within 12 hours.'
      : record && record.source === source && record.checked <= clock && Math.floor(start / 60) < Math.floor(record.start / 60)
        ? 'Enter the same or a later start for the new treatment.' : '';
    message('time-error', error);
    $('record').disabled = !actual || Boolean(error);
    if ($('record').disabled) return null;
    return { key, season: SEASON, product, ...actual, start, source, simulator: ground.simulator,
      warning: ground.warning, checked: clock, savedAt: nowMs,
      wing, oatC: ground.sample.oatC, coldest: ground.sample.oatC, code: weather.code, manual: weather.manual };
  }

  function renderActive(ground, weather, nowMs) {
    const status = trackTreatment(record, ground, weather, nowMs);
    const next = status.record;
    if (next.low !== record.low || next.high !== record.high || next.invalid !== record.invalid ||
        next.shortenedBy !== record.shortenedBy ||
        Math.floor(next.checked / 60) !== savedMinute || next.coldest < record.coldest) save(next);
    else record = next;
    pill.dataset.state = status.state;
    const label = 'HOT · ' + status.label;
    if (pill.textContent !== label) pill.textContent = label;
    pill.title = status.reason;
    if (!dialog.open || editing) return;
    $('countdown').parentElement.dataset.state = status.state;
    show('countdown', label);
    show('status', status.reason);
    const short = record.shortenedBy;
    message('shortened', short
      ? 'Shortened by ' + name(short.code) + ' · min ' + temp(short.minOatC ?? short.oatC)
      : '');
    const fluid = FLUIDS.find(item => item.id === record.product);
    show('applied', fluid.name + ' · ' + record.mix);
    show('applied-wx', name(record.code) + (record.manual ? ' (manual)' : '') + ' · ' + temp(record.oatC));
    const elapsed = Math.floor(status.elapsed * 60);
    show('elapsed', Number.isFinite(elapsed)
      ? Math.floor(elapsed / 60) + 'm ' + String(elapsed % 60).padStart(2, '0') + 's elapsed' : 'Check conditions');
    show('sprayed', (record.source === 'real' ? 'PC' : 'SIM') + ' start ' + utc(record.start) + 'Z');
    show('window', 'HOT ' + range(record.low, record.high) + ' min');
  }

  function refresh() {
    const live = currentLive();
    const ground = groundState(plan, live);
    const departed = ground.ended || ground.airborne;
    departure.disabled = !plan || Boolean(departed);
    icing.hidden = departure.disabled || !live.fresh || live.snapshot?.icing?.phase !== 'ground';
    if (departed && record) save(null);
    if (departed && dialog.open) dialog.close();
    pill.hidden = !record || Boolean(departed);
    if (!plan || departed || (!dialog.open && !record)) return null;
    const nowMs = Date.now();
    const preflight = Boolean(ground.preflight && !record);
    const daylight = preflight
      ? daylightAt(nowMs / 1000, plan.flight.originLatitude, plan.flight.originLongitude)
      : ground.daylight;
    const input = { sample: ground.sample, station: plan.flight.origin, source: ground.simulator, daylight, metar, nowMs, preflight };
    const automatic = assessWeather(input);
    // Never silently carry a manual observation into a new report or a different simulator weather state.
    const signature = weatherSignature(automatic, ground.sample, daylight);
    if ((!ground.error || preflight) && $('weather').value && manualSignature && signature !== manualSignature) {
      $('weather').value = 'review';
      choice = null;
    }
    if (!ground.error || preflight) manualSignature = $('weather').value ? signature : null;
    const override = $('weather').value;
    const weather = override === 'review' ? { code: 'unknown', needsReview: true, metarTempC: automatic.metarTempC }
      : override ? assessWeather({ ...input, override }) : automatic;
    if (record) renderActive(ground, weather, nowMs);
    if (!dialog.open) return null;
    const selecting = !record || editing;
    const previewBadge = $('preview-badge');
    if (previewBadge) previewBadge.hidden = !preflight;
    $('weather').disabled = Boolean(ground.error && !preflight);
    $('active').hidden = selecting;
    $('plan').hidden = !selecting;
    show('station', [plan.flight.origin, plan.flight.aircraft].filter(Boolean).join(' · '));
    const displayOat = ground.sample ? temp(ground.sample.oatC)
      : (preflight && Number.isFinite(automatic.metarTempC) ? temp(automatic.metarTempC) + ' (METAR)' : '—');
    show('oat', 'OAT ' + displayOat);
    const visibility = automatic.visibilityM == null ? '' : ' · ' + Math.round(automatic.visibilityM) + ' m';
    show('summary', (automatic.raw ? name(automatic.code) + visibility : 'METAR unavailable') + ' · ' + automatic.reason);
    show('metar', automatic.raw || 'Confirm simulated conditions manually.');
    if (selecting) return renderPlan(ground, weather, nowMs);
    return null;
  }

  function open() {
    editing = false;
    if (!dialog.open) dialog.showModal();
    refresh();
    if (Date.now() - lastFetch > 60_000) void fetchReport();
  }
  departure.onclick = pill.onclick = open;
  icing.onclick = () => { document.getElementById('icing-dialog').close(); open(); };
  $('close').onclick = () => dialog.close();
  $('refresh').onclick = fetchReport;
  $('start').oninput = () => { timeEdited = true; refresh(); };
  $('minutes').oninput = refresh;
  $('product').onchange = () => { choice = null; $('confirm').checked = false; refresh(); };
  $('wing').onchange = $('weather').onchange = $('confirm').onchange = () => { choice = null; refresh(); };
  $('record').onclick = () => {
    const next = refresh();
    if (!next) return;
    save(next);
    editing = false;
    refresh();
  };
  $('replace').onclick = () => {
    editing = true;
    resetForm({ keepWeather: true, keepProduct: true });
    refresh();
  };
  const clearButton = $('clear');
  if (clearButton) {
    clearButton.onclick = () => {
      save(null);
      editing = false;
      resetForm({ keepWeather: true });
      refresh();
    };
  }
  $('back').onclick = () => { editing = false; refresh(); };

  function setPlan(next) {
    plan = next;
    const id = next ? JSON.stringify([navlogKey(next), next.flight.origin, next.flight.destination, next.flight.aircraft]) : null;
    if (id !== key) {
      if (dialog.open) dialog.close();
      key = id;
      request++;
      $('refresh').disabled = false;
      lastFetch = 0;
      metar = null;
      resetForm();
      const saved = read(STORAGE);
      record = key && validRecord(saved, key) ? saved : null;
      if (record?.manual) $('weather').value = 'review';
      savedMinute = record && Math.floor(record.checked / 60);
      if (record) void fetchReport();
    }
    refresh();
  }
  return { setPlan, refresh, onDeparture };
}
