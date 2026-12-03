import tzlookup from './vendor/tz-lookup.cjs';
import { readFile } from 'node:fs/promises';
const firNames=JSON.parse(await readFile(new URL('./fir-names.json',import.meta.url),'utf8'));
export function waypointTimeZone(latitude,longitude) {
  if(![latitude,longitude].every(Number.isFinite) || Math.abs(latitude)>90 || Math.abs(longitude)>180)return null;
  try {return tzlookup(latitude,longitude);}catch{return null;}
}
export function enrichNavlog(plan) {
  for(const fix of plan?.planned?.navlog ?? []) {
    fix.timeZone=waypointTimeZone(fix.latitude,fix.longitude);
    fix.firName=fix.fir?firNames[fix.fir] ?? null:null;
  }
  return plan;
}
