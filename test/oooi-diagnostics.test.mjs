import test from 'node:test';
import assert from 'node:assert/strict';
import { createDetectionLog } from '../public/oooi-diagnostics.js';

test('diagnostic export keeps bounded changes without identifiers, location or absolute time', () => {
  const log = createDetectionLog();
  const snapshot = { flightId: 'secret', latest: { latitude: 45, onGround: false, engineRunning: [0, false] },
    live: { detection: { state: 'airborne', reason: 'Airborne' }, events: { out: { source: 'manual', unix: 1000 } } } };
  log.observe(snapshot, true, 5000);
  log.observe(snapshot, true, 6000);
  log.observe(snapshot, false, 7000);
  assert.equal(log.entries.length, 2);
  assert.equal(log.entries[1].elapsedMs, 2000);
  assert.deepEqual(log.entries[0].recorded, ['out:manual']);
  assert.deepEqual(log.entries[0].engineRunning, [0, false]);
  assert.doesNotMatch(JSON.stringify(log.entries), /secret|latitude|unix|5000/);
  for (let i = 0; i < 200; ++i) log.observe(snapshot, i % 2 === 0, 8000 + i);
  assert.equal(log.entries.length, 120);
});
