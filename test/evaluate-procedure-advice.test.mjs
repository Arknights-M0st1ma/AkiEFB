import test from 'node:test';
import assert from 'node:assert/strict';
import { maskProcedures } from '../tools/evaluate-procedure-advice.mjs';

function sample() {
  const point = (ident, viaAirway) => ({ ident, latitude: 10, longitude: 20, viaAirway });
  return {
    airac: '2612', originalOfp: 'private', atcFlightPlan: '(FPL-PRIVATE-I-XXX-S-AAAA-N0450F300 OUT1 FIRST LAST IN2-BBBB)',
    flight: {
      origin: 'AAAA', destination: 'BBBB', departureRunway: '18', arrivalRunway: '27', number: 'private',
      sid: 'OUT1', sidTransition: 'NORTH', star: 'IN2', starTransition: 'EAST', arrivalApproach: 'ILS',
      route: 'AAAA/18 OUT1.NORTH FIRST/N0450F300 Y1 SECOND DCT LAST EAST.IN2 BBBB/27',
    },
    planned: { navlog: [
      point('AAAA'), point('RW18'), point('LEFT', 'OUT1'), point('FIRST', 'NORTH'),
      point('TOC'), point('SECOND', 'Y1'), point('LAST', 'DCT'), point('TOD'),
      point('RIGHT', 'EAST'), point('FINAL', 'IN2'), point('BBBB'),
    ] },
  };
}

test('masked OFP retains the enroute fixes and airways without either procedure or terminal leg labels', () => {
  const plan = sample();
  const masked = maskProcedures(plan);
  assert.deepEqual(plan, sample());
  assert.equal(masked.airac, plan.airac);
  assert.equal(masked.flight.route, 'FIRST/N0450F300 Y1 SECOND DCT LAST');
  assert.equal(masked.flight.departureRunway, '18');
  assert.equal(masked.flight.arrivalRunway, '27');
  assert.deepEqual(masked.planned.navlog.map(p => [p.ident, p.viaAirway]),
    [['FIRST', ''], ['SECOND', 'Y1'], ['LAST', 'DCT']]);
  assert.doesNotMatch(JSON.stringify(masked), /private|OUT1|IN2|NORTH|EAST|ILS|LEFT|RIGHT|FINAL/u);
});

test('masked replay skips unverified boundaries, missing route anchors and terminal labels inside the route', () => {
  const plan = sample();
  plan.planned.navlog[2].viaAirway = 'DCT';
  assert.equal(maskProcedures(plan), null);
  for (const route of ['FIRST DCT SECOND', 'FIRST OUT1 LAST', 'FIRST EAST LAST']) {
    const edited = sample();
    edited.flight.route = route;
    assert.equal(maskProcedures(edited), null);
  }
});
