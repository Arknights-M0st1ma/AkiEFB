import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveFlight, FlightClock } from '../src/live-flight.mjs';
import { delayText, flightPhase, weightMargin, marginAlert, oooiTimes, otpDeviationSeconds } from '../public/live-ui.js';
import { zoneOffset } from '../public/local-time.js';
const plan=()=>({flight:{airline:{callsign:'TEST'},originLatitude:0,originLongitude:0,destinationLatitude:0,destinationLongitude:10},planned:{times:{offBlockUnix:1000,estimatedOffBlockUnix:1100,onBlockUnix:2500,estimatedOnBlockUnix:2300,enrouteSeconds:1000,taxiInSeconds:100},fuel:{ramp:5000},weightUnit:'kg'}});
const sample=(t,extra={})=>({simTimeSec:t,zuluTimeSec:t,latitude:0,longitude:0,onGround:true,groundSpeedMps:0,parkingBrake:1,fuelKg:5000,totalMassKg:15000,paused:false,replay:false,...extra});
test('ETD is the OFP estimate, then actual OUT; exceeding 120 kt never defines departure',()=>{
  const l=new LiveFlight(plan());l.update(sample(1000,{parkingBrake:1,beaconLightsOn:false}));assert.equal(l.result().etdUnix,1100);
  l.update(sample(1198,{parkingBrake:1,beaconLightsOn:true}));
  l.update(sample(1199,{parkingBrake:0,beaconLightsOn:true,groundSpeedMps:.2}));assert.equal(l.result().etdSource,'SimBrief');
  l.update(sample(1200,{parkingBrake:0,beaconLightsOn:true,groundSpeedMps:1}));
  l.update(sample(1201,{parkingBrake:0,beaconLightsOn:true,groundSpeedMps:1.2}));
  assert.equal(l.result().etdUnix,1200);
  assert.equal(l.result().etaUnix,2400);assert.equal(l.result().etaSource,'OUT + OFP block');
});
test('ZFW is live, TOW locks at wheels-off, LW records a confirmed touchdown',()=>{
  const l=new LiveFlight(plan());l.update(sample(1000));assert.equal(l.result().zfwKg,10000);assert.equal(l.result().lwKg,null);
  l.update(sample(1200,{groundSpeedMps:2,parkingBrake:0}));
  l.update(sample(1500,{onGround:false,totalMassKg:14500,fuelKg:4500,engineN1:[85,85]}));
  l.update(sample(1501,{onGround:false,totalMassKg:14490,fuelKg:4490,engineN1:[85,85]}));
  assert.equal(l.result().towKg,14500);assert.equal(l.result().etaUnix,2600);assert.equal(l.result().delaySeconds,-100);
  l.update(sample(2000,{onGround:false,totalMassKg:14000,fuelKg:4000,longitude:9,engineN1:[85,85]}));
  assert.equal(l.result().towKg,14500);assert.equal(l.result().zfwKg,10000);
  l.update(sample(2500,{longitude:10,totalMassKg:13500,fuelKg:3500,engineN1:[0,0]}));assert.equal(l.result().lwKg,null);
  // ON confirms three seconds after touchdown, and IN follows on the same sample because the
  // engines are already below 3% N1.
  l.update(sample(2503,{longitude:10,totalMassKg:13480,fuelKg:3480,engineN1:[0,0]}));assert.equal(l.result().lwKg,13500);
  assert.equal(l.result().events.in.unix,2503);assert.equal(l.result().etaUnix,2503);
  l.update(sample(2559,{longitude:10,engineN1:[0,0]}));assert.equal(l.result().events.in.unix,2503);
  l.update(sample(2560,{longitude:10,totalMassKg:13400,fuelKg:3400,engineN1:[0,0]}));assert.equal(l.result().events.in.unix,2503);assert.equal(l.result().etaUnix,2503);
  l.update(sample(2600,{onGround:false,longitude:10,totalMassKg:13380,fuelKg:3380}));
  assert.equal(l.result().towKg,14500);
  assert.equal(l.result().lwKg,13500);
});
test('waiting for the first simulator sample preserves preflight weight',()=>{
  const l=new LiveFlight(plan());
  l.gap();
  l.update(sample(1000));
  assert.equal(l.result().towKg,15000);
  assert.equal(l.result().warning,null);
});
test('ETA uses gate arrival schedule, does not divide distance by instantaneous speed',()=>{
  const l=new LiveFlight(plan());l.update(sample(1000));const eta=l.result().etaUnix;
  l.update(sample(1100,{groundSpeedMps:.5}));assert.equal(l.result().etaUnix,eta);
  assert.equal(l.result().delaySeconds,200);
  l.update(sample(2400));assert.equal(l.result().etaUnix,null);assert.equal(l.result().estimateExpired,true);
});
test('pause/replay and a missing connection interval cannot invent OOOI events',()=>{
  const l=new LiveFlight(plan());l.update(sample(1000));
  l.update(sample(1100,{paused:true,onGround:false}));assert.equal(l.result().events.off,null);
  l.gap();l.update(sample(1200,{onGround:false}));assert.equal(l.result().events.off,null);
  const r=new LiveFlight(plan());r.update(sample(1000,{replay:true,groundSpeedMps:1,parkingBrake:0}));assert.equal(r.result().events.out,null);
});
test('short touchdown bounce does not record LW; go-around clears ON / IN',()=>{
  const l=new LiveFlight(plan());l.update(sample(1000));l.update(sample(1200,{onGround:false}));
  l.update(sample(1201,{onGround:false}));
  l.update(sample(1300,{longitude:10}));l.update(sample(1301,{onGround:false,longitude:10}));assert.equal(l.result().lwKg,null);
  l.update(sample(1400,{longitude:10}));l.update(sample(1403,{longitude:10}));assert.equal(l.result().lwKg,15000);
  l.update(sample(1404,{onGround:false,longitude:10}));assert.equal(l.result().lwKg,15000);
  l.update(sample(1407,{onGround:false,longitude:10}));assert.equal(l.result().lwKg,null);
});
test('LW confirmation excludes paused time and discards an unconfirmed replay contact',()=>{
  const l=new LiveFlight(plan());
  l.update(sample(1000));l.update(sample(1100,{onGround:false}));
  l.update(sample(1101,{onGround:false}));
  const landed=(t,extra={})=>sample(t,{longitude:10,...extra});
  l.update(landed(1200,{totalMassKg:14800}));
  l.update(landed(1201,{paused:true}));
  l.update(landed(1205));
  assert.equal(l.result().lwKg,null);
  l.update(landed(1206,{replay:true}));
  l.update(landed(1210,{totalMassKg:14500}));
  assert.equal(l.result().lwKg,null);
  l.update(landed(1213,{totalMassKg:14490}));
  assert.equal(l.result().lwKg,14500);
});
test('UTC wraps midnight; OFP date anchor is explicit and clock resets are rejected',()=>{
  const c=new FlightClock(86390);assert.equal(c.read(sample(86390)),86390);
  assert.equal(c.read({...sample(86410),zuluTimeSec:10}),86410);
  assert.equal(c.read({...sample(86420),zuluTimeSec:2}),null);
});
test('delay format follows requested signs and colors without negative zero',()=>{
  assert.equal(delayText(-3720),'-01:02');assert.equal(delayText(3720),'+01:02');
  assert.equal(delayText(-1),'00:00');assert.equal(delayText(null),'—');
});
test('OTP offset labels follow airport DST and fractional timezones',()=>{
  assert.deepEqual(zoneOffset(Date.parse('2026-11-03T12:00Z')/1000,'Asia/Tokyo'),{minutes:540,label:'+0900'});
  assert.equal(zoneOffset(Date.parse('2026-07-03T12:00Z')/1000,'America/Los_Angeles').label,'-0700');
  assert.equal(zoneOffset(Date.parse('2026-11-03T12:00Z')/1000,'Asia/Kathmandu').label,'+0545');
});
test('DASH OTP baseline uses OFP ESTIMATED TIME and leaves missing estimates unavailable instead of SKED TIME', () => {
  const ofp = {
    flight: { originTimeZone: 'Asia/Tokyo', destinationTimeZone: 'Europe/Berlin' },
    planned: {
      times: {
        offBlockUnix: 1797600000,          // SKED OUT 13:20Z
        estimatedOffBlockUnix: 1797601200, // EST OUT  13:40Z (+20 min later than SKED)
        takeoffUnix: 1797600900,           // SKED OFF 13:35Z
        estimatedTakeoffUnix: 1797602100,  // EST OFF  13:55Z
        landingUnix: 1797640000,           // SKED ON
        estimatedLandingUnix: 1797641800,  // EST ON  (+30 min later than SKED)
        onBlockUnix: 1797640600,           // SKED IN
        estimatedOnBlockUnix: 1797642400,  // EST IN  (+30 min later than SKED)
      },
    },
  };
  const rows = oooiTimes(ofp);
  assert.deepEqual(rows, [
    ['OUT', 'out', 1797601200, 'Asia/Tokyo'],
    ['OFF', 'off', 1797602100, 'Asia/Tokyo'],
    ['ON', 'on', 1797641800, 'Europe/Berlin'],
    ['IN', 'in', 1797642400, 'Europe/Berlin'],
  ]);
  // Deviation compares actual against ESTIMATED TIME (1797601200), NOT SKED TIME (1797600000).
  assert.equal(otpDeviationSeconds(rows[0][2], 1797601500), -300); // 5 min late vs EST (would be -25 min vs SKED)
  assert.equal(delayText(otpDeviationSeconds(rows[0][2], 1797601500)), '-00:05');
  assert.equal(otpDeviationSeconds(rows[3][2], 1797641800), 600);  // 10 min early vs EST (would be -20 min vs SKED)
  assert.equal(delayText(otpDeviationSeconds(rows[3][2], 1797641800)), '+00:10');

  // Missing estimates must return null (unavailable), never silently fall back to SKED TIME.
  const partial = {
    flight: { originTimeZone: 'Asia/Tokyo', destinationTimeZone: 'Europe/Berlin' },
    planned: {
      times: {
        offBlockUnix: 1797600000,
        estimatedOffBlockUnix: null,
        takeoffUnix: 1797600900,
        estimatedTakeoffUnix: undefined,
        landingUnix: 1797640000,
        estimatedLandingUnix: 1797641800,
        onBlockUnix: 1797640600,
        estimatedOnBlockUnix: null,
      },
    },
  };
  const partialRows = oooiTimes(partial);
  assert.deepEqual(partialRows.map(([, event, unix]) => [event, unix]), [
    ['out', null],
    ['off', null],
    ['on', 1797641800],
    ['in', null],
  ]);
  assert.equal(otpDeviationSeconds(partialRows[0][2], 1797600300), null);
  assert.equal(delayText(otpDeviationSeconds(partialRows[0][2], 1797600300)), '—');
});
test('fast OUT requires Beacon ON, dynamic parking brake ON -> OFF transition, and 2-frame roll gate > 0.75 kt',()=>{
  const kt=v=>v*1852/3600;
  // 1. Aircraft spawns with parking brake already OFF (0). A brief roll without displacement is insufficient.
  const spawnOff=new LiveFlight(plan());
  spawnOff.update(sample(1000,{parkingBrake:0,beaconLightsOn:true,groundSpeedMps:0}));
  spawnOff.update(sample(1001,{parkingBrake:0,beaconLightsOn:true,groundSpeedMps:kt(2)}));
  spawnOff.update(sample(1002,{parkingBrake:0,beaconLightsOn:true,groundSpeedMps:kt(3)}));
  assert.equal(spawnOff.events.out,null,'static brake OFF at spawn must not trigger OUT');
  // Pilot engages brake ON (1), then releases OFF (0) with Beacon ON, then rolls > 0.75 kt for 2 frames.
  spawnOff.update(sample(1010,{parkingBrake:1,beaconLightsOn:true,groundSpeedMps:0}));
  spawnOff.update(sample(1011,{parkingBrake:0,beaconLightsOn:true,groundSpeedMps:kt(0.9)}));
  assert.equal(spawnOff.events.out,null,'first rolling frame arms roll gate without firing yet');
  spawnOff.update(sample(1012,{parkingBrake:0,beaconLightsOn:true,groundSpeedMps:kt(1.4)}));
  assert.equal(spawnOff.events.out.unix,1011,'second consecutive rolling frame commits OUT at start of roll');

  // 2. Beacon OFF blocks the fast path even after dynamic parking brake release.
  const l=new LiveFlight(plan());
  l.update(sample(1000,{parkingBrake:1,beaconLightsOn:false,groundSpeedMps:0}));
  l.update(sample(1001,{parkingBrake:0,beaconLightsOn:false,groundSpeedMps:kt(1.5)}));
  l.update(sample(1002,{parkingBrake:0,beaconLightsOn:false,groundSpeedMps:kt(2.5)}));
  assert.equal(l.events.out,null,'beacon OFF must block OUT');

  // 3. Re-engaging parking brake cancels prior release; 1-frame tug clamp jolt does not trigger OUT.
  l.update(sample(1005,{parkingBrake:1,beaconLightsOn:true,groundSpeedMps:0}));
  l.update(sample(1006,{parkingBrake:0,beaconLightsOn:true,groundSpeedMps:kt(1.2)})); // 1-frame clamp jolt
  l.update(sample(1007,{parkingBrake:0,beaconLightsOn:true,groundSpeedMps:kt(0.2)})); // back below 0.75 kt
  assert.equal(l.events.out,null,'single-frame jolt resets roll gate');
  l.update(sample(1008,{parkingBrake:1,beaconLightsOn:true,groundSpeedMps:0}));       // brake re-engaged
  l.update(sample(1009,{parkingBrake:1,beaconLightsOn:true,groundSpeedMps:kt(1.5)})); // clamp with brake ON
  l.update(sample(1010,{parkingBrake:1,beaconLightsOn:true,groundSpeedMps:kt(1.5)}));
  assert.equal(l.events.out,null,'brake ON blocks OUT');

  // 4. Clean real-world pushback: Beacon ON + dynamic brake 1 -> 0 + 2 consecutive frames > 0.75 kt.
  l.update(sample(1019,{parkingBrake:1,beaconLightsOn:true,groundSpeedMps:0}));
  l.update(sample(1020,{parkingBrake:0,beaconLightsOn:true,groundSpeedMps:kt(0.8)}));
  assert.equal(l.events.out,null);
  l.update(sample(1021,{parkingBrake:0,beaconLightsOn:true,groundSpeedMps:kt(1.3)}));
  assert.equal(l.events.out.unix,1020);
});
test('IN is the first engine shutdown inside the destination and never looks at ground speed',()=>{
  const l=new LiveFlight(plan());
  l.update(sample(1000,{engineN1:[22,22]}));
  l.update(sample(1010,{groundSpeedMps:2,engineN1:[22,22]}));
  l.update(sample(1100,{onGround:false,engineN1:[85,85]}));
  l.update(sample(1101,{onGround:false,engineN1:[85,85]}));
  const parked=(t,speed,engines)=>sample(t,{longitude:10,groundSpeedMps:speed,engineN1:engines});
  // Parked with the engines running, while the ground speed keeps jittering.
  l.update(parked(1200,0.3,[22,22]));
  l.update(parked(1203,0.3,[22,22]));
  assert.equal(l.events.in,null);
  l.update(parked(1206,0.3,[2.9,2.9]));
  assert.equal(l.events.in.simTimeSec,1206);
});
test('IN needs the destination and every engine below 3% N1',()=>{
  const l=new LiveFlight(plan());
  l.update(sample(1000));
  l.update(sample(1010,{groundSpeedMps:2}));
  l.update(sample(1100,{onGround:false,engineN1:[85,85]}));
  l.update(sample(1101,{onGround:false,engineN1:[85,85]}));
  // Engines already shut down, but far from the destination: not IN.
  l.update(sample(1200,{longitude:9,engineN1:[1,1]}));
  l.update(sample(1203,{longitude:9,engineN1:[1,1]}));
  assert.equal(l.events.in,null);
  // On the stand but one engine is still above 3% N1.
  l.update(sample(1206,{longitude:9.99,engineN1:[22,1]}));
  assert.equal(l.events.in,null);
  l.update(sample(1209,{longitude:9.99,engineN1:[2,2]}));
  assert.equal(l.events.in.simTimeSec,1209);
});
test('IN records the shutdown sample without waiting, and pauses cannot trigger it',()=>{
  const l=new LiveFlight(plan());
  l.update(sample(1000));l.update(sample(1100,{onGround:false,engineN1:[85,85]}));
  l.update(sample(1101,{onGround:false,engineN1:[85,85]}));
  const running=(t,extra={})=>sample(t,{longitude:10,engineN1:[22,22],...extra});
  const shut=(t,extra={})=>sample(t,{longitude:10,engineN1:[0,0],...extra});
  l.update(running(1200));l.update(running(1203));l.update(running(1259));assert.equal(l.events.in,null);
  // A paused sample is skipped entirely, so it cannot record IN.
  l.update(shut(1260,{paused:true}));
  assert.equal(l.events.in,null);
  l.update(shut(1263));
  assert.equal(l.events.in.simTimeSec,1263);
  assert.equal(l.events.in.unix,1263);
});


test('real clock records wall time and switching clocks restores the same captured event',()=>{
  const l=new LiveFlight(plan(),'real');
  l.update(sample(1000,{receivedAtMs:10000000,parkingBrake:1,beaconLightsOn:true}));
  l.update(sample(1099,{receivedAtMs:10009000,parkingBrake:1,beaconLightsOn:true}));
  l.update(sample(1100,{receivedAtMs:10010000,parkingBrake:0,beaconLightsOn:true,groundSpeedMps:1}));
  l.update(sample(1101,{receivedAtMs:10011000,parkingBrake:0,beaconLightsOn:true,groundSpeedMps:1.2}));
  assert.equal(l.events.out.unix,10010);
  assert.equal(l.result().etaUnix,11210);
  l.setTimeSource('simulator');assert.equal(l.events.out.unix,1100);
  l.setTimeSource('real');assert.equal(l.events.out.unix,10010);
  assert.equal(l.result().clockSource,'Computer UTC');
});
test('IN keeps both clocks when the selected clock changes before the shutdown',()=>{
  const l=new LiveFlight(plan());
  l.update(sample(1000,{receivedAtMs:10000000}));
  l.update(sample(1100,{receivedAtMs:10100000,onGround:false,engineN1:[85,85]}));
  l.update(sample(1101,{receivedAtMs:10101000,onGround:false,engineN1:[85,85]}));
  l.update(sample(1200,{receivedAtMs:10200000,longitude:10,engineN1:[22,22]}));
  l.setTimeSource('real');
  l.update(sample(1203,{receivedAtMs:10203000,longitude:10,engineN1:[0,0]}));
  assert.equal(l.events.in.unix,10203);
  l.setTimeSource('simulator');assert.equal(l.events.in.unix,1203);
});
test('real time remains usable without XP zulu time and rejects invalid clock choices',()=>{
  const l=new LiveFlight(plan(),'real');
  l.update(sample(1000,{receivedAtMs:10000000,zuluTimeSec:null,parkingBrake:1,beaconLightsOn:true}));
  l.update(sample(1099,{receivedAtMs:10009000,zuluTimeSec:null,parkingBrake:1,beaconLightsOn:true}));
  l.update(sample(1100,{receivedAtMs:10010000,zuluTimeSec:null,parkingBrake:0,beaconLightsOn:true,groundSpeedMps:1}));
  l.update(sample(1101,{receivedAtMs:10011000,zuluTimeSec:null,parkingBrake:0,beaconLightsOn:true,groundSpeedMps:1.2}));
  assert.equal(l.events.out.unix,10010);
  assert.throws(()=>l.setTimeSource('bad'));
});
test('weight margin compares the available weight against its maximum, never against OFP',()=>{
  assert.equal(weightMargin(240000,245000,250000),-5000);
  assert.equal(weightMargin(240000,null,250000),-10000);
  assert.equal(weightMargin(240000,251000,250000),1000);
  assert.equal(weightMargin(240000,245000,null),null);
  assert.equal(weightMargin(240000,245000,0),null);
});

test('margin close to the limit turns red in the displayed thousands unit',()=>{
  assert.equal(marginAlert(-4999),true);
  assert.equal(marginAlert(0),true);
  assert.equal(marginAlert(-5000),false);
  assert.equal(marginAlert(-10000),false);
  assert.equal(marginAlert(6000),true);
  assert.equal(marginAlert(null),false);
});

test('flightPhase maps OFP and live OOOI state for the DASH Flight Status card',()=>{
  const p=plan();
  assert.equal(flightPhase(null,null,null,false),'—');
  assert.equal(flightPhase(p,null,null,false),'Planned');
  assert.equal(flightPhase(p,{events:{}},{onGround:true},true),'Preflight');
  assert.equal(flightPhase(p,{events:{out:{unix:1}}},{onGround:true},true),'Taxi Out');
  assert.equal(flightPhase(p,{events:{out:{unix:1},off:{unix:2}}},{onGround:false},true),'Airborne');
  assert.equal(flightPhase(p,{events:{out:{unix:1},off:{unix:2},on:{unix:3}}},{onGround:true},true),'Taxi In');
  assert.equal(flightPhase(p,{events:{out:{unix:1},off:{unix:2},on:{unix:3},in:{unix:4}}},{onGround:true},true),'On Blocks');
  assert.equal(flightPhase(p,{events:{}},{onGround:false,paused:true},true),'Paused');
  assert.equal(flightPhase(p,{events:{}},{onGround:false,replay:true},true),'Replay');
});

test('sustained airborne flight still records ON and IN when OFF was missed (e.g. mid-flight OFP load)',()=>{
  const l=new LiveFlight(plan());
  // Pilot confirms OFP while already airborne in cruise; OFF must not be fabricated.
  for(let t=1500;t<=1506;t++) {
    l.update(sample(t,{onGround:false,longitude:5,groundSpeedMps:220,engineN1:[85,85]}));
  }
  assert.equal(l.events.out,null);
  assert.equal(l.events.off,null);
  // Short bounce at destination does not lock ON prematurely; settled rollout confirms ON.
  l.update(sample(2000,{onGround:true,longitude:10,groundSpeedMps:70,engineN1:[40,40]}));
  l.update(sample(2001,{onGround:false,longitude:10,groundSpeedMps:68,engineN1:[40,40]}));
  assert.equal(l.events.on,null);
  l.update(sample(2002,{onGround:true,longitude:10,groundSpeedMps:65,engineN1:[35,35]}));
  l.update(sample(2005,{onGround:true,longitude:10,groundSpeedMps:40,engineN1:[25,25]}));
  assert.equal(l.events.on.unix,2002);
  // Gate engine shutdown inside destination records IN.
  l.update(sample(2100,{onGround:true,longitude:10,groundSpeedMps:0,engineN1:[0,0]}));
  assert.equal(l.events.in.unix,2100);
});

test('manual ON after a connection gap preserves manual provenance and still detects auto IN at gate shutdown',()=>{
  const l=new LiveFlight(plan());
  l.update(sample(1000,{parkingBrake:1,beaconLightsOn:true}));
  l.update(sample(1100,{onGround:false,engineN1:[90,90]}));
  l.update(sample(1101,{onGround:false,engineN1:[90,90]}));
  l.gap();
  // Reappears already on ground at destination: auto ON is not invented.
  l.update(sample(2000,{onGround:true,longitude:10,engineN1:[22,22]}));
  l.update(sample(2004,{onGround:true,longitude:10,engineN1:[22,22]}));
  assert.equal(l.events.on,null);
  // Pilot enters ON manually; later engine shutdown at destination still records auto IN.
  l.setManualEvent('on',{unix:1980});
  assert.equal(l.events.on.source,'manual');
  l.update(sample(2100,{onGround:true,longitude:10,engineN1:[0,0]}));
  assert.equal(l.events.on.source,'manual');
  assert.equal(l.events.on.unix,1980);
  assert.equal(l.events.in.unix,2100);
  assert.equal(l.events.in.source,'inferred');
});

test('spawning at the wrong airport or a brief ground taxi glitch never triggers false OOOI events',()=>{
  const l=new LiveFlight(plan());
  // Parked cold & dark at destination (600 nm from origin): must never arm or trigger IN/ON.
  l.update(sample(1000,{onGround:true,longitude:10,engineN1:[0,0]}));
  l.update(sample(1005,{onGround:true,longitude:10,engineN1:[0,0]}));
  assert.deepEqual(l.events,{out:null,off:null,on:null,in:null});

  // Brief 1-second onGround flicker while taxiing far from origin does not count as sustained flight.
  l.update(sample(1006,{onGround:false,longitude:10,groundSpeedMps:5}));
  l.update(sample(1007,{onGround:true,longitude:10,groundSpeedMps:5}));
  l.update(sample(1011,{onGround:true,longitude:10,groundSpeedMps:0,engineN1:[0,0]}));
  assert.deepEqual(l.events,{out:null,off:null,on:null,in:null});
});
