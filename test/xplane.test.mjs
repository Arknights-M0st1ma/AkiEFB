import test from 'node:test';
import assert from 'node:assert/strict';
import { XPlaneService, DATAREFS } from '../src/xplane.mjs';
const catalog=Object.entries(DATAREFS).map(([key,name],id)=>({key,name,id}));
const initial={simTimeSec:10,paused:0,replay:0,latitude:0,longitude:0,trueHeadingDeg:90,onGround:1,groundSpeedMps:0,trueAirspeedKt:450,parkingBrake:1,fuelKg:5000,totalMassKg:15000,zuluTimeSec:100};
test('official REST discovery and read-only value requests normalize a snapshot',async()=>{
  const calls=[];
  const xp=new XPlaneService({wsFactory:null,fetcher:async(url,options)=>{
    const u=new URL(url);calls.push({u,options});
    const data=u.pathname.endsWith('/datarefs')?catalog:initial[catalog[Number(u.pathname.split('/').at(-2))].key];
    return {ok:true,json:async()=>({data})};
  }});
  const connected=new Promise(resolve=>xp.on('state',s=>{if(s.connection==='connected'){xp.disconnect();resolve(s);}}));
  xp.connect();const s=await connected;
  assert.equal(s.latest.onGround,true);assert.equal(s.latest.paused,false);assert.equal(s.latest.fuelKg,5000);
  assert.equal(s.latest.trueHeadingDeg,90);
  assert.equal(s.latest.trueAirspeedKt,450);
  const filters=calls[0].u.searchParams.getAll('filter[name]');
  assert.ok(Object.values(DATAREFS).every(name=>filters.includes(name)));
  assert.ok(filters.includes('sim/flightmodel/position/elevation'));
  assert.equal(s.latest.elevationM,undefined);
  assert.equal(s.latest.landingLightsOn,undefined);
  assert.ok(calls.every(c=>!c.options.method || c.options.method==='GET'));
  assert.ok(calls.every(c=>c.options.headers.Connection==='close'));
});
test('Aircraft telemetry adds altitude, airspeed and engine N1 without requiring optional DataRefs',async()=>{
  const extra=[
    {id:80,name:'sim/flightmodel/position/elevation',value:1524},
    {id:81,name:'sim/cockpit2/gauges/indicators/airspeed_kts_pilot',value:200},
    {id:82,name:'sim/flightmodel/engine/ENGN_N1_',value:[40,45]},
    {id:83,name:'sim/flightmodel/position/y_agl',value:null},
    {id:84,name:'sim/cockpit2/switches/landing_lights_switch',value:[0,.5,0]},
  ];
  const xp=new XPlaneService({wsFactory:null,fetcher:async url=>{
    const path=new URL(url).pathname,id=Number(path.split('/').at(-2));
    const data=path.endsWith('/datarefs')?[...catalog,...extra]:id>=80?extra.find(row=>row.id===id).value:initial[catalog[id].key];
    return {ok:true,json:async()=>({data})};
  }});
  const connected=new Promise(resolve=>xp.on('state',state=>{if(state.connection==='connected'){xp.disconnect();resolve(state);}}));
  xp.connect();
  const {latest}=await connected;
  assert.equal(latest.elevationM,1524);
  assert.equal(latest.indicatedAirspeedKt,200);
  assert.deepEqual(latest.engineN1,[40,45]);
  assert.equal(latest.aglM,undefined);
  assert.equal(latest.landingLightsOn,true);
});
test('missing datarefs produce a visible error instead of zero-valued telemetry',async()=>{
  const xp=new XPlaneService({fetcher:async()=>({ok:true,json:async()=>({data:[]})})});
  const failed=new Promise(resolve=>xp.on('state',s=>{if(s.connection==='error'){xp.disconnect();resolve(s);}}));
  xp.connect();const s=await failed;assert.match(s.error,/DataRefs unavailable/);assert.equal(s.latest,null);
  assert.throws(()=>xp.start({},{}),/Connect/);assert.throws(()=>xp.connect('example.com',8086),/LAN/);
});
test('zero aircraft mass while X-Plane loads does not become live telemetry',async t=>{
  const loading={...initial,fuelKg:0,totalMassKg:0};
  const xp=new XPlaneService({wsFactory:null,fetcher:async url=>{
    const path=new URL(url).pathname;
    const data=path.endsWith('/datarefs')?catalog:loading[catalog[Number(path.split('/').at(-2))].key];
    return {ok:true,json:async()=>({data})};
  }});
  t.after(()=>xp.disconnect());
  const result=new Promise(resolve=>xp.on('state',s=>{
    if(s.connection==='connected' || s.connection==='error')resolve(s);
  }));
  xp.connect();
  const state=await result;
  assert.equal(state.connection,'error');
  assert.match(state.error,/Wait for the flight to load/);
  assert.equal(state.latest,null);
});
test('starting a new record restores live OTP after X-Plane restarts a flight',()=>{
  const xp=new XPlaneService();
  const plan={flight:{airline:{callsign:'TEST1'},originLatitude:0,originLongitude:0},planned:{times:{offBlockUnix:100},fuel:{},weightUnit:'kg'}};
  const ground={...initial,onGround:true,paused:false,replay:false,receivedAtMs:Date.now()};
  xp.setPlan(plan);
  xp.accept(ground);
  xp.accept({...ground,simTimeSec:1});
  assert.match(xp.state().live.warning,/Simulator UTC/);
  xp.start(plan);
  assert.equal(xp.state().live.warning,null);
  assert.equal(xp.state().live.towKg,ground.totalMassKg);
  xp.accept({...ground,simTimeSec:2,parkingBrake:0,beaconLightsOn:true,groundSpeedMps:1});
  xp.accept({...ground,simTimeSec:3,parkingBrake:0,beaconLightsOn:true,groundSpeedMps:1.2});
  assert.equal(xp.state().live.events.out.source,'inferred');
  assert.equal(xp.state().efficiency.events.out.source,'movement');
});
test('WebSocket uses official subscriptions and merges changed values without losing unchanged fields',()=>{
  class Socket extends EventTarget {
    send(message){this.sent=JSON.parse(message);}
    close(){this.closed=true;}
    message(data){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(data)}));}
  }
  const socket=new Socket();const xp=new XPlaneService({wsFactory:()=>socket});
  const lightsId=catalog.length;
  const beaconElId=catalog.length+1;
  const beaconSwId=catalog.length+2;
  xp.wsUrl='ws://127.0.0.1:8086/api/v1';xp.ids=Object.fromEntries(catalog.map(d=>[d.key,d.id]));
  xp.ids.landingLightsOn=lightsId;xp.ids.beaconElectricalOn=beaconElId;xp.ids.beaconSwitchOn=beaconSwId;xp.latest={...initial};
  xp.openSocket(0);socket.dispatchEvent(new Event('open'));
  assert.equal(socket.sent.type,'dataref_subscribe_values');assert.equal(socket.sent.params.datarefs.length,catalog.length+3);
  assert.ok(socket.sent.params.datarefs.some(ref=>ref.id===lightsId));
  const id=key=>catalog.find(d=>d.key===key).id;
  socket.message({type:'dataref_update_values',data:{[id('fuelKg')]:4900,[id('simTimeSec')]:11,[lightsId]:[0,0],[beaconElId]:0,[beaconSwId]:0}});
  assert.equal(xp.latest.landingLightsOn,false);
  assert.equal(xp.latest.beaconLightsOn,false);
  assert.equal(xp.state().latest.fuelKg,4900);assert.equal(xp.state().latest.totalMassKg,15000);assert.equal(xp.state().latest.onGround,true);assert.equal(xp.transport,'WebSocket');
  socket.message({type:'dataref_update_values',data:{[id('simTimeSec')]:12,[id('latitude')]:22.3,[id('longitude')]:113.9,[id('trueHeadingDeg')]:270,[beaconSwId]:1}});
  assert.equal(xp.latest.latitude,22.3);
  assert.equal(xp.latest.longitude,113.9);
  assert.equal(xp.latest.trueHeadingDeg,270);
  assert.equal(xp.state().latest.fuelKg,4900);
  assert.equal(xp.latest.landingLightsOn,false);
  assert.equal(xp.latest.beaconLightsOn,true);
  socket.message({type:'dataref_update_values',data:{[lightsId]:[0,1],[beaconSwId]:0}});
  assert.equal(xp.latest.landingLightsOn,true);
  assert.equal(xp.latest.beaconLightsOn,false);
  socket.message({type:'dataref_update_values',data:{[lightsId]:[]}});
  assert.equal(xp.latest.landingLightsOn,undefined);
  xp.disconnect();socket.message({type:'dataref_update_values',data:{[id('fuelKg')]:0}});
  assert.equal(xp.latest.fuelKg,4900);assert.equal(socket.closed,true);
});

test('X-Plane checklist telemetry normalizes APU bleed, fuel pumps, and spoiler armed vs deployed percent', async () => {
  const extra = [
    { id: 90, name: 'sim/cockpit2/pressurization/actuators/bleed_air_mode', value: 4 },
    { id: 91, name: 'sim/cockpit2/engine/actuators/fuel_pump_on', value: [1, 0] },
    { id: 92, name: 'sim/cockpit2/controls/speedbrake_ratio', value: 1 },
  ];
  const xp = new XPlaneService({
    wsFactory: null,
    fetcher: async url => {
      const path = new URL(url).pathname;
      const id = Number(path.split('/').at(-2));
      const data = path.endsWith('/datarefs')
        ? [...catalog, ...extra]
        : id >= 90
          ? extra.find(row => row.id === id).value
          : initial[catalog[id].key];
      return { ok: true, json: async () => ({ data }) };
    },
  });
  const connected = new Promise(resolve => xp.on('state', state => {
    if (state.connection === 'connected') {
      xp.disconnect();
      resolve(state);
    }
  }));
  xp.connect();
  const { latest } = await connected;
  assert.equal(latest.apuBleedOn, true);
  assert.equal(latest.fuelPumpsOn, true);
  assert.equal(latest.spoilersArmed, false);
  assert.equal(latest.spoilersPercent, 100);
});
