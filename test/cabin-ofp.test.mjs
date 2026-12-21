import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Cabin, cabinPackNames } from '../src/cabin.mjs';
import { cabinRules } from '../src/cabin-rules.mjs';
import { normalizePlanAirline } from '../src/simbrief.mjs';

const flight = (icao, origin = 'RJTT', destination = 'RJCC') => ({ airline: { icao }, origin, destination });
const outbound = 'jal-domestic-haneda-departure';
const inbound = 'jal-domestic';
const all = Object.keys(cabinPackNames);

async function fixture(t, packs = all, random = () => 0) {
  const root = await mkdtemp(join(tmpdir(), 'aki-ofp-voices-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  async function install(pack) {
    const folder = join(root, pack, 'audio');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, cabinRules[pack][0][0] + '.mp3'), 'fixture');
  }
  await Promise.all(packs.map(install));
  const played = [];
  const make = () => new Cabin({ root, random, play: async file => { played.push(file); } });
  return { cabin: make(), make, install, played };
}

test('Japan domestic HND direction, international precedence and Okinawa', async t => {
  const { cabin } = await fixture(t);
  for (const [carrier, from, to, pack] of [
    ['JAL', 'RJTT', 'RJCC', outbound], ['jal', 'rjcc', 'rjtt', inbound],
    ['JAL', 'RJTT', 'ROAH', outbound], ['JAL', 'RJTT', 'VHHH', 'jal-international'],
    ['JAL', 'ZSPD', 'RJTT', 'jal-international'], ['ANA', 'RJAA', 'ROIG', 'ana-domestic'],
    ['ANA', 'EGLL', 'RJTT', 'ana-international'],
  ]) {
    cabin.matchFlight(flight(carrier, from, to));
    assert.equal(cabin.state().pack, pack);
    assert.ok(cabin.state().packFromOfp);
  }
  const plan = normalizePlanAirline({ flight: { ...flight(null), number: 'JL501' } });
  cabin.matchFlight(plan.flight);
  assert.equal(cabin.state().pack, outbound);
});

test('non-Haneda JAL and unqualified CPA choices are random once per leg and survive recovery', async t => {
  let calls = 0;
  const { cabin, make } = await fixture(t, all, () => calls++ % 2 ? .999 : 0);
  for (const [carrier, expected] of [['JAL', [inbound, outbound]], ['CPA', ['cathay-pacific', 'cathay-pacific-regional']]]) {
    for (const pack of expected) {
      cabin.matchFlight(flight(carrier, 'RJOO', 'RJFF'));
      assert.equal(cabin.state().pack, pack);
      const restored = make();
      restored.restore(cabin.serialize());
      assert.equal(restored.state().pack, pack);
      assert.equal(restored.state().packFromOfp, true);
    }
  }
  assert.equal(calls, 4);
});

test('China Eastern pools both bilingual versions for international and regional routes in either direction', async t => {
  const variants = ['china-eastern-international', 'china-eastern-classic'];
  for (const [index, expected] of variants.entries()) {
    const { cabin, make } = await fixture(t, all, () => index ? .99 : 0);
    for (const airport of ['VHHH', 'VMMC', 'RCTP', 'RJTT', 'LFPG', 'KLAX', 'ZMCK', 'ZKPY']) {
      for (const [from, to] of [['ZSPD', airport], [airport, 'zsss']]) {
        cabin.matchFlight(flight('CES', from, to));
        assert.equal(cabin.state().pack, expected, from + '–' + to);
        const recovered = make();
        recovered.restore(cabin.serialize());
        assert.equal(recovered.state().pack, expected);
      }
    }
    for (const to of ['ZBAD', 'ZGGG', 'ZHHH', 'ZJSY', 'ZLXY', 'ZPPP', 'ZSNJ', 'ZUTF', 'ZWWW', 'ZYTX', '', 'ZZZZ']) {
      cabin.matchFlight(flight('CES', 'ZSPD', to));
      assert.equal(cabin.state().pack, 'china-eastern', to);
    }
  }
});

test('China Eastern uses only installed variants and respects manual overrides', async t => {
  const { cabin, install } = await fixture(t, ['china-eastern', 'air-china']);
  cabin.matchFlight(flight('CES', 'ZSPD', 'RCTP'));
  assert.equal(cabin.state().pack, 'china-eastern');
  await install('china-eastern-classic');
  cabin.matchFlight(flight('CES', 'ZSPD', 'VHHH'));
  assert.equal(cabin.state().pack, 'china-eastern-classic');
  cabin.command({ action: 'pack', pack: 'china-eastern' });
  assert.equal(cabin.state().packFromOfp, false);
  assert.equal(cabin.state().pack, 'china-eastern');
  const local = await fixture(t, ['china-eastern-international', 'air-china']);
  local.cabin.matchFlight(flight('CES', 'ZSPD', 'ZBAA'));
  assert.equal(local.cabin.state().pack, 'china-eastern-international');
});

test('the new airlines resolve from IATA flight numbers as well as explicit ICAO codes', async t => {
  const { cabin } = await fixture(t);
  for (const [number, key] of [['CA1341', 'air-china'], ['CZ385', 'china-southern'], ['SU212', 'aeroflot']]) {
    const plan = normalizePlanAirline({ flight: { ...flight(null), number } });
    cabin.matchFlight(plan.flight);
    assert.equal(cabin.state().pack, key);
    assert.ok(cabin.state().packFromOfp);
  }
});

test('OFP selection respects MAN, manual override, and all single-preset ICAO mappings', async t => {
  const { cabin, make } = await fixture(t);
  cabin.command({ action: 'auto', enabled: false });
  for (const [carrier, pack] of Object.entries({ AFL: 'aeroflot', CCA: 'air-china', CSN: 'china-southern', FIN: 'finnair', HKE: 'hk-express', DLH: 'lufthansa' })) {
    cabin.matchFlight(flight(carrier, 'VHHH', 'ROAH'));
    assert.equal(cabin.state().pack, pack);
    assert.equal(cabin.state().auto, false);
  }
  cabin.command({ action: 'pack', pack: inbound });
  const restored = make();
  restored.restore(cabin.serialize());
  assert.equal(restored.state().pack, inbound);
  assert.equal(restored.state().packFromOfp, false);
  restored.matchFlight(flight('ANA'));
  assert.equal(restored.state().pack, 'ana-domestic');
  assert.equal(restored.state().auto, false);
});

test('missing preferred pack stays within ICAO, missing carrier stays silent until installation or manual selection', async t => {
  const { cabin, install, played } = await fixture(t, [inbound, 'china-eastern']);
  cabin.matchFlight(flight('JAL'));
  assert.equal(cabin.state().pack, inbound);
  cabin.matchFlight(flight('ANA'));
  cabin.setEfbConnected(true);
  let clock = 100000;
  t.mock.method(Date, 'now', () => clock);
  cabin.matchFlight(flight('ANA'));
  function tick(seconds) {
    clock += 1000;
    cabin.update({ simulator: 'xplane', connection: 'connected', flightId: 'ana', live: { flightKey: 'ANA:1', events: {} },
      latest: { receivedAtMs: clock, simTimeSec: seconds, latitude: 35, longitude: 139, totalMassKg: 45000,
        groundSpeedMps: 0, onGround: true } });
  }
  for (let i = 0; i < 12; ++i) tick(i);
  assert.equal(cabin.state().pack, null);
  assert.equal(cabin.state().flight, 'ready');
  assert.deepEqual(played, []);
  await install('ana-domestic');
  for (let i = 12; i < 19; ++i) tick(i);
  assert.equal(cabin.state().pack, 'ana-domestic');
  assert.equal(cabin.state().flight, 'ready', 'AUTO waits 15s after trigger before starting');
  assert.deepEqual(played, []);
  for (let i = 19; i < 34; ++i) tick(i);
  assert.equal(cabin.state().flight, 'started');
  assert.equal(played.length, 1);
  cabin.resetFlight();
  cabin.matchFlight(flight('ZZZ'));
  assert.equal(cabin.state().pack, null);
  assert.throws(() => cabin.command({ action: 'start' }), /installed voice pack/);
  cabin.command({ action: 'pack', pack: 'china-eastern' });
  assert.equal(cabin.state().pack, 'china-eastern');
});

test('an explicit override cancels a pending match when a pack is installed later', async t => {
  const { cabin, install } = await fixture(t, ['finnair']);
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  cabin.matchFlight(flight('ANA'));
  cabin.command({ action: 'pack', pack: 'finnair' });
  await install('ana-domestic');
  now += 6000;
  assert.equal(cabin.state().pack, 'finnair');
});
