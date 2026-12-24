import assert from 'node:assert/strict';
import test from 'node:test';
import { planRouteCoords, renderLive } from '../public/live-ui.js';
import { predictCtrEntry } from '../public/vatsim-ctr-client.js';
import { navlogKey, navlogSignature } from '../public/navlog-model.js';
import { NavlogRecorder } from '../src/navlog.mjs';
import { withRouteSummary } from '../public/route-summary.js';

function fixture() {
  const plan = {
    flight: { airline: { callsign: 'TEST' }, origin: 'AAAA', originLatitude: 0, originLongitude: 0,
      destination: 'BBBB', destinationLatitude: 0, destinationLongitude: 3 },
    planned: {
      weightUnit: 'kg', weights: {}, fuel: { landing: 4200, alternate: 800, trip: 1800 },
      times: { offBlockUnix: 900, takeoffUnix: 1000, enrouteSeconds: 3600, taxiInSeconds: 300, onBlockUnix: 5000 },
      navlog: ['FIRST', 'NEXT', 'BBBB'].map((ident, i) => ({
        ident, latitude: 0, longitude: i + 1, distanceNm: 60, timeTotalSeconds: (i + 1) * 1200,
        fuelRemaining: 5400 - i * 600,
      })),
    },
  };
  const flightKey = navlogKey(plan);
  const snapshot = {
    flightId: 'test', timeSource: 'simulator',
    latest: { latitude: 0, longitude: 1.5, groundSpeedMps: 185.2, fuelKg: 5300, onGround: false },
    live: { flightKey, clockUnix: 2100, simulatorUnix: 2100, etaUnix: 4900, etaSource: 'SimBrief',
      distanceNm: 80, events: { off: { unix: 1000 } } },
    navlog: { flightKey, signature: navlogSignature(plan), records: {}, trendKgPerHour: 1800, targetIndex: 1,
      route: { skipped: { 0: { reason: 'direct' } }, direct: { targetIndex: 1 }, holdUntilIndex: 1 } },
  };
  return { plan, snapshot };
}

test('DASH/OTP derive gate ETA and delay from LOG touchdown without rewriting telemetry, events or OFP', () => {
  const { plan, snapshot } = fixture();
  const original = structuredClone({ plan, snapshot });
  const { live, routeEstimates: estimate } = withRouteSummary(plan, 'test', snapshot, true);
  assert.equal(Math.round(estimate.remainingNm), 90);
  assert.equal(Math.round(estimate.remainingSeconds), 1500);
  assert.equal(Math.round(estimate.efob), 4550);
  assert.equal(live.etaUnix, estimate.landingUnix + 300);
  assert.equal(Math.round(live.delaySeconds), 1100);
  assert.equal(live.distanceNm, 80);
  assert.equal(live.events, snapshot.live.events);
  assert.deepEqual({ plan, snapshot }, original);
});

test('display follows the effective procedure indices, then uses actual passage after the direct is complete', () => {
  const { plan, snapshot } = fixture();
  const recorder = new NavlogRecorder(plan);
  recorder.setRoute({ fixes: [{ ident: 'DEP', latitude: 0, longitude: .5 }] });
  function move(offset) {
    const sample = { ...snapshot.latest, longitude: 2 + offset * .002, fuelKg: 4950,
      simTimeSec: 100 + offset, receivedAtMs: (100 + offset) * 1000 };
    const simulatorUnix = 2500 + offset;
    recorder.update(sample, { simulatorUnix, realUnix: simulatorUnix });
    snapshot.latest = sample;
    snapshot.live.clockUnix = snapshot.live.simulatorUnix = simulatorUnix;
  }
  move(-2);
  recorder.directTo(2, snapshot.latest);
  snapshot.navlog = recorder.result();
  assert.equal(withRouteSummary(plan, 'test', snapshot, true).routeEstimates.rows[2].ident, 'NEXT');
  move(2);
  snapshot.navlog = recorder.result();
  assert.equal(snapshot.navlog.route.direct, null);
  assert.equal(snapshot.navlog.records[2].sensed.direct, true);
  const display = withRouteSummary(plan, 'test', snapshot, true);
  assert.equal(display.live.etaUnix, 2500 + 1200 + 300);
  assert.equal(display.routeEstimates.efob, 4350);
  assert.equal(plan.planned.navlog.length, 3);
});

test('resume, stale or invalid input, mismatched flights and ON/IN all bypass the display overlay', () => {
  const { plan, snapshot } = fixture();
  assert.equal(withRouteSummary(plan, 'test', snapshot, false), snapshot);
  assert.equal(withRouteSummary(plan, 'other', snapshot, true), snapshot);
  for (const change of [
    s => { s.navlog.route.direct = null; },
    s => {
      s.navlog.route = { skipped: { 0: { reason: 'bypassed' } }, holdUntilIndex: 1 };
      s.navlog.records[1] = { sensed: { simulatorUnix: 2050, fuelKg: 5400 } };
    },
    s => { s.navlog.signature = 'different'; },
    s => { s.navlog.flightKey = 'other'; },
    s => { s.live.flightKey = 'other'; },
    s => { s.latest.longitude = null; },
    s => { s.latest.onGround = true; },
    s => { s.latest.replay = true; },
    s => { s.live.events.on = { unix: 2050 }; },
    s => { s.live.events.in = { unix: 2100 }; },
  ]) {
    const input = structuredClone(snapshot);
    change(input);
    assert.equal(withRouteSummary(plan, 'test', input, true), input);
  }
});

test('no fabricated taxi time or gate forecast when speed or timing data is unavailable', () => {
  const { plan, snapshot } = fixture();
  delete plan.planned.times.taxiInSeconds;
  assert.equal(withRouteSummary(plan, 'test', snapshot, true).live, snapshot.live);
  Object.assign(plan.planned.times, { estimatedOnBlockUnix: 4900, estimatedLandingUnix: 4600 });
  assert.equal(Math.round(withRouteSummary(plan, 'test', snapshot, true).live.etaUnix), 3900);
  snapshot.latest.groundSpeedMps = 0;
  assert.equal(withRouteSummary(plan, 'test', snapshot, true).live, snapshot.live);
});

test('CTR predictor ignores a skipped sector on DIRECT but still probes the actual aircraft track', () => {
  const { plan, snapshot } = fixture();
  const [first, next] = plan.planned.navlog;
  first.longitude = next.longitude = 1.5;
  next.latitude = .5;
  snapshot.latest.trackDeg = 90;
  snapshot.navlog.signature = navlogSignature(plan);
  snapshot.navlog.route.skipped[1] = { reason: 'direct' };
  snapshot.navlog.route.direct.targetIndex = snapshot.navlog.targetIndex = 2;
  const sectors = [{ id: 'TEST', polygons: [[[1.4, .2], [1.6, .2], [1.6, .4], [1.4, .4]]] }];
  const predict = route => predictCtrEntry(snapshot.latest, sectors, route);
  assert.equal(predict(planRouteCoords(plan)).sector.id, 'TEST');
  const active = planRouteCoords(plan, withRouteSummary(plan, 'test', snapshot, true));
  assert.equal(predict(active), null);
  snapshot.latest.trackDeg = 0;
  assert.equal(predict(active).sector.id, 'TEST');
});

test('DASH restores planned fuel, distance and time after cancel without a page reload', t => {
  const previous = globalThis.document;
  const cells = new Map();
  const element = () => ({
    dataset: {}, style: { removeProperty() {} }, classList: { add() {} }, addEventListener() {},
    setAttribute() {}, removeAttribute() {}, replaceChildren() {}, append() {}, insertCell: element,
  });
  const cell = id => {
    if (!cells.has(id)) cells.set(id, element());
    return cells.get(id);
  };
  globalThis.document = { getElementById: cell, createElement: element, querySelector: element };
  t.after(() => {
    if (previous) globalThis.document = previous;
    else delete globalThis.document;
  });
  const { plan, snapshot } = fixture();
  snapshot.latest.paused = true; // No VATSIM subscription.
  snapshot.latest.fuelKg = 5330;
  renderLive(plan, withRouteSummary(plan, 'test', snapshot, true), true);
  assert.equal(cell('airport-efob').textContent, '4.6');
  assert.equal(cell('airport-alternate-efob').textContent, '3.8');
  assert.equal(cell('flight-status-dist').textContent, '90 NM');
  assert.match(cell('aircraft-eta').title, /EFB route/);
  snapshot.navlog.route = {};
  renderLive(plan, withRouteSummary(plan, 'test', snapshot, true), true);
  assert.equal(cell('airport-efob').textContent, '4.2');
  assert.equal(cell('airport-alternate-efob').textContent, '3.4');
  assert.equal(cell('flight-status-dist').textContent, '80 NM');
  assert.equal(cell('aircraft-eta').title, snapshot.live.etaSource);
});
