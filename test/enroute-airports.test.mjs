import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { aircraftRunwayProfile, enrouteAirports } from '../src/enroute-airports.mjs';

test('large aircraft screening requires length, width, landing permission and approach on the same runway', t => {
  const root = mkdtempSync(join(tmpdir(), 'aki-enroute-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'nav.sqlite');
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE metadata (airac_cycle, data_source);
    INSERT INTO metadata VALUES ('2611', 'JEPPESEN');
    CREATE TABLE airport (airport_id, icao, ident, name, laty, lonx, altitude, is_closed, is_military);
    CREATE TABLE runway (airport_id, primary_end_id, secondary_end_id, length, width, surface);
    CREATE TABLE runway_end (runway_end_id, name, offset_threshold, has_closed_markings, is_landing);
    CREATE TABLE approach (airport_id, runway_end_id, type, suffix);
  `);
  const airport = db.prepare("INSERT INTO airport VALUES (?, ?, ?, 'Test airport', 0, ?, 20, ?, 0)");
  const runway = db.prepare('INSERT INTO runway VALUES (?, ?, -1, ?/.3048, ?/.3048, ?)');
  const end = db.prepare("INSERT INTO runway_end VALUES (?, '09', ?/.3048, 0, ?)");
  const procedure = db.prepare("INSERT INTO approach VALUES (?, ?, 'ILS', NULL)");
  const add = (id, code, length, width, options = {}) => {
    airport.run(id, code, code, .01 * id, options.closed ?? 0);
    runway.run(id, id, length, width, options.surface ?? null);
    end.run(id, options.offset ?? 0, options.landing ?? 1);
    if (options.approach !== false) procedure.run(id, id);
  };
  add(1, 'GOOD', 3300, 60);
  add(2, 'TINY', 1100, 20);
  add(3, 'NARR', 3300, 30);
  add(4, 'SHRT', 2900, 60, { offset: 200 });
  add(5, 'SHUT', 3300, 60, { closed: 1 });
  add(6, 'DEPT', 3300, 60, { landing: 0 });
  add(7, 'GRAS', 3300, 60, { surface: 'GRASS' });
  add(8, 'VFRX', 3300, 60, { approach: false });
  add(9, 'MIXD', 3300, 30);
  add(10, 'VHHX', 3300, 60);
  runway.run(9, 90, 1000, 60, null);
  end.run(90, 0, 1);
  procedure.run(9, 90);
  db.close();
  const result = enrouteAirports({ latitude: 0, longitude: 0, aircraft: 'A333' }, path);
  assert.deepEqual(result.airports.map(a => a.icao), ['GOOD']);
  assert.equal(result.airac, '2611');
  assert.equal(result.airports[0].landingLengthM, 3300);
  const light = enrouteAirports({ latitude: 0, longitude: 0, aircraft: 'SR22' }, path);
  assert.ok(light.airports.some(a => a.icao === 'TINY'));
});

test('unsupported aircraft fail closed and common aircraft use different screening sizes', () => {
  assert.equal(aircraftRunwayProfile('A388').widthM, 60);
  assert.equal(aircraftRunwayProfile('B77W').lengthM, 3000);
  assert.equal(aircraftRunwayProfile('A20N').lengthM, 2200);
  assert.equal(aircraftRunwayProfile('B38M').lengthM, 2200);
  assert.equal(enrouteAirports({ latitude: 0, longitude: 0, aircraft: 'ZZZZ' }).status, 'unknown-aircraft');
});
