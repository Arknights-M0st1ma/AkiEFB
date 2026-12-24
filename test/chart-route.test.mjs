import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chartRouteQuery, readChartRoute } from '../src/navdata.mjs';
import { joinMapRoute } from '../public/chart-route.js';
import { replacedProcedureNames, terminalSelection } from '../public/clearance-procedures.js';

test('map route validates fixes and expands the permitted direction of an airway', t => {
  const directory = mkdtempSync(join(tmpdir(), 'akiefb-chart-route-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'navdata.sqlite');
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE metadata (airac_cycle, data_source);
    INSERT INTO metadata VALUES ('2611', 'NAVIGRAPH');
    CREATE TABLE airport (ident, icao, lonx, laty);
    INSERT INTO airport VALUES ('VHHH', 'VHHH', 114, 22);
    CREATE TABLE waypoint (waypoint_id, ident, lonx, laty);
    INSERT INTO waypoint VALUES (1,'A',115,22),(2,'B',116,22),(3,'MID',117,22),(4,'C',118,22),(5,'D',119,22);
    CREATE TABLE airway (airway_name, from_waypoint_id, to_waypoint_id, direction,
      from_laty, from_lonx, to_laty, to_lonx, airway_fragment_no, sequence_no);
    INSERT INTO airway VALUES ('Y1',2,3,'F',22,116,22,117,1,1),('Y1',3,4,'N',22,117,22,118,1,2);
  `);
  db.close();
  const query = route => chartRouteQuery(new URLSearchParams({ route, origin: 'vhhh', destination: 'RCKH' }));
  const read = route => readChartRoute(query(route), file);
  const fixes = route => read(route).points.map(p => [p.ident, p.viaAirway]);
  assert.deepEqual(fixes(' vhhh a dct b y1 c rckh '), [['A','DCT'],['B','DCT'],['MID','Y1'],['C','Y1']]);
  assert.deepEqual(fixes('A DCT B DCT D'), [['A','DCT'],['B','DCT'],['D','DCT']]);
  assert.deepEqual(fixes('DCT'), []);
  assert.match(read('C Y1 B').error, /does not connect/);
  assert.match(read('B Y1 D').error, /does not connect/);
  assert.match(read('B Y1').error, /exit waypoint/);
  assert.match(read('A DCT UNKNOWN').error, /Unrecognized.*UNKNOWN/);
  assert.match(read('A DCT DCT D').error, /DCT must/);
  assert.equal(query('A'.repeat(1201)), null);
  assert.equal(readChartRoute(query('A'), join(directory, 'missing.sqlite')).status, 'missing');
});

const fix = (ident, lon, info = {}) => ({ ident, lat: 22, lon, located: true, ...info });
const origin = fix('ORIG', 110, { airport: true });
const destination = fix('DEST', 120, { airport: true });
const dep = [fix('RW01', 110), fix('EXIT', 112)];
const arr = [fix('ENTRY', 118), fix('RW02', 120)];

test('a SID alone connects the departure exit directly to the destination on DCT routes', () => {
  const linked = joinMapRoute([origin, destination], dep);
  assert.deepEqual(linked.located.map(p => [p.ident, p.index, p.viaAirway]),
    [['EXIT', -1, null], ['DEST', 2, 'DCT']]);
  assert.deepEqual(linked.route.map(p => p.ident), ['RW01', 'EXIT', 'DEST']);
});

test('a STAR alone connects the origin directly to the arrival entry on DCT routes', () => {
  const linked = joinMapRoute([origin, destination], [], arr);
  assert.deepEqual(linked.located.map(p => [p.ident, p.index, p.viaAirway]),
    [['ORIG', 0, undefined], ['ENTRY', -1, 'DCT']]);
  assert.deepEqual(linked.route.map(p => p.ident), ['ORIG', 'ENTRY', 'RW02']);
});

test('DCT routes retain the opposite airport when replacing all planned legs on one side', () => {
  const base = [origin, fix('OLD', 115, { viaAirway: 'PROC1' }), destination];
  const planned = { departure: ['PROC1'], arrival: ['PROC1'] };
  assert.deepEqual(joinMapRoute(base, dep, [], planned).located.map(p => p.ident), ['EXIT', 'DEST']);
  assert.deepEqual(joinMapRoute(base, [], arr, planned).located.map(p => p.ident), ['ORIG', 'ENTRY']);
  assert.deepEqual(joinMapRoute([origin, destination], dep, arr).located.map(p => p.ident), ['EXIT', 'ENTRY']);
  assert.deepEqual(joinMapRoute([origin, destination], [dep[0]], arr, planned).located.map(p => p.ident), ['RW01', 'ENTRY']);
});

test('clearing a procedure with no replacement geometry retains both airports and the unmodified OFP', () => {
  const base = [origin, fix('OLDDEP', 111, { viaAirway: 'DEP1' }), fix('OLDTRANS', 112, { viaAirway: 'WEST' }),
    fix('KEEP', 114, { viaAirway: 'Y1' }), fix('OLDARR', 118, { viaAirway: 'ARR1' }),
    fix('OLDAPP', 119, { viaAirway: 'ILS Y' }), destination];
  const linked = joinMapRoute(base, [], [], { departure: ['DEP1', 'WEST'], arrival: ['ARR1', 'ILS Y'] });
  assert.deepEqual(linked.located.map(p => p.ident), ['ORIG', 'KEEP', 'DEST']);
  assert.deepEqual(linked.route.map(p => p.ident), ['ORIG', 'KEEP', 'DEST']);
  assert.equal(base.length, 7);
  assert.deepEqual(joinMapRoute(base).route.map(p => p.ident), base.map(p => p.ident));
});

test('DEP and ARR join the edited route, including airborne fixes without shared junctions', () => {
  const base = [origin, fix('MANUAL', 114), destination];
  const linked = joinMapRoute(base, dep, arr);
  assert.deepEqual(linked.located.map(p => [p.ident, Boolean(p.connector)]),
    [['EXIT', true], ['MANUAL', false], ['ENTRY', true]]);
  assert.deepEqual(linked.route.map(p => p.ident), ['RW01', 'EXIT', 'MANUAL', 'ENTRY', 'RW02']);
  const next = joinMapRoute(base, [...dep.slice(0, 1), fix('NEWEXIT', 113)], [fix('NEWENTRY', 117), arr[1]]);
  assert.deepEqual(next.located.map(p => p.ident), ['NEWEXIT', 'MANUAL', 'NEWENTRY']);
  assert.deepEqual(base.map(p => p.ident), ['ORIG', 'MANUAL', 'DEST']);
});

test('OFP procedure legs are replaced only at the edges, with shared fixes deduplicated', () => {
  const base = [origin, fix('OLDDEP', 111, { viaAirway: 'DEP1' }), dep[1],
    fix('KEEP', 115, { viaAirway: 'DEP1' }), arr[0], fix('OLDARR', 119, { viaAirway: 'ARR1' }), destination];
  const linked = joinMapRoute(base, dep, arr, { departure: ['DEP1'], arrival: ['ARR1'] });
  assert.deepEqual(linked.located.map(p => p.ident), ['EXIT', 'KEEP', 'ENTRY']);
  assert.deepEqual(linked.route.map(p => p.ident), ['RW01', 'EXIT', 'KEEP', 'ENTRY', 'RW02']);
  assert.deepEqual(joinMapRoute(base).located.map(p => p.ident), base.map(p => p.ident));
});

test('a runway and STAR change removes the whole filed approach and folds the shared transition once', () => {
  const flight = { destination: 'DEST', arrivalRunway: '09', star: 'OLD1', starTransition: 'WEST', arrivalApproach: 'ILS Y' };
  const entry = terminalSelection('arrival', { rwy: '27', star: 'NEW2', app: 'ILS 27' }, flight);
  const planned = { arrival: replacedProcedureNames(entry) };
  const base = [origin, fix('LOOP', 111, { viaAirway: 'OLD1' }), fix('ENRT', 113), fix('JOIN', 114),
    fix('OLD', 115, { viaAirway: 'WEST' }), fix('TURN', 116, { viaAirway: 'STAR' }),
    fix('FAF', 118, { viaAirway: 'ILS Y 09' }), fix('RW09', 119, { viaAirway: 'APP' }), destination];
  const next = [fix('ENRT', 113), fix('JOIN', 114), fix('ENTRY', 115), fix('BEND', 116),
    fix('IAF', 117), fix('FAF', 118), fix('RW27', 120)];
  const linked = joinMapRoute(base, [], next, planned);
  assert.deepEqual(linked.route.map(p => p.ident), ['ORIG', 'LOOP', 'ENRT', 'JOIN', 'ENTRY', 'BEND', 'IAF', 'FAF', 'RW27']);
  assert.deepEqual(linked.located.map(p => p.ident), ['ORIG', 'LOOP', 'ENRT']);
  assert.equal(base[7].ident, 'RW09');
});

test('a new SID folds only consecutive shared fixes, preserving a later fix with the same name', () => {
  const base = [origin, fix('RWY19', 110), fix('A', 111), fix('B', 112), fix('C', 113), fix('A', 111), destination];
  const sid = [fix('RW01', 110), fix('A', 111), fix('B', 112)];
  const linked = joinMapRoute(base, sid, [], { departure: ['SID'] });
  assert.deepEqual(linked.route.map(p => p.ident), ['RW01', 'A', 'B', 'C', 'A', 'DEST']);
  assert.deepEqual(linked.located.map(p => p.ident), ['B', 'C', 'A', 'DEST']);
});
