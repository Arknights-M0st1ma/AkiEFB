import test from 'node:test';
import assert from 'node:assert/strict';
import { bindDeice } from '../public/deice-ui.js';

const now = Date.UTC(2026, 11, 13, 12, 30);
const plan = { flight: { airline: { callsign: 'TEST' }, origin: 'EGLL', originLatitude: 51.47, originLongitude: -0.46 },
  planned: { times: { offBlockUnix: now / 1000, taxiSeconds: 900 } } };
const report = { text: 'EGLL 131220Z 06004KT 1200 SN OVC004 M05/M07 Q1002' };

// Drive the real handlers with an isolated DOM and no network or real flight storage.
function fixture(t) {
  t.mock.method(Date, 'now', () => now);
  const elements = new Map();
  const element = () => ({
    dataset: {}, value: '', options: [], children: [], parentElement: { dataset: {} },
    get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); },
    showModal() { this.open = true; }, close() { this.open = false; },
    add(option) { this.options.push(option); }, append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; }, setAttribute(key, value) { this[key] = value; },
  });
  const el = id => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  el('deice-weather').options = [
    { value: 'snowLight', text: 'Light snow' },
    { value: 'snowModerate', text: 'Moderate snow' },
    { value: 'fzraLight', text: 'Light freezing rain' },
  ];
  for (const [key, value] of Object.entries({
    document: { getElementById: el, createElement: element },
    Option: class { constructor(text, value) { this.value = value; this.text = text; } },
    fetch: async () => ({ ok: true, json: async () => ({ metar: report }) }),
  })) {
    const prior = globalThis[key];
    globalThis[key] = value;
    t.after(() => { if (prior === undefined) delete globalThis[key]; else globalThis[key] = prior; });
  }
  const snapshot = { simulator: 'msfs2024', icing: { phase: 'ground' },
    live: { flightKey: 'TEST:' + now / 1000, clockUnix: now / 1000, simulatorUnix: now / 1000, events: {} },
    latest: { onGround: true, latitude: 51.47, longitude: -0.46, oatC: -5, precipState: 8, visibilityM: 1200 } };
  let stored = null;
  const bind = () => bindDeice({ currentLive: () => ({ fresh: true, snapshot }),
    read: () => stored, write: (_, value) => { stored = structuredClone(value); return true; } });
  const ui = bind();
  ui.setPlan(plan);
  ui.onDeparture('EGLL', report);
  const field = id => el('deice-' + id);
  function change(id, value) {
    field(id).value = value;
    field(id).onchange();
  }
  function prepare() {
    el('icing-deice').onclick();
    change('wing', 'snow');
    change('product', 'launch');
    field('confirm').checked = true;
    field('confirm').onchange();
  }
  return { ui, bind, snapshot, el, field, change, prepare, stored: () => stored };
}

test('a suggestion cannot start HOT by itself, recording uses the actual mix and backdated spray start', t => {
  const { prepare, field, stored, el, snapshot, ui } = fixture(t);
  prepare();
  assert.equal(field('minutes').value, 15);
  assert.match(field('result').textContent, /Type I → Type IV/);
  assert.equal(field('record').disabled, true);
  field('record').onclick();
  assert.equal(stored(), null);
  field('start').value = '12:00';
  field('start').oninput();
  field('minutes').value = 40;
  field('minutes').oninput();
  assert.equal(field('warning').hidden, false);
  field('options').children[1].onclick();
  field('record').onclick();
  assert.equal(stored().mix, '100/0');
  assert.equal(stored().start, now / 1000 - 1800);
  assert.equal(el('hot-pill').textContent, 'HOT · 25–60 min');
  snapshot.live.clockUnix += 35;
  ui.refresh();
  assert.equal(field('elapsed').textContent, '30m 35s elapsed');
  assert.equal(el('hot-pill').textContent, 'HOT · 24–59 min');
});

test('recording survives a page reload and closes at OFF, with no leaking into a different flight', async t => {
  const { bind, snapshot, prepare, field, stored, el } = fixture(t);
  prepare();
  field('options').children[0].onclick();
  field('record').onclick();
  const restored = bind();
  restored.setPlan(plan);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(el('hot-pill').textContent, 'HOT · 50–90 min');
  restored.setPlan({ ...plan, flight: { ...plan.flight, destination: 'ZBAA' } });
  assert.equal(el('hot-pill').hidden, true);
  restored.setPlan(plan);
  snapshot.live.events.off = { unix: now / 1000 + 60 };
  restored.refresh();
  assert.equal(stored(), null);
  assert.equal(el('hot-pill').hidden, true);
  assert.equal(el('icing-deice').hidden, true);
  assert.equal(el('dep-deice').disabled, true);
});

test('manual observations require review after an intensity change, and unsupported conditions invalidate the estimate', t => {
  const { ui, snapshot, prepare, field, el, change, stored } = fixture(t);
  prepare();
  change('weather', 'snowModerate');
  field('options').children[0].onclick();
  field('record').onclick();
  snapshot.latest.visibilityM = 300;
  ui.refresh();
  assert.equal(field('weather').value, 'review');
  assert.equal(el('hot-pill').dataset.state, 'review');
  change('weather', 'snowHeavy');
  assert.ok(stored().invalid);
  change('weather', 'snowLight');
  assert.equal(el('hot-pill').dataset.state, 'invalid');
  assert.equal(el('hot-pill').textContent, 'HOT · Invalid');
});

test('after a UTC source change, the pilot can record a new treatment even on an earlier clock', t => {
  const { ui, snapshot, prepare, field, el, stored } = fixture(t);
  prepare();
  field('options').children[0].onclick();
  field('record').onclick();
  snapshot.live.timeSource = 'real';
  snapshot.live.clockUnix -= 3 * 3600;
  ui.refresh();
  assert.equal(el('hot-pill').dataset.state, 'invalid');
  field('replace').onclick();
  field('wing').value = 'clean';
  field('product').value = 'launch';
  field('confirm').checked = true;
  ui.refresh();
  field('options').children[0].onclick();
  field('record').onclick();
  assert.equal(stored().source, 'real');
  assert.equal(el('hot-pill').dataset.state, 'active');
});

test('an airborne replay does not erase the record, but live liftoff clears it even before OOOI OFF', t => {
  const { ui, snapshot, prepare, field, stored, el } = fixture(t);
  prepare();
  field('options').children[0].onclick();
  field('record').onclick();
  Object.assign(snapshot.latest, { onGround: false, replay: true });
  ui.refresh();
  assert.ok(stored());
  assert.equal(el('hot-pill').dataset.state, 'review');
  snapshot.latest.replay = false;
  ui.refresh();
  assert.equal(stored(), null);
  assert.equal(el('hot-pill').hidden, true);
});

test('Clear record discards an active treatment and same-minute re-record preserves seconds precision', t => {
  const { ui, snapshot, prepare, field, stored, el, change } = fixture(t);
  snapshot.live.clockUnix = now / 1000 + 48; // 12:30:48Z
  prepare();
  field('options').children[0].onclick();
  field('record').onclick();
  assert.equal(stored().start, now / 1000 + 48);
  assert.equal(field('elapsed').textContent, '0m 00s elapsed');
  assert.equal(el('hot-pill').textContent, 'HOT · 50–90 min');

  // Immediate correction within the same UTC minute (12:30:52Z) succeeds and keeps product selected.
  snapshot.live.clockUnix = now / 1000 + 52;
  field('replace').onclick();
  assert.equal(field('product').value, 'launch');
  change('wing', 'snow');
  field('confirm').checked = true;
  field('confirm').onchange();
  field('options').children[1].onclick();
  assert.equal(field('record').disabled, false);
  field('record').onclick();
  assert.equal(stored().mix, '100/0');
  assert.equal(stored().start, now / 1000 + 52);

  // Weather worsening surfaces a shortening reason in #deice-shortened.
  change('weather', 'fzraLight');
  assert.equal(field('shortened').hidden, false);
  assert.match(field('shortened').textContent, /Shortened by Light freezing rain/u);

  // Clear record discards the treatment and hides the header HOT pill.
  field('clear').onclick();
  assert.equal(stored(), null);
  assert.equal(el('hot-pill').hidden, true);
  assert.equal(field('plan').hidden, false);
});

test('preflight preview assesses departure METAR and mixes before simulator telemetry connects', t => {
  const { bind, el, field, change } = fixture(t);
  let saved = null;
  const offline = bindDeice({
    currentLive: () => ({ fresh: false, snapshot: null }),
    read: () => saved,
    write: (_, v) => { saved = v; return true; },
  });
  offline.setPlan(plan);
  offline.onDeparture('EGLL', report);
  el('dep-deice').onclick();
  assert.equal(field('preview-badge').hidden, false);
  assert.equal(field('weather').disabled, false);
  assert.equal(field('oat').textContent, 'OAT -5.0°C (METAR)');
  change('wing', 'snow');
  change('product', 'generic');
  field('confirm').checked = true;
  field('confirm').onchange();
  assert.equal(field('options').children.length, 2);
  assert.equal(field('record').disabled, true);
  assert.match(field('time-error').textContent, /Preflight preview only/u);
});
