const number = value => Number.isFinite(value) ? value : null;
const flag = value => typeof value === 'boolean' ? value : null;

// Keep only detector inputs and state changes. No positions, absolute times, identifiers or plan.
export function detectionFrame({ latest: s, live }, fresh) {
  const d = live?.detection;
  if (!d) return null;
  const recorded = ['out', 'off', 'on', 'in'].map(key => {
    if (live.events?.[key]?.source === 'manual') return key + ':manual';
    return live.autoAvailable?.[key] ? key : null;
  }).filter(Boolean);
  return {
    state: d.state, reason: fresh ? d.reason : 'Waiting for live telemetry', recorded,
    onGround: flag(s?.onGround), paused: flag(s?.paused), replay: flag(s?.replay),
    groundSpeedMps: number(s?.groundSpeedMps), parkingBrake: number(s?.parkingBrake),
    outDisplacementM: number(d.outDisplacementM),
    beaconLightsOn: flag(s?.beaconLightsOn),
    engineN1: s?.engineN1?.map(number) ?? null,
    engineRunning: s?.engineRunning?.map(x => flag(x) ?? number(x)) ?? null,
  };
}

export function createDetectionLog() {
  const entries = [];
  let first, previous;
  return {
    entries,
    observe(snapshot, fresh, now) {
      const frame = detectionFrame(snapshot, fresh);
      if (!frame) return;
      const signature = [frame.state, frame.reason, ...frame.recorded].join('|');
      if (signature === previous) return;
      previous = signature;
      first ??= now;
      entries.push({ elapsedMs: Math.round(now - first), ...frame });
      if (entries.length > 120) entries.shift();
      return frame.reason;
    },
  };
}
