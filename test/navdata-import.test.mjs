import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const compiler = ['Framework64', 'Framework'].map(dir =>
  join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', dir, 'v4.0.30319', 'csc.exe')).find(existsSync);
const filename = 'little_navmap_navigraph.sqlite';
const probe = `
using System;
using System.IO;
using System.IO.Compression;
using AkiEFB.Bridge;

class Probe {
    static void Main(string[] args) {
        if (args[0] == "stall") {
            using (File.Create(args[1])) System.Threading.Thread.Sleep(10000);
            return;
        }
        if (args[0] == "both-pipes") {
            Console.Error.Write(new string('x', 256 * 1024));
            Console.Write("drained");
            return;
        }
        if (args[0] == "notice") {
            var info = new NavdataInfo {
                State = args[1],
                Cycle = args[2] == "-" ? null : args[2],
                Latest = args[3] == "-" ? null : args[3],
                Error = args.Length > 4 && args[4] != "-" ? args[4] : null,
            };
            var notice = info.Notice();
            Console.WriteLine(
                (info.Stale ? "stale" : "fresh") + "|" +
                (info.Ready ? "ready" : "not-ready") + "|" +
                (notice == null ? "none" : notice.Title + "|" + notice.Body + "|" + (notice.IsError ? "err" : "warn")));
            return;
        }
        var service = new NavdataService(args[0], args[1]);
        try {
            if (args[3].StartsWith("timeout")) {
                Action<Stream> stream = null;
                if (args[3] == "timeout-stream") stream = s => s.CopyTo(Stream.Null);
                NavdataService.RunTool("Probe.exe", "stall " + args[2], 1000, stream);
                return;
            }
            if (args[3] == "drain") {
                Console.WriteLine(NavdataService.RunTool("Probe.exe", "both-pipes", 5000));
                return;
            }
            if (args[3] == "zip") ZipFile.CreateFromDirectory("incoming", args[2]);
            using (var held = args[3] == "locked" ? File.OpenRead(service.DatabaseFile) : null) {
                var info = service.Import(args[2], p => {
                    if (p.Phase == "Installing" && args[3] == "remove-source") File.Delete(args[2]);
                });
                Console.WriteLine("ok " + info.Cycle);
            }
        } catch (Exception e) { Console.WriteLine("failed " + e.Message); }
    }
}
`;

function makeDatabase(dir, cycle, sidecars = false) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, filename);
  const db = new DatabaseSync(path);
  try {
    db.exec('CREATE TABLE metadata (airac_cycle, data_source)');
    db.prepare('INSERT INTO metadata VALUES (?, ?)').run(cycle, 'NAVIGRAPH');
  } finally { db.close(); }
  if (sidecars) {
    writeFileSync(join(dir, 'cycle.json'), JSON.stringify({ cycle, revision: 2 }));
    writeFileSync(join(dir, 'cycle_info.txt'), cycle);
  }
  return path;
}

test('Windows launcher imports only staged, validated data and preserves the old installation on failure',
  { skip: !compiler && 'Windows .NET compiler unavailable' }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'aki import '));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const name of ['scripts/navdata-status.mjs', 'src/navdata-status.mjs', 'src/navdata-cycle.mjs']) {
      cpSync(name, join(root, name));
    }
    const exe = join(root, 'Probe.exe');
    writeFileSync(join(root, 'Probe.cs'), probe);
    execFileSync(compiler, ['/nologo', '/codepage:65001', '/r:System.IO.Compression.dll', '/r:System.IO.Compression.FileSystem.dll',
      '/out:' + exe, join('tools', 'bridge', 'Navdata.cs'), join(root, 'Probe.cs')], { stdio: 'inherit' });
    const installed = join(root, 'navdata', 'little_navmap_db');
    const target = makeDatabase(installed, '2611', true);
    const backup = join(root, '.local', 'navdata-backup');
    const source = makeDatabase(join(root, 'incoming'), '2612');
    const original = readFileSync(target);
    const run = (file, mode = '') => execFileSync(exe, [root, process.execPath, file, mode], {
      timeout: 15_000, encoding: 'utf8', windowsHide: true, cwd: root,
      env: { ...process.env, APPDATA: root, AKIEFB_NAVDATA_PATH: target },
    }).trim();

    await t.test('selecting the active database leaves it and the backup untouched', () => {
      assert.match(run(target), /^failed /);
      assert.deepEqual(readFileSync(target), original);
      assert.equal(existsSync(backup), false);
    });
    await t.test('an invalid database does not affect the running installation', () => {
      const bad = makeDatabase(join(root, 'invalid'), 'BAD');
      assert.match(run(bad), /^failed /);
      assert.deepEqual(readFileSync(target), original);
    });
    await t.test('a metadata replacement failure restores the old set', () => {
      const incoming = makeDatabase(join(root, 'with-info'), '2612', true);
      const info = join(installed, 'cycle_info.txt');
      rmSync(info);
      mkdirSync(info);
      try {
        assert.match(run(incoming), /^failed /);
        assert.deepEqual(readFileSync(target), original);
        assert.equal(JSON.parse(readFileSync(join(installed, 'cycle.json'))).cycle, '2611');
      } finally {
        rmSync(info, { recursive: true });
        writeFileSync(info, '2611');
      }
    });
    await t.test('a busy SQLite file keeps the complete old installation after retry', () => {
      assert.match(run(source, 'locked'), /^failed /);
      assert.deepEqual(readFileSync(target), original);
      assert.equal(JSON.parse(readFileSync(join(installed, 'cycle.json'))).cycle, '2611');
      assert.equal(readFileSync(join(installed, 'cycle_info.txt'), 'utf8'), '2611');
      assert.deepEqual(readdirSync(backup), []);
    });
    await t.test('the staged copy survives source removal and drops obsolete sidecars', () => {
      const expected = readFileSync(source);
      assert.equal(run(source, 'remove-source'), 'ok 2612');
      assert.deepEqual(readFileSync(target), expected);
      assert.deepEqual(readdirSync(installed), [filename]);
      const backups = readdirSync(backup);
      assert.equal(backups.length, 1);
      assert.deepEqual(readFileSync(join(backup, backups[0], filename)), original);
    });
    await t.test('an archive installs matching sidecars and retains just one previous database', () => {
      makeDatabase(join(root, 'incoming'), '2613', true);
      assert.equal(run(join(root, 'cycle.zip'), 'zip'), 'ok 2613');
      assert.equal(readFileSync(join(installed, 'cycle_info.txt'), 'utf8'), '2613');
      assert.equal(JSON.parse(readFileSync(join(installed, 'cycle.json'))).cycle, '2613');
      assert.equal(readdirSync(backup).length, 1);
    });
    const tar = join(process.env.SystemRoot, 'System32', 'tar.exe');
    await t.test('xz and tar extract a synthetic package without stale metadata', { skip: !existsSync(tar) }, () => {
      const xz = join(root, 'tools', 'xz', 'xz.exe');
      cpSync('tools/xz/xz.exe', xz);
      const folder = join(root, 'airac');
      makeDatabase(folder, '2612');
      writeFileSync(join(folder, 'cycle.json'), JSON.stringify({ cycle: '2611' }));
      const archive = join(root, 'airac.tar');
      execFileSync(tar, ['-cf', archive, '-C', folder, '.']);
      execFileSync(xz, ['-k', archive]);
      assert.equal(run(archive + '.xz'), 'ok 2612');
      assert.deepEqual(readdirSync(installed), [filename]);
    });
    await t.test('drains both redirected pipes, times out and terminates stalled children', () => {
      assert.equal(run('ignored', 'drain'), 'drained');
      for (const mode of ['timeout', 'timeout-stream']) {
        assert.match(run(mode, mode), /^failed .*timed out/);
        // The child holds its marker exclusively until exit.
        assert.equal(readFileSync(join(root, mode)).length, 0);
      }
    });
    await t.test('Bridge navdata notice stays hidden before rollover and separates invalid/inconsistent metadata', () => {
      const checkNotice = (...args) => execFileSync(exe, ['notice', ...args], {
        timeout: 15_000, encoding: 'utf8', windowsHide: true, cwd: root,
      }).trim();
      assert.equal(checkNotice('ok', '2613', '2613', '-'), 'fresh|ready|none');
      assert.equal(checkNotice('expiring', '2612', '2612', '-'), 'fresh|ready|none');
      assert.equal(
        checkNotice('expired', '2612', '2613', '-'),
        'stale|not-ready|NAVDATA OUT OF DATE|Loaded cycle 2612, latest is 2613. Update it on the settings page.|warn',
      );
      assert.match(
        checkNotice('expired', '2612', '2612', '-'),
        /^stale\|not-ready\|NAVDATA METADATA INCONSISTENT\|.*\|err$/,
      );
      assert.match(
        checkNotice('invalid', '-', '2612', 'Corrupt metadata'),
        /^fresh\|not-ready\|NAVDATA INVALID\|Corrupt metadata\|err$/,
      );
      assert.match(
        checkNotice('missing', '-', '2612', '-'),
        /^fresh\|not-ready\|NAVDATA MISSING\|.*\|err$/,
      );
      assert.match(
        checkNotice('unknown', '2612', '-', 'Navdata status needs the Node runtime.'),
        /^fresh\|not-ready\|NAVDATA STATUS UNAVAILABLE\|Navdata status needs the Node runtime\.\|warn$/,
      );
    });
  });
