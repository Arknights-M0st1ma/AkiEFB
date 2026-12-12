import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { subscribe } from '../src/telemetry-stream.mjs';

function connect(events, writable = true) {
  const req = new EventEmitter(), res = new EventEmitter();
  const writes = [];
  res.writable = writable;
  res.writeHead = (status, headers) => {
    assert.equal(status, 200);
    assert.equal(headers['Content-Type'], 'text/event-stream');
  };
  res.write = frame => { writes.push(frame); return res.writable; };
  subscribe({ req, res, events, telemetryState: () => ({ seq: 0 }) });
  return { req, res, writes };
}

test('SSE backpressure coalesces snapshots per connection and skips blocked heartbeats', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const events = new EventEmitter();
  const slow = connect(events, false), fast = connect(events);
  let serializations = 0;
  for (let seq = 1; seq <= 300; seq++) {
    events.emit('state', { toJSON() { serializations++; return { seq }; } });
  }
  t.mock.timers.tick(15_000);
  assert.deepEqual(slow.writes, ['data: {"seq":0}\n\n']);
  assert.equal(serializations, 300, 'only the fast connection serializes while the other is blocked');
  assert.equal(fast.writes.length, 302);
  assert.equal(fast.writes.at(-1), ': heartbeat\n\n');
  slow.res.emit('drain'); // Writing the pending frame encounters backpressure again.
  assert.equal(slow.writes.at(-1), 'data: {"seq":300}\n\n');
  events.emit('state', { seq: 301 });
  assert.equal(slow.writes.length, 2);
  slow.res.writable = true;
  slow.res.emit('drain');
  slow.res.emit('drain');
  assert.equal(slow.writes.length, 3);
  assert.equal(slow.writes.at(-1), 'data: {"seq":301}\n\n');
  slow.req.emit('close');
  fast.res.emit('close');
  assert.equal(events.listenerCount('state'), 0);
});

test('a blocked heartbeat pauses telemetry and closing drops pending work on either side', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const events = new EventEmitter();
  for (const side of ['req', 'res']) {
    const client = connect(events);
    client.res.writable = false;
    t.mock.timers.tick(15_000);
    events.emit('state', { seq: 1 });
    t.mock.timers.tick(15_000);
    assert.deepEqual(client.writes, ['data: {"seq":0}\n\n', ': heartbeat\n\n']);
    client[side].emit('close');
    assert.equal(events.listenerCount('state'), 0);
    assert.equal(client.res.listenerCount('drain'), 0);
    assert.equal(client.res.listenerCount('close'), 0);
    assert.equal(client.req.listenerCount('close'), 0);
    client.res.emit('drain');
    events.emit('state', { seq: 2 });
    t.mock.timers.tick(30_000);
    assert.equal(client.writes.length, 2);
  }
});
