import { navlogSignature } from '../public/navlog-model.js';
const fields=['windDirectionDeg','windSpeedKt','fir','timeTotalSeconds','timeLegSeconds','moraFt','trackMagDeg','groundSpeedKt','trueAirspeedKt','minimumFuel','name','type'];
export const needsPlanMetadata=plan=>(plan?.planned?.navlog ?? []).some(f=>Number.isFinite(f.latitude) && Number.isFinite(f.longitude) && (f.windDirectionDeg==null || f.windSpeedKt==null || !f.fir || f.timeTotalSeconds==null));
export function repairSamePlanMetadata(pinned,candidate) {
  if(!Number.isFinite(pinned.generatedUnix) || pinned.generatedUnix!==candidate?.generatedUnix || pinned.release!==candidate.release || pinned.flight.airline.callsign!==candidate.flight.airline.callsign || pinned.planned.times.offBlockUnix!==candidate.planned.times.offBlockUnix || pinned.planned.weightUnit!==candidate.planned.weightUnit || navlogSignature(pinned)!==navlogSignature(candidate))return false;
  let changed=false;
  pinned.planned.navlog.forEach((fix,i)=>{
    for(const field of fields)if((fix[field]==null || fix[field]==='') && candidate.planned.navlog[i][field]!=null){fix[field]=candidate.planned.navlog[i][field];changed=true;}
  });
  return changed;
}
