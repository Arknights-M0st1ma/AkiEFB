import test from 'node:test';
import assert from 'node:assert/strict';
import { atisLetter, departureRequest, telexReply } from '../public/dcl-model.js';
import { createHoppie, parseHoppie } from '../src/hoppie.mjs';

const flight = { airline: { callsign: 'klm123' }, aircraft: 'B738', origin: 'EHAM', destination: 'EDDF' };
const fields = { station: 'eham', stand: 'a36', atis: 'bravo' };
const preview = 'REQUEST PREDEP CLEARANCE\nKLM123 B738 TO EDDF\nAT EHAM STAND A36\nATIS B';
const request = { ...fields, preview, recipient: 'EHAM' };
const incoming = 'ok {544 EHAM cpdlc {/data2/0//WU/CLEARED @EDDF@ VIA LOPIK1S RWY 24}} {EHAM telex {SQUAWK 1234\nREPORT READY}}';
function fixture() {
  let time = 1700000000000;
  const calls = [], queue = [];
  const ctx = { active: { id: 'one', plan: { flight } }, code: 'local-Test_Only' };
  const service = createHoppie({
    flight: () => ctx.active, logon: () => ctx.code, now: () => time, random: () => 0.5,
    async fetcher(url, options) {
      calls.push({ url, options, ...Object.fromEntries(options.body) });
      const value = queue.shift() ?? 'ok ';
      return typeof value === 'function' ? value(options) : new Response(value);
    },
  });
  const run = (action, data = {}) => service.command({ flightId: ctx.active?.id, action, ...data });
  return { ctx, calls, queue, run, advance: ms => { time += ms; }, reset: service.reset };
}

test('DCL preview uses the active flight, validates fields and normalizes ATIS letters', () => {
  assert.deepEqual(departureRequest(flight, fields), { from: 'KLM123', to: 'EHAM', type: 'telex', packet: preview });
  assert.equal(atisLetter('Info X-ray'), 'X');
  assert.equal(atisLetter('atis alpha'), 'A');
  assert.equal(atisLetter('KILO'), 'K');
  assert.equal(atisLetter('J'), 'J');
  for (const invalid of [{ atis: 'BOARD' }, { station: 'ABC' }, { stand: 'A\nB' }, { stand: '' }]) {
    assert.throws(() => departureRequest(flight, { ...fields, ...invalid }));
  }
  assert.throws(() => departureRequest({ ...flight, aircraft: 'A\nB' }, fields));
  assert.throws(() => departureRequest({ ...flight, airline: {} }, fields));
  assert.equal(telexReply(' ready 24 '), 'READY 24');
  for (const invalid of ['HC001 EHAM', 'A'.repeat(221), 'Hi{}', '']) assert.throws(() => telexReply(invalid));
});

test('parse Hoppie batches with and without network IDs, keeping CPDLC references and TELEX lines', () => {
  assert.deepEqual(parseHoppie('ok '), []);
  const [first, second] = parseHoppie(incoming);
  assert.deepEqual(first, { networkId: '544', station: 'EHAM', type: 'cpdlc', reference: '0',
    text: 'CLEARED EDDF VIA LOPIK1S RWY 24', choices: ['WILCO', 'UNABLE'] });
  assert.equal(second.text, 'SQUAWK 1234\nREPORT READY');
  assert.equal(parseHoppie('ok {EHAM cpdlc {/data2/5/1/N/END SERVICE}}')[0].choices, undefined);
  assert.equal(parseHoppie('ok {EHAM cpdlc {/data2/4//R/INFO}}')[0].choices[0], 'ROGER');
  assert.deepEqual(parseHoppie('ok {EHAM cpdlc {/data2/18//AN/READY?}}')[0].choices, ['AFFIRM', 'NEGATIVE']);
  assert.throws(() => parseHoppie('ok {eh am'), /Unrecognized/);
  assert.throws(() => parseHoppie('<html>proxy failure'), /Unrecognized/);
});

test('opening, syncing without consent and bad or stale actions never contact Hoppie', async () => {
  const { ctx, calls, run } = fixture();
  for (const action of ['status', 'sync', 'disconnect']) assert.equal((await run(action)).connected, false);
  await assert.rejects(run('request', { ...request, flightId: 'old' }), /changed/);
  await assert.rejects(run('request', { ...request, recipient: 'EDDF' }), /preview/);
  await assert.rejects(run('request', { ...request, preview: 'BYPASS' }), /preview/);
  await assert.rejects(run('reply', { messageId: 'fake' }), /unanswered/);
  await assert.rejects(run('telex', request), /Unknown/);
  ctx.code = '';
  await assert.rejects(run('connect'), /logon code/);
  assert.equal((await run('status')).configured, false);
  ctx.active = null;
  await assert.rejects(run('connect'), /changed/);
  assert.equal(calls.length, 0);
});

test('send over HTTPS once with server-side credentials, then share batches and review locally', async () => {
  const { ctx, calls, queue, run, advance } = fixture();
  queue.push(incoming);
  const sent = await run('request', { ...request, from: 'BAD123', logon: 'NO', type: 'other' });
  assert.equal(sent.messages.length, 3);
  assert.equal(sent.connected, true);
  assert.equal(JSON.stringify(sent).includes(ctx.code), false);
  const [call] = calls;
  assert.equal(call.url, 'https://www.hoppie.nl/acars/system/connect.html');
  assert.equal(call.options.redirect, 'error');
  assert.equal(call.options.method, 'POST');
  assert.ok(call.options.signal instanceof AbortSignal);
  assert.equal(call.logon, ctx.code);
  assert.equal(call.from, 'KLM123');
  assert.equal(call.to, 'EHAM');
  assert.equal(call.type, 'telex');
  assert.equal(call.packet, preview);
  const messageId = sent.messages[1].id;
  await run('review', { messageId });
  assert.equal((await run('status')).messages[1].reviewed, true);
  await assert.rejects(run('request', request), /Wait a few/);
  advance(5000);
  await assert.rejects(run('request', request), /already sent/);
  await assert.rejects(run('reply', { messageId, text: 'ROGER' }), /permitted/);
  assert.equal(calls.length, 1);
  const reply = { messageId, text: 'WILCO', recipient: 'EHAM', preview: 'WILCO' };
  const result = await run('reply', reply);
  assert.equal(calls[1].packet, '/data2/1/0/N/WILCO');
  assert.equal(result.messages[1].answered, true);
  advance(5000);
  await assert.rejects(run('reply', reply), /unanswered/);
  await run('reply', { messageId: sent.messages[2].id, text: 'read back', recipient: 'EHAM', preview: 'READ BACK' });
  assert.equal(calls[2].type, 'telex');
  assert.equal(calls[2].packet, 'READ BACK');
  assert.equal(calls.length, 3);
});

test('multiple tablets share the polling deadline and never duplicate transmissions or incoming IDs', async () => {
  const { calls, queue, run, advance } = fixture();
  queue.push(incoming, incoming);
  await run('request', request);
  advance(19999);
  await run('sync');
  assert.equal(calls.length, 1);
  advance(1);
  await Promise.all([run('sync'), run('sync'), run('sync')]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].type, 'poll');
  assert.equal(calls[1].to, 'SERVER');
  assert.equal((await run('status')).messages.filter(m => m.networkId === '544').length, 1);
  advance(59999);
  await run('sync');
  assert.equal(calls.length, 2);
  advance(1);
  await run('sync');
  assert.equal(calls.length, 3);
  await run('disconnect');
  advance(90000);
  assert.equal((await run('sync')).connected, false);
  assert.equal(calls.length, 3);
  await run('connect');
  assert.equal(calls.length, 4);
  await run('disconnect');
  await run('connect');
  assert.equal(calls.length, 4);
});

test('network timeouts wait for the next poll and errors never include credentials or server text', async () => {
  const { ctx, queue, run, advance, calls } = fixture();
  queue.push('ok ', () => { throw new Error(ctx.code); }, 'error {callsign already in use}', 'error {illegal logon code ' + ctx.code + '}');
  await run('connect');
  advance(60000);
  await assert.rejects(run('sync'), /No confirmation/);
  const state = await run('sync');
  assert.ok(!JSON.stringify(state).includes(ctx.code));
  assert.equal(calls.length, 2);
  advance(60000);
  await assert.rejects(run('sync'), /Callsign already/);
  assert.equal((await run('status')).connected, false);
  advance(60000);
  await assert.rejects(run('connect'), err => /logon code/.test(err.message) && !err.message.includes(ctx.code));
  assert.equal((await run('status')).connected, false);
  queue.push(() => new Response(ctx.code, { status: 502 }));
  await assert.rejects(run('request', request), /Check delivery/);
  assert.equal((await run('status')).messages.length, 0);
  assert.equal(calls.length, 5);
});

test('one in-flight command per flight, no delivery or account state leaks after replacement', async () => {
  const { ctx, queue, run, reset, calls } = fixture();
  const deferred = Promise.withResolvers();
  queue.push(() => deferred.promise);
  const sent = run('request', request);
  await assert.rejects(run('request', request), /Wait for/);
  assert.equal((await run('status')).busy, true);
  ctx.active.id = 'two';
  const next = await run('status');
  assert.ok(calls[0].options.signal.aborted);
  deferred.resolve(new Response(incoming));
  await assert.rejects(sent, /changed/);
  assert.equal(next.connected, false);
  assert.deepEqual(next.messages, []);
  queue.push(incoming);
  await run('connect');
  ctx.code = 'new-Test-Only';
  assert.deepEqual((await run('status')).messages, []);
  await run('connect');
  reset();
  assert.equal((await run('status')).connected, false);
});
