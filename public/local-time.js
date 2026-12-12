// Share formatters across LOG refreshes, but always evaluate the actual event instant for DST.
function zoneFormatter(locale, options) {
  const cache = new Map();
  return timeZone => {
    let formatter = cache.get(timeZone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone });
      if (cache.size >= 64) cache.delete(cache.keys().next().value);
      cache.set(timeZone, formatter);
    }
    return formatter;
  };
}
const localClock = zoneFormatter('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const localOffset = zoneFormatter('en', { timeZoneName: 'longOffset' });

/** Convert the event instant in the airport's IANA zone, including date-specific DST. */
export function formatLocalTime(unixSeconds, timeZone) {
  if (!Number.isFinite(unixSeconds) || !timeZone) return '—';
  try {
    const parts = localClock(timeZone).formatToParts(unixSeconds * 1000);
    return `${parts.find(p => p.type === 'hour').value}${parts.find(p => p.type === 'minute').value}L`;
  } catch {
    return '—';
  }
}
export function zoneOffset(unixSeconds,timeZone) {
  if(!Number.isFinite(unixSeconds) || !timeZone)return null;
  try {
    const name=localOffset(timeZone).formatToParts(unixSeconds*1000).find(p=>p.type==='timeZoneName').value;
    if(name==='GMT')return {minutes:0,label:'+0000'};
    const m=name.match(/^GMT([+-])(\d{2}):(\d{2})$/u);
    return m?{minutes:(Number(m[2])*60+Number(m[3]))*(m[1]==='-'?-1:1),label:`${m[1]}${m[2]}${m[3]}`}:null;
  }catch{return null;}
}
