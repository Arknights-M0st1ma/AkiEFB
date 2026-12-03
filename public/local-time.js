/** Convert the event instant in the airport's IANA zone, including date-specific DST. */
export function formatLocalTime(unixSeconds, timeZone) {
  if (!Number.isFinite(unixSeconds) || !timeZone) return '—';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(unixSeconds * 1000));
    return `${parts.find(p => p.type === 'hour').value}${parts.find(p => p.type === 'minute').value}L`;
  } catch {
    return '—';
  }
}
export function zoneOffset(unixSeconds,timeZone) {
  if(!Number.isFinite(unixSeconds) || !timeZone)return null;
  try {
    const name=new Intl.DateTimeFormat('en',{timeZone,timeZoneName:'longOffset'}).formatToParts(new Date(unixSeconds*1000)).find(p=>p.type==='timeZoneName').value;
    if(name==='GMT')return {minutes:0,label:'+0000'};
    const m=name.match(/^GMT([+-])(\d{2}):(\d{2})$/u);
    return m?{minutes:(Number(m[2])*60+Number(m[3]))*(m[1]==='-'?-1:1),label:`${m[1]}${m[2]}${m[3]}`}:null;
  }catch{return null;}
}
