import test from 'node:test';
import assert from 'node:assert/strict';
import { EfficiencyTracker } from '../src/efficiency.mjs';
test('ASMA needs a captured outside-to-inside entry, not merely a flight within 40 NM',()=>{
  const p={flight:{airline:{callsign:'SHORT'},originLatitude:0,originLongitude:0,destinationLatitude:0,destinationLongitude:.1},planned:{times:{offBlockUnix:1},fuel:{trip:100},weightUnit:'kg'}};
  const t=new EfficiencyTracker(p,{asmaMinutes:1,source:'test'});
  const s={latitude:0,longitude:0,onGround:true,groundSpeedMps:0,parkingBrake:1,fuelKg:500,paused:false,replay:false};
  t.update({...s,simTimeSec:0});t.markOut(s);t.update({...s,onGround:false,simTimeSec:60});
  t.update({...s,simTimeSec:120});t.update({...s,simTimeSec:123});
  assert.equal(t.result().asmaMinutes,null);assert.equal(t.result().asmaExtraMinutes,null);
});
