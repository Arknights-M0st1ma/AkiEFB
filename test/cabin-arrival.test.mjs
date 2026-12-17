import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { Cabin } from '../src/cabin.mjs';

async function fixture(t, pack, ids) {
  const root = await mkdtemp(join(tmpdir(), 'aki-arrival-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const audio = join(root, pack, 'audio');
  await mkdir(audio, { recursive: true });
  for (const id of ids) await writeFile(join(audio, id + '.mp3'), 'fixture');
  const plays = [], controls = [];
  const newCabin = () => new Cabin({ root, random: () => 0, play(file, signal, options) {
    return new Promise(resolve => {
      const entry = { id: basename(file, '.mp3'), resolve, signal };
      plays.push(entry);
      signal.addEventListener('abort', resolve, { once: true });
      options.setPause?.(async paused => {
        controls.push(paused);
        await entry.pauseGate;
      });
    });
  } });
  const cabin = newCabin();
  cabin.command({ action: 'pack', pack });
  const now = Date.now();
  const snapshot = (sec, events, onGround = true, key = '1') => ({
    simulator: 'xplane', connection: 'connected', live: { flightKey: key, events },
    latest: { simTimeSec: sec, receivedAtMs: now + sec * 1000, onGround, groundSpeedMps: 9, engineN1: [23, 24] },
  });
  const gap = { ...snapshot(1, {}), connection: 'error', latest: null };
  return { cabin, newCabin, plays, controls, snapshot, gap };
}

test('MU: ON after a missing airborne segment waits for PA, then plays the legacy track exactly once', async t => {
  const { cabin, plays, controls, snapshot, gap } = await fixture(t, 'china-eastern',
    ['music_yulanfu', 'landed', 'gate_arrival']);
  cabin.update(snapshot(0, {}));
  cabin.command({ action: 'start' });
  assert.equal(plays[0].id, 'music_yulanfu');
  cabin.update(gap);
  await settle();
  assert.equal(plays[0].signal.aborted, true);
  const on = { on: { unix: 100 } };
  for (let sec = 100; sec <= 112; sec++) cabin.update(snapshot(sec, on));
  assert.deepEqual(plays.map(p => p.id), ['music_yulanfu', 'landed']);
  plays[1].resolve();
  await settle();
  assert.equal(cabin.state().music, 'arrival');
  const music = plays[2];
  assert.equal(music.id, 'music_yulanfu');

  cabin.update(gap);
  cabin.update(gap);
  cabin.update(snapshot(113, on));
  await settle();
  assert.deepEqual(controls, [true, false]);
  assert.equal(plays.length, 3);

  // Manual announcements wait for a real pause acknowledgement.
  let acknowledge;
  music.pauseGate = new Promise(resolve => { acknowledge = resolve; });
  cabin.command({ action: 'play', id: 'gate_arrival' });
  await settle();
  assert.equal(plays.length, 3);
  acknowledge();
  await settle();
  assert.equal(plays[3].id, 'gate_arrival');
  plays[3].resolve();
  await settle();
  assert.deepEqual(controls, [true, false, true, false]);
  assert.equal(music.signal.aborted, false);
  cabin.command({ action: 'stop' });
  cabin.update(snapshot(114, on));
  await settle();
  assert.equal(music.signal.aborted, true);
  assert.equal(plays.length, 4);
  cabin.command({ action: 'music', enabled: true });
  assert.equal(plays[4].id, 'music_yulanfu');
  cabin.update(snapshot(115, { ...on, in: {} }));
  assert.equal(plays[4].signal.aborted, true);
});

test('MU and ANA rotate installed arrival tracks, skip absent cues and restore the selection', async t => {
  const ana = ['music_deboarding_pokemon', 'music_boarding_another_sky'];
  for (const [pack, expected, extra] of [
    ['china-eastern', ['music_arrival', 'music_arrival_8'], ['music_yulanfu']],
    ['ana-domestic', ana, []], ['ana-international', ana, []],
    ['ana-domestic', ['music_deboarding_pokemon', 'music_arrival'], ['music_boarding_another_sky']],
    ['ana-international', ['music_arrival_3', 'music_arrival_6'], []],
  ]) {
    const { cabin, newCabin, plays, snapshot } = await fixture(t, pack, [...expected, ...extra]);
    for (const key of ['1', '2']) {
      cabin.update(snapshot(0, {}, false, key));
      cabin.command({ action: 'start' });
      await settle();
      cabin.update(snapshot(100, { on: {} }, true, key));
      assert.equal(cabin.state().music, 'arrival', pack);
      assert.equal(cabin.state().musicError, null);
    }
    assert.deepEqual(plays.map(p => p.id), expected, pack);
    const restored = newCabin();
    restored.restore(cabin.serialize());
    restored.update(snapshot(101, { on: {} }, true, '2'));
    assert.equal(plays[2].id, expected[1]);
    assert.equal(plays.length, 3);
  }
});

test('one unconfirmed liftoff cannot close boarding or trigger a false landing in AUTO', async t => {
  const { cabin, plays, snapshot } = await fixture(t, 'china-eastern', ['music_yulanfu', 'landed']);
  cabin.update(snapshot(0, {}));
  cabin.command({ action: 'start' });
  const candidate = snapshot(1, {}, false);
  candidate.live.detection = { state: 'liftoff' };
  cabin.update(candidate);
  for (let t = 2; t < 20; t++) cabin.update(snapshot(t, {}));
  assert.equal(cabin.state().music, 'boarding');
  assert.deepEqual(plays.map(p => p.id), ['music_yulanfu']);
  cabin.update({ ...candidate, latest: snapshot(20, {}, false).latest });
  cabin.update(snapshot(21, { off: {} }, false));
  assert.equal(cabin.state().music, null);
});

test('missing optional arrival music is quiet and does not block landing or gate announcements', async t => {
  const { cabin, plays, snapshot } = await fixture(t, 'china-eastern', ['landed', 'gate_arrival']);
  cabin.update(snapshot(0, {}, false));
  cabin.command({ action: 'start' });
  for (let sec = 100; sec <= 110; sec++) cabin.update(snapshot(sec, { on: {} }));
  plays[0].resolve();
  await settle();
  assert.equal(cabin.state().music, null);
  assert.equal(cabin.state().musicError, null);
  const gate = snapshot(111, { on: {}, in: {} });
  Object.assign(gate.latest, { groundSpeedMps: 0, engineN1: [0, 0] });
  cabin.update(gate);
  assert.deepEqual(plays.map(p => p.id), ['landed', 'gate_arrival']);
});
