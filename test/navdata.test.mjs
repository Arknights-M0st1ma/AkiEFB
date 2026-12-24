import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { resolveArrival, resolveDeparture } from '../src/navlog-procedures.mjs';
import { collectProcedureGeometry, exactApproachVia } from '../public/procedure-map.js';
import {
  chartProcedureQuery, chartQuery, chartRouteQuery, procedurePreviewQuery,
  readAirportNavdata, readArrivalNavdata, readChartNavdata, readChartProcedures, readProcedureCatalog,
} from '../src/navdata.mjs';

test('chart reads both sides of the dateline and separates high from low airways', t => {
  const folder = mkdtempSync(join(tmpdir(), 'akiefb-chart-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'navdata.sqlite');
  const params = new URLSearchParams({ west: '175', east: '185', south: '20', north: '30', layers: 'high,low,airspace' });
  const query = chartQuery(params);
  assert.equal(readChartNavdata(query, path).status, 'missing');
  params.set('layers', 'airport');
  assert.equal(chartQuery(params), null);
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE metadata (airac_cycle, data_source);
      INSERT INTO metadata VALUES ('2611', 'JEPPESEN');
      CREATE TABLE airway (airway_name, airway_type, left_lonx, right_lonx, bottom_laty, top_laty, from_lonx, from_laty, to_lonx, to_laty);
      INSERT INTO airway VALUES
        ('J1', 'J', 178, -178, 22, 23, 178, 22, -178, 23),
        ('V1', 'V', -179, -176, 24, 25, -179, 24, -176, 25),
        ('Y1', 'B', 176, 177, 24, 26, 176, 24, 177, 26),
        ('J2', 'J', 20, 30, 22, 24, 20, 22, 30, 24);
      CREATE TABLE boundary (name, type, min_lonx, max_lonx, min_laty, max_laty, geometry);
      CREATE TABLE airport (icao, ident, lonx, laty, is_closed, longest_runway_length);
      INSERT INTO airport VALUES ('WEST', 'W1', 178, 22, 0, 9000), (NULL, 'EAST', -178, 22, NULL, 5000),
        ('SHUT', 'S1', -179, 22, 1, 8000), ('AWAY', 'A1', 35, 22, 0, 10000);
    `);
    const ring = [[179, 20], [-179, 21], [179, 22]];
    const geometry = Buffer.alloc(4 + ring.length * 8);
    geometry.writeUInt32BE(ring.length);
    ring.flat().forEach((coordinate, index) => geometry.writeFloatBE(coordinate, 4 + index * 4));
    const insert = db.prepare("INSERT INTO boundary VALUES (?, 'CE', 179, -179, 20, 22, ?)");
    insert.run('TEST TMA', geometry);
    insert.run('BROKEN CTR', Buffer.alloc(24));
    insert.run('CLASS E', geometry);
    const chart = readChartNavdata(query, path);
    assert.deepEqual(chart.layers.high.map(row => row[0]).sort(), ['J1', 'Y1']);
    assert.deepEqual(chart.layers.low.map(row => row[0]).sort(), ['V1', 'Y1']);
    assert.deepEqual(chart.layers.airspace, [['TEST TMA', 'CE', ring]]);
    const add = db.prepare('INSERT INTO boundary VALUES (?, ?, 179, -179, 20, 22, ?)');
    add.run('TEST FIR', 'FIR', geometry);
    add.run('TEST (FIR)', 'C', geometry);
    add.run('TEST CTA', 'C', geometry);
    add.run('TEST CTA TESTAR01', 'C', geometry);
    add.run('TEST CTR', 'CD', geometry);
    const areas = readChartNavdata({ ...query, layers: ['fir', 'acc', 'tma', 'ctr'] }, path).layers;
    assert.deepEqual(Object.fromEntries(Object.entries(areas).map(([name, rows]) => [name, rows.map(row => row[0])])),
      { fir: ['TEST FIR'], acc: ['TEST CTA'], tma: ['TEST TMA'], ctr: ['TEST CTR'] });
    assert.deepEqual(readChartNavdata({ ...query, layers: ['airports'] }, path).layers.airports, [
      ['WEST', [178, 22]], ['EAST', [-178, 22]],
    ]);
  } finally {
    db.close();
  }
});

test('airport lists include actual SID exits and STAR entries without guessing past vectors or missing fixes', t => {
  const folder = mkdtempSync(join(tmpdir(), 'akiefb-procedure-ends-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'navdata.sqlite');
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE metadata (airac_cycle, data_source);
    INSERT INTO metadata VALUES ('2611', 'NAVIGRAPH');
    CREATE TABLE airport (airport_id, ident, icao, altitude, transition_altitude, transition_level, mag_var);
    INSERT INTO airport VALUES (1, 'TEST', 'TEST', 10, 3000, 40, 0);
    CREATE TABLE runway (airport_id, primary_end_id, secondary_end_id, length, width);
    INSERT INTO runway VALUES (1, 1, 2, 12000, 197);
    CREATE TABLE runway_end (runway_end_id, name, has_closed_markings, is_takeoff, is_landing, heading, offset_threshold, altitude, ils_ident);
    INSERT INTO runway_end VALUES (1,'07L',0,1,1,73,0,10,NULL), (2,'25R',0,1,1,253,0,10,NULL);
    CREATE TABLE ils (ident, frequency, loc_heading, mag_var, gs_pitch, loc_airport_ident, loc_runway_name);
    CREATE TABLE com (airport_id, type, frequency);
    CREATE TABLE approach (approach_id, airport_id, runway_end_id, type, suffix, fix_ident, arinc_name, runway_name);
    INSERT INTO approach VALUES (1,1,1,'GPS','D','SID1','RW07L',NULL), (2,1,1,'GPS','A','STAR1','RW07L',NULL),
      (3,1,1,'GPS','D','SID2','RW07L',NULL);
    CREATE TABLE approach_leg (approach_leg_id, approach_id, is_missed, type, fix_ident, fix_lonx, fix_laty);
    INSERT INTO approach_leg VALUES
      (2,1,0,'TF','END',114,22), (1,1,0,'VA',NULL,NULL,NULL), (3,1,1,'TF','MISSED',114,23),
      (4,2,0,'IF','FIRST',115,23), (5,2,0,'TF','LAST',116,24),
      (6,3,0,'DF','GOOD',114,23), (7,3,0,'VM','VECTOR',115,22);
    CREATE TABLE transition (transition_id, approach_id, fix_ident);
    INSERT INTO transition VALUES (11,1,'NORTH'), (12,1,'SOUTH'), (13,2,'WEST'), (14,2,'EAST'),
      (15,1,'DUP'), (16,1,'DUP');
    CREATE TABLE transition_leg (transition_leg_id, transition_id, type, fix_ident, fix_lonx, fix_laty);
    INSERT INTO transition_leg VALUES
      (2,11,'TF','OUT',113,21), (1,11,'IF','END',114,22),
      (3,12,'IF','END',114,22), (4,12,'TF','MISSING',NULL,21),
      (6,13,'TF','FIRST',115,23), (5,13,'IF','IN',117,25),
      (7,14,'FM','VECTOR',113,20), (8,14,'TF','FIRST',115,23),
      (9,15,'TF','DUP',114,20), (10,16,'TF','DUP',114,22);
  `);
  db.close();
  const { procedures } = readAirportNavdata('TEST', path);
  assert.deepEqual(procedures, [
    { sid: 'SID1', runways: ['07L'], transitions: ['DUP', 'NORTH', 'SOUTH'], entry: null, exit: { ident: 'END', lat: 22, lon: 114 },
      transitionFixes: { DUP: null, NORTH: { ident: 'OUT', lat: 21, lon: 113 }, SOUTH: null } },
    { sid: 'SID2', runways: ['07L'], transitions: [], entry: { ident: 'GOOD', lat: 23, lon: 114 }, exit: null },
  ]);
  assert.deepEqual(readArrivalNavdata('TEST', path).starProcedures, [
    { star: 'STAR1', runways: ['07L'], transitions: ['EAST', 'WEST'],
      entry: { ident: 'FIRST', lat: 23, lon: 115 }, exit: { ident: 'LAST', lat: 24, lon: 116 },
      transitionFixes: { EAST: null, WEST: { ident: 'IN', lat: 25, lon: 117 } } },
  ]);
});

test('chart accepts APP VIA only with an arrival approach and bounds its length', () => {
  const parse = values => chartProcedureQuery(new URLSearchParams({
    side: 'arrival', icao: 'TEST', approach: 'ILS 07L', via: ' limes ', ...values,
  }));
  assert.equal(parse().via, 'LIMES');
  assert.equal(parse({ via: 'none' }).via, 'NONE');
  assert.equal(parse({ side: 'departure' }), null);
  assert.equal(parse({ approach: 'NONE' }), null);
  assert.equal(parse({ via: 'X'.repeat(41) }), null);
});

test('chart joins an approach via the STAR exit and keeps procedure restrictions', t => {
  const folder = mkdtempSync(join(tmpdir(), 'akiefb-chart-legs-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'navdata.sqlite');
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE metadata (airac_cycle, data_source);
    INSERT INTO metadata VALUES ('2611', 'JEPPESEN');
    CREATE TABLE airport (airport_id, ident, icao, altitude, transition_altitude, transition_level, mag_var);
    INSERT INTO airport VALUES (1, 'TEST', 'TEST', 100, 3000, 40, 0);
    CREATE TABLE runway_end (runway_end_id, name, heading);
    INSERT INTO runway_end VALUES (1, '07L', 73), (2, '25R', 253);
    CREATE TABLE runway (airport_id, primary_end_id, secondary_end_id, primary_lonx, primary_laty, secondary_lonx, secondary_laty);
    INSERT INTO runway VALUES (1, 1, 2, 114, 22, 114.03, 22);
    CREATE TABLE approach (approach_id, airport_id, runway_end_id, type, suffix, fix_ident, arinc_name, runway_name);
    INSERT INTO approach VALUES (0, 1, 1, 'ILS', '', 'OTHER', 'I07L', '07L'),
      (1, 1, NULL, 'GPS', 'A', 'STAR1', 'RW07B', NULL),
      (2, 1, 1, 'ILS', '', 'FAF', 'I07L', '07L'), (3, 1, 1, 'GPS', 'D', 'SID1', 'RW07L', '07L');
    CREATE TABLE approach_leg (approach_leg_id, approach_id, is_missed, type, fix_ident, fix_lonx, fix_laty,
      alt_descriptor, altitude1, altitude2, speed_limit_type, speed_limit);
    INSERT INTO approach_leg VALUES
      (1, 1, 0, 'TF', 'LIMES', 113.7, 22.1, 'B', 6000, 3000, NULL, NULL),
      (2, 2, 0, 'IF', 'IFIX', 113.8, 22.2, '+', 1500, 0, NULL, 180),
      (3, 2, 1, 'TF', 'MISSED', 114.2, 22.3, 'A', 0, 0, NULL, NULL),
      (4, 3, 0, 'VA', NULL, NULL, NULL, '+', 600, 0, NULL, NULL),
      (5, 3, 0, 'DF', 'EXIT', 114.1, 22.2, '+', 4000, 0, '-', 210),
      (6, 0, 0, 'IF', 'OTHER', 113.5, 22.4, 'A', 1500, 0, NULL, NULL);
    CREATE TABLE transition (transition_id, approach_id, fix_ident);
    INSERT INTO transition VALUES (10, 2, 'LIMES'), (11, 0, 'OTHER'), (12, 1, 'WEST'), (13, 2, 'EMPTY');
    CREATE TABLE transition_leg (transition_leg_id, transition_id, type, fix_ident, fix_lonx, fix_laty,
      alt_descriptor, altitude1, altitude2, speed_limit_type, speed_limit);
    INSERT INTO transition_leg VALUES
      (1, 10, 'IF', 'LIMES', 113.7, 22.1, 'B', 6000, 3000, NULL, NULL),
      (2, 10, 'TF', 'TUTBA', 113.75, 22.15, '+', 2000, 0, NULL, 180),
      (3, 10, 'TF', 'IFIX', 113.8, 22.2, '+', 1500, 0, NULL, 180),
      (4, 11, 'IF', 'OTHER', 113.5, 22.4, NULL, NULL, NULL, NULL, NULL),
      (5, 12, 'IF', 'WEST', 113.1, 22.5, NULL, NULL, NULL, NULL, NULL);
  `);
  db.close();
  const arrival = readChartProcedures({ icao: 'TEST', side: 'arrival', runway: '07L', procedure: 'STAR1', approach: 'ILS 07L' }, path);
  assert.equal(arrival.runway.headingTrue, 73);
  assert.equal(readChartProcedures({ icao: 'TEST', side: 'arrival', runway: '25R' }, path).runway.headingTrue, 253);
  assert.deepEqual(arrival.paths.map(section => [section.kind, section.legs.map(leg => leg.ident)]),
    [['star', ['LIMES']], ['approach-transition', ['LIMES', 'TUTBA', 'IFIX']], ['approach', ['IFIX']]]);
  assert.deepEqual(arrival.paths[0].legs[0].altitude, ['B', 6000, 3000]);
  assert.deepEqual(arrival.paths[1].legs[1].speed, [null, 180]);
  const select = values => readChartProcedures({
    icao: 'TEST', side: 'arrival', runway: '07L', procedure: 'STAR1', approach: 'ILS 07L', ...values,
  }, path);
  const labels = values => select(values).paths.map(section => section.label);
  const arrivalLog = clearance => resolveArrival({ destination: 'TEST', arrivalRunway: '07L' },
    { star: 'STAR1', trans: 'WEST', app: 'ILS 07L', ...clearance }, query => readChartProcedures(query, path));
  const automatic = arrivalLog({});
  assert.equal(automatic.autoVia, 'LIMES');
  assert.deepEqual(automatic.fixes.map(fix => fix.ident), ['WEST', 'LIMES', 'TUTBA', 'IFIX', 'RW07L']);
  assert.deepEqual(automatic.fixes.at(-1), { ident: 'RW07L', latitude: 22, longitude: 114, viaAirway: 'ILS 07L', stage: 'RWY' });
  assert.deepEqual(arrivalLog({ via: 'OTHER' }).fixes.map(fix => fix.ident), ['WEST', 'LIMES', 'OTHER', 'RW07L']);
  assert.deepEqual(arrivalLog({ trans: 'NONE', via: 'NONE' }).fixes.map(fix => fix.ident), ['LIMES', 'OTHER', 'RW07L']);
  assert.deepEqual(arrivalLog({ rwy: '25R', star: 'NONE', app: 'NONE' }).fixes,
    [{ ident: 'RW25R', latitude: 22, longitude: 114.03, viaAirway: 'DCT', stage: 'RWY' }]);
  assert.throws(() => arrivalLog({ via: 'UNKNOWN' }), /No arrival legs for UNKNOWN/);
  assert.deepEqual(labels({ transition: 'WEST', via: 'OTHER' }), ['WEST', 'STAR1', 'OTHER', 'ILS 07L']);
  assert.deepEqual(labels({ transition: 'NONE', via: 'NONE' }), ['STAR1', 'ILS 07L']);
  const viaOnly = select({ procedure: 'NONE', via: 'LIMES' });
  assert.deepEqual(viaOnly.paths.map(section => section.label), ['LIMES', 'ILS 07L']);
  assert.equal(viaOnly.paths.at(-1).legs[0].ident, 'IFIX', 'the selected VIA determines the approach variant');
  assert.deepEqual(labels({ procedure: 'NONE', approach: 'NONE' }), []);
  for (const via of ['UNKNOWN', 'EMPTY']) {
    assert.deepEqual(select({ via }).unresolved, [via]);
    assert.deepEqual(labels({ via }), ['STAR1', 'ILS 07L'], 'a missing VIA cannot silently auto-select LIMES');
  }
  assert.deepEqual(select({ approach: 'LOC 07L', via: 'LIMES' }).unresolved, ['LOC 07L', 'LIMES']);
  const departure = readChartProcedures({ icao: 'TEST', side: 'departure', runway: '07L', procedure: 'SID1' }, path);
  assert.deepEqual(departure.runwayLink, { to: [114.1, 22.2], approximate: true });
  assert.deepEqual(departure.paths[0].legs[1].speed, ['-', 210]);
  const log = resolveDeparture({ origin: 'TEST', departureRunway: '07L' }, { sid: 'SID1' },
    query => readChartProcedures(query, path));
  assert.deepEqual(log.fixes, [{ ident: 'EXIT', latitude: 22.2, longitude: 114.1, viaAirway: 'SID1', stage: 'SID' }]);
  const vector = new DatabaseSync(path);
  vector.exec("UPDATE approach_leg SET type = 'VM' WHERE approach_id = 1");
  vector.close();
  assert.deepEqual(labels({}), ['STAR1', 'ILS 07L'], 'do not infer an approach VIA after vectors');
  assert.deepEqual(labels({ via: 'LIMES' }), ['STAR1', 'LIMES', 'ILS 07L']);
});

test('reads Little Navmap runways and filters SIDs by runway applicability', t => {
  const folder = mkdtempSync(join(tmpdir(), 'akiefb-navdata-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'navdata.sqlite');
  assert.equal(readAirportNavdata('VHHH', path).status, 'missing');
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE metadata (airac_cycle, data_source);
    INSERT INTO metadata VALUES ('2611', 'NAVIGRAPH');
    CREATE TABLE airport (airport_id, ident, icao);
    INSERT INTO airport VALUES (1, 'HKID', 'VHHH'), (2, 'OTHER', NULL);
    CREATE TABLE runway (airport_id, primary_end_id, secondary_end_id);
    INSERT INTO runway VALUES (1, 1, 2), (1, 3, 4), (1, 5, 6);
    CREATE TABLE runway_end (runway_end_id, name, has_closed_markings, is_takeoff);
    INSERT INTO runway_end VALUES (1, '07L', 0, 1), (2, '25R', 0, 1), (3, '07R', 0, 1),
      (4, '25L', 1, 1), (5, '07C', 0, 1), (6, '25C', 0, 0);
    CREATE TABLE approach (airport_id, runway_end_id, fix_ident, arinc_name, runway_name, type, suffix);
    INSERT INTO approach VALUES
      (1, 3, 'RIGHT1', 'RW07R', NULL, 'GPS', 'D'),
      (1, NULL, 'BOTH1', 'RW07B', NULL, 'GPS', 'D'),
      (1, NULL, 'ANY1', 'ALL', NULL, 'GPS', 'D'),
      (1, NULL, 'ANY1', 'ALL', NULL, 'GPS', 'D'),
      (1, NULL, 'STAR1', 'ALL', NULL, 'GPS', 'A'),
      (1, NULL, 'ILS1', 'ALL', NULL, 'ILS', 'D'),
      (2, NULL, 'OTHER1', 'ALL', NULL, 'GPS', 'D');
    ALTER TABLE airport ADD COLUMN altitude;
    ALTER TABLE airport ADD COLUMN transition_altitude;
    ALTER TABLE airport ADD COLUMN transition_level;
    ALTER TABLE airport ADD COLUMN mag_var;
    UPDATE airport SET altitude = 28, transition_altitude = 9000, transition_level = 11000, mag_var = -3;
    ALTER TABLE runway ADD COLUMN length;
    ALTER TABLE runway ADD COLUMN width;
    UPDATE runway SET length = 12000, width = 200;
    ALTER TABLE runway_end ADD COLUMN heading;
    UPDATE runway_end SET heading = 71 WHERE name = '07R';
    ALTER TABLE approach ADD COLUMN approach_id;
    UPDATE approach SET approach_id = rowid;
    CREATE TABLE transition (approach_id, fix_ident);
    INSERT INTO transition VALUES (1, 'EXIT1'), (1, 'EXIT1'), (2, 'EXIT2');
  `);
  db.close();

  const data = readAirportNavdata('VHHH', path);
  assert.equal(data.airac, '2611');
  assert.deepEqual(data.runways, ['07C', '07L', '07R', '25R']);
  assert.deepEqual(data.sids, {
    '07C': ['ANY1'],
    '07L': ['ANY1', 'BOTH1'],
    '07R': ['ANY1', 'BOTH1', 'RIGHT1'],
    '25R': ['ANY1'],
  });
  assert.deepEqual(data.allSids, ['ANY1', 'BOTH1', 'RIGHT1']);
  assert.deepEqual(data.runwayDetails['07R'], { lengthFt: 12000, widthFt: 200, headingTrue: 71 });
  assert.equal(data.brief.transitionLevelFt, 11000);
  assert.deepEqual(data.procedures.find(row => row.sid === 'RIGHT1'), {
    sid: 'RIGHT1', runways: ['07R'], transitions: ['EXIT1'], entry: null, exit: null, transitionFixes: { EXIT1: null },
  });
  assert.equal(readAirportNavdata('ZZZZ', path).status, 'airport-missing');

  const update = new DatabaseSync(path);
  update.exec("UPDATE metadata SET airac_cycle = '2612', data_source = 'JEPPESEN'");
  update.close();
  assert.equal(readAirportNavdata('VHHH', path).airac, '2612');
});

test('chart enriches navaids, airports, fixes, flyover flags, and ILS localizer feathers', t => {
  const folder = mkdtempSync(join(tmpdir(), 'akiefb-chart-rich-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'navdata.sqlite');
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE metadata (airac_cycle, data_source);
      INSERT INTO metadata VALUES ('2611', 'NAVIGRAPH');
      CREATE TABLE airport (airport_id, icao, ident, lonx, laty, is_closed, longest_runway_length,
        longest_runway_heading, num_runway_end_ils, is_military, altitude, transition_altitude, transition_level, mag_var);
      INSERT INTO airport VALUES
        (1, 'VHHH', 'VHHH', 113.915, 22.309, 0, 12467, 73.4, 6, 0, 28, 9000, 110, -3);
      CREATE TABLE vor (ident, type, frequency, channel, dme_lonx, lonx, laty);
      INSERT INTO vor VALUES
        ('SMT', 'H', 114800, '95X', 114.1, 114.1, 22.35),
        ('CH', 'L', 112300, NULL, NULL, 114.03, 22.22),
        ('TKN', 'VT', 116400, '111X', 114.2, 114.2, 22.4),
        ('MIL', 'TC', NULL, '42X', 114.3, 114.3, 22.5);
      CREATE TABLE ndb (ident, frequency, lonx, laty);
      INSERT INTO ndb VALUES ('SL', 23600, 113.9, 22.25);
      CREATE TABLE waypoint (ident, lonx, laty, arinc_type, num_jet_airway, num_victor_airway);
      INSERT INTO waypoint VALUES
        ('BEKOL', 114.1, 22.5, 'W', 2, 0),
        ('VHFPT', 114.2, 22.6, 'V', 0, 1);
      CREATE TABLE runway_end (runway_end_id, name, heading);
      INSERT INTO runway_end VALUES (1, '07L', 73), (2, '25R', 253);
      CREATE TABLE runway (airport_id, primary_end_id, secondary_end_id, primary_lonx, primary_laty, secondary_lonx, secondary_laty);
      INSERT INTO runway VALUES (1, 1, 2, 113.89, 22.31, 113.93, 22.32);
      CREATE TABLE approach (approach_id, airport_id, runway_end_id, type, suffix, fix_ident, arinc_name, runway_name);
      INSERT INTO approach VALUES (1, 1, 1, 'ILS', '', 'FAF', 'I07L', '07L');
      CREATE TABLE approach_leg (approach_leg_id, approach_id, is_missed, type, fix_ident, fix_lonx, fix_laty,
        alt_descriptor, altitude1, altitude2, speed_limit_type, speed_limit, is_flyover);
      INSERT INTO approach_leg VALUES
        (1, 1, 0, 'IF', 'LIMES', 113.7, 22.1, '+', 4000, 0, NULL, 200, 1),
        (2, 1, 0, 'TF', 'FAF', 113.8, 22.25, '@', 2000, 0, NULL, NULL, 0);
      CREATE TABLE transition (transition_id, approach_id, fix_ident);
      CREATE TABLE transition_leg (transition_leg_id, transition_id, type, fix_ident, fix_lonx, fix_laty,
        alt_descriptor, altitude1, altitude2, speed_limit_type, speed_limit, is_flyover);
      CREATE TABLE ils (loc_airport_ident, loc_runway_name, ident, frequency, loc_heading,
        lonx, laty, end1_lonx, end1_laty, end_mid_lonx, end_mid_laty, end2_lonx, end2_laty);
      INSERT INTO ils VALUES
        ('VHHH', '07L', 'ITF', 111100, 73.2, 113.93, 22.32, 113.74, 22.26, 113.75, 22.28, 113.76, 22.30);
    `);
  } finally {
    db.close();
  }

  const query = chartQuery(new URLSearchParams({
    west: '113', east: '115', south: '21.5', north: '23', layers: 'airports,vor,ndb,fixes',
  }));
  const chart = readChartNavdata(query, path);
  assert.equal(chart.status, 'ready');
  assert.deepEqual(chart.layers.airports, [
    ['VHHH', [113.915, 22.309], { rwyLenFt: 12467, rwyHdg: 73, ils: true, ilsEnds: 6, mil: false, elevFt: 28 }],
  ]);
  const vors = Object.fromEntries(chart.layers.vor.map(([id, , meta]) => [id, meta]));
  assert.deepEqual(vors.SMT, { kind: 'vordme', freq: '114.80', ch: '95X' });
  assert.deepEqual(vors.CH, { kind: 'vor', freq: '112.30', ch: null });
  assert.deepEqual(vors.TKN, { kind: 'vortac', freq: '116.40', ch: '111X' });
  assert.deepEqual(vors.MIL, { kind: 'tacan', freq: null, ch: '42X' });
  assert.deepEqual(chart.layers.ndb, [['SL', [113.9, 22.25], { freq: '236' }]]);
  const fixes = Object.fromEntries(chart.layers.fixes.map(([id, , meta]) => [id, meta]));
  assert.deepEqual(fixes.BEKOL, { rnav: true, high: true });
  assert.deepEqual(fixes.VHFPT, { rnav: false, high: false });

  const proc = readChartProcedures({ icao: 'VHHH', side: 'arrival', runway: '07L', approach: 'ILS 07L' }, path);
  assert.equal(proc.paths[0].legs[0].flyover, true);
  assert.equal(proc.paths[0].legs[1].flyover, false);
  assert.deepEqual(proc.ils, {
    ident: 'ITF',
    freqMHz: '111.10',
    locHeading: 73,
    origin: [113.93, 22.32],
    end1: [113.74, 22.26],
    endMid: [113.75, 22.28],
    end2: [113.76, 22.3],
  });
});

test('Phase 2 reads Grid MORA, SUA P/R/D with limits & comms, airway direction/MEA, holdings, and missed approach legs', t => {
  const folder = mkdtempSync(join(tmpdir(), 'akiefb-chart-p2-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'navdata.sqlite');
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE metadata (airac_cycle, data_source);
      INSERT INTO metadata VALUES ('2611', 'NAVIGRAPH');
      CREATE TABLE mora_grid (lonx_columns, laty_rows, geometry);
      CREATE TABLE airway (airway_name, airway_type, direction, minimum_altitude, maximum_altitude,
        left_lonx, right_lonx, bottom_laty, top_laty, from_lonx, from_laty, to_lonx, to_laty);
      INSERT INTO airway VALUES
        ('M750', 'J', 'F', 29000, 99999, 138, 140, 34, 36, 138.5, 34.5, 139.5, 35.5);
      CREATE TABLE boundary (name, type, restrictive_designation, com_type, com_frequency,
        min_altitude_type, max_altitude_type, min_altitude, max_altitude,
        min_lonx, max_lonx, min_laty, max_laty, geometry);
      CREATE TABLE holding (nav_ident, airport_ident, course, mag_var, turn_direction,
        leg_length, leg_time, minimum_altitude, maximum_altitude, speed_limit, lonx, laty);
      INSERT INTO holding VALUES
        ('AVEEY', 'RJTT', 314, -7.2, 'R', NULL, 1.0, 5000, 14000, 230, 140.36, 34.70),
        ('AVEEY', 'RJTT', 314, -7.2, 'R', NULL, 1.5, 14000, 24000, 240, 140.36, 34.70);
      CREATE TABLE airport (airport_id, ident, icao, altitude, transition_altitude, transition_level, mag_var);
      INSERT INTO airport VALUES (1, 'RJTT', 'RJTT', 35, 14000, 140, -7);
      CREATE TABLE runway_end (runway_end_id, name, heading);
      INSERT INTO runway_end VALUES (1, '34L', 337), (2, '16R', 157);
      CREATE TABLE runway (airport_id, primary_end_id, secondary_end_id, primary_lonx, primary_laty, secondary_lonx, secondary_laty);
      INSERT INTO runway VALUES (1, 1, 2, 139.78, 35.53, 139.77, 35.56);
      CREATE TABLE approach (approach_id, airport_id, runway_end_id, type, suffix, fix_ident, arinc_name, runway_name);
      INSERT INTO approach VALUES (1, 1, 1, 'ILS', '', 'AZURE', 'I34L', '34L');
      CREATE TABLE approach_leg (approach_leg_id, approach_id, is_missed, type, fix_ident, fix_lonx, fix_laty,
        alt_descriptor, altitude1, altitude2, speed_limit_type, speed_limit, is_flyover, course, turn_direction);
      INSERT INTO approach_leg VALUES
        (1, 1, 0, 'IF', 'AZURE', 139.83, 35.47, '+', 1500, 0, NULL, NULL, 0, NULL, NULL),
        (2, 1, 0, 'CF', 'RW34L', 139.78, 35.53, 'A', 72, 0, NULL, NULL, 0, NULL, NULL),
        (3, 1, 1, 'CF', 'KASGA', 139.82, 35.91, 'A', 4000, 0, NULL, NULL, 0, 340, NULL),
        (4, 1, 1, 'HM', 'KASGA', 139.82, 35.91, '+', 4000, 0, NULL, NULL, 0, 180, 'R');
      CREATE TABLE transition (transition_id, approach_id, fix_ident);
      CREATE TABLE transition_leg (transition_leg_id, transition_id, type, fix_ident, fix_lonx, fix_laty,
        alt_descriptor, altitude1, altitude2, speed_limit_type, speed_limit, is_flyover);
    `);

    // Build 8-byte header + 360x180 uint16BE Grid MORA with cell (35N, 138E) = 147 (14,700 ft).
    const grid = Buffer.alloc(8 + 360 * 180 * 2);
    grid.writeUInt32BE(0xa5b44cdb, 0);
    grid.writeUInt32BE(1, 4);
    const row = 89 - 35;
    const col = 138 + 180;
    grid.writeUInt16BE(147, 8 + (row * 360 + col) * 2);
    db.prepare('INSERT INTO mora_grid VALUES (360, 180, ?)').run(grid);

    const ring = [[139.0, 35.0], [139.5, 35.0], [139.5, 35.5], [139.0, 35.5]];
    const geom = Buffer.alloc(4 + ring.length * 8);
    geom.writeUInt32BE(ring.length, 0);
    ring.flat().forEach((val, idx) => geom.writeFloatBE(val, 4 + idx * 4));
    db.prepare('INSERT INTO boundary VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 139.0, 139.5, 35.0, 35.5, ?)').run(
      'TOKYO RESTRICTED', 'R', 'R116', 'APP', 119100, 'AGL', 'MSL', 0, 14500, geom,
    );
  } finally {
    db.close();
  }

  const query = chartQuery(new URLSearchParams({
    west: '138', east: '141', south: '34', north: '36', layers: 'mora,sua,high,holdings',
  }));
  const chart = readChartNavdata(query, path);
  assert.equal(chart.status, 'ready');
  assert.deepEqual(chart.layers.mora, [[138, 35, 147]]);
  assert.deepEqual(chart.layers.high, [
    ['M750', [138.5, 34.5], [139.5, 35.5], { dir: 'F', minAlt: 29000, maxAlt: null }],
  ]);
  assert.equal(chart.layers.sua.length, 1);
  assert.deepEqual(chart.layers.sua[0][3], {
    desig: 'R116',
    minAlt: 0,
    minType: 'AGL',
    maxAlt: 14500,
    maxType: 'MSL',
    comFreq: '119.100',
    comType: 'APP',
  });
  // Two stacked holdings at AVEEY merge into one entry spanning 5000..24000 ft.
  assert.equal(chart.layers.holdings.length, 1);
  assert.deepEqual(chart.layers.holdings[0][2], {
    course: 314,
    magVar: -7.2,
    turn: 'R',
    legNm: null,
    legMin: 1,
    minAlt: 5000,
    maxAlt: 24000,
    speed: 230,
    airport: 'RJTT',
  });

  const proc = readChartProcedures({ icao: 'RJTT', side: 'arrival', runway: '34L', approach: 'ILS 34L' }, path);
  assert.equal(proc.missed.length, 2);
  assert.equal(proc.missed[0].ident, 'KASGA');
  assert.equal(proc.missed[1].type, 'HM');
  assert.equal(proc.missed[1].course, 180);
  assert.equal(proc.missed[1].turn, 'R');
});

test('readChartProcedures resolves RF arc center coordinates from waypoint table and preserves turn direction', t => {
  const folder = mkdtempSync(join(tmpdir(), 'akiefb-rf-arc-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'navdata.sqlite');
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE metadata (airac_cycle, data_source);
      INSERT INTO metadata VALUES ('2611', 'NAVIGRAPH');
      CREATE TABLE airport (airport_id, ident, icao, altitude, transition_altitude, transition_level, mag_var);
      INSERT INTO airport VALUES (1, 'LOWI', 'LOWI', 1906, 10000, 110, 3);
      CREATE TABLE runway_end (runway_end_id, name, heading);
      INSERT INTO runway_end VALUES (1, '08', 81), (2, '26', 261);
      CREATE TABLE runway (airport_id, primary_end_id, secondary_end_id, primary_lonx, primary_laty, secondary_lonx, secondary_laty);
      INSERT INTO runway VALUES (1, 1, 2, 11.33, 47.26, 11.36, 47.26);
      CREATE TABLE waypoint (ident, region, lonx, laty);
      INSERT INTO waypoint VALUES ('WI755', 'LO', 11.0576, 47.2612), ('WI755', 'ZZ', -80.0, 40.0);
      CREATE TABLE approach (approach_id, airport_id, runway_end_id, type, suffix, fix_ident, arinc_name, runway_name);
      INSERT INTO approach VALUES (1, 1, 1, 'RNAV', 'Z', 'WI750', 'R08-Z', '08');
      CREATE TABLE approach_leg (approach_leg_id, approach_id, is_missed, type, fix_ident, fix_lonx, fix_laty,
        alt_descriptor, altitude1, altitude2, speed_limit_type, speed_limit, is_flyover,
        turn_direction, recommended_fix_type, recommended_fix_ident, recommended_fix_region,
        recommended_fix_lonx, recommended_fix_laty, rho);
      INSERT INTO approach_leg VALUES
        (1, 1, 0, 'IF', 'WI750', 11.01, 47.29, '+', 9500, 0, NULL, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
        (2, 1, 0, 'RF', 'WI752', 11.0858, 47.3059, '+', 7500, 0, NULL, NULL, 0, 'R', 'W', 'WI755', 'LO', NULL, NULL, NULL);
      CREATE TABLE transition (transition_id, approach_id, fix_ident);
      CREATE TABLE transition_leg (transition_leg_id, transition_id, type, fix_ident, fix_lonx, fix_laty,
        alt_descriptor, altitude1, altitude2, speed_limit_type, speed_limit, is_flyover);
    `);
  } finally {
    db.close();
  }
  const proc = readChartProcedures({ icao: 'LOWI', side: 'arrival', runway: '08', approach: 'RNAV Z 08' }, path);
  const app = proc.paths.find(p => p.kind === 'approach');
  assert.equal(app.legs.length, 2);
  assert.equal(app.legs[1].type, 'RF');
  assert.equal(app.legs[1].connect, true);
  assert.deepEqual(app.legs[1].arc, { type: 'RF', center: [11.0576, 47.2612], turn: 'R' });
});

test('procedurePreviewQuery validates parameters and readProcedureCatalog batch-reads geometry and handles missing navdata (#29/#42)', t => {
  assert.deepEqual(procedurePreviewQuery(new URLSearchParams({ icao: 'rjtt', side: 'arrival', runway: 'rw34l' })), {
    icao: 'RJTT', side: 'arrival', runway: '34L',
  });
  assert.equal(procedurePreviewQuery(new URLSearchParams({ icao: 'BAD', side: 'arrival' })), null);
  assert.equal(procedurePreviewQuery(new URLSearchParams({ icao: 'RJTT', side: 'enroute' })), null);
  assert.equal(procedurePreviewQuery(new URLSearchParams({ icao: 'RJTT', side: 'departure', runway: 'INVALID' })), null);

  const folder = mkdtempSync(join(tmpdir(), 'akiefb-proc-catalog-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'navdata.sqlite');
  assert.equal(readProcedureCatalog({ icao: 'RJTT', side: 'departure', runway: '34R' }, path).status, 'missing');

  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE metadata (airac_cycle, data_source);
      INSERT INTO metadata VALUES ('2611', 'NAVIGRAPH');
      CREATE TABLE airport (airport_id, ident, icao, name, lonx, laty, altitude, transition_altitude, transition_level, mag_var);
      INSERT INTO airport VALUES (1, 'RJTT', 'RJTT', 'Tokyo Haneda', 139.779, 35.553, 35, 14000, 14000, -7);
      CREATE TABLE runway_end (runway_end_id, name, heading, has_closed_markings, is_takeoff, is_landing);
      INSERT INTO runway_end VALUES (1, '34R', 337, 0, 1, 1), (2, '16L', 157, 0, 1, 1);
      CREATE TABLE runway (airport_id, primary_end_id, secondary_end_id, length, width, primary_lonx, primary_laty, secondary_lonx, secondary_laty);
      INSERT INTO runway VALUES (1, 1, 2, 11024, 197, 139.79, 35.54, 139.78, 35.57);
      CREATE TABLE ils (loc_airport_ident, loc_runway_name, ident, frequency, loc_heading, mag_var, gs_pitch,
        lonx, laty, end1_lonx, end1_laty, end_mid_lonx, end_mid_laty, end2_lonx, end2_laty);
      INSERT INTO ils VALUES ('RJTT', '34R', 'ITC', 108900, 337, -7, 3.0, 139.78, 35.57, 139.84, 35.44, 139.82, 35.45, 139.80, 35.46);
      CREATE TABLE approach (approach_id, airport_id, runway_end_id, type, suffix, fix_ident, arinc_name, runway_name);
      INSERT INTO approach VALUES
        (1, 1, 1, 'GPS', 'D', 'PLUTO2', 'RW34R', '34R'),
        (2, 1, 1, 'GPS', 'A', 'ARLNE1', 'RW34R', '34R'),
        (3, 1, 1, 'ILS', 'Z', 'FAF34R', 'I34RZ', '34R');
      CREATE TABLE approach_leg (approach_leg_id, approach_id, is_missed, type, fix_ident, fix_lonx, fix_laty,
        alt_descriptor, altitude1, altitude2, speed_limit_type, speed_limit, is_flyover);
      INSERT INTO approach_leg VALUES
        (1, 1, 0, 'VA', NULL, NULL, NULL, '+', 500, 0, NULL, NULL, 0),
        (2, 1, 0, 'DF', 'TT011', 139.77, 35.62, '+', 3000, 0, '-', 220, 0),
        (3, 1, 0, 'TF', 'PLUTO', 139.65, 35.75, '+', 9000, 0, NULL, NULL, 1),
        (4, 2, 0, 'IF', 'ARLNE', 140.20, 35.10, '+', 14000, 0, NULL, 250, 0),
        (5, 2, 0, 'TF', 'CREAM', 139.95, 35.32, 'B', 7000, 5000, '-', 210, 0),
        (6, 3, 0, 'IF', 'FAF34R', 139.82, 35.48, '@', 2000, 0, NULL, 180, 0),
        (7, 3, 0, 'CF', 'RW34R', 139.79, 35.54, '@', 70, 0, NULL, NULL, 0),
        (8, 3, 1, 'TF', 'KASGA', 139.82, 35.88, '+', 4000, 0, NULL, NULL, 0);
      CREATE TABLE transition (transition_id, approach_id, fix_ident);
      INSERT INTO transition VALUES (10, 1, 'SYE'), (11, 2, 'NORTH'), (12, 3, 'CREAM');
      CREATE TABLE transition_leg (transition_leg_id, transition_id, type, fix_ident, fix_lonx, fix_laty,
        alt_descriptor, altitude1, altitude2, speed_limit_type, speed_limit, is_flyover);
      INSERT INTO transition_leg VALUES
        (1, 10, 'IF', 'PLUTO', 139.65, 35.75, NULL, NULL, NULL, NULL, NULL, 0),
        (2, 10, 'TF', 'SYE', 139.40, 35.95, NULL, NULL, NULL, NULL, NULL, 0),
        (3, 11, 'IF', 'NORTH', 140.40, 35.00, NULL, NULL, NULL, NULL, NULL, 0),
        (4, 11, 'TF', 'ARLNE', 140.20, 35.10, NULL, NULL, NULL, NULL, NULL, 0),
        (5, 12, 'IF', 'CREAM', 139.95, 35.32, '+', 5000, 0, NULL, 200, 0),
        (6, 12, 'TF', 'FAF34R', 139.82, 35.48, '@', 2000, 0, NULL, 180, 0);
    `);
  } finally {
    db.close();
  }

  assert.equal(readProcedureCatalog({ icao: 'ZZZZ', side: 'departure', runway: '34R' }, path).status, 'airport-missing');

  const depCat = readProcedureCatalog({ icao: 'RJTT', side: 'departure', runway: '34R' }, path);
  assert.equal(depCat.status, 'ready');
  assert.equal(depCat.airac, '2611');
  assert.equal(depCat.procedures.length, 1);
  assert.equal(depCat.procedures[0].name, 'PLUTO2');
  assert.deepEqual(depCat.procedures[0].runwayLink, { to: [139.77, 35.62], approximate: true });
  assert.deepEqual(Object.keys(depCat.procedures[0].transitions), ['SYE']);

  const arrCat = readProcedureCatalog({ icao: 'RJTT', side: 'arrival', runway: '34R' }, path);
  assert.equal(arrCat.status, 'ready');
  assert.equal(arrCat.procedures[0].name, 'ARLNE1');
  assert.equal(arrCat.approaches.length, 1);
  assert.equal(arrCat.approaches[0].label, 'ILS Z 34R');
  assert.deepEqual(Object.keys(arrCat.approaches[0].vias), ['CREAM']);
  assert.equal(arrCat.approaches[0].missed.length, 1);
  assert.equal(arrCat.ils['34R']?.ident, 'ITC');

  // Duplicate labels may represent distinct procedure records. A transition selects its own trunk.
  const chart = selection => readChartProcedures({ icao: 'RJTT', side: 'arrival', runway: '34R', ...selection }, path);
  assert.equal(chart({ approach: 'ILS' }).paths[0].legs[0].ident, 'FAF34R', 'a single suffix is unambiguous');
  const variants = new DatabaseSync(path);
  try {
    variants.exec(`
      INSERT INTO approach VALUES
        (4, 1, NULL, 'GPS', 'A', 'ARLNE1', 'ALL', NULL),
        (5, 1, 1, 'ILS', 'Z', 'FAF2', 'I34RZ', '34R'),
        (6, 1, NULL, 'GPS', 'D', 'PLUTO2', 'ALL', NULL);
      INSERT INTO approach_leg (approach_leg_id, approach_id, is_missed, type, fix_ident, fix_lonx, fix_laty) VALUES
        (9, 4, 0, 'TF', 'JOIN', 139.90, 35.3),
        (10, 5, 0, 'IF', 'FAF2', 139.84, 35.49),
        (11, 5, 1, 'TF', 'MISSED2', 139.86, 35.9),
        (12, 6, 0, 'IF', 'SOUTH', 139.73, 35.3);
      INSERT INTO transition VALUES (13, 4, 'WEST'), (14, 5, 'JOIN'), (15, 6, 'SOUTH1');
      INSERT INTO transition_leg (transition_leg_id, transition_id, type, fix_ident, fix_lonx, fix_laty) VALUES
        (7, 13, 'IF', 'WEST', 139.01, 35.5),
        (8, 14, 'IF', 'JOIN', 139.90, 35.3),
        (9, 15, 'TF', 'SOUTH1', 139.67, 35.2);
    `);
    const { procedures: [star], approaches: [app] } = readProcedureCatalog({ icao: 'RJTT', side: 'arrival', runway: '34R' }, path);
    const viaName = exactApproachVia(star, app, 'WEST');
    assert.equal(viaName, 'JOIN');
    assert.equal(exactApproachVia(star, app, 'NORTH'), 'CREAM');
    const selected = chart({ procedure: 'ARLNE1', transition: 'WEST', approach: 'ILS' });
    const approach = collectProcedureGeometry(app, { side: 'arrival', kind: 'approach', viaName });
    const arrival = collectProcedureGeometry(star, { side: 'arrival', kind: 'star', transitionName: 'WEST' });
    assert.deepEqual([...arrival.fixes, ...approach.fixes].map(f => f.ident),
      selected.paths.flatMap(p => p.legs.map(l => l.ident)));
    assert.deepEqual(approach.missedFixes.map(f => f.ident), ['MISSED2']);
    const dep = readProcedureCatalog({ icao: 'RJTT', side: 'departure', runway: '34R' }, path);
    const sid = collectProcedureGeometry(dep.procedures[0], { transitionName: 'SOUTH1', runwayObj: dep.runways[0] });
    assert.deepEqual(sid.fixes.map(f => f.ident), ['SOUTH', 'SOUTH1']);
    assert.equal(sid.segments.length, 1, 'do not inherit the runway link of the other SID');
    variants.exec("INSERT INTO approach VALUES (7, 1, 1, 'ILS', 'Y', 'OTHER', 'I34RY', '34R')");
    for (const approach of ['ILS', 'ILS 34R']) {
      const unresolved = chart({ approach });
      assert.deepEqual(unresolved.paths, []);
      assert.deepEqual(unresolved.unresolved, [approach]);
    }
    assert.equal(chart({ approach: 'ILS Z 34R', via: 'JOIN' }).paths.at(-1).legs[0].ident, 'FAF2');
  } finally {
    variants.close();
  }
});
