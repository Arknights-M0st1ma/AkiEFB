import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

test('chart API negotiates gzip for large maps without changing the layer data', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'aki-chart-http-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'synthetic.sqlite');
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      CREATE TABLE metadata (airac_cycle, data_source);
      INSERT INTO metadata VALUES ('2611', 'NG');
      CREATE TABLE airport (icao, ident, lonx, laty, is_closed, longest_runway_length);
      WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM numbers WHERE n < 200)
      INSERT INTO airport SELECT printf('T%03d',n), '', 10+n/100.0, 50, 0, 8000 FROM numbers;
    `);
  } finally { db.close(); }

  const child = spawn(process.execPath, ['scripts/server.mjs'], {
    env: { ...process.env, PORT: '0', XPLANE_HOST: '127.0.0.1', XPLANE_PORT: '1',
      AKIEFB_APPDATA_DIR: dir, AKIEFB_SESSION_FILE: join(dir, 'session.json'),
      AKIEFB_SETTINGS_FILE: join(dir, 'settings.json'), AKIEFB_NAVDATA_PATH: file },
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  const [line] = await once(createInterface({ input: child.stdout }), 'line', { signal: AbortSignal.timeout(10000) });
  const url = 'http://127.0.0.1:' + line.match(/localhost:(\d+)/)[1] + '/api/chart?layers=airports&south=45&north=55&west=9&east=';
  const query = (encoding, east = 14) => fetch(url + east, { headers: { 'Accept-Encoding': encoding } });
  const compressed = await query('br, gzip');
  assert.equal(compressed.headers.get('content-encoding'), 'gzip');
  assert.equal(compressed.headers.get('vary'), 'Accept-Encoding');
  const data = await compressed.json();
  assert.equal(data.layers.airports.length, 200);
  for (const encoding of ['identity', 'gzip;q=0, identity']) {
    const plain = await query(encoding);
    assert.equal(plain.headers.get('content-encoding'), null);
    assert.equal(plain.headers.get('vary'), 'Accept-Encoding');
    assert.deepEqual(await plain.json(), data);
  }
  const small = await query('gzip', 10.02);
  assert.equal(small.headers.get('content-encoding'), null);
  assert.equal((await small.json()).layers.airports.length, 2);
});
