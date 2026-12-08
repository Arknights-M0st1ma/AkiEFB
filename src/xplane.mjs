import { SimulatorService } from './simulator.mjs';
import { parseComFrequency } from './radio-tune.mjs';

const COM1_STBY_REFS = [
  { name: 'sim/cockpit2/radios/actuators/com1_standby_frequency_hz_833', is833: true },
  { name: 'sim/cockpit2/radios/actuators/com1_standby_frequency_hz', is833: false },
];

// Names and SI units verified against Laminar Research's public DataRef catalogue.
export const DATAREFS = {
  simTimeSec: 'sim/time/total_flight_time_sec',
  paused: 'sim/time/paused', replay: 'sim/time/is_in_replay',
  latitude: 'sim/flightmodel/position/latitude', longitude: 'sim/flightmodel/position/longitude',
  trueHeadingDeg: 'sim/flightmodel/position/true_psi',
  onGround: 'sim/flightmodel/failures/onground_any', groundSpeedMps: 'sim/flightmodel/position/groundspeed',
  trueAirspeedKt: 'sim/cockpit2/gauges/indicators/true_airspeed_kts_pilot',
  parkingBrake: 'sim/cockpit2/controls/parking_brake_ratio',
  fuelKg: 'sim/flightmodel/weight/m_fuel_total', totalMassKg: 'sim/flightmodel/weight/m_total',
  zuluTimeSec: 'sim/time/zulu_time_sec',
};
const aircraftRefs = {
  elevationM: 'sim/flightmodel/position/elevation',
  aglM: 'sim/flightmodel/position/y_agl',
  indicatedAirspeedKt: 'sim/cockpit2/gauges/indicators/airspeed_kts_pilot',
  verticalSpeedFpm: 'sim/cockpit2/gauges/indicators/vvi_fpm_pilot',
  gearHandle: 'sim/cockpit2/controls/gear_handle_down',
  landingLightsOn: 'sim/cockpit2/switches/landing_lights_switch',
  beaconElectricalOn: 'sim/cockpit/electrical/beacon_lights_on',
  beaconSwitchOn: 'sim/cockpit2/switches/beacon_on',
  engineN1: 'sim/flightmodel/engine/ENGN_N1_',
  engineRunning: 'sim/flightmodel/engine/ENGN_running',
  verticalVelocityMps: 'sim/flightmodel/position/local_vy',
  normalG: 'sim/flightmodel/forces/g_nrml',
  pitchDeg: 'sim/flightmodel/position/theta',
  pitchInput: 'sim/cockpit2/controls/yoke_pitch_ratio',
  windFromDeg: 'sim/weather/aircraft/wind_now_direction_degt',
  windSpeedMps: 'sim/weather/aircraft/wind_now_speed_msc',
  gearCompression: 'sim/flightmodel2/gear/tire_vertical_deflection_mtr',
  oatC: 'sim/weather/aircraft/temperature_ambient_deg_c',
  oatLegacyC: 'sim/weather/temperature_ambient_c',
  tatC: 'sim/cockpit2/temperature/outside_air_LE_temp_degc',
  xpPrecipRatio: 'sim/weather/aircraft/precipitation_on_aircraft_ratio',
  visibilityM: 'sim/weather/visibility_reported_m',
  xpRunwayFriction: 'sim/weather/region/runway_friction',
  xpRunwayFrictionLegacy: 'sim/weather/runway_friction',
  navLightsOn: 'sim/cockpit2/switches/navigation_lights_on',
  strobeLightsOn: 'sim/cockpit2/switches/strobe_lights_on',
  taxiLightsOn: 'sim/cockpit2/switches/taxi_light_on',
  seatBeltsOn: 'sim/cockpit2/switches/fasten_seat_belts',
  flapsRatio: 'sim/cockpit2/controls/flap_ratio',
  spoilersRatio: 'sim/cockpit2/controls/speedbrake_ratio',
  rudderTrimRatio: 'sim/cockpit2/controls/rudder_trim',
  throttleRatio: 'sim/cockpit2/engine/actuators/throttle_ratio_all',
  apuSwitchOn: 'sim/cockpit2/electrical/APU_starter_switch',
  apuRpmPct: 'sim/cockpit2/electrical/APU_N1_percent',
  bleedAirMode: 'sim/cockpit2/pressurization/actuators/bleed_air_mode',
  batteryOnArray: 'sim/cockpit2/electrical/battery_on',
  fuelPumpOnArray: 'sim/cockpit2/engine/actuators/fuel_pump_on',
  com2ActiveKhz: 'sim/cockpit2/radios/actuators/com2_frequency_hz_833',
  transponderMode: 'sim/cockpit/radios/transponder_mode',
};
const arrayRefs = new Set(['engineN1', 'engineRunning', 'gearCompression', 'landingLightsOn', 'batteryOnArray', 'fuelPumpOnArray']);
const boolRefs = new Set(['beaconElectricalOn', 'beaconSwitchOn', 'navLightsOn', 'strobeLightsOn', 'taxiLightsOn', 'seatBeltsOn', 'apuSwitchOn']);
function setAircraftRef(values, key, value) {
  const valid = arrayRefs.has(key)
    ? Array.isArray(value) && value.length > 0 && value.every(Number.isFinite)
    : Number.isFinite(value);
  if (!valid) delete values[key];
  else if (key === 'landingLightsOn') values[key] = value.some(ratio => ratio > 0);
  else if (key === 'batteryOnArray') values.batteryMasterOn = value.some(v => v > 0);
  else if (key === 'fuelPumpOnArray') values.fuelPumpsOn = value.some(v => v > 0);
  else if (boolRefs.has(key)) values[key] = value > 0;
  else values[key] = value;
}
function finalizeChecklistSystems(sample) {
  if (Number.isFinite(sample.flapsRatio)) sample.flapsPercent = Math.round(sample.flapsRatio * 1000) / 10;
  if (Number.isFinite(sample.spoilersRatio)) {
    sample.spoilersArmed = sample.spoilersRatio < -0.1;
    sample.spoilersPercent = Math.max(0, Math.round(sample.spoilersRatio * 1000) / 10);
  }
  if (Number.isFinite(sample.rudderTrimRatio)) sample.rudderTrimPct = Math.round(sample.rudderTrimRatio * 1000) / 10;
  if (Number.isFinite(sample.throttleRatio)) sample.throttleLeverPct = Math.round(sample.throttleRatio * 1000) / 10;
  if (Number.isFinite(sample.bleedAirMode)) sample.apuBleedOn = sample.bleedAirMode === 4;
  if (Number.isFinite(sample.com2ActiveKhz) && sample.com2ActiveKhz > 100_000) {
    sample.com2ActiveMhz = sample.com2ActiveKhz / 1000;
  }
}
function finalizeBeacon(sample) {
  if (typeof sample.beaconElectricalOn === 'boolean' || typeof sample.beaconSwitchOn === 'boolean') {
    sample.beaconLightsOn = Boolean(sample.beaconElectricalOn || sample.beaconSwitchOn);
  }
}
function finalizeEnvironment(sample) {
  if (!Number.isFinite(sample.oatC) && Number.isFinite(sample.oatLegacyC)) {
    sample.oatC = sample.oatLegacyC;
  }
  if (Number.isFinite(sample.xpPrecipRatio)) {
    if (sample.xpPrecipRatio > 0.05) {
      sample.precipState = Number.isFinite(sample.oatC) && sample.oatC <= 0 ? 8 : 4;
    } else {
      sample.precipState = 2;
    }
  }
  const friction = Number.isFinite(sample.xpRunwayFriction)
    ? sample.xpRunwayFriction
    : (Number.isFinite(sample.xpRunwayFrictionLegacy) ? sample.xpRunwayFrictionLegacy : null);
  if (friction != null) {
    // X-Plane runway_friction: 0 = dry; >0 indicates wet/puddles/snow/ice/slush.
    if (friction <= 0.05) sample.surfaceCondition = 0;
    else if (Number.isFinite(sample.oatC) && sample.oatC <= 0) sample.surfaceCondition = friction >= 1.5 ? 2 : 3;
    else sample.surfaceCondition = 1;
  }
}
export class XPlaneService extends SimulatorService {
  constructor({ fetcher = fetch, pollMs = 1000, wsFactory = url => new WebSocket(url), navlogRecords = {} } = {}) {
    super('xplane',navlogRecords);
    this.fetcher=fetcher;this.pollMs=pollMs;this.wsFactory=wsFactory;
    this.transport='REST';this.requestId=0;this.nextSocketTry=0;
  }
  async json(url) {
    // XP can reject WebSocket upgrades on a TCP connection already used for REST.
    const r = await this.fetcher(url,{signal:AbortSignal.timeout(2500),cache:'no-store',headers:{Accept:'application/json',Connection:'close'}});
    if (!r.ok) throw new Error(`X-Plane HTTP ${r.status}`);
    return r.json();
  }
  connect(host='127.0.0.1',port=8086) {
    // This bridge reads a local simulator, never a user-supplied arbitrary web URL.
    if (!/^(localhost|127\.0\.0\.1|10\.(?:\d{1,3}\.){2}\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/u.test(host) || !Number.isInteger(port) || port<1 || port>65535) throw new Error('Use localhost or a LAN IPv4 address and a valid port');
    this.disconnect();
    this.connection = 'connecting'; this.error = null; this.latest = null;
    const generation = ++this.generation;
    this.base = `http://${host}:${port}/api/v1/`;
    this.wsUrl=`ws://${host}:${port}/api/v1`;
    this.ids = null;
    this.com1StbyRef = null;
    this.publish(); this.poll(generation);
  }
  disconnect() {
    ++this.generation; clearTimeout(this.timer);
    this.closeSocket();this.transport='REST';this.nextSocketTry=0;
    this.gap('Connection interrupted. The record is incomplete. Start a new record.');
    this.connection = 'idle'; this.publish();
  }
  async poll(generation) {
    try {
      if(this.socket) {
        if(Date.now()-(this.lastSocketMessage ?? this.socketStarted)<5000) {
          if(generation===this.generation)this.timer=setTimeout(()=>this.poll(generation),this.pollMs);
          return;
        }
        this.socketFailure(generation,'WebSocket data timed out');
      }
      if (!this.ids) {
        const url = new URL('datarefs',this.base); url.searchParams.set('limit','100');
        const refs={...DATAREFS,...aircraftRefs};
        for (const name of Object.values(refs)) url.searchParams.append('filter[name]',name);
        const catalog = await this.json(url);
        if (generation!==this.generation) return;
        this.ids = Object.fromEntries(Object.entries(DATAREFS).map(([key,name])=>[key,catalog.data?.find(d=>d.name===name)?.id]));
        const missing = Object.keys(this.ids).filter(k=>this.ids[k]==null);
        if (missing.length) { this.ids=null; throw new Error(`DataRefs unavailable: ${missing.join(', ')}`); }
        for(const [key,name] of Object.entries(aircraftRefs)){
          const id=catalog.data?.find(d=>d.name===name)?.id;
          if(id!=null)this.ids[key]=id;
        }
      }
      const pairs = await Promise.all(Object.entries(this.ids).map(async ([key,id])=>{
        try {return [key,(await this.json(new URL(`datarefs/${id}/value`,this.base))).data];}
        catch(error){if(Object.hasOwn(DATAREFS,key))throw error;return [key,null];}
      }));
      if (generation!==this.generation) return;
      const s = Object.fromEntries(pairs);
      if (!Object.keys(DATAREFS).every(key=>Number.isFinite(s[key]))) throw new Error('X-Plane returned invalid values');
      for(const key of Object.keys(aircraftRefs))setAircraftRef(s,key,s[key]);
      finalizeBeacon(s);
      finalizeEnvironment(s);
      finalizeChecklistSystems(s);
      s.onGround=Boolean(s.onGround); s.paused=Boolean(s.paused); s.replay=Boolean(s.replay); s.receivedAtMs=Date.now();
      this.accept(s);
      if(generation===this.generation && this.wsFactory && Date.now()>=this.nextSocketTry)this.openSocket(generation);
    } catch (e) {
      if (generation!==this.generation) return;
      this.connection='error'; this.error=e.cause?.code ? `Cannot connect to X-Plane · ${e.cause.code}` : e.message;
      this.gap('Telemetry was interrupted. Start a new record.');
      this.ids=null; this.com1StbyRef=null; this.publish();
    }
    if (generation===this.generation) this.timer=setTimeout(()=>this.poll(generation),this.connection==='error'?Math.max(5000,this.pollMs):this.pollMs);
  }
  closeSocket() {const socket=this.socket;this.socket=null;if(socket)socket.close();this.lastSocketMessage=null;}
  socketFailure(generation,reason) {
    if(generation!==this.generation)return;
    this.closeSocket();this.transport='REST';this.nextSocketTry=Date.now()+15000;
    this.gap(reason+'. Start a new record.');this.publish();
  }
  openSocket(generation) {
    let socket;
    try {socket=this.wsFactory(this.wsUrl);}catch {this.nextSocketTry=Date.now()+15000;return;}
    this.socket=socket;this.socketStarted=Date.now();this.lastSocketMessage=null;
    const values={...this.latest};
    const reverse=Object.fromEntries(Object.entries(this.ids).map(([key,id])=>[id,key]));
    const requestId=++this.requestId;
    const active=()=>generation===this.generation && this.socket===socket;
    socket.addEventListener('open',()=>{if(active())socket.send(JSON.stringify({req_id:requestId,type:'dataref_subscribe_values',params:{datarefs:Object.values(this.ids).map(id=>({id}))}}));});
    socket.addEventListener('message',event=>{
      if(!active())return;
      try {
        const msg=JSON.parse(event.data);
        if(msg.type==='result') {if(msg.req_id===requestId && !msg.success)this.socketFailure(generation,'WebSocket subscription failed');return;}
        if(msg.type!=='dataref_update_values' || !msg.data || typeof msg.data!=='object')return;
        for(const [id,v] of Object.entries(msg.data)){
          const key=reverse[id];
          if(!key)continue;
          if(Object.hasOwn(DATAREFS,key))values[key]=v;
          else setAircraftRef(values,key,v);
        }
        if(!Object.keys(DATAREFS).every(k=>Number.isFinite(values[k]) || ['onGround','paused','replay'].includes(k) && typeof values[k]==='boolean'))throw new Error('Invalid telemetry');
        const s={...values,onGround:Boolean(values.onGround),paused:Boolean(values.paused),replay:Boolean(values.replay),receivedAtMs:Date.now()};
        finalizeBeacon(s);
        finalizeEnvironment(s);
        finalizeChecklistSystems(s);
        this.lastSocketMessage=Date.now();this.transport='WebSocket';this.accept(s);
      }catch {this.socketFailure(generation,'Invalid WebSocket data');}
    });
    socket.addEventListener('error',()=>{if(active())this.socketFailure(generation,'WebSocket connection failed');});
    socket.addEventListener('close',()=>{if(active())this.socketFailure(generation,'WebSocket connection closed');});
  }
  async resolveCom1StandbyRef() {
    if (this.com1StbyRef) return this.com1StbyRef;
    const url = new URL('datarefs', this.base);
    url.searchParams.set('limit', '10');
    for (const ref of COM1_STBY_REFS) url.searchParams.append('filter[name]', ref.name);
    const catalog = await this.json(url);
    for (const ref of COM1_STBY_REFS) {
      const match = catalog.data?.find(d => d.name === ref.name);
      if (match?.id != null) {
        this.com1StbyRef = { id: match.id, name: ref.name, is833: ref.is833 };
        return this.com1StbyRef;
      }
    }
    throw new Error('X-Plane COM1 standby dataref is unavailable.');
  }
  async tuneCom1Standby(frequency) {
    const parsed = parseComFrequency(frequency);
    if (this.connection !== 'connected' || !this.base) {
      throw new Error('Connect to X-Plane first.');
    }
    const ref = await this.resolveCom1StandbyRef();
    const dataValue = ref.is833 ? parsed.khz : parsed.xp10khz;
    const response = await this.fetcher(new URL(`datarefs/${ref.id}/value`, this.base), {
      method: 'PATCH',
      signal: AbortSignal.timeout(2500),
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Connection: 'close',
      },
      body: JSON.stringify({ data: dataValue }),
    });
    if (!response.ok) {
      this.com1StbyRef = null;
      throw new Error(`X-Plane rejected COM1 standby update (HTTP ${response.status}).`);
    }
    return {
      ok: true,
      simulator: 'xplane',
      frequency: parsed.formatted,
      hz: parsed.hz,
      khz: parsed.khz,
      dataref: ref.name,
    };
  }
}
