import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ICING_CONFIRM_SEC,
  ICING_CLEAR_SEC,
  PRECIP_NONE,
  PRECIP_RAIN,
  PRECIP_SNOW,
  SURFACE_NORMAL,
  SURFACE_WET,
  SURFACE_ICY,
  SURFACE_SNOW,
  SURFACE_SLUSH,
  evaluateIcingSample,
  formatIcingSummary,
  resolveTatC,
  IcingDetector,
} from '../src/icing-detector.mjs';
import { XPlaneService } from '../src/xplane.mjs';
import { formatIcingPill, formatIcingTooltip, formatIcingModalData, IcingAdvisoryState } from '../public/live-ui.js';

describe('evaluateIcingSample — objective meteorological criteria', () => {
  it('triggers on ground when OAT <= 10°C with low visibility, precip, cloud, or contaminated surface', () => {
    const lowVis = evaluateIcingSample({
      onGround: true, oatC: 3.0, tatC: 3.0, inCloud: false,
      precipState: PRECIP_NONE, visibilityM: 1200, surfaceCondition: SURFACE_NORMAL,
    });
    assert.equal(lowVis.conditionMet, true);
    assert.deepEqual(lowVis.reasons, ['VIS 1200m']);

    const snowSurface = evaluateIcingSample({
      onGround: true, oatC: -2.0, tatC: -2.0, inCloud: false,
      precipState: PRECIP_NONE, visibilityM: 9999, surfaceCondition: SURFACE_SNOW,
    });
    assert.equal(snowSurface.conditionMet, true);
    assert.deepEqual(snowSurface.reasons, ['SNOW']);

    const wetRamp = evaluateIcingSample({
      onGround: true, oatC: 4.0, inCloud: false,
      precipState: PRECIP_NONE, visibilityM: 8000, surfaceCondition: SURFACE_WET,
    });
    assert.equal(wetRamp.conditionMet, true);
    assert.deepEqual(wetRamp.reasons, ['WET']);

    const icyRamp = evaluateIcingSample({
      onGround: true, oatC: -5.0, inCloud: false,
      precipState: PRECIP_SNOW, visibilityM: 1000, surfaceCondition: SURFACE_ICY,
    });
    assert.equal(icyRamp.conditionMet, true);
    assert.deepEqual(icyRamp.reasons, ['SNOW', 'ICE', 'VIS 1000m']);

    const slushRamp = evaluateIcingSample({
      onGround: true, oatC: 1.0, inCloud: false,
      precipState: PRECIP_NONE, visibilityM: 5000, surfaceCondition: SURFACE_SLUSH,
    });
    assert.equal(slushRamp.conditionMet, true);
    assert.deepEqual(slushRamp.reasons, ['SLUSH']);
  });

  it('does NOT trigger on ground in cold dry clear air or warm wet conditions', () => {
    const coldDry = evaluateIcingSample({
      onGround: true, oatC: -12.0, tatC: -12.0, inCloud: false,
      precipState: PRECIP_NONE, visibilityM: 10000, surfaceCondition: SURFACE_NORMAL,
    });
    assert.equal(coldDry.conditionMet, false);

    const warmWet = evaluateIcingSample({
      onGround: true, oatC: 14.0, tatC: 14.0, inCloud: false,
      precipState: PRECIP_RAIN, visibilityM: 1000, surfaceCondition: SURFACE_WET,
    });
    assert.equal(warmWet.conditionMet, false);
  });

  it('triggers in flight when TAT <= 10°C with cloud, precip, or visibility <= 1600m', () => {
    const inCloud = evaluateIcingSample({
      onGround: false, oatC: -18.0, tatC: -4.0, inCloud: true,
      precipState: PRECIP_NONE, visibilityM: 20000, surfaceCondition: SURFACE_NORMAL,
    });
    assert.equal(inCloud.conditionMet, true);
    assert.deepEqual(inCloud.reasons, ['IN CLOUD']);

    const inRain = evaluateIcingSample({
      onGround: false, oatC: 1.0, tatC: 8.5, inCloud: false,
      precipState: PRECIP_RAIN, visibilityM: 4000,
    });
    assert.equal(inRain.conditionMet, true);
    assert.deepEqual(inRain.reasons, ['RAIN']);

    const lowVisAirborne = evaluateIcingSample({
      onGround: false, oatC: -2.0, tatC: 3.0, inCloud: false,
      precipState: PRECIP_NONE, visibilityM: 1500,
    });
    assert.equal(lowVisAirborne.conditionMet, true);
    assert.deepEqual(lowVisAirborne.reasons, ['VIS 1500m']);
  });

  it('excludes dry cold clear air, warm ram-rise TAT, and ground surface state when airborne', () => {
    // Classic high-altitude clear air: very cold TAT & OAT, no visible moisture.
    const clearCold = evaluateIcingSample({
      onGround: false, oatC: -52.0, tatC: -24.0, inCloud: false,
      precipState: PRECIP_NONE, visibilityM: 50000, surfaceCondition: SURFACE_SNOW,
    });
    assert.equal(clearCold.conditionMet, false);

    // High speed low altitude: OAT <= 10°C, inside cloud, but ram heating raises TAT > 10°C.
    const warmTat = evaluateIcingSample({
      onGround: false, oatC: 5.0, tatC: 13.5, inCloud: true,
      precipState: PRECIP_RAIN, visibilityM: 800,
    });
    assert.equal(warmTat.conditionMet, false);
  });

  it('derives TAT via adiabatic ram-rise fallback when tatC is not supplied', () => {
    // At 300 kt (~154.3 m/s), deltaT = 154.33^2 / 2009 ≈ +11.86°C.
    const tat = resolveTatC({ oatC: -10, trueAirspeedKt: 300 });
    assert.ok(tat > 1.5 && tat < 2.2, `expected ~1.86°C, got ${tat}`);
  });
});

describe('IcingDetector — hysteresis & anti-flicker debounce', () => {
  it('requires sustained confirmSec before activating and ignores brief cloud-edge blips', () => {
    const det = new IcingDetector({ confirmSec: ICING_CONFIRM_SEC, clearSec: ICING_CLEAR_SEC });
    const clear = t => ({ simTimeSec: t, onGround: false, oatC: -15, tatC: -4, inCloud: false, precipState: PRECIP_NONE, visibilityM: 25000 });
    const cloud = t => ({ simTimeSec: t, onGround: false, oatC: -15, tatC: -4, inCloud: true, precipState: PRECIP_NONE, visibilityM: 25000 });

    det.update(clear(10));
    // 3-second cloud-edge blip -> must NOT activate.
    for (let t = 11; t <= 14; t++) assert.equal(det.update(cloud(t)).active, false);
    // Back to clear resets confirm timer.
    assert.equal(det.update(clear(15)).active, false);

    // Now sustained cloud entry starting at t=20 -> confirms at t=25 (5s sustained).
    for (let t = 20; t <= 24; t++) assert.equal(det.update(cloud(t)).active, false);
    const active = det.update(cloud(25));
    assert.equal(active.active, true);
    assert.equal(active.phase, 'flight');
    assert.equal(active.summary, 'ICING CONDITIONS · TAT -4°C · IN CLOUD');
  });

  it('applies temperature hysteresis (>10.5°C) and clearSec debounce before deactivating', () => {
    const det = new IcingDetector({ confirmSec: 5, clearSec: 8 });
    const sample = (t, overrides = {}) => ({
      simTimeSec: t, onGround: false, oatC: -8, tatC: 9.8, inCloud: true,
      precipState: PRECIP_NONE, visibilityM: 20000, ...overrides,
    });

    for (let t = 0; t <= 5; t++) det.update(sample(t));
    assert.equal(det.result().active, true);

    // TAT drifts to 10.3°C (between 10.0 and 10.5 hysteresis band) -> stays active indefinitely.
    for (let t = 6; t <= 20; t++) {
      assert.equal(det.update(sample(t, { tatC: 10.3 })).active, true);
    }

    // Brief 4-second break out of cloud -> must NOT flicker off.
    for (let t = 21; t <= 25; t++) {
      assert.equal(det.update(sample(t, { inCloud: false })).active, true);
    }
    // Re-enter cloud -> clear timer resets.
    assert.equal(det.update(sample(26, { inCloud: true })).active, true);

    // Now leave cloud (or warm > 10.5°C) for full 8s -> clears at t=35 (27 + 8).
    for (let t = 27; t <= 34; t++) {
      assert.equal(det.update(sample(t, { tatC: 11.2, inCloud: false })).active, true);
    }
    const cleared = det.update(sample(35, { tatC: 11.2, inCloud: false }));
    assert.equal(cleared.active, false);
    assert.equal(cleared.summary, null);
  });

  it('holds state during pause/replay and resets on telemetry gap', () => {
    const det = new IcingDetector({ confirmSec: 5, clearSec: 8 });
    const cloud = t => ({ simTimeSec: t, onGround: false, oatC: -12, tatC: -3, inCloud: true, precipState: PRECIP_NONE, visibilityM: 10000 });
    for (let t = 0; t <= 5; t++) det.update(cloud(t));
    assert.equal(det.result().active, true);

    // Paused in clear air should NOT clear the advisory.
    det.update({ ...cloud(6), inCloud: false, paused: true });
    det.update({ ...cloud(30), inCloud: false, paused: true });
    assert.equal(det.result().active, true);

    // Connection gap resets cleanly.
    det.gap();
    assert.equal(det.result().active, false);
  });
});

describe('SimulatorService & neutral UI pill formatting', () => {
  it('propagates icing state through XPlaneService and formats strictly objective pill text', () => {
    const xp = new XPlaneService();
    const base = {
      simTimeSec: 100, zuluTimeSec: 1000, latitude: 35.5, longitude: 139.7, trueHeadingDeg: 340,
      onGround: true, paused: false, replay: false, groundSpeedMps: 0, trueAirspeedKt: 0,
      parkingBrake: 1, fuelKg: 10000, totalMassKg: 150000, receivedAtMs: Date.now(),
      oatC: 2.4, tatC: 2.4, inCloud: false, precipState: PRECIP_NONE, visibilityM: 1200, surfaceCondition: SURFACE_NORMAL,
    };
    for (let i = 0; i <= 5; i++) xp.accept({ ...base, simTimeSec: 100 + i });

    const { icing } = xp.state();
    assert.equal(icing.active, true);
    assert.equal(icing.phase, 'ground');
    assert.equal(formatIcingSummary(icing), 'ICING CONDITIONS · OAT 2°C · VIS 1200m');
    assert.equal(formatIcingPill(icing), 'ICING CONDITIONS · OAT 2°C · VIS 1200m');
    assert.match(formatIcingTooltip(icing), /Ground environmental icing conditions/);
    assert.doesNotMatch(formatIcingPill(icing), /anti-ice|turn on|switch/i);

    // In-flight pill includes objective TAT + SAT + visible moisture without prescriptive text.
    const flightPill = formatIcingPill({
      active: true, phase: 'flight', oatC: -22.3, tatC: -4.1, inCloud: true, reasons: ['IN CLOUD'],
    });
    assert.equal(flightPill, 'ICING CONDITIONS · TAT -4°C · SAT -22°C · IN CLOUD');
    assert.doesNotMatch(flightPill, /anti-ice|turn on|switch/i);

    const groundModal = formatIcingModalData({
      active: true, phase: 'ground', oatC: -2.0, tatC: -2.0, inCloud: false,
      precip: 'SNOW', visibilityM: 1200, surface: 'SNOW',
    });
    assert.equal(groundModal.phaseBadge, 'GROUND');
    assert.equal(groundModal.showSurface, true);
    assert.equal(groundModal.surfaceHighlighted, true);
    assert.match(groundModal.banner, /OAT ≤ 10°C/);
    assert.doesNotMatch(groundModal.banner, /anti-ice|turn on|switch/i);

    const flightModal = formatIcingModalData({
      active: true, phase: 'flight', oatC: -18.0, tatC: -4.0, inCloud: true,
      precip: null, visibilityM: 20000, surface: null,
    });
    assert.equal(flightModal.phaseBadge, 'IN FLIGHT');
    assert.equal(flightModal.showSurface, false);
    assert.equal(flightModal.moisture, 'IN CLOUD');
    assert.match(flightModal.banner, /TAT ≤ 10°C/);
  });

  it('triggers modal on false->true entry and phase transitions, and respects mute/settings toggles', () => {
    const state = new IcingAdvisoryState({ popupEnabled: true });
    assert.equal(state.observe(null, 'F1').shouldPopup, false);

    // Initial entry triggers modal once.
    assert.equal(state.observe({ active: true, phase: 'ground' }, 'F1').shouldPopup, true);
    // Subsequent steady ticks do NOT re-open modal.
    assert.equal(state.observe({ active: true, phase: 'ground' }, 'F1').shouldPopup, false);
    // Critical phase transition (ground -> flight) while active triggers modal.
    assert.equal(state.observe({ active: true, phase: 'flight' }, 'F1').shouldPopup, true);

    // Muting for this flight suppresses subsequent popups even on re-entry.
    state.setMutedForFlight(true);
    assert.equal(state.observe(null, 'F1').shouldPopup, false);
    assert.equal(state.observe({ active: true, phase: 'flight' }, 'F1').shouldPopup, false);

    // Loading a new flight resets per-flight mute automatically.
    assert.equal(state.observe(null, 'F2').shouldPopup, false);
    assert.equal(state.isMutedForFlight(), false);
    assert.equal(state.observe({ active: true, phase: 'flight' }, 'F2').shouldPopup, true);

    // Global settings toggle off suppresses popups across flights.
    state.setPopupEnabled(false);
    assert.equal(state.observe(null, 'F3').shouldPopup, false);
    assert.equal(state.observe({ active: true, phase: 'flight' }, 'F3').shouldPopup, false);
  });
});
