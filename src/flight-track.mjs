import { distanceNm } from './efficiency.mjs';

export const MAX_TRACK_POINTS = 6000;
const ON_GROUND_MIN_DIST_NM = 0.015; // ~28 m for crisp taxiway trails
const ON_GROUND_TURN_DEG = 8;
const ON_GROUND_TURN_MIN_DIST_NM = 0.005; // ~9 m for smooth taxiway corners
const LOW_ALT_MIN_DIST_NM = 0.25;
const ENROUTE_MIN_DIST_NM = 1.0;
const TURN_HEADING_DEG = 5;
const TURN_MIN_DIST_NM = 0.05;
const JUMP_BREAK_NM = 10;
const LOW_ALT_AGL_M = 915; // ~3,000 ft AGL

const finite = Number.isFinite;
const round5 = value => Math.round(value * 1e5) / 1e5;

function validCoord(lon, lat) {
  return finite(lon) && finite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

function headingDelta(a, b) {
  if (!finite(a) || !finite(b)) return 0;
  return Math.abs(((a - b + 540) % 360) - 180);
}

export class FlightTrack {
  constructor(flightKey = null) {
    this.flightKey = flightKey;
    this.segments = [];
    this.pointCount = 0;
    this.version = 1;
    this.seq = 0;
    this.lastPoint = null;
    this.lastHeading = null;
    this.lastWasBreak = false;
    this.needBreak = false;
  }

  breakSegment() {
    if (this.lastPoint) this.needBreak = true;
  }

  clear() {
    this.segments = [];
    this.pointCount = 0;
    this.lastPoint = null;
    this.lastHeading = null;
    this.lastWasBreak = false;
    this.needBreak = false;
    this.version += 1;
    this.seq = 0;
  }

  reset(flightKey = null) {
    this.flightKey = flightKey;
    this.clear();
  }

  enforceCap() {
    while (this.pointCount > MAX_TRACK_POINTS && this.segments.length > 0) {
      const first = this.segments[0];
      if (first.length > 1) {
        first.shift();
        this.pointCount -= 1;
      } else {
        this.segments.shift();
        this.pointCount -= first.length;
      }
    }
  }

  record(sample) {
    if (!sample || typeof sample !== 'object') return null;
    if (sample.paused || sample.replay) {
      this.breakSegment();
      return null;
    }
    const rawLat = sample.latitude;
    const rawLon = sample.longitude;
    if (!validCoord(rawLon, rawLat)) return null;

    const lon = round5(rawLon);
    const lat = round5(rawLat);
    const heading = finite(sample.trueHeadingDeg) ? ((sample.trueHeadingDeg % 360) + 360) % 360 : null;

    if (!this.lastPoint || this.needBreak) {
      this.segments.push([[lon, lat]]);
      this.pointCount += 1;
      this.lastPoint = { lon, lat };
      this.lastHeading = heading;
      this.needBreak = false;
      this.lastWasBreak = true;
      this.seq += 1;
      this.enforceCap();
      return { segmentBreak: true, point: [lon, lat], version: this.version, seq: this.seq };
    }

    const dist = distanceNm(this.lastPoint.lat, this.lastPoint.lon, lat, lon);
    if (dist > JUMP_BREAK_NM) {
      this.segments.push([[lon, lat]]);
      this.pointCount += 1;
      this.lastPoint = { lon, lat };
      this.lastHeading = heading;
      this.lastWasBreak = true;
      this.seq += 1;
      this.enforceCap();
      return { segmentBreak: true, point: [lon, lat], version: this.version, seq: this.seq };
    }

    const onGround = Boolean(sample.onGround);
    const lowAlt = !onGround && finite(sample.aglM) && sample.aglM < LOW_ALT_AGL_M;
    const minDist = onGround ? ON_GROUND_MIN_DIST_NM : lowAlt ? LOW_ALT_MIN_DIST_NM : ENROUTE_MIN_DIST_NM;
    const turnAngle = onGround ? ON_GROUND_TURN_DEG : TURN_HEADING_DEG;
    const turnDist = onGround ? ON_GROUND_TURN_MIN_DIST_NM : TURN_MIN_DIST_NM;
    const turned = headingDelta(heading, this.lastHeading) >= turnAngle && dist >= turnDist;
    if (dist < minDist && !turned) return null;

    if (this.segments.length === 0) this.segments.push([]);
    this.segments.at(-1).push([lon, lat]);
    this.pointCount += 1;
    this.lastPoint = { lon, lat };
    this.lastHeading = heading;
    this.lastWasBreak = false;
    this.seq += 1;
    this.enforceCap();
    return { segmentBreak: false, point: [lon, lat], version: this.version, seq: this.seq };
  }

  summary() {
    return {
      version: this.version,
      count: this.pointCount,
      seq: this.seq,
      last: this.lastPoint ? [this.lastPoint.lon, this.lastPoint.lat] : null,
      break: this.lastWasBreak,
    };
  }

  serialize() {
    return {
      flightKey: this.flightKey,
      segments: this.segments.map(segment => segment.map(([lon, lat]) => [lon, lat])),
    };
  }

  restore(saved) {
    this.segments = [];
    this.pointCount = 0;
    this.lastPoint = null;
    this.lastHeading = null;
    this.lastWasBreak = false;
    this.needBreak = false;
    if (saved && typeof saved === 'object') {
      if (typeof saved.flightKey === 'string' || saved.flightKey === null) {
        this.flightKey = saved.flightKey;
      }
      if (Array.isArray(saved.segments)) {
        for (const seg of saved.segments) {
          if (!Array.isArray(seg)) continue;
          const clean = [];
          for (const pt of seg) {
            if (Array.isArray(pt) && pt.length >= 2 && validCoord(pt[0], pt[1])) {
              clean.push([round5(pt[0]), round5(pt[1])]);
            }
          }
          if (clean.length > 0) {
            this.segments.push(clean);
            this.pointCount += clean.length;
          }
        }
        this.enforceCap();
        const tailSeg = this.segments.at(-1);
        const tail = tailSeg?.at(-1);
        if (tail) this.lastPoint = { lon: tail[0], lat: tail[1] };
      }
    }
    this.version += 1;
    this.seq = this.pointCount;
  }
}
