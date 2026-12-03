import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from '../src/network.mjs';

test('retries transient connection failure with a fresh request', async () => {
  let calls = 0;
  const result = await request('https://example.test', { fetcher: async (_url, options) => {
    assert.equal(options.headers.Connection, 'close');
    assert.ok(options.signal);
    if (++calls < 3) throw new TypeError('fetch failed');
    return { status: 200 };
  }});
  assert.equal(result.status, 200);
  assert.equal(calls, 3);
});
test('retries upstream server errors, but returns a terminal client error immediately', async () => {
  let calls = 0;
  const r = await request('https://example.test', { fetcher: async () => ({ status: ++calls === 1 ? 503 : 400 }) });
  assert.equal(r.status, 400);
  assert.equal(calls, 2);
});
test('stops after its bounded retry budget', async () => {
  let calls = 0;
  await assert.rejects(request('https://example.test', { fetcher: async () => { calls++; throw new Error('offline'); } }), /offline/);
  assert.equal(calls, 3);
});
