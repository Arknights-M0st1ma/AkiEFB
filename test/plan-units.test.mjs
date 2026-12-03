import test from 'node:test';
import assert from 'node:assert/strict';
import { restorePlanUnits } from '../public/plan-units.js';
test('restores a converted saved plan to pounds without changing non-mass data',()=>{
  const p={flight:{cargo:200*.45359237,averageFuelFlow:500*.45359237,passengers:100},planned:{weightUnit:'kg',sourceWeightUnit:'lb',fuel:{ramp:100000*.45359237,zero:0,missing:null},weights:{zeroFuel:200000*.45359237},navlog:[{fuelRemaining:90000*.45359237,altitudeFt:35000}],times:{taxiSeconds:600}}};
  const r=restorePlanUnits(p);
  assert.equal(r.planned.weightUnit,'lb');assert.equal(r.planned.sourceWeightUnit,undefined);
  assert.ok(Math.abs(r.planned.fuel.ramp-100000)<1e-8);
  assert.ok(Math.abs(r.planned.weights.zeroFuel-200000)<1e-8);
  assert.ok(Math.abs(r.planned.navlog[0].fuelRemaining-90000)<1e-8);
  assert.ok(Math.abs(r.flight.cargo-200)<1e-8);
  assert.equal(r.flight.passengers,100);assert.equal(r.planned.times.taxiSeconds,600);
  assert.equal(r.planned.fuel.zero,0);assert.equal(r.planned.fuel.missing,null);
  assert.equal(restorePlanUnits(r),r);assert.equal(p.planned.weightUnit,'kg');
});
test('original kg and lb plans retain their units and values',()=>{
  for(const unit of ['kg','lb']) {
    const p={planned:{weightUnit:unit,fuel:{ramp:10000}}};
    assert.equal(restorePlanUnits(p),p);
  }
});
