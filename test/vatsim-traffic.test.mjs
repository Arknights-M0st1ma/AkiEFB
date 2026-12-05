import assert from 'node:assert/strict';
import test from 'node:test';
import { createVatsimTraffic, parseVatsimPilots } from '../src/vatsim-traffic.mjs';
import {
  createTrafficTracker,
  formatTrafficAltitude,
  formatTrafficLabel,
  isTrafficOnGround,
} from '../public/vatsim-client.js';

const sampleFeed = {
  general: { update_timestamp: '2026-12-05T15:00:00Z' },
  pilots: [
    {
      cid: 1234567,
      name: 'Ivan Petrov',
      callsign: 'AFL1700',
      latitude: 55.972,
      longitude: 37.414,
      altitude: 35000,
      groundspeed: 468,
      heading: 82,
      transponder: '2410',
      last_updated: '2026-12-05T15:00:00Z',
      flight_plan: {
        flight_rules: 'I',
        aircraft_short: 'B77W',
        departure: 'UUEE',
        arrival: 'UHWW',
        alternate: 'UHSS',
        altitude: '35000',
        route: 'DCT ARBOL G358',
      },
    },
    {
      cid: 7654321,
      name: 'Kenji Sato',
      callsign: 'JAL44',
      latitude: 55.965,
      longitude: 37.405,
      altitude: 3520,
      groundspeed: 190,
      heading: 245,
      transponder: '4201',
      flight_plan: {
        flight_rules: 'I',
        aircraft_faa: 'H/B789/L',
        departure: 'EGLL',
        arrival: 'RJTT',
        altitude: '37000',
      },
    },
    {
      cid: 9990001,
      name: 'Pacific Flyer',
      callsign: 'ANA10',
      latitude: 35.55,
      longitude: 179.6,
      altitude: 39000,
      groundspeed: 495,
      heading: 90,
      transponder: '2000',
      flight_plan: { aircraft_short: 'B789', departure: 'RJTT', arrival: 'KSEA' },
    },
    {
      cid: 9990002,
      name: 'Dateline Flyer',
      callsign: 'UAL838',
      latitude: 35.55,
      longitude: -179.5,
      altitude: 38000,
      groundspeed: 480,
      heading: 270,
      transponder: '2100',
      flight_plan: { aircraft_short: 'B772', departure: 'KSFO', arrival: 'RJTT' },
    },
  ],
};

test('parseVatsimPilots normalizes aircraft types, coordinates, and flight plan fields', () => {
  const { pilots, updatedAt } = parseVatsimPilots(sampleFeed);
  assert.equal(updatedAt, Date.parse('2026-12-05T15:00:00Z'));
  assert.equal(pilots.length, 4);
  assert.equal(pilots[0].aircraft, 'B77W');
  assert.equal(pilots[0].departure, 'UUEE');
  assert.equal(pilots[0].arrival, 'UHWW');
  assert.equal(pilots[1].aircraft, 'B789');
});

test('createVatsimTraffic caches 15s, filters by bbox & antimeridian, and filters self by CID or callsign fallback', async () => {
  let fetches = 0;
  let clock = 1_000_000;
  const service = createVatsimTraffic({
    now: () => clock,
    ttlMs: 15_000,
    fetcher: async () => {
      fetches++;
      return Response.json(sampleFeed);
    },
  });

  // Self-filter by VATSIM CID excludes AFL1700 even if callsign differs.
  const byCid = await service.query({
    west: 36, south: 55, east: 38, north: 57,
    excludeCid: '1234567',
    excludeCallsign: 'JAL44',
  });
  assert.equal(fetches, 1);
  assert.equal(byCid.selfFilter, 'cid');
  assert.deepEqual(byCid.pilots.map(p => p.callsign), ['JAL44']);

  // Second call within 15s reuses cached snapshot (zero extra upstream fetches).
  // When CID is blank, falls back to filtering out active OFP callsign.
  const byCallsign = await service.query({
    west: 36, south: 55, east: 38, north: 57,
    excludeCid: '',
    excludeCallsign: 'afl1700',
  });
  assert.equal(fetches, 1);
  assert.equal(byCallsign.selfFilter, 'callsign');
  assert.deepEqual(byCallsign.pilots.map(p => p.callsign), ['JAL44']);

  // Antimeridian-crossing bbox (178E .. -178W) captures both ANA10 and UAL838.
  const pacific = await service.query({ west: 178, south: 34, east: -178, north: 37 });
  assert.deepEqual(pacific.pilots.map(p => p.callsign).sort(), ['ANA10', 'UAL838']);

  // Advancing clock past 15s triggers a fresh upstream fetch.
  clock += 16_000;
  await service.query({ west: 36, south: 55, east: 38, north: 57 });
  assert.equal(fetches, 2);
});

test('formatTrafficAltitude and formatTrafficLabel switch cleanly between Compact and Detailed modes', () => {
  assert.equal(formatTrafficAltitude(35000), 'FL350');
  assert.equal(formatTrafficAltitude(3520), '3500ft');
  assert.equal(formatTrafficAltitude(630), '630ft');

  const pilot = parseVatsimPilots(sampleFeed).pilots[0];
  const compact = formatTrafficLabel(pilot, false);
  assert.deepEqual(compact, { primary: 'AFL1700', details: ['FL350'] });

  // Airport Map (surface) compact mode displays Callsign only (no altitude line).
  const surfaceCompact = formatTrafficLabel(pilot, false, { surface: true });
  assert.deepEqual(surfaceCompact, { primary: 'AFL1700', details: [] });

  const detailed = formatTrafficLabel(pilot, true);
  assert.equal(detailed.primary, 'AFL1700');
  assert.deepEqual(detailed.details, ['FL350 · B77W · 468kt · 082°', 'UUEE → UHWW · SQ 2410']);

  // Detailed mode still reveals full telemetry on Airport Map when explicitly toggled.
  const surfaceDetailed = formatTrafficLabel(pilot, true, { surface: true });
  assert.deepEqual(surfaceDetailed, detailed);
});

test('isTrafficOnGround detects parked/taxiing aircraft (including high-elevation airports) while preserving airborne traffic', () => {
  assert.equal(isTrafficOnGround({ groundspeed: 0, altitude: 85 }), true);
  assert.equal(isTrafficOnGround({ groundspeed: 18, altitude: 5434 }), true);
  assert.equal(isTrafficOnGround({ groundspeed: 38, altitude: 630 }), true);
  assert.equal(isTrafficOnGround({ groundspeed: 44, altitude: 580 }, { groundElevationFt: 630 }), true);
  assert.equal(isTrafficOnGround({ groundspeed: 145, altitude: 900 }), false);
  assert.equal(isTrafficOnGround({ groundspeed: 468, altitude: 35000 }), false);
  assert.equal(isTrafficOnGround({ groundspeed: 0, altitude: 35000 }), false);
});

test('createTrafficTracker smoothly dead-reckons moving aircraft and eases across snapshot updates', () => {
  const tracker = createTrafficTracker({ blendMs: 1000, maxExtrapolateSec: 18 });
  const base = { cid: 1, callsign: 'AFL1700', lat: 55.0, lon: 37.0, altitude: 35000, groundspeed: 480, heading: 90 };
  tracker.ingest([base], 10_000);
  assert.equal(tracker.hasMotion(), true);

  // After 10 seconds flying East at 480 kt, aircraft moves ~1.33 NM East (positive lon delta, ~same lat).
  const mid = tracker.sample(20_000)[0];
  assert.ok(mid.lon > 37.02 && mid.lon < 37.06, `expected smooth eastward progression, got lon=${mid.lon}`);
  assert.ok(Math.abs(mid.lat - 55.0) < 0.001);

  // Ingesting a new snapshot slightly offset blends smoothly at t=500ms instead of teleporting.
  tracker.ingest([{ ...base, lon: mid.lon + 0.01 }], 20_000);
  const blended = tracker.sample(20_500)[0];
  assert.ok(blended.lon > mid.lon && blended.lon < mid.lon + 0.015);
});
