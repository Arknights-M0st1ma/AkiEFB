const finite = Number.isFinite;
const hasDelta = entry => finite(entry?.timeSeconds) || finite(entry?.burn);
const isMarker = (fix, marker) => fix?.ident?.toUpperCase().replace('/', '') === marker;

// The dispatch deltas are whole-trip values. "From fix" is an optional
// approximation, prorated only over the planned TOC–TOD cruise interval.
function cruiseFraction(plan, fix) {
  const fixes = plan.planned.navlog ?? [];
  const start = fixes.find(row => isMarker(row, 'TOC'))?.timeTotalSeconds;
  const end = fixes.find(row => isMarker(row, 'TOD'))?.timeTotalSeconds;
  const at = fix?.timeTotalSeconds;
  if (![start, end, at].every(finite) || start < 0 || at < start || at >= end || fix.revisedLeg) return null;
  return (end - at) / (end - start);
}

export function stepBelow(plan, fix = null, fromFix = false) {
  if (!plan?.planned) return { message: 'Load a flight plan' };
  const { levelImpacts, weightUnit } = plan.planned;
  if (!levelImpacts) return { message: 'Reimport the SimBrief plan for level data' };
  if (!levelImpacts.some(hasDelta)) return { message: 'No lower levels in this OFP' };
  const scale = fromFix ? cruiseFraction(plan, fix) : 1;
  const altitude = fromFix ? fix?.altitudeFt : plan.flight?.cruiseAltitudeFt;
  if (scale == null || !finite(altitude) || altitude <= 0) {
    return { message: fromFix ? 'Select an OFP fix between TOC and TOD' : 'No planned cruise level' };
  }

  const levels = new Map(levelImpacts.map(entry => [entry.dropFt, entry]));
  const midpoint = !levels.has(1000) && hasDelta(levels.get(2000));
  const drops = new Set([1000, 2000, ...levelImpacts.filter(hasDelta).map(entry => entry.dropFt)]);
  const rows = [];
  for (const drop of [...drops].sort((a, b) => a - b)) {
    if (drop >= altitude) continue;
    const interpolate = drop === 1000 && midpoint;
    const impact = levels.get(interpolate ? 2000 : drop);
    const factor = scale * (interpolate ? 0.5 : 1);
    const scaled = value => finite(value) ? Math.sign(value) * Math.round(Math.abs(value) * factor) || 0 : null;
    rows.push({
      level: Math.round((altitude - drop) / 100),
      estimated: (fromFix || interpolate) && hasDelta(impact),
      seconds: scaled(impact?.timeSeconds),
      burn: ['kg', 'lb'].includes(weightUnit) ? scaled(impact?.burn) : null,
    });
  }
  if (!rows.some(row => finite(row.seconds) || finite(row.burn))) return { message: 'No comparison for this level' };
  return { level: Math.round(altitude / 100), unit: weightUnit, rows };
}

export function signedImpact(value, time = false) {
  if (!finite(value)) return '—';
  const n = Math.abs(value);
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return sign + (time ? Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0') : n.toLocaleString('en-US'));
}
