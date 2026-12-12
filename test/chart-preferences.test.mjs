import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createChartBasemap } from '../public/chart-basemap.js';
import { readChartPreferences, saveChartLayers, saveChartTheme } from '../public/chart-preferences.js';
import { CHART_PRESETS } from '../public/chart-symbology.js';

const names = [...new Set([...Object.values(CHART_PRESETS).flatMap(p => p.layers), 'sua', 'high'])];

function useStorage(t) {
  const data = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  return data;
}

test('chart preferences upgrade legacy presets and retain custom and empty selections', t => {
  const data = useStorage(t);
  data.set('akiefb-chart-preset', 'vfr');
  assert.equal(readChartPreferences(names).preset, 'vfr');
  saveChartTheme('night');
  for (const enabled of [new Set(['high', 'sua']), new Set()]) {
    assert.equal(saveChartLayers(enabled), 'custom');
    assert.deepEqual(readChartPreferences(names), { enabled, preset: 'custom', theme: 'night' });
  }
  for (const [preset, definition] of Object.entries(CHART_PRESETS)) {
    const enabled = new Set(definition.layers);
    saveChartLayers(enabled);
    assert.deepEqual(readChartPreferences(names), { enabled, preset, theme: 'night' });
  }
  saveChartTheme('day');
  assert.equal(readChartPreferences(names).theme, 'day');
});

test('invalid or unavailable storage cannot break map initialization', t => {
  const data = useStorage(t);
  data.set('akiefb-chart-layers', '["removed","sua","sua"]');
  assert.deepEqual(readChartPreferences(names).enabled, new Set(['sua']));
  data.set('akiefb-chart-preset', 'low');
  for (const invalid of ['[', '{}', '["removed"]']) {
    data.set('akiefb-chart-layers', invalid);
    assert.equal(readChartPreferences(names).preset, 'low');
  }
  Object.defineProperty(globalThis, 'localStorage', { get() { throw new Error('blocked'); } });
  assert.equal(readChartPreferences(names).preset, 'high');
  assert.equal(saveChartLayers(new Set()), 'custom');
  saveChartTheme('night');
});

test('overview, loading fallback and detailed tiles use the same chart palette classes', async t => {
  const svg = await readFile(new URL('../public/otp-basemap.svg', import.meta.url), 'utf8');
  const original = globalThis.document;
  t.after(() => { if (original) globalThis.document = original; else delete globalThis.document; });
  globalThis.document = { createElementNS: (_, tag) => ({
    tag, setAttribute(name, value) { this[name] = value; },
  }) };
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, json: async () => ({ land: 'M0 0Z', lakes: 'M1 1Z' }),
  }));
  const base = {
    dataset: {}, setAttribute() {}, replaceChildren(...nodes) { this.nodes = nodes; },
  };
  const draw = createChartBasemap(base);
  draw(0, 0, 10, 10, 6);
  assert.equal(base.dataset.detail, 'overview');
  const classes = ['chart-base-land', 'chart-base-lakes'];
  assert.deepEqual(base.nodes.map(n => n.class), classes);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(base.dataset.detail, 'detail');
  assert.deepEqual(base.nodes.map(n => n.class), classes);
  draw(0, 0, 10, 10, 5.99);
  assert.equal(base.dataset.detail, 'overview');
  assert.deepEqual(base.nodes.map(n => n.class), classes);
  for (const node of base.nodes) {
    const id = node.href.split('#')[1];
    assert.equal(node.class, 'chart-base-' + id);
    assert.ok(svg.includes('<g id="' + id + '" fill-rule="evenodd">'));
  }
});
