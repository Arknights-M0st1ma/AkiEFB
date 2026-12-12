import { strict as assert } from 'node:assert';
import test from 'node:test';
import {
  arrivalProcedures, departureProcedures, procedureName, replacedProcedureNames, terminalSelection,
} from '../public/clearance-procedures.js';

const flight = { departureRunway: '18', sid: 'CIND8S', arrivalRunway: '26', arrivalApproach: 'ILS Y', star: 'TULS3A' };

test('explicit NONE clears DASH and MAP without reviving OFP fields or changing the imported flight', () => {
  const plan = Object.freeze({ ...flight, origin: 'TEST', destination: 'DEST', sidTransition: 'NORTH', starTransition: 'EAST' });
  const dep = { sid: 'NONE', trans: 'NORTH' }, arr = { star: 'NONE', trans: 'EAST', app: 'NONE', via: 'OLD' };
  assert.deepEqual(departureProcedures(plan, dep).sid, { value: null, source: 'clearance', planned: 'CIND8S' });
  assert.deepEqual(arrivalProcedures(plan, arr), {
    runway: { value: '26', source: 'clearance', planned: '26 ILS Y' },
    star: { value: null, source: 'clearance', planned: 'TULS3A' },
  });
  const departure = terminalSelection('departure', dep, plan);
  const arrival = terminalSelection('arrival', arr, plan);
  assert.equal(departure.summary, 'TEST · RWY 18');
  assert.equal(arrival.summary, 'DEST · RWY 26');
  assert.deepEqual(replacedProcedureNames(departure), ['SID', 'CIND8S', 'NORTH']);
  assert.deepEqual(replacedProcedureNames(arrival), ['STAR', 'TULS3A', 'EAST', 'ILS Y']);
  assert.equal(new URLSearchParams(arrival.query).has('via'), false);
  assert.equal(new URLSearchParams(arrival.query).get('transition'), '');
  assert.equal(new URLSearchParams(departure.query).get('transition'), '');
  assert.equal(terminalSelection('departure', { sid: 'RV' }, plan).summary, 'TEST · RWY 18 · RV');
  assert.equal(terminalSelection('departure', { sid: '' }, plan).summary, 'TEST · RWY 18 · CIND8S · NORTH');
});

test('MAP treats STAR TRANS and APP VIA independently, including automatic and explicit NONE choices', () => {
  const plan = { ...flight, destination: 'DEST', starTransition: 'EAST' };
  const select = clearance => terminalSelection('arrival', clearance, plan);
  const query = clearance => new URLSearchParams(select(clearance).query);
  assert.equal(query({ trans: '' }).get('transition'), 'EAST');
  assert.equal(query({ star: 'NEW1' }).get('transition'), '');
  assert.equal(query({ trans: 'NONE' }).get('transition'), 'NONE');
  assert.equal(query({ via: '' }).has('via'), false);
  assert.equal(query({ via: 'NONE' }).get('via'), 'NONE');
  assert.equal(query({ via: 'NONE' }).get('transition'), 'EAST');
  assert.equal(query({ rwy: '08', via: 'OLD' }).has('via'), false);
  assert.equal(select({ trans: ' west ', app: 'ILS Y 26', via: ' limES ' }).summary,
    'DEST · RWY 26 · TULS3A · WEST · ILS Y 26 · VIA LIMES');
  assert.deepEqual(replacedProcedureNames(select({})), []);
  assert.deepEqual(replacedProcedureNames(select({ app: 'NONE' })), ['ILS Y']);
});

test('without a DEP clearance the OFP runway and SID are shown', () => {
  assert.deepEqual(departureProcedures(flight, { rwy: '', sid: '' }), {
    runway: { value: '18', source: 'ofp', planned: '18' },
    sid: { value: 'CIND8S', source: 'ofp', planned: 'CIND8S' },
  });
  assert.equal(departureProcedures(flight, undefined).runway.value, '18');
});

test('a runway or SID entered on DEP replaces the OFP value', () => {
  const result = departureProcedures(flight, { rwy: ' 25c ', sid: 'obokA5D' });
  assert.deepEqual(result.runway, { value: '25C', source: 'clearance', planned: '18' });
  assert.deepEqual(result.sid, { value: 'OBOKA5D', source: 'clearance', planned: 'CIND8S' });
});

test('each DEP field falls back on its own, and matching the OFP is not marked as a change', () => {
  const result = departureProcedures(flight, { rwy: '18', sid: 'RV' });
  assert.equal(result.runway.source, 'ofp');
  assert.deepEqual(result.sid, { value: 'RV', source: 'clearance', planned: 'CIND8S' });
  assert.deepEqual(departureProcedures(flight, { rwy: '25C', sid: '   ' }).sid, { value: 'CIND8S', source: 'ofp', planned: 'CIND8S' });
});

test('a DEP clearance still shows when the OFP has no runway or SID', () => {
  assert.deepEqual(departureProcedures({}, { rwy: '07L', sid: '' }), {
    runway: { value: '07L', source: 'clearance', planned: null },
    sid: { value: null, source: 'ofp', planned: null },
  });
  assert.equal(procedureName(null), '');
});

test('without an ARR clearance the OFP runway, approach and STAR are shown', () => {
  assert.deepEqual(arrivalProcedures(flight, { rwy: '', star: '', app: '' }), {
    runway: { value: '26 ILS Y', source: 'ofp', planned: '26 ILS Y' },
    star: { value: 'TULS3A', source: 'ofp', planned: 'TULS3A' },
  });
  assert.equal(arrivalProcedures({ arrivalRunway: '26' }, undefined).runway.value, '26');
});

test('an ARR runway, approach or STAR replaces the OFP value', () => {
  const result = arrivalProcedures(flight, { rwy: '08', star: 'rttn1a', app: 'RNP Z 08' });
  assert.deepEqual(result.runway, { value: '08 RNP Z', source: 'clearance', planned: '26 ILS Y' });
  assert.deepEqual(result.star, { value: 'RTTN1A', source: 'clearance', planned: 'TULS3A' });
});

test('a new ARR runway drops the OFP approach, which belongs to the OFP runway', () => {
  assert.deepEqual(arrivalProcedures(flight, { rwy: '08', star: '', app: '' }).runway,
    { value: '08', source: 'clearance', planned: '26 ILS Y' });
});

test('an ARR approach alone keeps the OFP runway and is tagged only when it differs', () => {
  assert.deepEqual(arrivalProcedures(flight, { rwy: '', star: '', app: 'LOC 26' }).runway,
    { value: '26 LOC', source: 'clearance', planned: '26 ILS Y' });
  assert.equal(arrivalProcedures(flight, { rwy: '26', star: 'TULS3A', app: 'ILS Y 26' }).runway.source, 'ofp');
  assert.equal(arrivalProcedures(flight, { rwy: '', star: '', app: 'VOR-A' }).runway.value, '26 VOR-A',
    'circling approaches without a runway keep their full name');
});
