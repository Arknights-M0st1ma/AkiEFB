import assert from 'node:assert/strict';
import test from 'node:test';
import { bindUpdateTour, spotlightLayout } from '../public/update-tour.js';
import { createVersionMonitor } from '../public/version-check.js';

test('the callout fits above or below its target after rotating the tablet', () => {
  for (const [w, h] of [[1024, 768], [768, 1024], [390, 844], [320, 568]]) {
    const card = Math.min(348, w - 24);
    for (const rect of [
      { left: 44, right: 148, top: 6, bottom: 40 },
      { left: w - 100, right: w, top: h - 48, bottom: h },
    ]) {
      const box = spotlightLayout(rect, w, h, card);
      assert.equal(box.below, rect.top === 6);
      assert.ok(box.offset >= (box.below ? rect.bottom : h - rect.top) + 12);
      assert.ok(box.cardLeft >= 12 && box.cardLeft + card <= w - 12);
      assert.ok(box.left >= 0 && box.left + box.width <= w && box.top + box.height <= h);
      assert.ok(Math.abs(box.cardLeft + box.arrow - (rect.left + rect.right) / 2) <= 5);
    }
  }
});

// Release content changes independently of the controls and their lifecycle.
const highlights = [
  { selector: '#ofp-open', label: 'OFP', text: 'Open your flight plan.' },
  { selector: '.bottom-nav [data-view="departure"]', label: 'DEP', text: 'Choose a runway.' },
];

// Drive the production handlers without a running simulator, network or browser storage.
function fixture(t) {
  const elements = new Map();
  const el = id => {
    if (!elements.has(id)) elements.set(id, {
      dataset: {}, style: { setProperty() {} }, classList: { toggle() {} },
      setAttribute() {}, focus() {}, click() { this.clicked = true; },
      querySelector: el, showModal() { this.open = true; }, close() { this.open = false; },
      replaceChildren(...children) { this.children = children; },
      getClientRects: () => [1],
      getBoundingClientRect: () => ({ top: 5, left: 10, right: 120, bottom: 45, width: 110, height: 40 }),
    });
    return elements.get(id);
  };
  const state = { loading: false, alert: false, stored: new Map(), live: {} };
  const doc = {
    getElementById: id => id === 'app-loader' && !state.loading ? null : el(id),
    querySelector: selector => selector.includes('dialog[open]') ? state.alert : el(selector.replace(/^#/, '')),
    querySelectorAll: () => [], createElement: el, addEventListener() {},
  };
  const globals = {
    document: doc,
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class { observe() {} },
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = globalThis[name];
    globalThis[name] = value;
    t.after(() => { if (previous === undefined) delete globalThis[name]; else globalThis[name] = previous; });
  }
  el('settings-tour').hidden = true;
  function load(version, items = highlights) {
    const monitor = createVersionMonitor();
    const tour = bindUpdateTour({
      read: key => state.stored.get(key), write: (key, value) => state.stored.set(key, value),
      currentLive: () => state.live, items,
    });
    const observe = value => tour.observe(monitor.observe({ version: value }));
    observe(version);
    return { ...tour, observe };
  }
  return { el, load, state, dialog: el('update-tour') };
}

for (const action of ['simulator', 'backup']) test(`the tour opens ${action} settings directly`, t => {
  const { el, load, dialog } = fixture(t);
  load('2.0.0', [{ selector: '#settings', label: action, action, text: 'Check state.' }]);
  el('tour-target').onclick();
  assert.ok(!dialog.open);
  assert.equal(el('settings').clicked, true);
  assert.equal(el('settings-tab-' + action).clicked, true);
});

test('a checklist tour replay from a different page opens DASH and then the checklist once', t => {
  const { el, load, dialog } = fixture(t);
  const calls = [];
  el('workspace').hidden = true;
  el('.bottom-nav [data-view="overview"]').click = () => calls.push('DASH');
  el('checklist-open').click = () => calls.push('CHECKLIST');
  load('2.0.0', [{ selector: '#checklist-open', action: 'checklist', label: 'Checklist', text: 'Choose a variant.' }]);
  el('settings-tour').onclick();
  el('tour-target').onclick();
  assert.ok(!dialog.open);
  assert.deepEqual(calls, ['DASH', 'CHECKLIST']);
});

test('the source tour opens Layers in ENROUTE even when MAP initially shows the airport', t => {
  const { el, dialog } = fixture(t);
  el('chart-view').hidden = true;
  el('gm-chart').click = () => { el('chart-view').hidden = false; };
  el('chart-layers-toggle').getAttribute = () => 'false';
  const items = [{ selector: '#chart-layers-toggle', action: 'map-sources', text: 'Open Layers.' }];
  const tour = bindUpdateTour({ items, read: () => false, write() {}, currentLive: () => ({}) });
  tour.observe({ clientVersion: '1.0.0' });
  assert.ok(dialog.open);
  el('tour-target').onclick();
  assert.equal(el('chart-view').hidden, false);
  assert.equal(el('chart-layers-toggle').clicked, true);
});

test('the DCL highlight opens the departure dialog without connecting or transmitting', t => {
  const { el, dialog } = fixture(t);
  const calls = [];
  el('.bottom-nav [data-view="departure"]').click = () => calls.push('DEP');
  el('dep-dcl-open').click = () => calls.push('DCL');
  const tour = bindUpdateTour({ read: () => false, write() {}, currentLive: () => ({}) });
  tour.observe({ clientVersion: '1.0.0' });
  while (dialog.open && !el('tour-copy').textContent.includes('Open DCL')) el('tour-next').onclick();
  assert.ok(dialog.open);
  el('tour-target').onclick();
  assert.ok(!dialog.open);
  assert.deepEqual(calls, ['DEP', 'DCL']);
  assert.ok(!el('dcl-connect').clicked && !el('dcl-send').clicked);
});

test('maintenance releases show neither a tour nor a replay action', t => {
  const { el, load, dialog, state } = fixture(t);
  load('1.0.1', []);
  assert.ok(!dialog.open && el('settings-tour').hidden);
  assert.equal(state.stored.size, 0);
});

test('the tour waits for an active flight, loader and dialogs, then forwards the highlighted action once', t => {
  const { el, load, state, dialog } = fixture(t);
  el('ofp-open').disabled = true;
  const tour = load('v0.14.0');
  assert.ok(el('settings-tour').hidden);
  state.loading = true;
  el('ofp-open').disabled = false;
  tour.check();
  assert.ok(!dialog.open);
  state.loading = false;
  state.alert = true;
  tour.check();
  assert.ok(!dialog.open);
  state.alert = false;
  tour.check();
  assert.ok(dialog.open);
  el('tour-next').onclick();
  assert.equal(el('tour-copy').textContent, highlights[1].text);
  el('tour-back').onclick();
  el('tour-target').onclick();
  assert.ok(el('ofp-open').clicked);
  assert.ok(!dialog.open);
  load('0.14.0');
  assert.ok(!dialog.open);
});

test('a server upgrade waits for a new client and a completed or skipped tour can be replayed', t => {
  const { el, load, dialog } = fixture(t);
  const old = load('1.0.0');
  el('tour-skip').onclick();
  old.observe('1.1.0');
  assert.ok(!dialog.open && el('settings-tour').hidden);
  load('1.1.0');
  assert.ok(dialog.open);
  assert.equal(el('tour-version').textContent, 'v1.1.0');
  for (const step of highlights) {
    assert.equal(el('tour-copy').textContent, step.text);
    el('tour-next').onclick();
  }
  assert.ok(!dialog.open);
  load('1.1.0');
  assert.ok(!dialog.open);
  el('settings-tour').onclick();
  assert.ok(dialog.open);
  dialog.oncancel({ preventDefault() {} });
  assert.ok(!dialog.open);
});

test('alerts and delayed airborne telemetry interrupt automatic tours without marking them as read', t => {
  const { el, state, dialog, load } = fixture(t);
  const tour = load('1.0.0');
  state.alert = true;
  tour.check();
  assert.ok(!dialog.open);
  state.alert = false;
  const second = load('1.0.0');
  assert.ok(dialog.open);
  state.live = { fresh: true, snapshot: { latest: { onGround: false } } };
  second.observe('1.0.0');
  assert.ok(!dialog.open);
  load('1.0.0');
  assert.ok(!dialog.open);
  state.live.snapshot.latest = { onGround: true, groundSpeedMps: 8 };
  load('1.0.0');
  assert.ok(!dialog.open);
  assert.equal(state.stored.size, 0);
  el('settings-tour').onclick();
  assert.ok(dialog.open);
});

test('Step Below opens ENROUTE at the comparison controls without changing scope', t => {
  const { el, dialog } = fixture(t);
  const calls = [];
  el('.bottom-nav [data-view="enroute"]').click = () => calls.push('page');
  el('step-trip').scrollIntoView = () => calls.push('scroll');
  el('step-trip').focus = () => calls.push('focus');
  const tour = bindUpdateTour({ read: () => false, write() {}, currentLive: () => ({}) });
  tour.observe({ clientVersion: '1.0.0' });
  while (dialog.open && !el('tour-copy').textContent.includes('Step Below')) el('tour-next').onclick();
  assert.ok(dialog.open);
  el('tour-target').onclick();
  assert.ok(!dialog.open);
  assert.deepEqual(calls, ['page', 'scroll', 'focus']);
  assert.ok(!el('step-trip').clicked);
});

test('the startup tip directs setup to the Windows Bridge and opens Bridge Status on replay', t => {
  const { el, dialog } = fixture(t);
  const calls = [];
  el('settings').click = () => calls.push('settings');
  el('settings-tab-simulator').click = () => calls.push('simulator');
  const tour = bindUpdateTour({ read: () => false, write() {}, currentLive: () => ({}) });
  tour.observe({ clientVersion: '1.0.0' });
  assert.equal(el('tour-version').textContent, 'v1.0.0');
  assert.match(el('tour-copy').textContent, /PC.*Bridge › Settings › Bridge Auto-Start.*MSFS or X-Plane.*Bridge Status/);
  assert.equal(el('tour-next').textContent, 'Next');
  el('tour-skip').onclick();
  assert.ok(!dialog.open);
  assert.deepEqual(calls, []);
  el('settings-tour').onclick();
  el('tour-target').onclick();
  assert.deepEqual(calls, ['settings', 'simulator']);
  assert.ok(!dialog.open);
});

test('the ATIS tour opens each page at Real-world without changing the saved source', t => {
  const { el, dialog } = fixture(t);
  const tour = bindUpdateTour({ read: () => false, write() {}, currentLive: () => ({}) });
  tour.observe({ clientVersion: '1.0.0' });
  assert.equal(el('tour-version').textContent, 'v1.0.0');
  for (const [view, side] of [['departure', 'dep'], ['arrival', 'arr']]) {
    const calls = [];
    const button = el(side + '-atis-source button[value="real"]');
    el('.bottom-nav [data-view="' + view + '"]').click = () => calls.push(view);
    button.scrollIntoView = () => calls.push('scroll');
    button.focus = () => calls.push('focus');
    if (view === 'arrival') el('settings-tour').onclick();
    while (dialog.open && !el('tour-copy').textContent.startsWith('On ' + side.toUpperCase())) el('tour-next').onclick();
    if (view === 'arrival') {
      assert.match(el('tour-copy').textContent, /ARR.*Real-world.*arrival.*one report.*both pages/);
      assert.equal(el('tour-next').textContent, 'Next');
    } else {
      assert.match(el('tour-copy').textContent, /DEP.*Real-world.*ATIS\.guru.*departure.*UTC/);
    }
    assert.ok(dialog.open);
    el('tour-target').onclick();
    assert.ok(!dialog.open);
    assert.deepEqual(calls, [view, 'scroll', 'focus']);
    assert.ok(!button.clicked);
  }
});

test('route tour opens the MAP editor from airport mode without applying a route', t => {
  const { el, dialog } = fixture(t);
  el('chart-view').hidden = true;
  el('chart-route-toggle').getAttribute = () => 'false';
  const tour = bindUpdateTour({ read: () => false, write() {}, currentLive: () => ({}) });
  tour.observe({ clientVersion: '1.0.0' });
  while (dialog.open && !el('tour-copy').textContent.includes('Apply to LOG')) el('tour-next').onclick();
  assert.ok(dialog.open);
  el('tour-target').onclick();
  assert.ok(el('gm-chart').clicked && el('chart-route-toggle').clicked && el('chart-route-modify').clicked);
  assert.ok(!el('chart-route-apply').clicked);
});

test('orientation and layer highlights use their actual controls on ENROUTE replay', t => {
  const { el, dialog } = fixture(t);
  const calls = [];
  el('chart-view').hidden = true;
  el('.bottom-nav [data-view="chart"]').click = () => calls.push('MAP');
  el('gm-chart').click = () => { el('chart-view').hidden = false; calls.push('ENROUTE'); };
  el('chart-heading').focus = () => calls.push('focus');
  el('chart-heading').click = () => calls.push('toggle');
  const layers = el('chart-layers-toggle');
  layers.getAttribute = () => 'false';
  layers.click = () => calls.push('Layers');
  const items = [
    { selector: '.bottom-nav [data-view="chart"]', action: 'enroute' },
    { selector: '#chart-heading', action: 'chart-heading' },
    { selector: '#chart-layers-toggle', action: 'map-sources' },
  ];
  const tour = bindUpdateTour({ items, read: () => false, write() {}, currentLive: () => ({}) });
  const select = index => {
    assert.ok(dialog.open);
    for (let i = 0; i < index; i++) el('tour-next').onclick();
    el('tour-target').onclick();
    assert.ok(!dialog.open);
  };
  tour.observe({ clientVersion: '1.0.0' });
  select(0);
  assert.deepEqual(calls.splice(0), ['MAP', 'ENROUTE']);
  el('chart-view').hidden = true;
  el('settings-tour').onclick();
  select(1);
  assert.deepEqual(calls, ['MAP', 'ENROUTE', 'focus']);
  el('settings-tour').onclick();
  select(1);
  assert.deepEqual(calls.slice(3), ['focus', 'toggle']);
  el('settings-tour').onclick();
  select(2);
  assert.deepEqual(calls.slice(5), ['Layers']);
});
