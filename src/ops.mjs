import { IN_CONFIRM_SECONDS, STOP_SPEED_MPS } from './flight-events.mjs';
import { createFrame } from '../public/ground-model.js';
import { distanceNm } from '../public/navlog-model.js';

const finite = Number.isFinite;
const beforeSeconds = 15;
const afterSeconds = 5;
const airborneSeconds = 3;
const impactSeconds = .8;
const plannedTimes = {
  out: ['estimatedOffBlockUnix', 'offBlockUnix'],
  off: ['estimatedTakeoffUnix', 'takeoffUnix'],
  on: ['estimatedLandingUnix', 'landingUnix'],
  in: ['estimatedOnBlockUnix', 'onBlockUnix'],
};
const position = sample => [sample.latitude, sample.longitude].every(finite);

function touchdownTime(air, ground, next) {
  const interval = ground.simTimeSec - air.simTimeSec;
  const step = next.simTimeSec - ground.simTimeSec;
  if (interval > .15 || step <= 0 || step > .15) return null;
  const candidates = (ground.gearCompression ?? []).flatMap((value, index) => {
    const prior = air.gearCompression?.[index], later = next.gearCompression?.[index];
    if (prior !== 0 || !(value > 0 && later > value)) return [];
    const time = ground.simTimeSec - value * step / (later - value);
    return time >= air.simTimeSec && time <= ground.simTimeSec ? [time] : [];
  });
  return candidates.length ? Math.min(...candidates) : null;
}

function velocityTrend(points) {
  const origin = points.at(-1).simTimeSec;
  const offsets = points.map(point => point.simTimeSec - origin);
  const meanX = offsets.reduce((sum, value) => sum + value, 0) / offsets.length;
  const meanY = points.reduce((sum, point) => sum + point.verticalVelocityMps, 0) / offsets.length;
  const slope = points.reduce((sum, point, index) => sum + (offsets[index] - meanX) * (point.verticalVelocityMps - meanY), 0)
    / offsets.reduce((sum, value) => sum + (value - meanX) ** 2, 0);
  return time => meanY + slope * (time - origin - meanX);
}

function sinkRate(frames, air, time) {
  const window = frames.slice(frames.findLastIndex(point => point.onGround) + 1)
    .filter(point => air.simTimeSec - point.simTimeSec <= .22);
  const velocities = window.filter(point => finite(point.verticalVelocityMps));
  const last = velocities.at(-1);
  if (!last) return { rateFpm: null, method: null };
  const measured = { rateFpm: last.verticalVelocityMps * 60 / .3048, method: 'last-airborne' };
  // Fit only a short, contiguous pre-contact interval. Ground samples already include the impact.
  if (time == null || velocities.length < 4 || last !== air || velocities.some((point, index) =>
    index && point.simTimeSec - velocities[index - 1].simTimeSec > .085)) return measured;
  const span = last.simTimeSec - velocities[0].simTimeSec;
  if (span < .1 || time - last.simTimeSec > span / 2) return measured;
  const predicted = velocityTrend(velocities.slice(0, -1))(last.simTimeSec);
  if (Math.abs(predicted - last.verticalVelocityMps) >= Math.abs(velocities.at(-2).verticalVelocityMps - last.verticalVelocityMps)) return measured;
  return { rateFpm: velocityTrend(velocities)(time) * 60 / .3048, method: 'pre-contact-fit' };
}

function trackAt(frames, air) {
  const start = frames.find(point => !point.onGround && position(point) && air.simTimeSec - point.simTimeSec <= 1);
  if (!start || !position(air)) return air.trueHeadingDeg ?? null;
  const frame = createFrame(start.latitude, start.longitude);
  const [x, y] = frame.toLocal(air.latitude, air.longitude);
  return Math.hypot(x, y) / frame.unitsPerMeter > 3 ? Math.atan2(x, -y) * 180 / Math.PI : air.trueHeadingDeg ?? null;
}

export function matchTouchdownRunway(contact, { airport, runways }) {
  if (!airport || !position(contact) || !finite(contact.trackDeg)) return null;
  const frame = createFrame(airport.lat, airport.lon);
  const [px, py] = frame.toLocal(contact.latitude, contact.longitude);
  const candidates = runways.flatMap(runway => runway.ends.map((end, index) => {
    const other = runway.ends[1 - index];
    const [x, y] = frame.toLocal(end.lat, end.lon);
    const [ox, oy] = frame.toLocal(other.lat, other.lon);
    const length = Math.hypot(ox - x, oy - y);
    if (!end.ident || !length) return null;
    const east = (ox - x) / length, south = (oy - y) / length;
    const displacedM = finite(end.displacedM) && end.displacedM > 0 ? end.displacedM : 0;
    const thrX = x + east * displacedM * frame.unitsPerMeter;
    const thrY = y + south * displacedM * frame.unitsPerMeter;
    const alongM = ((px - x) * east + (py - y) * south) / frame.unitsPerMeter;
    const thresholdM = ((px - thrX) * east + (py - thrY) * south) / frame.unitsPerMeter;
    const offsetM = ((py - thrY) * east - (px - thrX) * south) / frame.unitsPerMeter;
    const heading = Math.atan2(east, -south) * 180 / Math.PI;
    const angle = Math.abs((contact.trackDeg - heading + 540) % 360 - 180);
    if (angle > 30 || alongM < -5 || alongM > length / frame.unitsPerMeter + 5 || Math.abs(offsetM) > runway.widthM / 2 + 5) return null;
    return { icao: airport.icao, runway: end.ident, thresholdM, displacedM, offsetM,
      headingDeg: heading, widthM: runway.widthM, lengthM: length / frame.unitsPerMeter - displacedM, angle };
  })).filter(Boolean).sort((a, b) => a.angle - b.angle || Math.abs(a.offsetM) - Math.abs(b.offsetM));
  const match = candidates[0];
  if (!match) return null;
  const { icao, runway, thresholdM, displacedM, offsetM, headingDeg, widthM, lengthM } = match;
  const speed = contact.windSpeedMps / (1852 / 3600);
  const relative = (contact.windFromDeg - headingDeg) * Math.PI / 180;
  const wind = finite(speed) && speed >= 0 && finite(contact.windFromDeg)
    ? { headwindKt: speed * Math.cos(relative), crosswindKt: speed * Math.sin(relative) } : null;
  return { icao, runway, thresholdM, displacedM, offsetM, widthM, lengthM, wind };
}

function engineOff(sample, sawTurbineSpeed) {
  if (sample.engineRunning?.length) {
    if (sample.engineN1?.some(value => value >= 3)) return false;
    return sample.engineRunning.every(value => value === 0 || value === false);
  }
  if (sawTurbineSpeed && sample.engineN1?.length) return sample.engineN1.every(value => finite(value) && value >= 0 && value < 3);
  return null;
}

export class OpsRecorder {
  constructor({ id, plan, simulator }) {
    this.id = id;
    this.plan = plan;
    this.simulator = simulator;
    this.report = null;
    this.landing = null;
    this.sawTurbineSpeed = false;
    this.resetSamples();
  }

  resetSamples() {
    this.frames = [];
    this.previous = this.contact = null;
    this.airSince = this.stopSince = this.shutdownSince = null;
    this.enginesOff = null;
  }

  gap() {
    if (this.landing) this.landing.interrupted = true;
    this.resetSamples();
  }

  serialize() {
    return {
      id: this.id,
      simulator: this.simulator,
      report: this.report,
      sawTurbineSpeed: this.sawTurbineSpeed,
      landing: this.landing ? {
        time: this.landing.time,
        contacts: this.landing.contacts.map(c => ({ ...c })),
        series: this.landing.series.slice(-400),
        interrupted: true,
      } : null,
    };
  }

  restore(saved) {
    if (!saved || typeof saved !== 'object') return;
    this.report = saved.report ?? null;
    this.sawTurbineSpeed = Boolean(saved.sawTurbineSpeed);
    if (saved.landing && typeof saved.landing === 'object' && finite(saved.landing.time) && Array.isArray(saved.landing.contacts)) {
      this.landing = {
        time: saved.landing.time,
        contacts: saved.landing.contacts.map(c => ({ ...c })),
        series: Array.isArray(saved.landing.series) ? saved.landing.series.slice(-400) : [],
        interrupted: true,
      };
    } else {
      this.landing = null;
    }
    this.resetSamples();
  }

  get phase() {
    if (this.deleted) return 'idle';
    if (this.report) return 'complete';
    if (this.stopSince != null) return this.enginesOff == null ? 'engine-data' : 'shutdown';
    return this.landing ? 'landed' : 'recording';
  }

  beginContact(air, ground) {
    const time = ground.simTimeSec;
    this.landing ??= { time, contacts: [], series: this.frames.slice(), interrupted: false };
    const frames = this.frames.slice();
    const recent = frames.filter(point => time - point.simTimeSec <= 1);
    const span = time - (recent[0]?.simTimeSec ?? time);
    const result = {
      time, ...sinkRate(frames, air, null), peakG: null, surfaceFpm: null,
      sampleHz: span > 0 ? recent.length / span : null,
      latitude: ground.latitude, longitude: ground.longitude, trackDeg: trackAt(frames, air),
      windFromDeg: ground.windFromDeg, windSpeedMps: ground.windSpeedMps,
    };
    this.contact = { air, ground, frames, result };
    this.landing.contacts.push(result);
  }

  sampleContact(sample) {
    if (!this.contact) return;
    const { air, ground, frames, result } = this.contact;
    if (sample.simTimeSec - ground.simTimeSec > impactSeconds) { this.contact = null; return; }
    if (sample !== ground && this.previous === ground) {
      const time = touchdownTime(air, ground, sample);
      if (time != null) {
        Object.assign(result, sinkRate(frames, air, time), { time });
        if (result === this.landing.contacts[0]) this.landing.time = time;
        const fraction = (time - air.simTimeSec) / (ground.simTimeSec - air.simTimeSec);
        if (result.surfaceFpm == null && position(air) && position(ground)) {
          result.latitude = air.latitude + (ground.latitude - air.latitude) * fraction;
          result.longitude = air.longitude + (ground.longitude - air.longitude) * fraction;
        }
      }
    }
    if (finite(sample.normalG)) result.peakG = Math.max(result.peakG ?? -Infinity, sample.normalG);
    // Attribute the MSFS latch to this contact only when it changed close to the observed position.
    const { touchdownLatitude: lat, touchdownLongitude: lon, surfaceVelocityFps: fps } = sample;
    if (result.surfaceFpm == null && [lat, lon, fps].every(finite) &&
        (lat !== air.touchdownLatitude || lon !== air.touchdownLongitude || fps !== air.surfaceVelocityFps) && position(ground)) {
      const frame = createFrame(ground.latitude, ground.longitude);
      if (Math.hypot(...frame.toLocal(lat, lon)) / frame.unitsPerMeter <= 100) {
        Object.assign(result, { surfaceFpm: -Math.abs(fps) * 60, latitude: lat, longitude: lon });
      }
    }
  }

  deleteReport() {
    this.report = null;
    this.deleted = true;
  }

  update(sample, live) {
    if (this.report || this.deleted) return null;
    if (sample.paused || sample.replay) { this.resetSamples(); return null; }
    this.sawTurbineSpeed ||= Boolean(sample.engineN1?.some(value => value >= 3));
    const time = sample.simTimeSec;
    const step = time - this.previous?.simTimeSec;
    if (step === 0) {
      if (sample.onGround) this.sampleContact(sample);
      return null;
    }
    if (step < 0 || step > 2.5) this.gap();
    const prior = this.previous;
    if (sample.onGround) {
      if (prior && !prior.onGround && (this.landing || time - this.airSince >= airborneSeconds)) {
        const travelM = Math.max(prior.groundSpeedMps, sample.groundSpeedMps) * step;
        if (distanceNm(prior, sample) * 1852 <= 2 * travelM + 30) this.beginContact(prior, sample);
        else { this.landing = null; this.gap(); }
      }
      this.airSince = null;
      this.sampleContact(sample);
    } else {
      this.contact = null;
      this.airSince ??= time;
      // Sustained flight after contact starts a new approach. Short bounces stay together.
      if (time - this.airSince >= airborneSeconds) this.landing = null;
    }
    this.previous = sample;
    this.frames.push(sample);
    while (this.frames.length > 1800 || time - this.frames[0].simTimeSec > beforeSeconds) this.frames.shift();
    if (this.landing && time - this.landing.time <= afterSeconds) this.landing.series.push(sample);

    if (!sample.onGround || sample.groundSpeedMps > STOP_SPEED_MPS || !(this.landing || live?.events.on)) {
      this.stopSince = this.shutdownSince = null;
      return null;
    }
    this.stopSince ??= time;
    this.enginesOff = engineOff(sample, this.sawTurbineSpeed);
    this.shutdownSince = this.enginesOff ? this.shutdownSince ?? time : null;
    if (time - this.stopSince < IN_CONFIRM_SECONDS || this.shutdownSince == null || time - this.shutdownSince < 3) return null;
    const landing = this.landing;
    const { flight, planned } = this.plan;
    const times = planned.times;
    const events = Object.keys(plannedTimes);
    const actualFuel = Object.fromEntries(events.map(key => [key, live?.events[key]?.fuelKg ?? null]));
    const planKg = value => finite(value) && planned.weightUnit === 'lb' ? value * .45359237
      : finite(value) && planned.weightUnit === 'kg' ? value : null;
    const usedKg = (start, end) => finite(actualFuel[start]) && finite(actualFuel[end]) && actualFuel[start] >= actualFuel[end]
      ? actualFuel[start] - actualFuel[end] : null;
    const resolvedPlanned = Object.fromEntries(Object.entries(plannedTimes).map(([key, [est, sched]]) => [
      key,
      finite(times?.[est]) ? times[est] : (finite(times?.[sched]) ? times[sched] : null),
    ]));
    const plannedAirborneSec = finite(times?.enrouteSeconds)
      ? times.enrouteSeconds
      : (finite(resolvedPlanned.off) && finite(resolvedPlanned.on) && resolvedPlanned.on >= resolvedPlanned.off
        ? resolvedPlanned.on - resolvedPlanned.off : null);
    const plannedBlockSec = finite(times?.estimatedBlockSeconds)
      ? times.estimatedBlockSeconds
      : (finite(resolvedPlanned.out) && finite(resolvedPlanned.in) && resolvedPlanned.in >= resolvedPlanned.out
        ? resolvedPlanned.in - resolvedPlanned.out : null);
    this.report = {
      id: this.id, version: 1, simulator: this.simulator, completedUnix: (sample.receivedAtMs ?? Date.now()) / 1000,
      flight: {
        number: flight.airline.callsign || flight.number, airline: flight.airline.icao,
        origin: flight.origin, destination: flight.destination, originName: flight.originName, destinationName: flight.destinationName,
        aircraft: flight.aircraft, aircraftName: flight.aircraftName, registration: flight.registration,
      },
      planned: resolvedPlanned,
      plannedDurations: { airborneSec: plannedAirborneSec, blockSec: plannedBlockSec },
      actual: Object.fromEntries(Object.keys(plannedTimes).map(key => [key, live?.events[key]?.unix ?? null])),
      actualSources: Object.fromEntries(Object.keys(plannedTimes).map(key => {
        const ev = live?.events[key];
        return [key, ev && finite(ev.unix) ? (ev.source === 'manual' ? 'manual' : 'auto') : null];
      })),
      clockSource: live?.timeSource ?? 'simulator',
      fuel: {
        taxiOut: { actual: usedKg('out', 'off'), planned: planKg(planned.fuel?.taxi) },
        airborne: { actual: usedKg('off', 'on'), planned: planKg(planned.fuel?.trip) },
        taxiIn: { actual: usedKg('on', 'in'), planned: null },
        block: { actual: usedKg('out', 'in'), planned: null },
      },
      landing: landing && {
        interrupted: landing.interrupted,
        contacts: landing.contacts.map(({ time, ...contact }) => ({ ...contact, offsetSec: time - landing.time })),
        series: landing.series.filter((point, index, points) => !index ||
          Math.floor((point.simTimeSec - landing.time) * 20) !== Math.floor((points[index - 1].simTimeSec - landing.time) * 20))
          .map(point => ({ t: point.simTimeSec - landing.time, input: point.pitchInput, pitch: point.pitchDeg, agl: point.aglM,
            g: point.normalG, vvi: point.verticalVelocityMps })),
      },
    };
    this.resetSamples();
    this.landing = null;
    return this.report;
  }
}

export function syncReportOooi(report, live) {
  if (!report || !live?.events) return false;
  report.actual ??= { out: null, off: null, on: null, in: null };
  report.actualSources ??= { out: null, off: null, on: null, in: null };
  for (const key of Object.keys(plannedTimes)) {
    const ev = live.events[key];
    report.actual[key] = finite(ev?.unix) ? ev.unix : null;
    report.actualSources[key] = ev && finite(ev.unix) ? (ev.source === 'manual' ? 'manual' : 'auto') : null;
  }
  return true;
}
