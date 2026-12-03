import test from 'node:test';
import assert from 'node:assert/strict';
import { waypointTimeZone,enrichNavlog } from '../src/navlog-metadata.mjs';
import { formatLocalTime } from '../public/local-time.js';
test('waypoint local time follows its location, date-specific DST and fractional offsets',()=>{
  assert.equal(waypointTimeZone(35.68,139.76),'Asia/Tokyo');
  const kathmandu=waypointTimeZone(27.717,85.324);
  assert.equal(formatLocalTime(Date.parse('2026-11-05T00:00Z')/1000,kathmandu),'0545L');
  const london=waypointTimeZone(51.5,-.12);
  assert.equal(formatLocalTime(Date.parse('2026-07-01T12:00Z')/1000,london),'1300L');
  assert.equal(formatLocalTime(Date.parse('2026-12-01T12:00Z')/1000,london),'1200L');
});
test('open ocean uses nautical zones while island-region zones retain their geographic date boundary',()=>{
  assert.equal(waypointTimeZone(0,-120),'Etc/GMT+8');
  assert.equal(formatLocalTime(Date.parse('2026-11-05T02:00Z')/1000,waypointTimeZone(0,-120)),'1800L');
  assert.equal(waypointTimeZone(0,-150),'Pacific/Kiritimati');
  assert.equal(waypointTimeZone(null,0),null);assert.equal(waypointTimeZone(91,0),null);
});
test('FIR labels preserve supplied membership and resolve names without inferring an airport FIR',()=>{
  const p={planned:{navlog:[{fir:'RJJJ',latitude:35.68,longitude:139.76},{fir:'WAAF',latitude:-5,longitude:120},{fir:'XXXX',latitude:0,longitude:0}]}};
  enrichNavlog(p);
  assert.equal(p.planned.navlog[0].firName,'FUKUOKA');assert.equal(p.planned.navlog[1].firName,'UJUNG PANDANG');
  assert.equal(p.planned.navlog[2].firName,null);assert.equal(p.planned.navlog[2].fir,'XXXX');
});
