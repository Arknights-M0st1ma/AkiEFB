import test from 'node:test';
import assert from 'node:assert/strict';
import { createMapArrival } from '../public/map-arrival.js';

function start(airport = 'RJTT') {
  const map = createMapArrival();
  map.setFlight('id', 'ANA1:100', airport);
  return map;
}
function frame(source = 'sensed') {
  return { flightId: 'id', latest: { onGround: true }, live: { flightKey: 'ANA1:100',
    events: { off: {}, on: source ? { source } : null }, autoAvailable: { on: source === 'sensed' } } };
}

test('an on-ground sample, unconfirmed contact, manual ON or unrelated flight cannot open ARR', () => {
  const map = start();
  for (const snapshot of [frame(null), frame('manual'), { ...frame(), flightId: 'other' },
    { ...frame(), live: { ...frame().live, flightKey: 'previous' } }]) {
    map.observe(snapshot);
    assert.equal(map.takeArrival(), undefined);
  }
  assert.equal(map.mode, 'departed');
  for (const airport of ['', 'XXX', 'ZZZZ', '1234', null]) {
    const invalid = start(airport);
    invalid.observe(frame());
    assert.equal(invalid.takeArrival(), undefined);
  }
});

test('confirmed ON is consumed once now or on next MAP entry, even across a reload', () => {
  const saved = new Map();
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value),
  } });
  try {
    const hidden = start();
    hidden.observe(frame());
    assert.equal(hidden.mode, 'pending');
    const active = start();
    assert.deepEqual(active.takeArrival(true), { autoArrival: 'RJTT' });
    active.observe(frame());
    assert.equal(active.takeArrival(), undefined);
    const restored = start();
    assert.equal(restored.takeArrival(), undefined);
    assert.deepEqual(restored.takeArrival(true), { autoArrival: 'RJTT' });
    restored.select('chart');
    const manual = start();
    manual.observe(frame());
    assert.equal(manual.mode, 'chart');
    assert.equal(manual.takeArrival(true), undefined);
    manual.setFlight('next', 'ANA2:200', 'ROAH');
    manual.observe({ flightId: 'next', live: { ...frame().live, flightKey: 'ANA2:200' } });
    assert.deepEqual(manual.takeArrival(), { autoArrival: 'ROAH' });
  } finally { delete globalThis.sessionStorage; }
});

test('ground sample after a mid-flight join does not consume or substitute for ON', () => {
  const map = start();
  map.observe({ flightId: 'id', live: { flightKey: 'ANA1:100', detection: { state: 'touchdown' } } });
  assert.equal(map.mode, 'departed');
  assert.equal(map.takeArrival(), undefined);
  map.observe(frame());
  assert.deepEqual(map.takeArrival(), { autoArrival: 'RJTT' });
  map.select('chart');
  map.observe(frame());
  assert.equal(map.takeArrival(), undefined);
});
