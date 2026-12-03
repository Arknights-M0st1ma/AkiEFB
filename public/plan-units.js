/** Restore saved copies converted during the now-retracted kg-only change. */
export function restorePlanUnits(plan) {
  if (plan?.planned?.weightUnit !== 'kg' || plan.planned.sourceWeightUnit !== 'lb') return plan;
  const p=structuredClone(plan),lb=v=>Number.isFinite(v)?v/.45359237:v;
  p.planned.weightUnit='lb';delete p.planned.sourceWeightUnit;
  for(const group of ['fuel','weights'])for(const k of Object.keys(p.planned[group] ?? {}))p.planned[group][k]=lb(p.planned[group][k]);
  for(const fix of p.planned.navlog ?? [])fix.fuelRemaining=lb(fix.fuelRemaining);
  for(const k of ['cargo','averageFuelFlow'])if(p.flight)p.flight[k]=lb(p.flight[k]);
  return p;
}
