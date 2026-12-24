import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { readArrivalNavdata } from '../src/navdata.mjs';
import { parseSimBrief } from '../src/simbrief.mjs';
import {
  arrivalKey, metarWind, reportWind, tafWindAt, windComponents, componentText, reportQnh,
  holdFlowPerMinute, diversionRows, arrivalAtisOrder, runwayApproaches, arrivalChecks,
} from '../public/arrival-model.js';

test('reads METAR wind groups in knots, metres per second and km/h', () => {
  assert.deepEqual(metarWind('VHHH 141630Z 07012G22KT 9999 FEW020 25/18 Q1016 NOSIG'), { direction: 70, speed: 12, gust: 22 });
  assert.deepEqual(metarWind('UUEE 141630Z 27005MPS 9999 BKN030 M02/M05 Q1012'), { direction: 270, speed: 10, gust: null });
  assert.deepEqual(metarWind('XXXX 141630Z VRB03KT CAVOK'), { direction: 'VRB', speed: 3, gust: null });
  assert.deepEqual(metarWind('XXXX 141630Z 36010KT'), { direction: 0, speed: 10, gust: null });
  assert.equal(metarWind('KJFK 141651Z AUTO'), null, 'no wind group');
  assert.equal(metarWind(null), null);
  assert.deepEqual(reportWind({ wdir: 40, wspd: 15, wgst: null }, '27005KT'), { direction: 40, speed: 15, gust: null }, 'decoded data wins');
  assert.deepEqual(reportWind({ wdir: 'VRB', wspd: 2 }), { direction: 'VRB', speed: 2, gust: null });
  assert.deepEqual(reportWind(null, 'X 22015KT'), { direction: 220, speed: 15, gust: null });
  assert.equal(reportQnh('VHHH 141630Z 07012KT 9999 25/18 Q1016 NOSIG'), 'Q1016');
  assert.equal(reportQnh('KJFK 141651Z 04012KT 10SM FEW250 12/03 A3002 RMK AO2'), 'A3002');
  assert.equal(reportQnh('NO ALTIMETER'), null);
});

test('splits wind into head and crosswind, naming the side the wind comes from', () => {
  assert.deepEqual(windComponents({ direction: 70, speed: 12, gust: null }, 70.9), { headwind: 12, crosswind: 0, side: '', gustCrosswind: null });
  const right = windComponents({ direction: 100, speed: 20, gust: 30 }, 70);
  assert.deepEqual(right, { headwind: 17, crosswind: 10, side: 'R', gustCrosswind: 15 });
  assert.deepEqual(componentText(right), { text: 'HW 17 · XW 10R G15', tailwind: false });
  assert.deepEqual(componentText(windComponents({ direction: 250, speed: 10, gust: null }, 71)), { text: 'TW 10 · XW 0', tailwind: true });
  const tail = windComponents({ direction: 260, speed: 10, gust: null }, 71);
  assert.equal(tail.side, 'L');
  assert.deepEqual(componentText(tail), { text: 'TW 10 · XW 2L', tailwind: true });
  assert.deepEqual(componentText(windComponents({ direction: 340, speed: 10 }, 40)), { text: 'HW 5 · XW 9L', tailwind: false });
  assert.deepEqual(componentText(windComponents({ direction: 0, speed: 0 }, 40)), { text: 'Calm', tailwind: false });
  assert.deepEqual(componentText(windComponents({ direction: 'VRB', speed: 4, gust: 12 }, 40)), { text: 'VRB 4G12 kt', tailwind: false });
  assert.equal(windComponents(null, 40), null);
});

test('missing or invalid wind and heading data do not fabricate a directional component', () => {
  assert.equal(metarWind('AUTO /////KT CAVOK TEMPO 23012KT'), null);
  assert.equal(reportWind({ wdir: 999, wspd: 24 }, '99924KT'), null);
  assert.deepEqual(reportWind({ wdir: null, wspd: 10 }, '28010kt='), { direction: 280, speed: 10, gust: null });
  assert.equal(windComponents({ direction: 20, speed: 8 }, null), null);
  assert.equal(windComponents({ direction: 20, speed: 8 }, 999), null);
  assert.equal(windComponents({ direction: 999, speed: 8 }, 20), null);
  assert.deepEqual(windComponents({ direction: 10, speed: 20, gust: 30 }, 350),
    { headwind: 19, crosswind: 7, side: 'R', gustCrosswind: 10 });
});

test('takes the strongest TAF group in force at the ETA', () => {
  const hour = 3600, base = 1_800_000_000;
  const fcsts = [
    { timeFrom: base, timeTo: base + 12 * hour, wdir: 40, wspd: 10 },
    { timeFrom: base + 2 * hour, timeTo: base + 6 * hour, fcstChange: 'TEMPO', wdir: 60, wspd: 18, wgst: 30 },
    { timeFrom: base + 3 * hour, timeTo: base + 5 * hour, fcstChange: 'TEMPO', wxString: 'TSRA' },
  ];
  assert.deepEqual(tafWindAt(fcsts, base + hour), { direction: 40, speed: 10, gust: null });
  assert.deepEqual(tafWindAt(fcsts, base + 4 * hour), { direction: 60, speed: 18, gust: 30 });
  assert.equal(tafWindAt(fcsts, base + 13 * hour), null, 'after the TAF ends');
  assert.equal(tafWindAt(fcsts, null), null);
});

test('diversion rows follow MDF = alternate fuel + final reserve and hold at the reserve burn rate', () => {
  const plan = {
    flight: { alternate: 'ZGSZ' },
    planned: {
      fuel: { landing: 16200, alternate: 7100, reserve: 4000 },
      times: { reserveSeconds: 1800, estimatedLandingUnix: 1_800_000_000 },
    },
    alternates: [
      { icao: 'ZGSZ', runway: '15', burn: 7100, eteSeconds: 1800, distanceNm: 40 },
      { icao: 'RCTP', burn: 13600, eteSeconds: 4500 },
    ],
  };
  assert.equal(holdFlowPerMinute(plan.planned.fuel, plan.planned.times), 4000 / 30);
  const [near, far] = diversionRows(plan);
  assert.deepEqual(near, { icao: 'ZGSZ', runway: '15', distanceNm: 40, mdf: 11100, hold: 5100, holdMinutes: 38, etaUnix: 1_800_001_800 });
  assert.equal(far.mdf, 17600);
  assert.equal(far.hold, -1400);
  assert.equal(far.holdMinutes, null, 'no holding time below MDF');
  const live = diversionRows(plan, { efob: 15000, landingUnix: 1_800_000_600 })[0];
  assert.equal(live.hold, 3900);
  assert.equal(live.etaUnix, 1_800_002_400);
  const cached = diversionRows({ ...plan, alternates: undefined, weather: [{ icao: 'ZGSZ', runway: '33' }] });
  assert.deepEqual(cached.map(row => [row.icao, row.mdf, row.runway, row.etaUnix]), [['ZGSZ', 11100, '33', null]], 'plans saved before alternates were parsed');
  assert.deepEqual(diversionRows(null), []);
});

test('orders ATIS for arrival and keys saved entries to one flight plan', () => {
  const reports = [{ kind: 'DEP', code: 'K' }, { kind: 'ARR', code: 'B' }, { kind: 'ATIS', code: 'C' }];
  assert.deepEqual(arrivalAtisOrder(reports).map(report => report.kind), ['ARR', 'ATIS', 'DEP']);
  assert.deepEqual(reports.map(report => report.kind), ['DEP', 'ARR', 'ATIS'], 'input left untouched');
  const plan = { generatedUnix: 1, release: '2', flight: { airline: { callsign: 'CPA840' }, origin: 'VHHH', destination: 'KJFK', route: 'DCT', arrivalRunway: '04L', star: 'PUCKY1' }, planned: { times: { offBlockUnix: 5 } } };
  assert.match(arrivalKey(plan, '1'), /^akiefb-arrival-v1:/u);
  assert.notEqual(arrivalKey(plan, '1'), arrivalKey({ ...plan, release: '3' }, '1'));
  assert.equal(arrivalKey(null, '1'), null);
});

test('filters STARs, transitions and approaches by the entered runway', () => {
  const data = {
    stars: { '07L': ['SIER7A'], '07R': ['SIER7A', 'ABEY4A'], '25R': ['SIER7B'] },
    allStars: ['ABEY4A', 'SIER7A', 'SIER7B'],
    starProcedures: [
      { star: 'SIER7A', runways: ['07L', '07R'], transitions: ['SIERA'] },
      { star: 'ABEY4A', runways: ['07R'], transitions: ['ABBEY', 'NOMAN'] },
    ],
    approaches: [
      { label: 'ILS 07R', runway: '07R', transitions: [] },
      { label: 'RNAV Z 07R', runway: '07R', transitions: [] },
      { label: 'ILS 25R', runway: '25R', transitions: [] },
      { label: 'VOR-A', runway: null, transitions: [] },
    ],
  };
  const right = arrivalChecks(data, { rwy: '07r', star: 'abey4a', app: 'ILS 07R' });
  assert.deepEqual(right.starOptions, ['SIER7A', 'ABEY4A']);
  assert.deepEqual(right.transitions, ['ABBEY', 'NOMAN']);
  assert.deepEqual(right.approachOptions, ['ILS 07R', 'RNAV Z 07R', 'VOR-A']);
  assert.equal(right.starMismatch, false);
  assert.equal(right.approachMismatch, false);
  const wrong = arrivalChecks(data, { rwy: '25R', star: 'ABEY4A', app: 'ILS 07R' });
  assert.equal(wrong.starMismatch, true);
  assert.equal(wrong.approachMismatch, true);
  const blank = arrivalChecks(data, { rwy: '', star: '', app: '' });
  assert.deepEqual(blank.starOptions, data.allStars);
  assert.equal(blank.approachOptions.length, 4);
  assert.equal(arrivalChecks(data, { rwy: '99X', star: 'ABEY4A', app: 'ILS 07R' }).starMismatch, false, 'unknown runways are not judged');
  assert.deepEqual(runwayApproaches(data.approaches, '25R').map(row => row.label), ['ILS 25R', 'VOR-A']);
});

test('reads landing runways, STARs, approaches, ILS and frequencies from Little Navmap', t => {
  const folder = mkdtempSync(join(tmpdir(), 'akiefb-arrival-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'navdata.sqlite');
  assert.equal(readArrivalNavdata('VHHH', path).status, 'missing');
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE metadata (airac_cycle, data_source);
    INSERT INTO metadata VALUES ('2611', 'NAVIGRAPH');
    CREATE TABLE airport (airport_id, ident, icao, altitude, transition_altitude, transition_level, mag_var);
    INSERT INTO airport VALUES (1, 'VHHH', 'VHHH', 28, 9000, 11000, -3);
    CREATE TABLE runway (airport_id, primary_end_id, secondary_end_id, length, width);
    INSERT INTO runway VALUES (1, 1, 2, 12467, 197), (1, 3, 4, 13861, 197), (1, 5, 6, 12467, 197);
    CREATE TABLE runway_end (runway_end_id, name, has_closed_markings, is_takeoff, is_landing, heading, offset_threshold, altitude, ils_ident);
    INSERT INTO runway_end VALUES
      (1, '07R', 0, 1, 1, 70.9, 525, 27, 'IZSR'), (2, '25L', 0, 1, 1, 250.9, 0, 27, 'ITFL'),
      (3, '07C', 0, 1, 1, 70.9, 1955, 22, NULL), (4, '25C', 0, 1, 0, 250.9, 0, 22, NULL),
      (5, '07L', 0, 1, 1, 70.9, 571, 23, NULL), (6, '25R', 1, 1, 1, 250.9, 0, 23, NULL);
    CREATE TABLE approach (approach_id, airport_id, runway_end_id, fix_ident, arinc_name, runway_name, type, suffix);
    INSERT INTO approach VALUES
      (1, 1, NULL, 'SIER7A', 'RW07B', NULL, 'GPS', 'A'),
      (2, 1, 1, 'ABEY4A', 'RW07R', '07R', 'GPS', 'A'),
      (3, 1, NULL, 'TEST1', 'ALL', NULL, 'GPS', 'A'),
      (4, 1, 1, 'DEP1', 'RW07R', '07R', 'GPS', 'D'),
      (5, 1, 1, 'VH721', 'I07R', '07R', 'ILS', ''),
      (6, 1, 1, 'VH721', 'I07R', '07R', 'ILS', ''),
      (7, 1, 1, 'VH717', 'R07RY', '07R', 'RNAV', 'Y'),
      (8, 1, 1, 'VH721', 'R07RZ', '07R', 'RNAV', 'Z'),
      (9, 1, 1, 'VH721', 'L07R', '07R', 'LOC', ''),
      (10, 1, NULL, 'XX', 'VDM-A', NULL, 'VORDME', 'A');
    CREATE TABLE transition (approach_id, fix_ident);
    INSERT INTO transition VALUES (1, 'SIERA'), (2, 'ABBEY'), (5, 'LIMES'), (6, 'TD'), (6, 'LIMES'), (4, 'EXIT');
    CREATE TABLE ils (ident, frequency, loc_heading, mag_var, gs_pitch, loc_airport_ident, loc_runway_name);
    INSERT INTO ils VALUES ('IZSR', 110900, 71, -3, 3, 'VHHH', '07R'), ('ITFL', 110900, 251, -3, 3, 'VHHH', '25L'),
      ('XXXX', 109100, 10, 0, 3, 'ZZZZ', '07R');
    CREATE TABLE com (airport_id, type, frequency);
    INSERT INTO com VALUES (1, 'T', 118400), (1, 'T', 118200), (1, 'ATIS', 128200), (1, 'A', 119100), (1, 'G', 121600),
      (1, 'C', 129900), (1, 'T', 118200);
  `);
  db.close();

  const data = readArrivalNavdata('VHHH', path);
  assert.equal(data.status, 'ready');
  assert.deepEqual(data.runways, ['07C', '07L', '07R', '25L'], 'closed and take-off-only ends are left out');
  assert.deepEqual(data.runwayDetails['07R'], {
    lengthFt: 12467, widthFt: 197, headingTrue: 70.9, thresholdOffsetFt: 525, ldaFt: 11942, thresholdElevationFt: 27,
    ils: { ident: 'IZSR', frequencyMHz: '110.90', courseMag: 74, glideslopeDeg: 3 },
  });
  assert.equal(data.runwayDetails['07C'].ldaFt, 11906);
  assert.equal(data.runwayDetails['07C'].ils, null);
  assert.deepEqual(data.stars, { '07C': ['SIER7A', 'TEST1'], '07L': ['SIER7A', 'TEST1'], '07R': ['ABEY4A', 'SIER7A', 'TEST1'], '25L': ['TEST1'] });
  assert.deepEqual(data.starProcedures.find(row => row.star === 'ABEY4A'), {
    star: 'ABEY4A', runways: ['07R'], transitions: ['ABBEY'], entry: null, exit: null, transitionFixes: { ABBEY: null },
  });
  assert.ok(!data.allStars.includes('DEP1'), 'SIDs are not arrivals');
  assert.deepEqual(data.approaches.map(row => row.label), ['ILS 07R', 'RNAV Z 07R', 'RNAV Y 07R', 'LOC 07R', 'VOR DME-A']);
  assert.deepEqual(data.approaches[0].transitions, ['LIMES', 'TD'], 'duplicate coding merges transitions');
  assert.equal(data.approaches[0].ils.ident, 'IZSR');
  assert.equal(data.approaches[1].ils, null, 'RNAV approaches carry no localizer');
  assert.deepEqual(data.frequencies, [
    { label: 'ATIS', mhz: ['128.200'] }, { label: 'APP', mhz: ['119.100'] },
    { label: 'TWR', mhz: ['118.200', '118.400'] }, { label: 'GND', mhz: ['121.600'] },
  ]);
  assert.equal(data.brief.transitionAltitudeFt, 9000);
  assert.equal(readArrivalNavdata('ZZZZ', path).status, 'airport-missing');
});

test('parses every SimBrief alternate for the diversion table', () => {
  const base = {
    params: { units: 'KGS' }, general: { flight_number: '1' }, atc: { callsign: 'CPA1' },
    origin: { icao_code: 'RJTT' }, destination: { icao_code: 'VHHH', plan_rwy: '07R' },
  };
  const one = parseSimBrief({ ...base, alternate: { icao_code: 'zgsz', plan_rwy: '15', burn: '7100', ete: '1800', distance: '40', name: 'Shenzhen' } });
  assert.equal(one.flight.alternate, 'ZGSZ');
  assert.deepEqual(one.alternates, [{
    icao: 'ZGSZ', iata: null, name: 'Shenzhen', runway: '15', distanceNm: 40, burn: 7100, eteSeconds: 1800,
    cruiseAltitudeFt: null, timeZone: one.alternates[0].timeZone,
  }]);
  const many = parseSimBrief({ ...base, alternate: [{ icao_code: 'ZGSZ', burn: '7100' }, { icao_code: 'RCTP', burn: '13600' }, {}] });
  assert.equal(many.flight.alternate, 'ZGSZ');
  assert.deepEqual(many.alternates.map(row => [row.icao, row.burn]), [['ZGSZ', 7100], ['RCTP', 13600]]);
  assert.deepEqual(many.weather.map(row => row.icao), ['RJTT', 'VHHH', 'ZGSZ', 'RCTP']);
  assert.deepEqual(parseSimBrief(base).alternates, []);
});
