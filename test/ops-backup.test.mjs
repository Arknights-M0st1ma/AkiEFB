import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppDataStore } from '../src/appdata-store.mjs';
import { MAX_OPS_REPORT_BYTES, MAX_OPS_REPORTS, validateOpsReports } from '../src/ops-backup.mjs';
import { OpsRecorder } from '../src/ops.mjs';

async function archive(t) {
  const dir = await mkdtemp(join(tmpdir(), 'akiefb-backup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const history = join(dir, 'ops-history');
  return { store: createAppDataStore({ dir }), history, index: join(history, 'index.json') };
}

function report(id, completedUnix = 1700000000) {
  return {
    id, completedUnix, version: 1, simulator: 'xplane',
    flight: { origin: 'ZSSS', destination: 'VHHH', number: 'TEST1', aircraft: 'B738' },
    planned: { out: null, off: null, on: null, in: null },
    actual: { out: null, off: null, on: completedUnix - 60, in: completedUnix },
    landing: null,
  };
}

test('OPS backup round-trips recorder data and older v1 reports without OOOI sources or durations', async t => {
  const { store } = await archive(t);
  const plan = {
    flight: { airline: { callsign: 'TEST2', icao: 'TST' }, origin: 'ZSSS', destination: 'VHHH' },
    planned: { times: {}, weightUnit: 'kg', fuel: { trip: 5040 } },
  };
  const ops = new OpsRecorder({ id: '5c112349-e62a-4414-8433-202c97a994b8', plan, simulator: 'msfs2024' });
  for (let t = 0; t <= 70; t++) {
    ops.update({
      simTimeSec: t, receivedAtMs: 1700000000500 + t * 1000, onGround: t >= 5,
      engineRunning: [0, 0], groundSpeedMps: 0, latitude: 22.31, longitude: 113.91,
      verticalVelocityMps: -0.7, normalG: 1.1,
    }, { events: { on: { unix: 1700000005, source: 'manual' } } });
  }
  const recorded = JSON.parse(JSON.stringify(ops.report));
  recorded.landing.location = { icao: 'VHHH', runway: '07L', offsetM: 2, wind: { headwindKt: -3, crosswindKt: 5 } };
  recorded.track = { segments: [[[121.33, 31.2], [113.91, 22.31]]], plannedRoute: null };
  recorded.efficiency = { fuelDeltaKg: -120 };
  const legacy = report('old');
  await store.saveOpsReport(legacy);
  await store.saveOpsReport(recorded);
  const exported = await store.exportOpsReports();
  assert.deepEqual(exported, [recorded, legacy]);

  const { store: target } = await archive(t);
  assert.deepEqual(await target.importOpsReports(exported), { imported: 2, skipped: 0 });
  const restarted = createAppDataStore({ dir: target.dir });
  assert.deepEqual(await restarted.exportOpsReports(), exported);
  const [summary] = await restarted.listOpsReports();
  assert.equal(summary.actualSources.on, 'manual');
  assert.equal(summary.hasTrack, true);
  assert.equal(summary.runway, '07L');
});

test('OPS validation rejects unsafe, duplicate, oversized and non-renderable data before any write', async t => {
  const { store, history } = await archive(t);
  const item = report('valid');
  for (const patch of [
    { version: 2 }, { id: '../settings' }, { id: 'a'.repeat(81) }, { originalOfp: {} },
    { flight: { ...item.flight, pilotId: 'private' } }, { flight: { ...item.flight, originLatitude: -91 } },
    { flight: { ...item.flight, airline: { icao: 'TST', token: 'private' } } },
    { completedUnix: Number.MAX_VALUE }, { actual: { out: Infinity } }, { planned: null },
    { actualSources: { out: 'other' } }, { fuel: { taxiOut: {} } },
    { landing: {} }, { landing: { contacts: [null] } }, { landing: { contacts: [{ offsetSec: null }] } },
    { landing: { contacts: [], series: [null] } }, { landing: { contacts: [], location: { wind: { private: 1 } } } },
    { track: { segments: [[[181, 0]]] } }, { track: { segments: 'not an array' } },
    { track: { segments: [new Array(6001).fill([0, 0])] } },
    JSON.parse('{"__proto__":{}}'),
  ]) assert.throws(() => validateOpsReports([{ ...item, ...patch }]), /Invalid OPS report/);
  assert.throws(() => validateOpsReports(new Array(MAX_OPS_REPORTS + 1)), /Invalid OPS report list/);
  assert.throws(() => validateOpsReports([item, report('VALID')]), /Duplicate/);
  await assert.rejects(store.importOpsReports([item, report('bad/name')], { beforeCommit: assert.fail }), /Invalid/);
  await assert.rejects(readdir(history), { code: 'ENOENT' });
});

test('OPS export never includes orphan files or silently omits missing, mismatched or unreadable reports', async t => {
  const { store, history, index } = await archive(t);
  assert.deepEqual(await store.exportOpsReports(), []);
  await store.saveOpsReport(report('listed'));
  await writeFile(join(history, 'report-orphan.json'), 'not part of this archive');
  assert.deepEqual(await store.exportOpsReports(), [report('listed')]);
  const file = join(history, 'report-listed.json');
  for (const content of ['invalid', JSON.stringify(report('different')), JSON.stringify({ ...report('listed'), token: 'secret' })]) {
    await writeFile(file, content);
    await assert.rejects(store.exportOpsReports(), /OPS report/);
  }
  await truncate(file, MAX_OPS_REPORT_BYTES + 1);
  await assert.rejects(store.exportOpsReports(), /read OPS report/);
  await rm(file);
  await assert.rejects(store.exportOpsReports(), /read OPS report/);
  await writeFile(index, 'broken');
  await assert.rejects(store.exportOpsReports(), /OPS history index/);
  await assert.rejects(store.importOpsReports([report('new')]), /OPS history index/);
  assert.equal(await readFile(index, 'utf8'), 'broken');
});

test('OPS preview writes nothing and restore rechecks conflicts after a new local flight', async t => {
  const { store, history } = await archive(t);
  const source = [report('flight')];
  await assert.rejects(store.previewOpsImport([report('../bad')]), /Invalid OPS report/);
  assert.deepEqual(await store.previewOpsImport(source), { imported: 1, skipped: 0 });
  await assert.rejects(readdir(history), { code: 'ENOENT' });
  const current = report('flight', 1700000700);
  await store.saveOpsReport(current);
  assert.deepEqual(await store.importOpsReports(source), { imported: 0, skipped: 1 });
  assert.deepEqual(await store.exportOpsReports(), [current]);
});

test('OPS import merges once, blocks existing, reserved and orphan filenames and never overwrites', async t => {
  const { store, history, index } = await archive(t);
  await store.saveOpsReport(report('existing'));
  const orphan = join(history, 'report-Orphan.json');
  await writeFile(orphan, 'do not replace');
  const newer = report('newer', 1700000500);
  const reports = [
    report('EXISTING', 1700000800), report('active_1'), report('orphan'), newer,
  ];
  const excludeIds = ['active/1'];
  const preview = await store.previewOpsImport(reports, { excludeIds });
  assert.deepEqual(preview, { imported: 1, skipped: 3 });
  const result = await store.importOpsReports(reports, {
    excludeIds,
    async beforeCommit() {
      assert.deepEqual(JSON.parse(await readFile(join(history, 'report-newer.json'))), newer);
      assert.deepEqual(JSON.parse(await readFile(index)).map(item => item.id), ['existing']);
    },
  });
  assert.deepEqual(result, preview);
  assert.equal(await readFile(orphan, 'utf8'), 'do not replace');
  assert.deepEqual(await store.exportOpsReports(), [newer, report('existing')]);
  let commits = 0;
  const beforeCommit = () => { commits++; };
  assert.deepEqual(await store.importOpsReports([newer], { beforeCommit }), { imported: 0, skipped: 1 });
  assert.deepEqual(await store.importOpsReports([], { beforeCommit }), { imported: 0, skipped: 0 });
  assert.equal(commits, 2);
});

test('a failed settings commit removes only newly created OPS files and releases the lock', async t => {
  const { store, history } = await archive(t);
  await store.saveOpsReport(report('existing'));
  await assert.rejects(store.importOpsReports([report('existing'), report('new1'), report('new2')], {
    beforeCommit: async () => { throw new Error('settings unavailable'); },
  }), /settings unavailable/);
  assert.deepEqual((await readdir(history)).sort(), ['index.json', 'report-existing.json']);
  assert.deepEqual(await store.exportOpsReports(), [report('existing')]);
});

test('an OPS index commit failure rolls back settings and removes all staged files', async t => {
  const { store, history, index } = await archive(t);
  let rolledBack = false;
  await assert.rejects(store.importOpsReports([report('new')], {
    async beforeCommit() {
      await mkdir(index); // Block the atomic index rename after settings have committed.
      return async () => { rolledBack = true; await rm(index, { recursive: true }); };
    },
  }));
  assert.ok(rolledBack);
  assert.deepEqual(await readdir(history), []);
  assert.deepEqual(await store.importOpsReports([report('new')]), { imported: 1, skipped: 0 });
});

test('OPS exports see a consistent archive between queued imports, saves and deletions', async t => {
  const { store } = await archive(t);
  const restoring = store.importOpsReports([report('first')]);
  const snapshot = store.exportOpsReports();
  const deletion = store.deleteOpsReport('first');
  const saving = store.saveOpsReport(report('second'));
  await Promise.all([restoring, deletion, saving]);
  assert.deepEqual(await snapshot, [report('first')]);
  assert.deepEqual(await store.exportOpsReports(), [report('second')]);
});
