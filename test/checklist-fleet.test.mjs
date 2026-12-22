import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ChecklistSessionState,
  evaluateGatedOooiChecklistWarning,
  getChecklistPack,
  listChecklistPacks,
  resolveChecklistFamily,
} from '../public/checklist-data.js';
import { parseSimBrief } from '../src/simbrief.mjs';

const fleet = {
  A220: [13, 87],
  'A320-CEO': [11, 51],
  'A320-NEO': [11, 44],
  A380: [10, 33],
  'B737-NG': [10, 56],
  'B737-MAX': [10, 57],
  B744: [10, 37],
  B744F: [10, 39],
  B748: [11, 62],
  B748F: [11, 62],
  B767: [10, 41],
};

function phase(id, key) {
  return getChecklistPack(id).phases.find(section => section.id === key);
}

test('each new checklist has distinct saved keys, complete rows and usable phase links', () => {
  const ids = new Set();
  for (const [id, [phases, items]] of Object.entries(fleet)) {
    assert.equal(listChecklistPacks().filter(p => p.id === id).length, 1, id);
    const pack = getChecklistPack(id);
    assert.equal(pack.phases.length, phases, id);
    assert.equal(new Set(pack.phases.map(p => p.id)).size, phases, id);
    assert.equal(pack.phases.flatMap(p => p.items).length, items, id);
    for (const section of pack.phases) {
      assert.ok(section.title && section.trigger && section.items.length, section.id);
      if (section.next) assert.ok(phase(id, section.next), section.next);
      for (const item of section.items) {
        assert.ok(item.id && !ids.has(item.id), item.id);
        ids.add(item.id);
        assert.ok(item.challenge.trim() && item.response.trim() && item.note.trim(), item.id);
      }
    }
  }
});

test('advertised variants, model names and engine designations match the intended packs', () => {
  const extra = {
    A220: ['Airbus A220', 'BD-500-1A11', 'Bombardier CS-100'],
    'A320-CEO': ['A320-214', 'A320-232', 'Airbus A320 CEO', 'A321-231'],
    'A320-NEO': ['A320-251N', 'A320-271N', 'A320 NEO', 'A321-253NX', 'A321-253NY', 'A321-271NY', 'A32NX'],
    A380: ['Airbus A380-841', 'A380-861'],
    'B737-NG': ['B737-8AS', '737-800BCF', 'B737-900ER', '737NG'],
    'B737-MAX': ['B737-8', 'B737-10', '737-8200', '737-8-200', '737-8 200', 'Boeing 737 MAX 8-200'],
    B744: ['747-412', 'B747-400ER', '747-400 (PAX)'],
    B744F: ['747-412F', '747-400(F)', 'Boeing 747-400 cargo'],
    B748: ['Boeing 747-8 Intercontinental'],
    B748F: ['B747-8F', 'Boeing 747-8 freighter'],
    B767: ['Boeing 767-300ER', 'B767-200', 'B767-400ER'],
  };
  for (const id of Object.keys(fleet)) {
    for (const variant of [...getChecklistPack(id).variants, ...extra[id]]) {
      assert.equal(resolveChecklistFamily('  ' + variant.toLowerCase() + ' ')?.id, id, variant);
    }
  }
  for (const invalid of [null, {}, 737, '', 'B735', '737-300', '737 Classic', 'B737-500', 'B747', 'B747-200', 'A340', 'A300', 'XA320ZZ']) {
    assert.equal(resolveChecklistFamily(invalid), null, String(invalid));
  }
});

test('SimBrief model names disambiguate shared aircraft codes without inferring configuration from load', () => {
  for (const [icaocode, name, expected] of [
    ['B744', 'Boeing 747-400ERF', 'B744F'], ['B744', 'Boeing 747-400BCF', 'B744F'],
    ['B744', 'Boeing 747-400', 'B744'], ['B744', '', 'B744'],
    ['B748', 'Boeing 747-8F', 'B748F'], ['B748', '747-8I', 'B748'], ['B748', '', 'B748'],
    ['A320', 'A320-200 CFM56', 'A320-CEO'], ['A320', 'A320-251N', 'A320-NEO'],
    ['A320', 'A320 LEAP-1A26', 'A320-NEO'], ['A20N', 'Airbus A320', 'A320-NEO'],
    ['B737', '737 MAX 7', 'B737-MAX'], ['B738', '737-800', 'B737-NG'],
  ]) {
    const { flight } = parseSimBrief({
      fetch: { status: 'Success' }, general: { flight_number: '123' },
      origin: { icao_code: 'KSEA' }, destination: { icao_code: 'KSFO' },
      aircraft: { icaocode, name }, weights: { pax_count: '0', cargo: '1000' },
    });
    assert.equal(resolveChecklistFamily(flight)?.id, expected, icaocode + ' ' + name);
  }
  assert.equal(resolveChecklistFamily({ aircraftName: '747-400F' }).id, 'B744F');
  assert.equal(resolveChecklistFamily({ aircraft: 'B744', passengers: 0, cargo: 3000 }).id, 'B744');
});

test('only freighters have main deck, nose door and supernumerary checks', () => {
  for (const id of ['B744', 'B748']) {
    const challenges = pack => getChecklistPack(pack).phases.flatMap(p => p.items.map(i => i.challenge));
    const pax = challenges(id);
    const cargo = challenges(id + 'F');
    for (const label of ['Main deck cargo door', 'Nose door if fitted']) {
      assert.ok(cargo.includes(label));
      assert.ok(!pax.includes(label));
    }
    assert.ok(cargo.some(label => label.includes('Supernumerary')));
    assert.ok(!cargo.some(label => /Passenger|Cabin crew|slides|Lower recirculation/.test(label)));
    assert.ok(pax.includes(id === 'B744' ? 'Passenger signs' : 'Cabin doors / slides'));
    if (id === 'B748') assert.equal(pax.filter(label => label === 'Lower recirculation').length, 2);
  }
});

test('the 737 lever configurations and Airbus engine and ECAM checks stay type specific', () => {
  const lever = id => phase(id, 'after-takeoff').items.find(i => i.challenge.includes('Gear'));
  assert.equal(lever('B737-NG').response, 'Up / OFF');
  assert.equal(lever('B737-MAX').response, 'UP');
  assert.match(phase('A320-CEO', 'after-start').trigger, /CFM56.*V2500/);
  assert.match(phase('A320-NEO', 'after-start').trigger, /LEAP-1A.*PW1100G/);
  const challenges = (id, key) => phase(id, key).items.map(i => i.challenge);
  assert.ok(challenges('A320-CEO', 'before-start').includes('Nose steering disconnect'));
  assert.ok(challenges('A320-NEO', 'before-start').includes('Final loadsheet'));
  assert.ok(challenges('A320-CEO', 'after-start').includes('Flight controls'));
  assert.ok(challenges('A320-NEO', 'taxi').includes('Flight controls'));
  assert.ok(challenges('A320-CEO', 'securing').includes('Maintenance bus'));
  for (const id of ['A320-CEO', 'A320-NEO', 'A380']) {
    const memo = phase(id, 'taxi').items.find(i => i.challenge.includes('ECAM'));
    assert.ok(memo.subItems.includes(id === 'A380' ? 'Brakes RTO' : 'Brakes MAX'));
    assert.ok(phase(id, 'departure-change').badge);
  }
  assert.equal(phase('A380', 'after-landing'), undefined);
  assert.deepEqual(getChecklistPack('A380').oooiPrerequisites.in, []);
});

test('an A220 landing skips the missed approach and a go-around leads back to approach', () => {
  const session = new ChecklistSessionState(getChecklistPack('A220'));
  assert.ok(session.getPhase('high-altitude').badge);
  assert.equal(session.nextPhaseId('before-landing'), 'after-landing');
  assert.equal(session.nextPhaseId('after-go-around'), 'descent-approach');
  assert.equal(session.nextPhaseId('power-off'), null);
});

test('reminders for every new pack follow real phase IDs and manual completion', () => {
  for (const id of Object.keys(fleet)) {
    const pack = getChecklistPack(id);
    const aircraft = pack.variants[0];
    for (const event of ['out', 'off', 'on', 'in']) {
      const session = new ChecklistSessionState(pack);
      const required = pack.oooiPrerequisites[event];
      const check = (remindersEnabled = true) =>
        evaluateGatedOooiChecklistWarning(event, session, { aircraft, remindersEnabled });
      assert.equal(check(false).incomplete, false);
      assert.deepEqual(check().missingPhases.map(p => p.id), required, id + ' ' + event);
      for (const key of required) {
        const section = phase(id, key);
        assert.equal(section.badge, undefined);
        for (const item of section.items) {
          assert.equal(session.nextActiveItemId(key), item.id);
          assert.equal(session.toggleItem(item.id).completed, true);
        }
        assert.equal(session.phaseProgress(key).complete, true);
      }
      assert.equal(check().incomplete, false);
      if (required.length) {
        session.resetPhase(required[0]);
        assert.equal(check().incomplete, true);
      }
    }
  }
});

test('manual selection persists on refresh, Auto-Match restores the freighter and each new flight starts clean', () => {
  const flight = { aircraft: 'B748', aircraftName: '747-8F' };
  const state = new ChecklistSessionState();
  state.syncPlanAircraft(flight, { isNewFlight: true });
  assert.equal(state.pack.id, 'B748F');
  state.selectManualPack(getChecklistPack('B748'));
  state.setActivePhase('after-start');
  state.toggleItem(state.nextActiveItemId());
  const restored = new ChecklistSessionState();
  assert.ok(restored.restore(state.serialize()));
  assert.equal(restored.syncPlanAircraft(flight).overridden, true);
  assert.equal(restored.pack.id, 'B748');
  assert.equal(restored.phaseProgress().done, 1);
  assert.equal(restored.resetToAutoMatch(flight).matched.id, 'B748F');
  assert.equal(restored.overallProgress().itemsDone, 0);
  restored.setActivePhase('before-landing');
  restored.toggleItem(restored.nextActiveItemId());
  const saved = restored.serialize();
  restored.syncPlanAircraft(flight, { isNewFlight: true });
  assert.equal(restored.activePhaseId, 'preflight');
  assert.equal(restored.overallProgress().itemsDone, 0);
  assert.ok(restored.restore(saved));
  assert.equal(restored.phaseProgress().done, 1);
  assert.equal(restored.activePhaseId, 'before-landing');
  assert.equal(restored.manualPackOverride, false);
});
