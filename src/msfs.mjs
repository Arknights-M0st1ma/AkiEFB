import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { SimulatorService } from './simulator.mjs';
import { distanceNm } from './efficiency.mjs';
import { parseComFrequency } from './radio-tune.mjs';

const worker = fileURLToPath(new URL('../runtime/msfs/AkiEFBMSFS.exe', import.meta.url));
const required = ['simTimeSec','zuluTimeSec','latitude','longitude','trueHeadingDeg',
  'groundSpeedMps','trueAirspeedKt','parkingBrake','fuelKg','totalMassKg'];
const flags = ['paused','replay','onGround'];

export class MsfsService extends SimulatorService {
  constructor({navlogRecords = {}, retryMs = 5000,
    spawnWorker = () => spawn(worker, [], {windowsHide:true, stdio:['pipe','pipe','pipe']})} = {}) {
    super('msfs2024',navlogRecords);
    this.spawnWorker=spawnWorker;this.retryMs=retryMs;this.transport='SimConnect';
    this.pendingRadioAcks=[];
  }
  connect() {
    this.disconnect();
    this.waiting();
    this.open(this.generation);
  }
  disconnect() {
    ++this.generation;
    clearTimeout(this.retry);
    this.rejectPendingRadioAcks('MSFS 2024 disconnected.');
    this.child?.kill();
    this.child=null;
    this.interrupt('Connection interrupted. The record is incomplete. Start a new record.');
    this.latest=null;this.error=null;this.connection='idle';this.publish();
  }
  rejectPendingRadioAcks(message) {
    while (this.pendingRadioAcks.length) {
      const pending = this.pendingRadioAcks.shift();
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
  }
  waiting(reason=null) {
    const changed=this.connection!==(reason?'error':'connecting') || this.error!==reason;
    if(this.latest) this.interrupt('MSFS 2024 telemetry was interrupted. Start a new record.');
    this.latest=null;this.error=reason;this.connection=reason?'error':'connecting';
    if(changed)this.publish();
  }
  open(generation) {
    const child=this.child=this.spawnWorker();
    let failure=null, diagnostic='';
    const active=()=>generation===this.generation && this.child===child;
    const lines=createInterface({input:child.stdout});
    const watchdog=setTimeout(()=>{
      failure='The SimConnect collector is unresponsive';
      child.kill();
    },6500);
    child.stdin.on('error',()=>{}); // The worker owns this pipe until Node exits.
    child.stderr.setEncoding('utf8').on('data',chunk=>{diagnostic=(diagnostic+chunk).slice(-400);});
    child.on('error',error=>{
      failure=error.code==='ENOENT'?'The MSFS 2024 collector is missing. Update your AkiEFB installation.':error.message;
    });
    lines.on('line',line=>{
      if(!active())return;
      try {
        const data=JSON.parse(line);
        watchdog.refresh();
        if(data.ack==='com1_stby'){
          const idx=this.pendingRadioAcks.findIndex(p=>p.hz===data.hz);
          const pending=idx>=0?this.pendingRadioAcks.splice(idx,1)[0]:this.pendingRadioAcks.shift();
          if(pending){
            clearTimeout(pending.timer);
            if(data.ok===false) pending.reject(new Error('MSFS 2024 rejected COM1 standby frequency.'));
            else pending.resolve(data);
          }
          return;
        }
        if(data.status==='waiting'){this.waiting();return;}
        this.sample(data);
      } catch(error) {
        failure=error.message;
        child.kill();
      }
    });
    child.once('close',(code)=>{
      clearTimeout(watchdog);
      lines.close();
      if(!active())return;
      this.child=null;
      this.rejectPendingRadioAcks('MSFS 2024 SimConnect worker exited.');
      this.waiting(failure ?? (code===2?null:diagnostic.trim() || `The SimConnect collector exited (${code})`));
      if(generation===this.generation)this.retry=setTimeout(()=>this.open(generation),this.retryMs);
    });
  }
  sample(s) {
    if(!required.every(key=>Number.isFinite(s[key])) || !flags.every(key=>typeof s[key]==='boolean') ||
        Math.abs(s.latitude)>90 || Math.abs(s.longitude)>180 || s.zuluTimeSec<0 || s.zuluTimeSec>=86400 ||
        s.totalMassKg<=0 || s.fuelKg<0 || s.fuelKg>s.totalMassKg || s.groundSpeedMps<0) {
      this.waiting();return;
    }
    const previous=this.latest;
    if(s.replay && previous && !previous.replay)this.interrupt('MSFS 2024 entered replay or repositioned the aircraft. Start a new record.');
    if(previous && !s.paused && !previous.paused && !s.replay && !previous.replay) {
      const dt=s.simTimeSec-previous.simTimeSec;
      const limit=Math.max(2,Math.max(s.groundSpeedMps,previous.groundSpeedMps)*dt*3/1852);
      if(dt<0 || dt>30 || distanceNm(previous.latitude,previous.longitude,s.latitude,s.longitude)>limit)
        this.interrupt('MSFS 2024 time or position jumped. Start a new record.');
    }
    this.accept({...s,receivedAtMs:Date.now()});
  }
  async tuneCom1Standby(frequency) {
    const parsed = parseComFrequency(frequency);
    if (this.connection !== 'connected' || !this.child?.stdin?.writable) {
      throw new Error('Connect to MSFS 2024 first.');
    }
    const ackPromise = new Promise((resolve, reject) => {
      const entry = {
        hz: parsed.hz,
        resolve,
        reject,
        timer: setTimeout(() => {
          const i = this.pendingRadioAcks.indexOf(entry);
          if (i >= 0) this.pendingRadioAcks.splice(i, 1);
          resolve({ ack: 'com1_stby', hz: parsed.hz, ok: true, assumed: true });
        }, 2500),
      };
      this.pendingRadioAcks.push(entry);
    });
    await new Promise((resolve, reject) => {
      this.child.stdin.write(`TUNE_COM1_STBY ${parsed.hz}\n`, 'utf8', err => (err ? reject(err) : resolve()));
    });
    await ackPromise;
    return {
      ok: true,
      simulator: 'msfs2024',
      frequency: parsed.formatted,
      hz: parsed.hz,
      khz: parsed.khz,
    };
  }
}
