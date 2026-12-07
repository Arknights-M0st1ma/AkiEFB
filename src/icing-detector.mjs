// Objective environmental Icing Conditions detector based on standard FCOM meteorological criteria.
// Strictly evaluates environmental telemetry (OAT/SAT, TAT, cloud, precipitation, visibility, surface condition)
// without inspecting aircraft anti-ice switches or prescribing aircraft-specific procedures.

const finite = Number.isFinite;

export const ICING_ENTER_TEMP_C = 10.0;
export const ICING_CLEAR_TEMP_C = 10.5;
export const ICING_LOW_VIS_M = 1600;
export const ICING_CLEAR_VIS_M = 1750;
export const ICING_CONFIRM_SEC = 5;
export const ICING_CLEAR_SEC = 8;

// SimConnect AMBIENT PRECIP STATE bitmask values.
export const PRECIP_NONE = 2;
export const PRECIP_RAIN = 4;
export const PRECIP_SNOW = 8;

// SimConnect SURFACE CONDITION enum values (extended with optional slush = 4).
export const SURFACE_NORMAL = 0;
export const SURFACE_WET = 1;
export const SURFACE_ICY = 2;
export const SURFACE_SNOW = 3;
export const SURFACE_SLUSH = 4;

export function hasActivePrecip(precipState) {
  if (!finite(precipState)) return false;
  const mask = Math.trunc(precipState);
  return (mask & (PRECIP_RAIN | PRECIP_SNOW)) !== 0;
}

export function precipLabel(precipState) {
  if (!finite(precipState)) return null;
  const mask = Math.trunc(precipState);
  const rain = (mask & PRECIP_RAIN) !== 0;
  const snow = (mask & PRECIP_SNOW) !== 0;
  if (rain && snow) return 'RAIN/SNOW';
  if (snow) return 'SNOW';
  if (rain) return 'RAIN';
  return null;
}

export function isSurfaceContaminated(surfaceCondition) {
  return finite(surfaceCondition) && Math.trunc(surfaceCondition) >= SURFACE_WET;
}

export function surfaceConditionLabel(surfaceCondition) {
  if (!finite(surfaceCondition)) return null;
  switch (Math.trunc(surfaceCondition)) {
    case SURFACE_WET: return 'WET';
    case SURFACE_ICY: return 'ICE';
    case SURFACE_SNOW: return 'SNOW';
    case SURFACE_SLUSH: return 'SLUSH';
    default: return null;
  }
}

function roundTemp(value) {
  return finite(value) ? Math.round(value * 10) / 10 : null;
}

/**
 * Derive TAT (°C) from OAT (°C) and TAS (kt) via standard adiabatic ram-rise when a simulator
 * does not supply a dedicated TAT probe reading.
 */
export function resolveTatC(sample) {
  if (finite(sample?.tatC)) return sample.tatC;
  if (finite(sample?.oatC) && finite(sample?.trueAirspeedKt) && sample.trueAirspeedKt >= 0) {
    const tasMps = sample.trueAirspeedKt * 0.514444;
    return sample.oatC + (tasMps * tasMps) / (2 * 1004.5);
  }
  return null;
}

/**
 * Normalize raw simulator environmental fields into a clean objective structure.
 */
export function normalizeEnvironment(sample) {
  if (!sample || typeof sample !== 'object') {
    return {
      onGround: false,
      oatC: null,
      tatC: null,
      inCloud: false,
      precipState: null,
      precip: null,
      visibilityM: null,
      surfaceCondition: null,
      surface: null,
    };
  }
  const onGround = Boolean(sample.onGround);
  const oatC = finite(sample.oatC) ? sample.oatC : null;
  const tatC = resolveTatC(sample);
  const inCloud = sample.inCloud === true;
  const precipState = finite(sample.precipState) ? Math.trunc(sample.precipState) : null;
  const precip = precipLabel(precipState);
  const visibilityM = finite(sample.visibilityM) && sample.visibilityM >= 0 ? Math.round(sample.visibilityM) : null;
  const surfaceCondition = finite(sample.surfaceCondition) ? Math.trunc(sample.surfaceCondition) : null;
  const surface = surfaceConditionLabel(surfaceCondition);
  return { onGround, oatC, tatC, inCloud, precipState, precip, visibilityM, surfaceCondition, surface };
}

/**
 * Format a compact, strictly objective, non-prescriptive icing advisory string.
 * Examples:
 *   Ground: "ICING CONDITIONS · OAT 3°C · VIS 1200m" or "ICING CONDITIONS · OAT -1°C · SNOW"
 *   Flight: "ICING CONDITIONS · TAT -4°C · IN CLOUD"
 */
export function formatIcingSummary(state) {
  if (!state?.active) return null;
  const parts = ['ICING CONDITIONS'];
  if (state.phase === 'ground') {
    if (finite(state.oatC)) parts.push(`OAT ${Math.round(state.oatC)}°C`);
  } else {
    if (finite(state.tatC)) parts.push(`TAT ${Math.round(state.tatC)}°C`);
    else if (finite(state.oatC)) parts.push(`SAT ${Math.round(state.oatC)}°C`);
  }
  if (Array.isArray(state.reasons) && state.reasons.length) {
    parts.push(state.reasons.slice(0, 2).join(' · '));
  }
  return parts.join(' · ');
}

/**
 * Evaluate a single telemetry sample against objective meteorological icing criteria.
 * Uses hysteresis bounds when `active` is true to avoid flickering around threshold edges.
 */
export function evaluateIcingSample(sample, { active = false } = {}) {
  const env = normalizeEnvironment(sample);
  const tempLimit = active ? ICING_CLEAR_TEMP_C : ICING_ENTER_TEMP_C;
  const visLimit = active ? ICING_CLEAR_VIS_M : ICING_LOW_VIS_M;

  const tempMet = env.onGround
    ? (env.oatC != null && env.oatC <= tempLimit)
    : (env.tatC != null && env.tatC <= tempLimit);

  const precipActive = hasActivePrecip(env.precipState);
  const lowVis = env.visibilityM != null && env.visibilityM <= visLimit;
  const contaminated = env.onGround && isSurfaceContaminated(env.surfaceCondition);
  const moistureMet = env.onGround
    ? (env.inCloud || precipActive || lowVis || contaminated)
    : (env.inCloud || precipActive || lowVis);

  const reasons = [];
  if (env.onGround) {
    if (env.precip) reasons.push(env.precip);
    if (contaminated && env.surface && (!env.precip || !env.precip.includes(env.surface))) {
      reasons.push(env.surface);
    }
    if (env.inCloud) reasons.push('IN CLOUD');
    if (lowVis) reasons.push(`VIS ${env.visibilityM}m`);
  } else {
    if (env.inCloud) reasons.push('IN CLOUD');
    if (env.precip) reasons.push(env.precip);
    if (lowVis) reasons.push(`VIS ${env.visibilityM}m`);
  }

  return {
    env,
    tempMet,
    moistureMet,
    conditionMet: tempMet && moistureMet,
    reasons,
  };
}

/**
 * Debounced stateful environmental Icing Conditions detector.
 * Requires sustained icing conditions for `confirmSec` before activating,
 * and sustained clear conditions for `clearSec` (with hysteresis) before clearing.
 */
export class IcingDetector {
  constructor({ confirmSec = ICING_CONFIRM_SEC, clearSec = ICING_CLEAR_SEC } = {}) {
    this.confirmSec = confirmSec;
    this.clearSec = clearSec;
    this.reset();
  }

  reset() {
    this.active = false;
    this.enterElapsedSec = 0;
    this.clearElapsedSec = 0;
    this.previousTimeSec = null;
    this.prevConditionMet = null;
    this.latestEnv = normalizeEnvironment(null);
    this.activeReasons = [];
  }

  gap() {
    this.reset();
  }

  sampleTimeSec(sample) {
    if (finite(sample?.simTimeSec)) return sample.simTimeSec;
    if (finite(sample?.receivedAtMs)) return sample.receivedAtMs / 1000;
    return null;
  }

  update(sample) {
    if (!sample || typeof sample !== 'object') return this.result();
    const evaluation = evaluateIcingSample(sample, { active: this.active });
    this.latestEnv = evaluation.env;

    if (sample.paused || sample.replay) {
      this.previousTimeSec = this.sampleTimeSec(sample);
      return this.result();
    }

    const nowSec = this.sampleTimeSec(sample);
    let dt = 0;
    if (nowSec != null && this.previousTimeSec != null) {
      const rawDt = nowSec - this.previousTimeSec;
      if (rawDt >= 0 && rawDt <= 30) dt = rawDt;
    }
    this.previousTimeSec = nowSec;

    if (!this.active) {
      if (evaluation.conditionMet) {
        if (this.prevConditionMet === true) this.enterElapsedSec += dt;
        else this.enterElapsedSec = 0;
        if (this.enterElapsedSec >= this.confirmSec) {
          this.active = true;
          this.clearElapsedSec = 0;
          this.activeReasons = evaluation.reasons;
        }
      } else {
        this.enterElapsedSec = 0;
      }
    } else {
      if (evaluation.conditionMet) {
        this.clearElapsedSec = 0;
        if (evaluation.reasons.length) this.activeReasons = evaluation.reasons;
      } else {
        if (this.prevConditionMet === false) this.clearElapsedSec += dt;
        else this.clearElapsedSec = 0;
        if (this.clearElapsedSec >= this.clearSec) {
          this.active = false;
          this.enterElapsedSec = 0;
          this.clearElapsedSec = 0;
          this.activeReasons = [];
        }
      }
    }
    this.prevConditionMet = evaluation.conditionMet;
    return this.result();
  }

  result() {
    const env = this.latestEnv;
    const out = {
      active: this.active,
      phase: env.onGround ? 'ground' : 'flight',
      oatC: roundTemp(env.oatC),
      tatC: roundTemp(env.tatC),
      inCloud: env.inCloud,
      precipState: env.precipState,
      precip: env.precip,
      visibilityM: env.visibilityM,
      surfaceCondition: env.surfaceCondition,
      surface: env.surface,
      reasons: this.active ? [...this.activeReasons] : [],
      summary: null,
    };
    out.summary = formatIcingSummary(out);
    return out;
  }
}
