import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = new URL('../', import.meta.url);
const source = path => fileURLToPath(new URL(path, repo));

const framework = process.env.SystemRoot ?? 'C:\\Windows';
const csc = [
  join(framework, 'Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'),
  join(framework, 'Microsoft.NET\\Framework\\v4.0.30319\\csc.exe'),
].find(existsSync);
const wpfDir = csc ? join(dirname(csc), 'WPF') : null;

const harness = `using System;
using System.IO;
using System.Threading;
using AkiEFB.Bridge;

static class BridgePrefsProbe
{
    static int Main(string[] args)
    {
        string root = args[0];
        if (args.Length == 2)
        {
            var result = UpdateForm.CheckQuiet(root, args[1]);
            if (result == null || !result.MetadataOnly || result.Version != "5.0.0" || !result.UpdateAvailable) return 16;
            File.WriteAllText(Path.Combine(root, "hang"), "");
            var watch = System.Diagnostics.Stopwatch.StartNew();
            if (UpdateForm.CheckQuiet(root, args[1], 250) != null || watch.ElapsedMilliseconds > 3500) return 17;
            return 0;
        }
        string prefPath = Path.Combine(root, ".local", "bridge-prefs.txt");

        // 1. Defaults when file does not exist: light mode, minimizeToTray OFF.
        if (BridgeForm.ReadNightPreference(root)) return 2;
        if (BridgeForm.ReadMinimizeToTrayPreference(root)) return 3;

        // 2. Legacy single-line "night" file stays night mode with minimizeToTray OFF.
        Directory.CreateDirectory(Path.GetDirectoryName(prefPath));
        File.WriteAllText(prefPath, "night");
        if (!BridgeForm.ReadNightPreference(root)) return 4;
        if (BridgeForm.ReadMinimizeToTrayPreference(root)) return 5;

        // 3. Round-trip save and load for all combinations.
        BridgeForm.SavePreferences(root, true, true);
        if (!BridgeForm.ReadNightPreference(root)) return 6;
        if (!BridgeForm.ReadMinimizeToTrayPreference(root)) return 7;

        BridgeForm.SavePreferences(root, false, true);
        if (BridgeForm.ReadNightPreference(root)) return 8;
        if (!BridgeForm.ReadMinimizeToTrayPreference(root)) return 9;

        BridgeForm.SavePreferences(root, true, false);
        if (!BridgeForm.ReadNightPreference(root)) return 10;
        if (BridgeForm.ReadMinimizeToTrayPreference(root)) return 11;

        // 4. Verify single-instance show-window event name is valid and signalable.
        string probeEventName = BridgeForm.ShowWindowEventName + ".Test." + Guid.NewGuid().ToString("N");
        bool createdNew;
        using (var listener = new EventWaitHandle(false, EventResetMode.AutoReset, probeEventName, out createdNew))
        {
            if (!createdNew) return 12;
            using (var sender = EventWaitHandle.OpenExisting(probeEventName))
            {
                sender.Set();
            }
            if (!listener.WaitOne(1000)) return 13;
        }
        return 0;
    }
}
`;

test('native Bridge preferences and startup update probe', async t => {
  if (!csc) return t.skip('csc.exe is not available');
  const directory = mkdtempSync(join(tmpdir(), 'aki-bridge-prefs-'));
  try {
    const probe = join(directory, 'BridgePrefsProbe.cs');
    const exe = join(directory, 'BridgePrefsProbe.exe');
    const installRoot = join(directory, 'install');
    mkdirSync(installRoot, { recursive: true });
    writeFileSync(probe, harness, 'utf8');
    try {
      execFileSync(csc, [
        '/nologo', '/target:exe', '/platform:anycpu', '/codepage:65001',
        '/main:BridgePrefsProbe', '/out:' + exe,
        '/r:System.dll', '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll',
        '/r:System.Security.dll', '/r:System.Web.Extensions.dll', '/r:System.Xml.dll',
        '/r:System.IO.Compression.dll', '/r:System.IO.Compression.FileSystem.dll',
        '/r:' + join(wpfDir, 'PresentationCore.dll'),
        '/r:' + join(wpfDir, 'WindowsBase.dll'),
        source('tools/bridge/AkiEFBBridge.cs'),
        source('tools/bridge/MsfsAutoStart.cs'),
        source('tools/bridge/XPlaneAutoStart.cs'),
        source('tools/bridge/NativeAudio.cs'),
        source('tools/bridge/GitHubLogin.cs'),
        source('tools/bridge/Navdata.cs'),
        source('tools/bridge/Updates.cs'),
        source('tools/bridge/FlightRecovery.cs'),
        source('tools/bridge/UserAgreement.cs'),
        source('tools/bridge/QrCode.cs'),
        source('tools/bridge/Changelog.cs'),
        probe,
      ], { stdio: 'pipe' });
      await t.test('legacy preferences and minimize-to-tray round-trip', () => {
        execFileSync(exe, [installRoot], { stdio: 'pipe', windowsHide: true });
      });
      await t.test('startup uses metadata only and times out with stdout still open', () => {
        mkdirSync(join(installRoot, 'scripts'));
        writeFileSync(join(installRoot, 'scripts', 'update.mjs'), `
          import { existsSync } from 'node:fs';
          let body = '';
          for await (const chunk of process.stdin) body += chunk;
          const input = JSON.parse(body);
          if (input.mode !== 'check' || input.startup !== true) process.exit(1);
          console.log(JSON.stringify({type: 'progress'}));
          if (existsSync('hang')) await new Promise(resolve => setTimeout(resolve, 5000));
          console.log(JSON.stringify({type: 'result', version: '5.0.0', metadataOnly: true, updateAvailable: true}));
        `);
        execFileSync(exe, [installRoot, process.execPath], { stdio: 'pipe', windowsHide: true, timeout: 10000 });
      });
    } catch (error) {
      if (error.code === 'EPERM') return t.skip('this sandbox cannot spawn the compiler');
      throw error;
    }
    assert.ok(existsSync(join(installRoot, '.local', 'bridge-prefs.txt')));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
