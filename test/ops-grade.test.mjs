import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { landingGrade } from '../public/ops-charts.js';
import { summarizeOpsReport } from '../src/appdata-store.mjs';

test('OPS grades both signs at the exact cutoffs without rounding a contact first', () => {
  for (const [value, expected] of [
    [0, 'smooth'], [99.9, 'smooth'], [100, 'gold'], [199.9, 'gold'], [200, 'good'],
    [299.9, 'good'], [300, 'warn'], [399.9, 'warn'], [400, 'hard'], [700, 'hard'],
  ]) {
    assert.equal(landingGrade(value), expected);
    assert.equal(landingGrade(-value), expected);
  }
});

test('invalid or absent touchdown rates are neutral', () => {
  for (const value of [undefined, null, '', '90', false, NaN, Infinity, -Infinity]) assert.equal(landingGrade(value), '');
});

test('the history card uses the same raw contact as the detail near a threshold', () => {
  const summary = summarizeOpsReport({ id: 'test', flight: {}, actual: {}, completedUnix: 1234,
    landing: { contacts: [{ rateFpm: -99.8 }] } });
  assert.equal(landingGrade(summary.landingRateFpm), 'smooth');
});

test('only the visible first-contact badge gleams once, with static badges for reduced motion and bounce rows', () => {
  const nodes = new Map(), watched = new Set();
  const node = () => ({
    dataset: {}, children: [], isConnected: true, classList: Object.assign(new Set(), { remove: Set.prototype.delete }),
    addEventListener(key, fn) { this[key] = fn; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
  });
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, node());
    return nodes.get(id);
  };
  let notify, reduced = false;
  const context = {
    landingGrade, TELEMETRY_EVENT: 'sample', hasOpsTraces: () => false, drawOpsTraces() {},
    document: { createElement: node, getElementById: get, addEventListener() {}, documentElement: node() },
    matchMedia: () => ({ matches: reduced }), clearTimeout,
    ResizeObserver: class { observe() {} },
    IntersectionObserver: class {
      constructor(fn) { notify = fn; }
      observe(target) { watched.add(target); }
      unobserve(target) { watched.delete(target); }
      disconnect() { watched.clear(); }
    },
  };
  const source = readFileSync(new URL('../public/ops-ui.js', import.meta.url), 'utf8');
  runInNewContext(source.replace(/^import [^;]+;/gm, '').replace(/^export /gm, ''), context);
  const render = rateFpm => context.renderLanding({ contacts: [{ rateFpm }, { rateFpm: -40 }] });
  render(-84);
  assert.equal(watched.size, 1);
  const [target] = watched;
  assert.equal(target.textContent, '-84 fpm');
  assert.equal(target.dataset.grade, 'smooth');
  notify([{ target, intersectionRatio: .25 }]);
  assert.equal(target.classList.has('just-opened'), false);
  notify([{ target, intersectionRatio: 1 }]);
  assert.equal(target.classList.has('just-opened'), true);
  assert.equal(watched.size, 0);
  target.animationcancel();
  assert.equal(target.classList.has('just-opened'), false);
  render(100);
  assert.equal(watched.size, 0);
  reduced = true;
  render(84);
  assert.equal(watched.size, 0);
  const label = get('ops-metrics').children[0].children[1].children[0];
  assert.equal(label.textContent, '84 fpm');
  assert.equal(label.dataset.grade, 'smooth');
});
