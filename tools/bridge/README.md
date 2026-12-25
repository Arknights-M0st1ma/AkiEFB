# AkiEFB Windows launcher

Open `AkiEFBBridge.exe` in the repository root. It runs or attaches to the Node service and shows simulator and tablet connection status.

## Build and run

```powershell
.\tools\bridge\build.ps1          # Build and copy the EXE to the repository root.
.\tools\bridge\build.ps1 -Run     # Build, copy and launch.
```

Use PowerShell 7 with the Windows .NET Framework 4.x compiler (`csc.exe`), Visual Studio Build Tools **Desktop development with C++** (x64) and a Windows SDK. The build compiles `XPlaneLauncher.c` with MSVC and embeds the resulting `.xpl` and `app.ico` in the Bridge. Intermediate files live in `tools/bridge/bin/`. Users of the portable build need no build tools.

The launcher starts the Node service with a hidden console after GitHub Device Flow
and the private repository access check succeed. It passes the session over a
private pipe. Closing the launcher stops the Node process it started. `PORT`
overrides the default port 4173.

The simulator selector defaults to X-Plane and saves the last choice through the Node service. `GET /api/xplane/events` provides connection and transport information by SSE. Non-loopback TCP connections indicate active tablets. The iPad address comes from the PC's network interfaces, preferring a Wi-Fi interface with a default gateway and a 192.168.x.x address.

Until a tablet connects, the Tablet card shows that address as a QR code, so the EFB can be opened on a phone or iPad by scanning instead of retyping an IP. The code disappears once a device is paired. `tools/bridge/QrCode.cs` is a C# port of the MIT-licensed encoder in [pids-jre-simulator](https://github.com/ksleungac/pids-jre-simulator/blob/master/qr.py) (byte mode, EC level L, versions 1–4 — 78 characters, which covers a LAN address); `test/qr-code.test.mjs` compiles it and compares the matrices against that reference's output.

## Settings

The window has five tabs including **Status**, **Voice packs**, **Manuals**, **Settings** and **About**. Open **Settings** for these options.

- **Simulator** — the X-Plane / MSFS 2024 switch. It reads and writes the service, so it is disabled until the bridge is connected. Changing it interrupts the current sample stream.
- **Test connection** — requests the service and reports the round-trip time and the simulator state, so a broken link is visible without opening the EFB.
- **Bridge Auto-Start** — start the Windows tray service with each selected simulator. This is independent of the simulator selector and **Minimize to tray on close**.
- **Accounts** — the SimBrief Pilot ID (the number in the SimBrief account settings) and the Hoppie ACARS logon code, which is reserved for CPDLC and not used yet. Both are edited here and stored by the service in `.local/settings.json` through `POST /api/bridge-settings`, which the service accepts from the loopback interface only; the EFB pages read them back and no longer keep an ID in the browser. **Save** commits both fields, <kbd>Enter</kbd> does the same and <kbd>Esc</kbd> drops the focus. The fields are drawn by the launcher, so the carets, the digit and letter filters and the 12-character limit are the same in both colour schemes.
- **Navdata** — the loaded Little Navmap package. Green shows the loaded AIRAC cycle and its validity window, amber the loaded and latest cycles when the package is out of date, red when nothing usable is loaded. **Browse…** imports a `.tar.xz` package, a `.zip` or the `little_navmap_navigraph.sqlite` file itself, with a progress bar; the previous database is kept in `.local/navdata-backup/`.
- **Night mode** — a dark palette for the whole launcher. The choice is saved in `.local/bridge-prefs.txt` and reused on the next start.
- **Minimize to tray on close** — opt-in (off by default). When enabled, closing the launcher window (`×` or <kbd>Alt+F4</kbd>) hides it to the Windows system tray while keeping the Node service running; clicking the tray icon or launching `AkiEFBBridge.exe` again restores the window, and **Exit** in the tray menu shuts down the launcher and service. Saved in `.local/bridge-prefs.txt`.
- **GitHub releases** — a filled button that opens the project's latest release page in the browser.

The About page lists the five newest releases with their dates and notes, and marks the entry that matches `package.json`. The list lives in `tools/bridge/Changelog.cs`; `test/bridge-changelog.test.mjs` fails when a version bump has no matching top entry, so release notes cannot fall behind the build.

The Status page repeats a missing or out-of-date package above the simulator card and links to Settings. Pages taller than the window scroll with the wheel; the scrollbar is an indicator only.

All four views are drawn by the launcher itself, so they follow the night-mode palette; the only native controls left are the voice pack guide, its folder button and the file dialog. Hover, the night switch, the simulator list, the account carets and the scroll offset animate through the same easing clock, so nothing snaps.

## Bridge Auto-Start

Open Bridge normally once to accept the current agreement. Each simulator starts Bridge minimized. If Bridge is already running, a second launch exits quietly. The saved simulator selection takes precedence over the startup default.

- **MSFS 2020 and 2024** — the launcher looks for a Microsoft Store or Steam configuration with `UserCfg.opt` or `exe.xml`. It manages the AkiEFB entry in the [MSFS launch document](https://fsuipc.com/community/fsuipc-faq-issues/msfs-fsuipc7-auto-start-with-msfs2020-2024/). Use **Repair** to fix a moved executable or an incomplete entry. A global launch block requires a separate decision by the user.
- **X-Plane 12** — Bridge reads `%LOCALAPPDATA%\x-plane_install_12.txt` and checks each directory for `X-Plane.exe` and `Resources\plugins`. **Find X-Plane…** saves extra locations in `.local\xplane-folders.txt`. Turning on a copy installs a [Windows x64 global plug-in](https://developer.x-plane.com/article/building-and-installing-plugins/) and `Bridge.ini` in `Resources\plugins\AkiEFBBridge\win_x64`. The [enable callback](https://developer.x-plane.com/article/developing-plugins/) starts Bridge with `--autostart --minimized --xplane`. No Windows login task or background watcher is needed.

Close the simulator before turning its switch off. Bridge removes only its registration or its own plug-in files. If the plug-in was replaced or modified, inspect its folder manually. Use **Repair** after moving the Bridge folder.

Run `node --test test/msfs-autostart.test.mjs test/xplane-autostart.test.mjs` to exercise temporary MSFS configurations and the compiled X-Plane plug-in with a test Bridge executable.

## MSFS 2024

Run the simulator and AkiEFB on the same Windows PC. Select **MSFS 2024** and enter the cockpit. The status card shows **SimConnect** once connected. Position, speed, altitude, fuel, weight and flight phase use read-only telemetry, while the route comes from SimBrief. Changing simulators interrupts the current sample stream. Waypoint records are stored separately by simulator.

The release includes `runtime/msfs/`. Rebuild the collector with the Visual Studio C++ x64 tools and the MSFS 2024 SDK. Use `MSFS2024_SDK` or `-SdkRoot` to specify the SDK path. [MSFS 2024 SDK](https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simconnect/simconnect-sdk/)

```powershell
.\tools\msfs\build.ps1
```

## Portable Node runtime

The launcher prefers bundled `runtime/node.exe`. The command-line fallback is `Start-AkiEFB.cmd`. Start a single service on port 4173.

```powershell
.\tools\bridge\fetch-node.ps1                  # Compressed portable runtime
.\tools\bridge\fetch-node.ps1 -Mode official   # Unmodified official executable
.\tools\bridge\fetch-node.ps1 -Force           # Fetch again
```

Measurements for Node v24.22.2 win-x64:

| Distribution | Size | Startup |
|---|---:|---:|
| Full official ZIP, extracted | 102.4 MB including npm, corepack, documentation and headers | — |
| Official `node.exe` | 89.6 MB | About 50 ms |
| UPX LZMA compressed `node.exe` | 22.3 MB | About 1.5 s |

AkiEFB requires only `node.exe`. If security software flags the compressed runtime, use `-Mode official`.

Search order: `AKIEFB_NODE`, `runtime/node.exe`, `HKLM\SOFTWARE\Node.js` `InstallPath`, `Program Files\nodejs`, `Program Files (x86)\nodejs`, `LocalAppData\Programs\nodejs`, WinGet Links, Volta, nvm, Chocolatey, and `PATH`. The launcher shows **No Node.js** and **Unavailable** if it cannot find a runtime.

## Updating

Select **Check for updates** to check public GitHub Releases (with automatic mirror fallback for Mainland China connectivity) without requiring a GitHub token. The updater uses HTTP `Range` requests to download only new or changed files from the release ZIP, verifies every file by SHA-256, and preserves `.local/`. [Using and publishing portable updates](../../docs/updates.md)
