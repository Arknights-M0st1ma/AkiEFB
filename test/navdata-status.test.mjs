import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { navdataPath, navdataStatus, verifyDatabase } from '../src/navdata-status.mjs';

const KEYS = ['state', 'path', 'cycle', 'revision', 'source', 'validFrom', 'validTo', 'bytes',
  'latest', 'latestValidFrom', 'latestValidTo', 'next', 'nextValidFrom', 'error'];

const noon = text => new Date(`${text}T12:00:00Z`);

function tempDir(t) {
  const directory = mkdtempSync(join(tmpdir(), 'akiefb-navdata-status-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

// The smallest Little Navmap database the validator accepts: just its metadata row.
function database(t, { cycle = '2611', source = 'NAVIGRAPH', info, metadata = true } = {}) {
  const directory = tempDir(t);
  const file = join(directory, 'little_navmap_navigraph.sqlite');
  const db = new DatabaseSync(file);
  try {
    if (metadata) {
      db.exec('CREATE TABLE metadata (airac_cycle, data_source)');
      db.prepare('INSERT INTO metadata (airac_cycle, data_source) VALUES (?, ?)').run(cycle, source);
    } else {
      db.exec('CREATE TABLE airport (airport_id)');
    }
  } finally {
    db.close();
  }
  if (info) writeFileSync(join(directory, 'cycle.json'), JSON.stringify(info));
  return file;
}

function corrupt(t) {
  const file = join(tempDir(t), 'little_navmap_navigraph.sqlite');
  writeFileSync(file, 'this is not a SQLite database');
  return file;
}

test('the status object always has the same JSON shape', t => {
  const missing = navdataStatus({ path: join(tempDir(t), 'absent.sqlite'), now: noon('2026-10-30') });
  assert.deepEqual(Object.keys(missing), KEYS);
  assert.deepEqual(missing, {
    state: 'missing', path: null, cycle: null, revision: null, source: null,
    validFrom: null, validTo: null, bytes: 0,
    latest: '2611', latestValidFrom: '2026-10-29', latestValidTo: '2026-11-25',
    next: '2612', nextValidFrom: '2026-11-26', error: null,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(missing)), missing);
  const ok = navdataStatus({ path: database(t), now: noon('2026-10-30') });
  assert.deepEqual(Object.keys(ok), KEYS);
  assert.deepEqual(JSON.parse(JSON.stringify(ok)), ok);
});

test('a current cycle with more than a week left is ok', t => {
  const file = database(t, { cycle: '2611', source: 'NAVIGRAPH' });
  assert.deepEqual(navdataStatus({ path: file, now: noon('2026-10-30') }), {
    state: 'ok', path: file, cycle: '2611', revision: null, source: 'NAVIGRAPH',
    validFrom: '2026-10-29', validTo: '2026-11-25', bytes: statSync(file).size,
    latest: '2611', latestValidFrom: '2026-10-29', latestValidTo: '2026-11-25',
    next: '2612', nextValidFrom: '2026-11-26', error: null,
  });
});

test('the last week of the current cycle is expiring', t => {
  const file = database(t, { cycle: '2611' });
  const state = now => navdataStatus({ path: file, now: noon(now) }).state;
  assert.equal(state('2026-10-29'), 'ok');
  assert.equal(state('2026-11-17'), 'ok'); // 8 days left
  assert.equal(state('2026-11-18'), 'expiring'); // 7 days left
  assert.equal(state('2026-11-25'), 'expiring'); // last day
  assert.equal(state('2026-11-26'), 'expired'); // 2612 is the current cycle by then
});

test('an older cycle is expired', t => {
  const file = database(t, { cycle: '2610' });
  const status = navdataStatus({ path: file, now: noon('2026-10-30') });
  assert.equal(status.state, 'expired');
  assert.equal(status.cycle, '2610');
  assert.equal(status.validFrom, '2026-10-01');
  assert.equal(status.validTo, '2026-10-28');
  assert.equal(status.latest, '2611');
  assert.equal(status.error, null);
  assert.equal(navdataStatus({ path: file, now: noon('2026-10-02') }).state, 'ok');
});

test('a cycle newer than the clock is ok rather than scary', t => {
  const file = database(t, { cycle: '2612' });
  const status = navdataStatus({ path: file, now: noon('2026-10-30') });
  assert.equal(status.state, 'ok');
  assert.equal(status.cycle, '2612');
  assert.equal(status.validFrom, '2026-11-26');
  assert.equal(status.validTo, '2026-12-23');
  assert.equal(navdataStatus({ path: database(t, { cycle: '2701' }), now: noon('2026-10-30') }).state, 'ok');
});

test('invalid databases explain themselves instead of throwing', t => {
  const cases = [
    ['non numeric cycle', database(t, { cycle: 'XX11' })],
    ['nonexistent cycle', database(t, { cycle: '2699' })],
    ['unsupported source', database(t, { source: 'FOREFLIGHT' })],
    ['missing metadata table', database(t, { metadata: false })],
    ['corrupt file', corrupt(t)],
  ];
  for (const [label, file] of cases) {
    const status = navdataStatus({ path: file, now: noon('2026-10-30') });
    assert.equal(status.state, 'invalid', label);
    assert.equal(status.path, file, label);
    assert.equal(status.cycle, null, label);
    assert.equal(status.bytes, statSync(file).size, label);
    assert.equal(typeof status.error, 'string', label);
    assert.ok(status.error.length > 0, label);
    const verified = verifyDatabase(file);
    assert.equal(verified.ok, false, label);
    assert.equal(verified.error, status.error, label);
    assert.deepEqual(Object.keys(verified), ['ok', 'error'], label);
  }
  const absent = verifyDatabase(join(tempDir(t), 'absent.sqlite'));
  assert.equal(absent.ok, false);
  assert.equal(typeof absent.error, 'string');
});

test('an import checks SQLite integrity outside the metadata table without slowing routine status reads', t => {
  const file = database(t);
  const db = new DatabaseSync(file);
  let sampleOffset;
  try {
    db.exec('CREATE TABLE sample (n); INSERT INTO sample VALUES (1)');
    const { rootpage } = db.prepare("SELECT rootpage FROM sqlite_schema WHERE name = 'sample'").get();
    sampleOffset = (rootpage - 1) * db.prepare('PRAGMA page_size').get().page_size;
  } finally {
    db.close();
  }
  // Damage only the synthetic table's page. SQLite metadata is still readable.
  const bytes = readFileSync(file);
  bytes.fill(0, sampleOffset);
  writeFileSync(file, bytes);
  assert.equal(navdataStatus({ path: file, now: noon('2026-10-30') }).state, 'ok');
  assert.equal(verifyDatabase(file).ok, false);
});

test('cycle.json supplies the revision and the published validity window', t => {
  const file = database(t, {
    cycle: '2611',
    source: 'JEPPESEN',
    info: {
      cycle: '2611', revision: '2', name: 'Little NavMap', build: '14.29', provider: 'JEPPESEN',
      manufacturerLong: 'NAVIGRAPH', manufacturerShort: 'NG', format: 'custom',
      validityPeriod: '2026-10-29/2026-11-25', createdOn: '2026-10-29 10:41:26 UTC',
    },
  });
  assert.deepEqual(verifyDatabase(file), {
    ok: true, cycle: '2611', revision: '2', source: 'JEPPESEN',
    validFrom: '2026-10-29', validTo: '2026-11-25', bytes: statSync(file).size,
  });
  const status = navdataStatus({ path: file, now: noon('2026-10-30') });
  assert.deepEqual([status.revision, status.source, status.validFrom, status.validTo], ['2', 'JEPPESEN', '2026-10-29', '2026-11-25']);
});

test('the published window wins over the calendar window', t => {
  const file = database(t, { cycle: '2611', info: { cycle: '2611', revision: '1', validityPeriod: '2026-10-29/2026-11-02' } });
  const status = navdataStatus({ path: file, now: noon('2026-10-30') });
  assert.equal(status.validTo, '2026-11-02');
  assert.equal(status.state, 'expiring');
});

test('a different or missing cycle in cycle.json cannot override SQLite AIRAC metadata', t => {
  for (const cycle of ['2611', undefined]) {
    const file = database(t, {
      cycle: '2612', info: { cycle, revision: '9', validityPeriod: '2026-10-29/2026-11-25' },
    });
    const status = navdataStatus({ path: file, now: noon('2026-12-12') });
    assert.deepEqual([status.state, status.cycle, status.revision, status.validFrom, status.validTo],
      ['ok', '2612', null, '2026-11-26', '2026-12-23']);
  }
});

test('invalid validity periods fall back as a pair instead of mixing windows', t => {
  for (const validityPeriod of ['2026-11-05/bad', '2026-11-20/2026-11-01', '2026-10-01/2026-10-28']) {
    const file = database(t, { cycle: '2611', info: { cycle: '2611', revision: 3, validityPeriod } });
    const status = navdataStatus({ path: file, now: noon('2026-10-30') });
    assert.deepEqual([status.validFrom, status.validTo], ['2026-10-29', '2026-11-25']);
  }
});

test('an unreadable cycle.json falls back to the cycle calendar', t => {
  const file = database(t, { cycle: '2611' });
  writeFileSync(join(dirname(file), 'cycle.json'), '{ not json');
  assert.deepEqual(verifyDatabase(file), {
    ok: true, cycle: '2611', revision: null, source: 'NAVIGRAPH',
    validFrom: '2026-10-29', validTo: '2026-11-25', bytes: statSync(file).size,
  });
  const status = navdataStatus({ path: file, now: noon('2026-10-30') });
  assert.equal(status.state, 'ok');
  assert.equal(status.revision, null);
});

test('sources are trimmed and upper cased', t => {
  const file = database(t, { cycle: '2611', source: ' jeppesen ' });
  const verified = verifyDatabase(file);
  assert.equal(verified.ok, true);
  assert.equal(verified.source, 'JEPPESEN');
  assert.equal(navdataStatus({ path: file, now: noon('2026-10-30') }).state, 'ok');
  assert.equal(verifyDatabase(database(t, { source: 'ng' })).source, 'NG');
});

test('navdataPath trusts an explicit path and the environment override', t => {
  const file = database(t);
  assert.equal(navdataPath(file), file);
  assert.equal(navdataPath(join(dirname(file), 'absent.sqlite')), undefined);
  assert.equal(navdataStatus({ path: join(dirname(file), 'absent.sqlite'), now: noon('2026-10-30') }).state, 'missing');
  const saved = process.env.AKIEFB_NAVDATA_PATH;
  try {
    process.env.AKIEFB_NAVDATA_PATH = file;
    assert.equal(navdataPath(), file);
  } finally {
    if (saved === undefined) delete process.env.AKIEFB_NAVDATA_PATH;
    else process.env.AKIEFB_NAVDATA_PATH = saved;
  }
});

test('AIRAC 2612 is not expired before the 2026-12-24 UTC rollover regardless of client timezone', t => {
  const file2612 = database(t, { cycle: '2612', source: 'NAVIGRAPH' });
  const file2613 = database(t, { cycle: '2613', source: 'NAVIGRAPH' });

  // Reported scenario: 2026-12-19 in UTC+08:00 (still valid through 2026-12-23, 2613 starts 2026-12-24).
  const dec19 = navdataStatus({ path: file2612, now: new Date('2026-12-19T12:00:00+08:00') });
  assert.equal(dec19.state, 'expiring');
  assert.equal(dec19.cycle, '2612');
  assert.equal(dec19.latest, '2612');
  assert.equal(dec19.validTo, '2026-12-23');
  assert.equal(dec19.next, '2613');
  assert.equal(dec19.nextValidFrom, '2026-12-24');

  // Local midnight in UTC+08:00 on 2026-12-24 is still 2026-12-23T16:00:00Z — must not advance early.
  const localMidnightPlus8 = navdataStatus({ path: file2612, now: new Date('2026-12-24T00:00:00+08:00') });
  assert.equal(localMidnightPlus8.state, 'expiring');
  assert.equal(localMidnightPlus8.latest, '2612');

  // 1 ms before UTC rollover is still 2612; exact UTC rollover switches to 2613.
  const beforeRollover = navdataStatus({ path: file2612, now: new Date('2026-12-23T23:59:59.999Z') });
  assert.equal(beforeRollover.state, 'expiring');
  assert.equal(beforeRollover.latest, '2612');

  const atRollover = navdataStatus({ path: file2612, now: new Date('2026-12-24T00:00:00.000Z') });
  assert.equal(atRollover.state, 'expired');
  assert.equal(atRollover.cycle, '2612');
  assert.equal(atRollover.latest, '2613');

  // Even in UTC-05:00 where local date is still Dec 23 evening, UTC rollover already made 2613 active.
  const utcMinus5AfterRollover = navdataStatus({ path: file2612, now: new Date('2026-12-23T19:00:00-05:00') });
  assert.equal(utcMinus5AfterRollover.state, 'expired');
  assert.equal(utcMinus5AfterRollover.latest, '2613');

  // Installing valid 2613 after rollover clears expiry.
  const updated = navdataStatus({ path: file2613, now: new Date('2026-12-24T00:00:00.000Z') });
  assert.equal(updated.state, 'ok');
  assert.equal(updated.cycle, '2613');
  assert.equal(updated.latest, '2613');
  assert.equal(updated.validFrom, '2026-12-24');
});
