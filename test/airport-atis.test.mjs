import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { bindAirportAtis } from '../public/airport-atis.js';

function setup(t, side, saved = 'auto') {
  const elements = {}, storage = new Map([['akiefb-' + side + '-atis-source', saved]]);
  const element = () => ({
    dataset: {}, children: [], setAttribute(key, value) { this[key] = value; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    get childElementCount() { return this.children.length; },
  });
  const get = id => elements[id] ??= element();
  const buttons = ['auto', 'vatsim', 'real'].map(value => ({ ...element(), value }));
  get(side + '-atis-source').querySelectorAll = () => buttons;
  const entry = get(side + '-atis-entry'), field = get(side + '-field-atis');
  const refresh = get(side + '-atis-refresh'), reports = get(side + '-atis-reports');
  entry.elements = { report: { value: '' } };
  entry.reset = () => { entry.elements.report.value = ''; };
  const globals = {
    document: { getElementById: get, createElement: element },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }
  const requests = [];
  t.mock.method(globalThis, 'fetch', (url, { signal }) => {
    const { promise, resolve } = Promise.withResolvers();
    requests.push({ url, signal, send: data => resolve(Response.json(data)) });
    return promise;
  });
  const shown = [];
  const panel = bindAirportAtis(side, rows => shown.push(rows), () => panel.load());
  return { panel, buttons, entry, field, refresh, reports, shown, requests, storage };
}

for (const side of ['dep', 'arr']) {
  test(side.toUpperCase() + ' displays only its own broadcast and uses the same report for hints', async t => {
    const { panel, requests, field, entry, reports, shown } = setup(t, side, side === 'dep' ? 'real' : 'auto');
    panel.setFlight('EHAM', 'first');
    const dep = { kind: 'DEP', code: 'D', time: '1130Z', text: 'DEP RWY 24. LANDING RWY 18 R.' };
    const arr = { kind: 'ARR', code: 'A', time: '1120Z', text: 'LANDING RWY 18 R.' };
    const expected = side === 'dep' ? dep : arr;
    const pending = panel.load();
    requests[0].send({ source: 'ATIS.guru', reports: side === 'dep' ? [arr, dep] : [dep, arr] });
    await pending;
    assert.equal(reports.childElementCount, 1);
    const [heading, body] = reports.children[0].children;
    assert.equal(heading.textContent, [expected.kind, expected.code, expected.time].join(' · '));
    assert.equal(body.textContent, expected.text);
    assert.deepEqual(shown.at(-1), [expected]);
    assert.equal(field.placeholder, expected.code);
    assert.ok(entry.hidden);
  });

  test(side.toUpperCase() + ' shows a sole ATIS even when filed under the other heading', async t => {
    const { panel, requests, field, entry, reports, shown } = setup(t, side, 'real');
    panel.setFlight('EICK', 'first');
    for (const kind of ['ATIS', 'ARR', 'DEP']) {
      const report = { kind, code: 'P', time: '1500Z', requestedAt: '2026-12-24 15:14 UTC', text: 'LDG RWY16. TKOF RWY16.' };
      const pending = panel.load();
      requests.at(-1).send({ source: 'ATIS.guru', reports: [report] });
      await pending;
      assert.equal(reports.childElementCount, 1);
      const [heading, body] = reports.children[0].children;
      assert.equal(heading.textContent, kind + ' · P · 1500Z · Requested 2026-12-24 15:14 UTC');
      assert.equal(body.textContent, report.text);
      assert.deepEqual(shown.at(-1), [report]);
      assert.equal(field.placeholder, 'P');
      assert.ok(entry.hidden);
    }
  });
}

test('DEP ignores late ATIS results when switching sources or changing the active flight', async t => {
  const { panel, buttons, requests, field, storage, shown, reports } = setup(t, 'dep');
  panel.setFlight('VHHH', 'first');
  field.value = 'MY ENTRY';
  const initial = panel.load();
  buttons[2].onclick();
  assert.equal(requests[0].signal.aborted, true);
  assert.match(requests[1].url, /icao=VHHH&source=real/);
  requests[1].send({ source: 'ATIS.guru', reports: [{ kind: 'DEP', code: 'A', text: 'DEP RWY 07C' }] });
  await setImmediate();
  requests[0].send({ source: 'VATSIM', reports: [{ kind: 'ATIS', code: 'B', text: 'DEP RWY 25R' }] });
  await initial;
  assert.equal(field.placeholder, 'A');
  assert.equal(shown.at(-1)[0].code, 'A');
  assert.equal(field.value, 'MY ENTRY');
  assert.equal(storage.get('akiefb-dep-atis-source'), 'real');
  assert.equal(storage.has('akiefb-arr-atis-source'), false);
  const old = panel.load();
  panel.setFlight('KJFK', 'second');
  requests[2].send({ source: 'ATIS.guru', reports: [{ kind: 'DEP', code: 'Z', text: 'Old flight' }] });
  await old;
  assert.equal(field.placeholder, '');
  assert.equal(reports.childElementCount, 0);
});

test('ARR rejects a simulation fallback in real mode and keeps pasted reports local to the flight', async t => {
  const { panel, requests, field, entry, refresh, shown, storage } = setup(t, 'arr', 'real');
  panel.setFlight('KJFK', 'first');
  const initial = panel.load();
  requests[0].send({ source: 'VATSIM', reports: [{ kind: 'ARR', code: 'B', text: 'Simulation' }] });
  await initial;
  assert.equal(entry.hidden, false);
  assert.deepEqual(shown.at(-1), []);
  const automatic = panel.load();
  entry.elements.report.value = 'JFK ARR INFO T 1355Z. LNDG RWY 04L.';
  entry.oninput();
  assert.equal(refresh.disabled, true);
  requests[1].send({ source: 'ATIS.guru', reports: [{ kind: 'ARR', code: 'X', text: 'Late' }] });
  await automatic;
  assert.equal(entry.hidden, false);
  entry.onsubmit({ preventDefault() {} });
  await panel.load();
  assert.equal(requests.length, 2);
  assert.equal(shown.at(-1)[0].kind, 'ARR');
  assert.equal(field.placeholder, 'T');
  assert.equal(refresh.textContent, 'Clear');
  assert.deepEqual([...storage.values()], ['real']);
  panel.setFlight('KJFK', 'second');
  assert.equal(refresh.textContent, 'Refresh');
  assert.deepEqual(shown.at(-1), []);
});
