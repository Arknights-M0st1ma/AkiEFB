const finite = Number.isFinite;
const above = (now, before, limit) => finite(now) && finite(before) && now >= limit && before < limit;
const below = (now, before, limit) => finite(now) && finite(before) && now < limit && before >= limit;

const manual = { when: () => false, manual: true, trigger: 'Manual trigger' };
const startBoarding = { when: s => s.ground && s.speed < 2, beforeOut: true, trigger: 'At gate (< 2 kt)' };
const boardingStarted = ['boarding_started', startBoarding];
const cabinCheck = ['cabin_check', { after: 'boarding_started', delay: 120, beforeOut: true, trigger: '2 min after boarding' }];
const doorsClosed = ['doors_closed', { ...manual, beforeOut: true, trigger: 'Manual · doors closed' }];
const boarding = [boardingStarted, cabinCheck, doorsClosed];
const atOut = { when: (s, p, r) => r.out, trigger: 'Pushback / OOOI OUT' };
const jalDeparture = [
  ['pushback_started', atOut],
  ['safety_demo', { after: 'pushback_started', delay: 5, trigger: '5s after pushback' }],
];
const commonStart = [...boarding, ...jalDeparture];
const departureWelcome = ['departure_welcome', atOut];
const safetyDemo = ['safety_demo', { after: 'departure_welcome', delay: 5, trigger: '5s after departure welcome' }];
const takeoff = {
  when: (s, p, r) => r.out && s.ground && p?.landingLightsOn === false && s.landingLightsOn === true,
  requiresPlayback: 'safety_demo',
  beforeTakeoff: true,
  trigger: 'Landing lights ON after OUT',
};
const afterTakeoff = ['after_takeoff', { when: (s, p) => !s.ground && above(s.agl, p?.agl, 1500), trigger: 'Climb through 1,500 ft AGL' }];
const cruise = { when: s => !s.ground && s.altitude > 10000 && Math.abs(s.vvi ?? Infinity) < 300, hold: 60, trigger: 'Level cruise > 10,000 ft' };
const seatbeltOff = ['seatbelt_off', {
  when(s, p, r) {
    if (s.ground) return false;
    r.seatbeltAltitude ??= 15000 + r.random() * 5000;
    return above(s.altitude, p?.altitude, r.seatbeltAltitude);
  },
  trigger: 'Climb 15,000–20,000 ft',
}];
const airborne = [afterTakeoff, ['cruise_cabin', cruise]];
const descent = ['arrival_30min', { when: (s, p) => !s.ground && below(s.altitude, p?.altitude, 20000), trigger: 'Descent through 20,000 ft' }];
const belowAgl = feet => ({
  when: (s, p) => !s.ground && below(s.agl, p?.agl, feet * .3048),
  trigger: `Descent through ${feet.toLocaleString('en-US')} ft AGL`,
});
const atTenThousandAgl = belowAgl(10000);
const prepareLanding = ['cabin_prepare_landing', belowAgl(8000)];
const approach = belowAgl(4000);
const gear = { when: (s, p) => !s.ground && !p?.ground && above(s.gear, p?.gear, 1), trigger: 'Landing gear down' };
const landed = ['landed', { when: (s, p, r) => r.airborne && s.ground && s.speed < 40, hold: 10, trigger: 'After landing (< 40 kt)' }];
const atGate = { when: s => s.ground && s.speed < 1.5 && s.enginesOff, requires: 'landed', trigger: 'At gate · engines off' };
const arrivalBriefing = { when: s => !s.ground && s.vvi < -1000, hold: 60, trigger: 'Descent > 1,000 fpm (60s)' };
const easternBoarding = [
  boardingStarted, cabinCheck,
  ['cabin_conduct', { after: 'cabin_check', delay: 3, beforeOut: true, trigger: '3s after cabin check' }],
  doorsClosed, departureWelcome, safetyDemo,
];

export const cabinRules = {
  'jal-domestic': [
    ...commonStart, ['takeoff_announce', takeoff], ...airborne,
    descent,
    ['arrival_10min', atTenThousandAgl],
    ['final_approach', approach],
    ['landing_imminent', gear], landed, ['gate_arrival', atGate],
  ],
  'jal-domestic-haneda-departure': [
    ['cabin_check', startBoarding], doorsClosed, ...jalDeparture,
    ['takeoff_announce', takeoff],
    afterTakeoff, descent, ['final_approach', approach], landed, ['gate_arrival', atGate],
  ],
  'jal-international': [
    ...commonStart, ['pre_takeoff', takeoff], ...airborne,
    ['arrival_briefing', arrivalBriefing],
    ['arrival_25min', { after: 'arrival_briefing', delay: 900, inFlight: true, trigger: '15 min after arrival briefing' }],
    prepareLanding,
    ['final_approach', gear], landed, ['deboarding', atGate],
  ],
  'ana-domestic': [
    ...boarding,
    departureWelcome, safetyDemo,
    ['takeoff_announce', takeoff], afterTakeoff,
    seatbeltOff, ['cruise_cabin', { ...cruise, hold: 120 }],
    descent, ['final_approach', approach], landed, ['gate_arrival', atGate],
  ],
  'ana-international': [
    boardingStarted,
    ['cabin_conduct', { after: 'boarding_started', delay: 5, beforeOut: true, trigger: '5s after boarding' }],
    ['cabin_check', { after: 'cabin_conduct', delay: 5, beforeOut: true, trigger: '5s after cabin conduct' }],
    doorsClosed,
    departureWelcome, safetyDemo,
    ['turbulence_safety', { after: 'safety_demo', delay: 2, trigger: '2s after safety demo' }],
    ['business_class_reminder', { after: 'turbulence_safety', delay: 3, trigger: '3s after turbulence safety' }],
    ['pre_takeoff', takeoff], afterTakeoff, seatbeltOff, ['turbulence', manual],
    ['arrival_briefing', arrivalBriefing],
    ['landing_seatbelt', atTenThousandAgl], prepareLanding, ['final_approach', approach], landed,
    ['taxi_hold', manual], ['gate_occupied', manual], ['gate_arrival', atGate],
    ['deboarding', { after: 'gate_arrival', delay: 5, trigger: '5s after gate arrival' }],
  ],
  'hk-express': [
    boardingStarted, cabinCheck,
    ['captain_welcome', { after: 'cabin_check', delay: 2, beforeOut: true, trigger: '2s after cabin check' }],
    doorsClosed,
    ['seat_upgrade', manual],
    departureWelcome, safetyDemo,
    seatbeltOff, ['retail_promotion', manual],
    ['arrival_briefing', arrivalBriefing], ['final_approach', approach], landed,
  ],
  'china-eastern': [
    ...easternBoarding, ['cruise_cabin', cruise], ['arrival_briefing', arrivalBriefing], landed, ['gate_arrival', atGate],
  ],
  'china-eastern-international': [
    ...easternBoarding, ['cruise_cabin', cruise], ['turbulence', manual],
    ['arrival_briefing', arrivalBriefing], landed, ['gate_arrival', atGate],
  ],
  'china-eastern-classic': [
    ...easternBoarding, ['pre_takeoff', takeoff], ['cruise_cabin', cruise],
    ['arrival_briefing', arrivalBriefing], landed, ['gate_arrival', atGate],
  ],
  'air-china': [
    boardingStarted,
    ['cabin_conduct', { after: 'boarding_started', delay: 120, beforeOut: true, trigger: '2 min after boarding' }],
    doorsClosed, departureWelcome, safetyDemo, ['cabin_check', manual], ['turbulence', manual], landed,
  ],
  'china-southern': [
    boardingStarted, doorsClosed, departureWelcome, safetyDemo, ['pre_takeoff', takeoff],
    ['turbulence', manual], ['arrival_briefing', arrivalBriefing], ['final_approach', approach],
    landed, ['gate_arrival', atGate],
  ],
  'aeroflot': [
    boardingStarted, doorsClosed, departureWelcome, safetyDemo, ['cabin_check', manual],
    ['pre_takeoff', takeoff], ...airborne, ['turbulence', manual], ['aeroflot_bonus', manual],
    ['arrival_briefing', arrivalBriefing], prepareLanding, ['final_approach', gear],
    landed, ['taxi_reminder', manual], ['gate_arrival', atGate],
  ],
  'cathay-pacific': [
    ['refuelling', manual],
    ['cabin_check', startBoarding],
    ['captain_welcome', { after: 'cabin_check', delay: 5, beforeOut: true, trigger: '5s after cabin check' }],
    doorsClosed,
    departureWelcome, safetyDemo,
    ['pre_takeoff', takeoff],
    ['arrival_briefing', arrivalBriefing],
    prepareLanding,
    ['final_approach', approach], landed, ['gate_arrival', atGate],
  ],
  // Cathay Pacific (Regional): the recording previously assigned to `cruise_cabin` is
  // actually the start-of-descent cabin announcement, so it now triggers on `arrival_briefing`
  // at start of descent and the previous descent clip has been removed.
  'cathay-pacific-regional': [
    boardingStarted,
    cabinCheck,
    ['captain_welcome', { after: 'cabin_check', delay: 5, beforeOut: true, trigger: '5s after cabin check' }],
    doorsClosed,
    departureWelcome,
    safetyDemo,
    ['pre_takeoff', takeoff],
    ['arrival_briefing', arrivalBriefing],
    prepareLanding,
    landed,
    ['gate_arrival', atGate],
  ],
  // The Lufthansa pack follows the Lufthansa short-haul sequence: the safety briefing runs
  // while passengers board, while door closure and interphone calls remain manual cues
  // because the simulator does not report doors or crew seating.
  'lufthansa': [
    boardingStarted,
    ['refuelling', manual],
    ['departure_welcome', { after: 'boarding_started', delay: 240, beforeOut: true, trigger: '4 min after boarding' }],
    safetyDemo,
    doorsClosed,
    ['cabin_secured', manual],
    ['cabin_dim', manual],
    ['pushback_started', atOut],
    ['takeoff_announce', takeoff],
    afterTakeoff,
    seatbeltOff,
    ['arrival_briefing', arrivalBriefing],
    ['landing_seatbelt', atTenThousandAgl],
    ['final_approach', approach],
    landed,
    ['gate_arrival', atGate],
  ],
  'finnair': [
    boardingStarted,
    doorsClosed,
    ['safety_demo', atOut],
    ['pre_takeoff', takeoff],
    afterTakeoff,
    ['arrival_briefing', arrivalBriefing],
    ['landing_seatbelt', atTenThousandAgl],
    ['final_approach', approach],
    landed,
  ],
};

export class CabinRules {
  constructor(rules, random = Math.random) {
    this.rules = rules;
    this.random = random;
    this.fired = new Set();
    this.completed = new Map();
    this.played = new Set();
    this.held = new Map();
    this.due = new Map();
    this.elapsed = 0;
    this.airborne = false;
    this.out = false;
  }
  complete(id, { played = true } = {}) {
    this.completed.set(id, this.elapsed);
    if (played) this.played.add(id);
  }
  triggerFor(id, rule) {
    if (id === 'seatbelt_off' && finite(this.seatbeltAltitude)) {
      return `Climb through ${Math.round(this.seatbeltAltitude / 100) * 100} ft`;
    }
    if (rule.trigger) return rule.trigger;
    if (rule.after) {
      const wait = rule.delay >= 60 ? `${Math.round(rule.delay / 60)} min` : `${rule.delay}s`;
      return `${wait} after ${rule.after.replaceAll('_', ' ')}`;
    }
    return 'Automatic';
  }
  nextUpcoming(availableIds, { out = false, doorsClosed = false, airborne = false, currentId = null } = {}) {
    const pastBoarding = this.out || out || this.airborne || airborne || doorsClosed;
    const isAirborne = this.airborne || airborne;
    for (const [id, rule] of this.rules) {
      if (rule.manual) continue;
      if (availableIds && !availableIds.has(id)) continue;
      if (this.fired.has(id) || this.played.has(id) || id === currentId) continue;
      if (rule.beforeOut && pastBoarding) continue;
      if (rule.beforeTakeoff && isAirborne) continue;
      return { id, trigger: this.triggerFor(id, rule), queued: false };
    }
    return null;
  }
  gap() { this.previous = null; this.held.clear(); }
  skipDeparture() {
    this.out = true;
    const expired = new Set();
    for (const [id, rule] of this.rules) {
      if (rule.beforeOut || rule === atOut || expired.has(rule.after)) {
        expired.add(id);
        this.fired.add(id);
      }
    }
  }
  serialize() {
    return {
      fired: [...this.fired],
      completed: [...this.completed.entries()],
      played: [...this.played],
      elapsed: this.elapsed,
      airborne: this.airborne,
      out: this.out,
      seatbeltAltitude: finite(this.seatbeltAltitude) ? this.seatbeltAltitude : null,
    };
  }
  restore(saved) {
    if (!saved || typeof saved !== 'object') return;
    this.fired = new Set(Array.isArray(saved.fired) ? saved.fired.filter(id => typeof id === 'string') : []);
    this.completed = new Map();
    if (Array.isArray(saved.completed)) {
      for (const pair of saved.completed) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && finite(pair[1])) {
          this.completed.set(pair[0], pair[1]);
        }
      }
    }
    this.played = new Set(Array.isArray(saved.played) ? saved.played.filter(id => typeof id === 'string') : []);
    this.elapsed = finite(saved.elapsed) && saved.elapsed >= 0 ? saved.elapsed : 0;
    this.airborne = Boolean(saved.airborne);
    this.out = Boolean(saved.out);
    this.seatbeltAltitude = finite(saved.seatbeltAltitude) ? saved.seatbeltAltitude : undefined;
    this.previous = null;
    this.held.clear();
    this.due.clear();
  }
  update(sample, { out = false, boardingClosed = false } = {}) {
    const previous = this.previous;
    // An OOOI action can publish OUT before the next simulator sample arrives.
    if (sample.receivedAtMs === previous?.receivedAtMs && (!out || this.out)) return [];
    this.out ||= out;
    const dt = previous ? (sample.receivedAtMs - previous.receivedAtMs) / 1000 : 0;
    if (dt < 0 || dt > 5 || (previous && sample.simTimeSec < previous.simTimeSec)) this.gap();
    if (this.previous) this.elapsed += dt;
    const { engineRunning, engineN1 } = sample;
    const enginesOff = Array.isArray(engineRunning) && engineRunning.length > 0
      ? engineRunning.every(running => running === 0 || running === false)
      : Array.isArray(engineN1) && engineN1.length > 0 && engineN1.every(n1 => finite(n1) && n1 >= 0 && n1 < 3);
    const altitude = finite(sample.elevationM) ? sample.elevationM / .3048 : NaN;
    // Resolve vertical speed in fpm with fallbacks so aircraft that omit cockpit VVI
    // gauges still trigger level-cruise and start-of-descent cabin announcements reliably.
    const vvi = finite(sample.verticalSpeedFpm)
      ? sample.verticalSpeedFpm
      : finite(sample.verticalVelocityMps)
        ? sample.verticalVelocityMps * 196.8503937
        : (this.previous && dt > 0 && finite(altitude) && finite(this.previous.altitude)
          ? ((altitude - this.previous.altitude) / dt) * 60
          : undefined);
    const s = {
      ground: sample.onGround, speed: sample.groundSpeedMps * 3600 / 1852, agl: sample.aglM,
      altitude, gear: sample.gearHandle, vvi, enginesOff,
      landingLightsOn: sample.landingLightsOn,
      receivedAtMs: sample.receivedAtMs, simTimeSec: sample.simTimeSec,
    };
    const p = this.previous;
    this.previous = s;
    this.airborne ||= !s.ground;
    const triggered = [];
    for (const [id, rule] of this.rules) {
      if (this.fired.has(id)) continue;
      if ((rule.beforeOut && (this.out || this.airborne || boardingClosed)) ||
          (rule.beforeTakeoff && this.airborne) || (rule.inFlight && s.ground)) {
        // The moment has passed for this announcement, but the ones queued behind it
        // must still run: skipping it counts as completing it, once, never as a dead end.
        this.fired.add(id);
        this.completed.set(id, this.elapsed);
        continue;
      }
      if (rule.requires && !this.fired.has(rule.requires)) continue;
      if (rule.after) {
        if (!this.completed.has(rule.after) || this.elapsed - this.completed.get(rule.after) < rule.delay) continue;
      } else if (!this.due.has(id)) {
        if (!rule.when(s, p, this)) { this.held.delete(id); continue; }
        if (!this.held.has(id)) this.held.set(id, this.elapsed);
        if (this.elapsed - this.held.get(id) < (rule.hold ?? 0)) continue;
        this.due.set(id, this.elapsed + (rule.delay ?? 0));
      }
      if (this.elapsed < this.due.get(id)) continue;
      if (rule.requiresPlayback && !this.played.has(rule.requiresPlayback)) continue;
      this.fired.add(id);
      triggered.push(id);
    }
    return triggered;
  }
}
