import { strict as assert } from 'node:assert';
import test from 'node:test';
import { AIRAC_ANCHOR, cycleFromDate, cycleWindow } from '../src/navdata-cycle.mjs';

// Verified against published AIRAC calendars.
const ANCHORS = [
  ['2401', '2024-01-25'],
  ['2501', '2025-01-23'],
  ['2513', '2025-12-25'],
  ['2601', '2026-01-22'],
  ['2611', '2026-10-29'],
  ['2613', '2026-12-24'],
  ['2701', '2027-01-21'],
];

const noon = text => new Date(`${text}T12:00:00Z`);

const addDays = (text, days) => {
  const [year, month, day] = text.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
};

const windowOf = date => {
  const { cycle, ...window } = cycleFromDate(date);
  return window;
};

test('the anchor constant is the cycle the calendar is built around', () => {
  assert.deepEqual(AIRAC_ANCHOR, { cycle: '2601', validFrom: '2026-01-22' });
  assert.equal(cycleFromDate(noon(AIRAC_ANCHOR.validFrom)).cycle, AIRAC_ANCHOR.cycle);
  assert.deepEqual(cycleWindow(AIRAC_ANCHOR.cycle), windowOf(noon(AIRAC_ANCHOR.validFrom)));
});

test('known cycles contain their published start date', () => {
  for (const [cycle, validFrom] of ANCHORS) {
    const window = cycleWindow(cycle);
    assert.ok(window, `${cycle} should exist`);
    assert.equal(window.validFrom, validFrom, cycle);
    assert.equal(cycleFromDate(noon(validFrom)).cycle, cycle);
    assert.deepEqual(cycleFromDate(noon(validFrom)), { cycle, ...window });
  }
});

test('cycle boundaries fall on the start date, not around it', () => {
  // 2026-01-21 is the last day of 2513; 2026-01-22 is the first day of 2601.
  assert.equal(cycleFromDate(noon('2026-01-21')).cycle, '2513');
  assert.equal(cycleFromDate(noon('2026-01-22')).cycle, '2601');
  assert.equal(cycleFromDate(new Date('2026-01-21T23:59:59.999Z')).cycle, '2513');
  assert.equal(cycleFromDate(new Date('2026-01-22T00:00:00.000Z')).cycle, '2601');
  assert.deepEqual(cycleWindow('2513'), {
    validFrom: '2025-12-25', validTo: '2026-01-21', next: '2601', nextValidFrom: '2026-01-22',
  });

  for (const [cycle, validFrom] of ANCHORS) {
    const previous = cycleFromDate(noon(addDays(validFrom, -1)));
    assert.equal(previous.next, cycle, cycle);
    assert.equal(previous.nextValidFrom, validFrom, cycle);
    assert.equal(addDays(previous.validFrom, 27), previous.validTo, cycle);
    assert.equal(cycleFromDate(noon(addDays(validFrom, 27))).cycle, cycle, cycle);
    assert.notEqual(cycleFromDate(noon(addDays(validFrom, 28))).cycle, cycle, cycle);
  }
});

test('consecutive windows abut without overlapping or leaving gaps', () => {
  const seen = [];
  let cycle = '2401';
  while (cycle !== '2801') {
    const window = cycleWindow(cycle);
    assert.ok(window, `${cycle} should exist`);
    assert.deepEqual(windowOf(noon(window.validFrom)), window, cycle);
    assert.deepEqual(windowOf(noon(window.validTo)), window, cycle);
    assert.equal(addDays(window.validTo, 1), window.nextValidFrom, cycle);
    assert.equal(addDays(window.validFrom, 28), window.nextValidFrom, cycle);
    assert.equal(cycleFromDate(noon(window.nextValidFrom)).cycle, window.next, cycle);
    seen.push(cycle);
    cycle = window.next;
  }
  assert.equal(new Set(seen).size, seen.length);
  assert.equal(seen.length, 52); // 2401 through 2713, four 13-cycle years
});

test('labels outside the calendar are rejected', () => {
  for (const label of ['', '26', '261', '26110', '2601 ', ' 2601', '260A', 'abcd', '0000', '9999',
    '2614', '2514', '2700', '2601T', '-2601']) {
    assert.equal(cycleWindow(label), null, JSON.stringify(label));
  }
  for (const value of [null, undefined, 2601, 2601.0, {}, [], true]) {
    assert.equal(cycleWindow(value), null, String(value));
  }
  // 2020 is one of the rare years that holds 14 cycles, so 2014 exists where 2614 does not.
  assert.equal(cycleWindow('2014').validFrom, '2020-12-31');
  assert.equal(cycleFromDate(noon('2021-01-01')).cycle, '2014');
});

test('cycles far from the anchor still resolve', () => {
  assert.equal(cycleWindow('0001').validFrom, '2000-01-27');
  assert.equal(cycleWindow('0201').validFrom, '2002-01-24');
  assert.equal(cycleFromDate(noon('2000-01-27')).cycle, '0001');
  assert.equal(cycleWindow('2101').validFrom, '2021-01-28');
  assert.equal(cycleWindow('3601').validFrom, '2036-01-10');
  assert.equal(cycleWindow('3614'), null);
});

test('every day from 2010 to 2035 is covered by exactly one well formed cycle', () => {
  let previous = null;
  for (let text = '2010-01-01'; text < '2036-01-01'; text = addDays(text, 1)) {
    const current = cycleFromDate(noon(text));
    const match = /^(\d{2})(\d{2})$/u.exec(current.cycle);
    assert.ok(match, `${text} gave ${current.cycle}`);
    const year = 2000 + Number(match[1]);
    const ordinal = Number(match[2]);
    assert.ok(ordinal >= 1 && ordinal <= 14, `${text} gave ordinal ${ordinal}`);
    assert.equal(year, Number(current.validFrom.slice(0, 4)), `${current.cycle} starts ${current.validFrom}`);
    assert.ok(text >= current.validFrom && text <= current.validTo, `${text} outside ${current.cycle}`);
    assert.deepEqual(windowOf(noon(text)), cycleWindow(current.cycle), text);
    if (previous && previous.cycle !== current.cycle) {
      assert.equal(current.cycle, previous.next, text);
      assert.equal(current.validFrom, previous.nextValidFrom, text);
      assert.equal(addDays(current.validFrom, -1), previous.validTo, text);
    }
    previous = current;
  }
});

test('each year numbers its cycles consecutively from 01', () => {
  const ordinals = new Map();
  let cycle = '1001';
  while (Number(cycle.slice(0, 2)) <= 35) {
    const window = cycleWindow(cycle);
    assert.ok(window, `${cycle} should exist`);
    const year = Number(cycle.slice(0, 2));
    if (!ordinals.has(year)) ordinals.set(year, []);
    ordinals.get(year).push(Number(cycle.slice(2)));
    cycle = window.next;
  }
  assert.equal(ordinals.size, 26);
  for (const [year, list] of ordinals) {
    assert.deepEqual(list, Array.from({ length: list.length }, (_, index) => index + 1), `year 20${year}`);
    assert.ok(list.length === 13 || list.length === 14, `year 20${year} has ${list.length} cycles`);
  }
  assert.equal(ordinals.get(20).length, 14);
  assert.equal(cycleWindow('2014').validTo, '2021-01-27');
  assert.equal(ordinals.get(24).length, 13);
  assert.equal(ordinals.get(26).length, 13);
});
