import { strict as assert } from 'node:assert';
import test from 'node:test';
import { hideRunwayAlertBanner, renderLive } from '../public/live-ui.js';
import {
  RunwayIncursionTracker,
  buildAirportRunwayGeometry,
  evaluateRunwayApproach,
  resolveRunwayDesignator,
} from '../public/runway-alert.js';

const KT_TO_MPS = 1 / 1.9438444924406048;

// Synthetic airport at (50.0, 0.0) with an east-west runway 09L/27R:
// End 09L at x = -1500 m (west), End 27R at x = +1500 m (east), width = 60 m (halfWidth = 30 m).
const REF_LAT = 50.0;
const REF_LON = 0.0;
const COS_LAT = Math.cos((REF_LAT * Math.PI) / 180);
const metersToLatLon = (xM, yM) => ({
  lat: REF_LAT + yM / 111_320,
  lon: REF_LON + xM / (111_320 * COS_LAT),
});

function buildSampleGroundData({ withHolding = true } = {}) {
  const e09 = metersToLatLon(-1500, 0);
  const e27 = metersToLatLon(1500, 0);
  // Holding position south of 27R threshold (x = +1200 m, y = -75 m), east-west bar 40 m wide.
  const h0 = metersToLatLon(1180, -75);
  const h1 = metersToLatLon(1220, -75);
  return {
    icao: 'EGLL',
    status: 'ready',
    airport: { icao: 'EGLL', lat: REF_LAT, lon: REF_LON },
    runways: [
      {
        widthM: 60,
        ends: [
          { ident: '09L', lat: e09.lat, lon: e09.lon, displacedM: 0 },
          { ident: '27R', lat: e27.lat, lon: e27.lon, displacedM: 0 },
        ],
      },
    ],
    layout: withHolding
      ? {
        taxiwayholdingposition: [
          {
            g: { type: 'LineString', coordinates: [[h0.lon, h0.lat], [h1.lon, h1.lat]] },
            p: { idlin: 'A1' },
          },
        ],
      }
      : null,
  };
}

test('taxi samples retry unavailable airport data without flooding requests, then show a runway alert', async t => {
  const original = globalThis.document;
  const elements = new Map();
  const element = () => ({
    dataset: {}, style: { removeProperty() {} }, addEventListener() {}, setAttribute() {},
    removeAttribute() {}, replaceChildren() {}, append() {}, insertCell: () => ({}),
  });
  globalThis.document = {
    createElement: element, querySelector: element,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
  };
  t.after(() => {
    hideRunwayAlertBanner();
    if (original) globalThis.document = original;
    else delete globalThis.document;
  });
  let now = 100_000;
  t.mock.method(Date, 'now', () => now);
  const responses = [
    { ok: false, status: 503 },
    { ok: true, json: async () => ({ status: 'navdata-missing' }) },
    new Error('Bridge unavailable'),
    { ok: true, json: async () => buildSampleGroundData() },
  ];
  const attempts = responses.length;
  const fetchGround = t.mock.method(globalThis, 'fetch', async () => {
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  });
  const plan = {
    flight: { airline: { callsign: 'TEST' }, origin: 'EGLL', originLatitude: REF_LAT, originLongitude: REF_LON },
    planned: { times: { offBlockUnix: 0 }, fuel: {}, weights: {} },
  };
  const pos = metersToLatLon(1200, -105);
  const latest = { onGround: true, latitude: pos.lat, longitude: pos.lon, groundSpeedMps: 14 * KT_TO_MPS, trueHeadingDeg: 0 };
  const sample = async () => {
    renderLive(plan, { latest }, true);
    await new Promise(resolve => setImmediate(resolve));
  };
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await sample();
    assert.equal(fetchGround.mock.callCount(), attempt);
    now += 1000;
    await sample();
    assert.equal(fetchGround.mock.callCount(), attempt);
    assert.equal(elements.get('runway-alert-banner').hidden, attempt !== attempts);
    now += 4000;
  }
  assert.equal(elements.get('runway-alert-title').textContent, 'APPROACHING RWY 27R');
  await sample();
  assert.equal(fetchGround.mock.callCount(), attempts);
});

test('evaluateRunwayApproach enforces ground taxi speed bounds and airborne/paused exclusions', () => {
  const geom = buildAirportRunwayGeometry(buildSampleGroundData());
  const pos = metersToLatLon(1200, -90); // 60 m south of runway edge, heading north (000°) toward 27R

  // Parked / creeping <= 2 kt: excluded
  assert.equal(
    evaluateRunwayApproach({ onGround: true, latitude: pos.lat, longitude: pos.lon, groundSpeedMps: 1.8 * KT_TO_MPS, trueHeadingDeg: 0 }, geom),
    null,
  );
  // Takeoff roll / rollout >= 45 kt: excluded
  assert.equal(
    evaluateRunwayApproach({ onGround: true, latitude: pos.lat, longitude: pos.lon, groundSpeedMps: 50 * KT_TO_MPS, trueHeadingDeg: 0 }, geom),
    null,
  );
  // Airborne: excluded
  assert.equal(
    evaluateRunwayApproach({ onGround: false, latitude: pos.lat, longitude: pos.lon, groundSpeedMps: 15 * KT_TO_MPS, trueHeadingDeg: 0 }, geom),
    null,
  );
  // Paused / replay: excluded
  assert.equal(
    evaluateRunwayApproach({ onGround: true, paused: true, latitude: pos.lat, longitude: pos.lon, groundSpeedMps: 15 * KT_TO_MPS, trueHeadingDeg: 0 }, geom),
    null,
  );
  assert.equal(
    evaluateRunwayApproach({ onGround: true, replay: true, latitude: pos.lat, longitude: pos.lon, groundSpeedMps: 15 * KT_TO_MPS, trueHeadingDeg: 0 }, geom),
    null,
  );
});

test('evaluateRunwayApproach triggers approaching RWY 27R via holding position and resolves end vs midfield designators', () => {
  const geom = buildAirportRunwayGeometry(buildSampleGroundData({ withHolding: true }));

  // Approaching near 27R end from south, heading north (000°) at 14 kt
  const near27 = metersToLatLon(1200, -105);
  const hit27 = evaluateRunwayApproach({
    onGround: true,
    latitude: near27.lat,
    longitude: near27.lon,
    groundSpeedMps: 14 * KT_TO_MPS,
    trueHeadingDeg: 0,
  }, geom);
  assert.ok(hit27, 'Expected runway approach alert near holding position');
  assert.equal(hit27.designator, '27R');
  assert.equal(hit27.label, 'APPROACHING RWY 27R');
  assert.equal(hit27.source, 'holding-position');

  // Approaching near 09L end without holding position (pure runway boundary detection)
  const geomNoHold = buildAirportRunwayGeometry(buildSampleGroundData({ withHolding: false }));
  const near09 = metersToLatLon(-1200, 95); // 65 m north of edge, heading south (180°)
  const hit09 = evaluateRunwayApproach({
    onGround: true,
    latitude: near09.lat,
    longitude: near09.lon,
    groundSpeedMps: 12 * KT_TO_MPS,
    trueHeadingDeg: 180,
  }, geomNoHold);
  assert.ok(hit09);
  assert.equal(hit09.designator, '09L');
  assert.equal(hit09.label, 'APPROACHING RWY 09L');
  assert.equal(hit09.source, 'runway-boundary');

  // Midfield crossing resolves full pair designator 09L/27R
  const midfield = metersToLatLon(0, -90);
  const hitMid = evaluateRunwayApproach({
    onGround: true,
    latitude: midfield.lat,
    longitude: midfield.lon,
    groundSpeedMps: 12 * KT_TO_MPS,
    trueHeadingDeg: 0,
  }, geomNoHold);
  assert.ok(hitMid);
  assert.equal(hitMid.designator, '09L/27R');
  assert.equal(hitMid.label, 'APPROACHING RWY 09L/27R');
});

test('evaluateRunwayApproach ignores taxiing parallel, moving away, or already on runway pavement', () => {
  const geom = buildAirportRunwayGeometry(buildSampleGroundData({ withHolding: false }));

  // Parallel taxiway 70 m south of runway edge heading east (090°)
  const parallel = metersToLatLon(0, -100);
  assert.equal(
    evaluateRunwayApproach({ onGround: true, latitude: parallel.lat, longitude: parallel.lon, groundSpeedMps: 15 * KT_TO_MPS, trueHeadingDeg: 90 }, geom),
    null,
  );

  // Moving away (heading south 180° when south of runway)
  assert.equal(
    evaluateRunwayApproach({ onGround: true, latitude: parallel.lat, longitude: parallel.lon, groundSpeedMps: 15 * KT_TO_MPS, trueHeadingDeg: 180 }, geom),
    null,
  );

  // Already on the runway pavement (y = 0)
  const onRwy = metersToLatLon(200, 0);
  assert.equal(
    evaluateRunwayApproach({ onGround: true, latitude: onRwy.lat, longitude: onRwy.lon, groundSpeedMps: 20 * KT_TO_MPS, trueHeadingDeg: 90 }, geom),
    null,
  );
});

test('RunwayIncursionTracker enforces per-runway cooldown while holding short and re-arms after clearing', () => {
  const tracker = new RunwayIncursionTracker({ cooldownMs: 30_000, clearDistanceM: 140 });
  tracker.setGroundData(buildSampleGroundData({ withHolding: true }));

  const t0 = 1_000_000;
  const p1 = metersToLatLon(1200, -108);
  const p2 = metersToLatLon(1200, -100); // Moving north toward runway
  const p3 = metersToLatLon(1200, -92);  // Still approaching / creeping up to hold line

  assert.equal(tracker.observe({ onGround: true, latitude: p1.lat, longitude: p1.lon, groundSpeedMps: 12 * KT_TO_MPS, trueHeadingDeg: 0 }, t0)?.designator, '27R');
  // Second sample 2 seconds later while still holding short must be suppressed by cooldown/hysteresis.
  assert.equal(tracker.observe({ onGround: true, latitude: p2.lat, longitude: p2.lon, groundSpeedMps: 8 * KT_TO_MPS, trueHeadingDeg: 0 }, t0 + 2000), null);
  assert.equal(tracker.observe({ onGround: true, latitude: p3.lat, longitude: p3.lon, groundSpeedMps: 5 * KT_TO_MPS, trueHeadingDeg: 0 }, t0 + 4000), null);

  // Even after cooldown expires, if still parked/creeping inside buffer without clearing, stays suppressed.
  assert.equal(tracker.observe({ onGround: true, latitude: p3.lat, longitude: p3.lon, groundSpeedMps: 5 * KT_TO_MPS, trueHeadingDeg: 0 }, t0 + 35_000), null);

  // Move well clear (> 140 m from runway edge, i.e. y = -200 m -> 170 m from edge), then approach again after cooldown.
  const far = metersToLatLon(1200, -210);
  assert.equal(tracker.observe({ onGround: true, latitude: far.lat, longitude: far.lon, groundSpeedMps: 12 * KT_TO_MPS, trueHeadingDeg: 180 }, t0 + 40_000), null);

  const reapproach1 = metersToLatLon(1200, -105);
  const reapproach2 = metersToLatLon(1200, -98);
  // Seed lastPos, then approach moving north:
  const reAlert = tracker.observe({ onGround: true, latitude: reapproach1.lat, longitude: reapproach1.lon, groundSpeedMps: 12 * KT_TO_MPS, trueHeadingDeg: 0 }, t0 + 45_000)
    || tracker.observe({ onGround: true, latitude: reapproach2.lat, longitude: reapproach2.lon, groundSpeedMps: 12 * KT_TO_MPS, trueHeadingDeg: 0 }, t0 + 47_000);
  assert.ok(reAlert, 'Expected tracker to re-arm after clearing and cooldown expiry');
  assert.equal(reAlert.designator, '27R');
});

test('resolveRunwayDesignator handles single and paired runway identifiers', () => {
  const rwy = { end0: '04L', end1: '22R', lengthM: 3000 };
  assert.equal(resolveRunwayDesignator(rwy, 200), '04L');
  assert.equal(resolveRunwayDesignator(rwy, 1500), '04L/22R');
  assert.equal(resolveRunwayDesignator(rwy, 2700), '22R');
});
