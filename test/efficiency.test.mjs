import test from 'node:test';
import assert from 'node:assert/strict';
import { EfficiencyTracker, distanceNm } from '../src/efficiency.mjs';
const plan=()=>({flight:{airline:{callsign:'TEST1'},origin:'TEST',destination:'DEST',originLatitude:0,originLongitude:0,destinationLatitude:0,destinationLongitude:10},planned:{weightUnit:'kg',fuel:{trip:1000},times:{offBlockUnix:100,taxiSeconds:600}}});
const sample=(time,extra={})=>({simTimeSec:time,latitude:0,longitude:0,onGround:true,groundSpeedMps:0,parkingBrake:1,fuelKg:5000,paused:false,replay:false,...extra});
function depart(t) {
  t.update(sample(0));t.markOut(sample(0));
  t.update(sample(600,{onGround:false,longitude:1,fuelKg:4900}));
}
function arrive(t) {
  t.update(sample(3600,{onGround:false,longitude:9.5,fuelKg:4000}));
  t.update(sample(4200,{longitude:10,fuelKg:3800}));
  t.update(sample(4203,{longitude:10,fuelKg:3800}));
}
test('completed flight: taxi baseline, last 40NM entry, same-phase fuel comparison',()=>{
  const t=new EfficiencyTracker(plan(),{taxiMinutes:8,asmaMinutes:7,source:'Test runway sample'});
  depart(t);arrive(t);const r=t.result();
  assert.equal(r.taxiMinutes,10);assert.equal(r.taxiExtraMinutes,2);assert.equal(r.taxiPlanDeltaMinutes,0);
  assert.equal(r.asmaMinutes,10);assert.equal(r.asmaExtraMinutes,3);
  assert.equal(r.actualTripKg,1100);assert.equal(r.fuelDeltaKg,100);assert.equal(r.phase,'LANDED');
});
test('no references leaves extra metrics empty; fuel remains empty until landing',()=>{
  const t=new EfficiencyTracker(plan());depart(t);
  assert.equal(t.result().fuelDeltaKg,null);assert.equal(t.result().taxiExtraMinutes,null);
  arrive(t);assert.equal(t.result().asmaExtraMinutes,null);assert.equal(t.result().fuelDeltaKg,100);
  assert.throws(()=>new EfficiencyTracker(plan(),{taxiMinutes:5}),/source/);
  assert.throws(()=>new EfficiencyTracker(plan(),{taxiMinutes:-1,source:'test'}),/Reference time/);
});
test('leaving ASMA resets entry; bounced touchdown does not finalize flight',()=>{
  const t=new EfficiencyTracker(plan(),{asmaMinutes:1,source:'test'});depart(t);
  t.update(sample(1000,{onGround:false,longitude:9.5,fuelKg:4500}));
  t.update(sample(1200,{onGround:false,longitude:8,fuelKg:4400}));
  t.update(sample(1400,{onGround:false,longitude:9.5,fuelKg:4300}));
  t.update(sample(1460,{longitude:10,fuelKg:4200}));
  assert.equal(t.result().fuelDeltaKg,null);
  t.update(sample(1461,{onGround:false,longitude:10,fuelKg:4200}));
  t.update(sample(1520,{longitude:10,fuelKg:4100}));t.update(sample(1523,{longitude:10,fuelKg:4100}));
  assert.equal(t.result().asmaMinutes,2);assert.equal(t.result().asmaExtraMinutes,1);
});
test('pause excluded; clock reset, replay and gaps invalidate results',()=>{
  const t=new EfficiencyTracker(plan());t.update(sample(0));t.markOut(sample(0));
  t.update(sample(60));t.update(sample(120,{paused:true}));t.update(sample(600,{paused:true}));t.update(sample(660));t.update(sample(720));
  assert.equal(t.result().taxiMinutes,2);
  t.update(sample(1));assert.equal(t.result().taxiMinutes,null);assert.throws(()=>t.markOut(sample(1)),/Record is invalid/);
  const replay=new EfficiencyTracker(plan());replay.update(sample(0,{replay:true}));assert.equal(replay.result().phase,'INCOMPLETE');
  const gap=new EfficiencyTracker(plan());depart(gap);gap.invalidate('gap');arrive(gap);assert.equal(gap.result().fuelDeltaKg,null);
});
test('airborne refueling and diversion prevent misleading OFP fuel comparison',()=>{
  const t=new EfficiencyTracker(plan());depart(t);
  t.update(sample(1000,{onGround:false,longitude:5,fuelKg:6000}));arrive(t);assert.equal(t.result().fuelDeltaKg,null);
  const d=new EfficiencyTracker(plan());depart(d);d.update(sample(4200,{longitude:5}));d.update(sample(4203,{longitude:5}));
  assert.equal(d.result().phase,'DIVERTED');assert.equal(d.result().fuelDeltaKg,null);
});
test('pounds convert to kilograms and coordinate distances are nautical miles',()=>{
  const p=plan();p.planned.weightUnit='lb';p.planned.fuel.trip=2204.62262185;
  const t=new EfficiencyTracker(p);depart(t);arrive(t);assert.ok(Math.abs(t.result().fuelDeltaKg-100)<.001);
  assert.ok(Math.abs(distanceNm(0,0,0,1)-60)<.1);
});
