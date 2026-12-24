import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as model from '../public/navlog-model.js';

const source = readFileSync(new URL('../public/route-execution.js', import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '').replace(/^export /gm, '');
const plan = {
  flight: { airline: { callsign: 'TEST' } },
  planned: { times: { offBlockUnix: 1720001000 }, navlog: [
    { ident: 'A', latitude: 1, longitude: 1 }, { ident: 'A', latitude: 2, longitude: 2 },
  ] },
};
function client() {
  const requested = [], applied = [];
  const snapshot = {
    flightId: 'flight-1', connection: 'connected', simulator: 'msfs2024',
    latest: { receivedAtMs: Date.now(), onGround: false, latitude: 0, longitude: 0 },
    navlog: { revision: 3, flightKey: model.navlogKey(plan), signature: model.navlogSignature(plan),
      progress: -.1, records: {}, route: { skipped: {} } },
  };
  const stream = { fresh: true, snapshot };
  const api = {
    ...model, AbortSignal,
    currentLive: () => stream,
    applyLiveSnapshot: value => applied.push(value),
    fetch: async (path, options) => {
      requested.push([path, options.method, JSON.parse(options.body)]);
      return { ok: true, json: async () => snapshot };
    },
  };
  runInNewContext(source, api);
  const send = (action = 'direct', index) => api.sendRouteAction({ plan, flightId: 'flight-1', snapshot, action, index });
  return { snapshot, stream, requested, applied, send };
}

test('MAP and LOG address only the EFB navlog, by occurrence, flight and simulator', async () => {
  const { send, snapshot, requested, applied } = client();
  await send('direct', 1);
  assert.deepEqual(requested, [['/api/xplane/navlog','POST',{
    action: 'direct', index: 1, simulator: 'msfs2024', flightId: 'flight-1',
    flightKey: snapshot.navlog.flightKey, routeSignature: snapshot.navlog.signature, expectedDirectId: null,
  }]]);
  assert.deepEqual(applied, [snapshot]);
  await assert.rejects(send('resume'), /No active direct/);
  snapshot.navlog.route.direct = { id: 'dct1', targetIndex: 1 };
  snapshot.latest = null;
  await send('resume');
  assert.equal(requested[1][2].expectedDirectId, 'dct1');
  assert.equal(requested[1][2].action, 'resume');
});

test('no stale, grounded, paused, replayed or unlocated position initiates Direct to', async () => {
  const { send, stream, snapshot, requested } = client();
  for (const change of [{ receivedAtMs: Date.now()-5000 }, { latitude: 91 }, { longitude: null },
    { replay: true }, { paused: true }, { onGround: true }, { onGround: undefined }]) {
    stream.snapshot = { ...snapshot, latest: { ...snapshot.latest, ...change } };
    await assert.rejects(send('direct', 1), /No live position|Replay|paused|Airborne/);
  }
  stream.snapshot = snapshot;
  stream.fresh = false;
  await assert.rejects(send('direct', 1), /No live position/);
  assert.equal(requested.length, 0);
});

test('route, session or simulator changes reject old targets and late acknowledgements never rewind LOG', async () => {
  const { stream, send, snapshot, requested, applied } = client();
  for (const change of [{ flightId: 'flight-2' }, { simulator: 'xplane' },
    { navlog: { ...snapshot.navlog, signature: 'revised' } }]) {
    stream.snapshot = { ...snapshot, ...change };
    await assert.rejects(send('direct', 1), /Route changed/);
  }
  assert.equal(requested.length, 0);
  stream.snapshot = snapshot;
  const sent = send('direct', 1);
  stream.snapshot = { ...snapshot, navlog: { ...snapshot.navlog, revision: 8 } };
  await sent;
  assert.equal(applied.length, 0);
  const second = send('direct', 1);
  stream.snapshot = { ...snapshot, flightId: 'flight-2' };
  await assert.rejects(second, /Route changed/);
  assert.equal(applied.length, 0);
});
