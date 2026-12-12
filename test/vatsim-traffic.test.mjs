import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createVatsimTraffic, parseVatsimPilots } from '../src/vatsim-traffic.mjs';
import {
  createTrafficPoller,
  createTrafficTracker,
  formatTrafficAltitude,
  formatTrafficLabel,
  isTrafficOnGround,
  trafficHeading,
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

test('aircraft codes fall back to the full flight plan, independent of equipment or wake category', () => {
  const type = flight_plan => parseVatsimPilots({ pilots: [{ ...sampleFeed.pilots[0], flight_plan }] }).pilots[0].aircraft;
  assert.equal(type({ aircraft_short: 'INVALID', aircraft_faa: '', aircraft: 'B77W/H-SDE2E3' }), 'B77W');
  assert.equal(type({ aircraft_faa: 'h/b789/l' }), 'B789');
  assert.equal(type({ aircraft_short: 'A21N', aircraft_faa: 'A320/L' }), 'A21N');
  assert.equal(type(null), '');
  assert.equal(trafficHeading(359.8), '000°');
  assert.equal(trafficHeading(110.234), '110°');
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
  assert.deepEqual(compact, { primary: 'AFL1700', aircraft: 'B77W', altitude: 'FL350', details: [] });
  const surfaceCompact = formatTrafficLabel({ ...pilot, groundspeed: 12, altitude: 80 });
  assert.deepEqual(surfaceCompact, { ...compact, altitude: null });

  const detailed = formatTrafficLabel(pilot, true);
  assert.equal(detailed.primary, 'AFL1700');
  assert.equal(detailed.aircraft, 'B77W');
  assert.equal(detailed.altitude, compact.altitude);
  assert.deepEqual(detailed.details, ['UUEE → UHWW', 'SQ 2410', '468kt · 082°']);
});

test('isTrafficOnGround detects parked/taxiing aircraft (including high-elevation airports) while preserving airborne traffic', () => {
  const pilots = [true, false].map(on_ground => ({ ...sampleFeed.pilots[0], on_ground, groundspeed: 100, altitude: 20 }));
  const [roll, liftoff] = parseVatsimPilots({ pilots }).pilots;
  assert.equal(isTrafficOnGround(roll), true);
  assert.equal(isTrafficOnGround(liftoff), false);
  assert.equal(isTrafficOnGround({ groundspeed: 15, altitude: 1200 }, { groundElevationFt: 23 }), false);
  assert.equal(isTrafficOnGround({ groundspeed: 44, altitude: 580 }), true);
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
  assert.equal(tracker.hasMotion(10_000), true);
  assert.equal(tracker.hasMotion(28_000), false);

  // After 10 seconds flying East at 480 kt, aircraft moves ~1.33 NM East (positive lon delta, ~same lat).
  const mid = tracker.sample(20_000)[0];
  assert.ok(mid.lon > 37.02 && mid.lon < 37.06, `expected smooth eastward progression, got lon=${mid.lon}`);
  assert.ok(Math.abs(mid.lat - 55.0) < 0.001);

  // Ingesting a new snapshot slightly offset blends smoothly at t=500ms instead of teleporting.
  tracker.ingest([{ ...base, lon: mid.lon + 0.01 }], 20_000);
  const blended = tracker.sample(20_500)[0];
  assert.ok(blended.lon > mid.lon && blended.lon < mid.lon + 0.015);
});

const feed = parseVatsimPilots(sampleFeed);
function trafficHarness(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: feed.updatedAt });
  const updates = [];
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json(feed));
  const poller = createTrafficPoller({
    getBounds: () => ({ west: -180, south: -85, east: 180, north: 85 }),
    onUpdate: (tracker, meta) => updates.push({ at: Date.now(), moving: tracker.hasMotion(), size: tracker.size, ...meta }),
  });
  t.after(() => poller.stop());
  poller.setActive(true);
  return {
    poller, updates, request,
    async tick(ms) { t.mock.timers.tick(ms); await nextTurn(); },
  };
}

test('stale traffic freezes, expires on the original deadline and recovers on a new 15s poll', async t => {
  const { poller, request, updates, tick } = trafficHarness(t);
  await nextTurn();
  assert.equal(updates.at(-1).moving, true);
  request.mock.mockImplementation(async () => Response.json({ ...feed, updatedAt: Date.now(), stale: true }));
  await tick(15_000);
  const frozen = poller.tracker.sample();
  assert.equal(poller.meta.stale, true);
  assert.equal(updates.at(-1).moving, false);
  assert.equal(poller.meta.updatedAt, feed.updatedAt);
  await tick(15_000);
  assert.deepEqual(poller.tracker.sample(), frozen);
  request.mock.mockImplementation(async () => Response.json(feed));
  await tick(15_000);
  assert.deepEqual(poller.tracker.sample(), frozen, 'duplicate feed does not restart motion');
  await tick(44_999);
  assert.equal(poller.tracker.size, 4);
  await tick(1);
  assert.equal(updates.at(-1).size, 0);
  assert.equal(poller.meta.count, 0);
  request.mock.mockImplementation(async () => Response.json({ ...feed, updatedAt: Date.now() }));
  await tick(15_000);
  assert.equal(updates.at(-1).moving, true);
  assert.equal(poller.tracker.size, 4);
  assert.equal(poller.meta.error, null);
  assert.equal(request.mock.callCount(), 8);
});

test('a stalled traffic fetch still stops map animation at 18s and clears targets at 90s', async t => {
  const { request, updates, tick } = trafficHarness(t);
  await nextTurn();
  await tick(15_000); // Same snapshot from a viewport or server cache.
  request.mock.mockImplementation(() => new Promise(() => {}));
  await tick(3_000);
  assert.equal(updates.at(-1).at, feed.updatedAt + 18_000);
  assert.equal(updates.at(-1).moving, false);
  assert.equal(updates.at(-1).size, 4);
  await tick(72_000);
  assert.equal(updates.at(-1).at, feed.updatedAt + 90_000);
  assert.equal(updates.at(-1).size, 0);
});

test('traffic failures clear the map, stale replies cannot repopulate it, and stop cancels pending work', async t => {
  const { poller, request, updates, tick } = trafficHarness(t);
  await nextTurn();
  request.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  await tick(15_000);
  assert.equal(poller.meta.error, 'HTTP 503');
  assert.equal(updates.at(-1).size, 0);
  assert.equal(updates.at(-1).moving, false);
  request.mock.mockImplementation(async () => Response.json({ ...feed, stale: true }));
  await tick(15_000);
  assert.equal(poller.tracker.size, 0);
  request.mock.mockImplementation(async () => Response.json({ ...feed, updatedAt: Date.now() }));
  await tick(15_000);
  assert.equal(poller.tracker.size, 4);
  request.mock.mockImplementation(async () => { throw new Error('offline'); });
  await poller.refreshNow();
  assert.equal(poller.meta.error, 'offline');
  assert.equal(poller.tracker.size, 0);

  const pending = Promise.withResolvers();
  request.mock.mockImplementationOnce(() => pending.promise);
  const older = poller.refreshNow();
  request.mock.mockImplementation(async () => Response.json({ ...feed, updatedAt: Date.now() }));
  await poller.refreshNow();
  pending.resolve(Response.json({ ...feed, pilots: [] }));
  await older;
  assert.equal(poller.tracker.size, 4, 'superseded replies must not overwrite the new view');
  poller.scheduleViewportRefresh();
  poller.setActive(false);
  const count = request.mock.callCount(), notifications = updates.length;
  await tick(120_000);
  assert.equal(request.mock.callCount(), count);
  assert.equal(updates.length, notifications);
  assert.equal(poller.tracker.size, 0);
});
