<div align="center">

<img src="public/icons/akiefb.svg" alt="AkiEFB logo" width="84" height="84" />

# AkiEFB

**A desktop-bridged iPad & web electronic flight bag for X-Plane 12 and Microsoft Flight Simulator 2024.**

[![Release](https://img.shields.io/github/v/release/Arknights-M0st1ma/AkiEFB?style=flat-square&label=release)](https://github.com/Arknights-M0st1ma/AkiEFB/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20iPad%20%2F%20Web-4a5568?style=flat-square)](#system-requirements)
[![Simulators](https://img.shields.io/badge/simulators-X--Plane%2012%20%7C%20MSFS%202024-2b6cb0?style=flat-square)](#supported-simulators)

</div>

---

AkiEFB pairs a lightweight Windows desktop launcher (`AkiEFBBridge.exe`) with a touch-friendly web EFB designed for iPad and desktop browsers. It imports your SimBrief operational flight plan, streams live read-only telemetry from X-Plane 12 or MSFS 2024, and brings departure/arrival briefings, live weather, enroute diversion screening, offline airport ground maps, flight conclusion analysis, PDF manuals, and cabin PA playback into one cohesive workspace.

<p align="center">
  <img src="docs/screenshots/dash.png" alt="AkiEFB DASH view showing flight summary, fuel and weights, loadsheet, OTP, and crew" width="100%" />
</p>

## Interface

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/wx.png" alt="AkiEFB WX route weather map with GFS clouds, SIGMETs, METAR, and TAF timeline" />
      <p align="center"><strong>WX</strong> — Route basemap, Open-Meteo GFS layers, SIGMETs, METAR &amp; TAF</p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/map-airport.png" alt="AkiEFB MAP offline OpenStreetMap airport layout for KJFK" />
      <p align="center"><strong>MAP</strong> — Offline airport ground layouts with runways, taxiways &amp; stands</p>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <img src="docs/screenshots/arr.png" alt="AkiEFB ARR arrival briefing with runway wind components, approaches, weather, and diversion table" />
      <p align="center"><strong>ARR</strong> — Arrival clearances, runway wind components, approach details &amp; diversion fuel screening</p>
    </td>
  </tr>
</table>

## Key Features

- **DASH** — Four-column operational overview combining aircraft & route summary, live-linked DEP/ARR clearances, fuel & weight margins, loadsheet, OTP (planned vs. actual UTC/local times), refueling, efficiency readout, editable crew card, and persistent notepad.
- **DEP & ARR** — Runway-filtered SIDs, STARs, coded transitions, approaches, ILS details, wind components, NOAA AWC METAR/TAF, VATSIM simulation ATIS, ATC flight plan, and diversion fuel calculations.
- **LOG** — Waypoint progress tracking with actual time/fuel checks and OFP-based revised estimates.
- **WX** — Airport weather, ETA-linked TAF periods, international SIGMETs, and an offline route basemap with Open-Meteo GFS cloud, precipitation, and 10 m wind overlays.
- **NOTAM** — Decoded SimBrief departure, arrival, alternate, and FIR NOTAM briefing with filterable categories and original text.
- **ENROUTE** — Real-time diversion screening by aircraft and runway suitability with fuel checks and nominated alternate support.
- **MAP** — Enroute chart and Airport view combining user-supplied Little Navmap runways/stands with offline OpenStreetMap layouts for supported airports and direct BAY linking.
- **OPS** — Post-flight conclusion recorded on engine shutdown with planned vs. actual OOOI, touchdown sink rate, peak load, bounces, flare curves, and touchdown position.
- **DOCS & Cabin PA** — Built-in PDF.js manual viewer (text search, outline, bookmarks) and automated/manual PC cabin announcements with boarding music, plus airline day/night/original themes.

## Supported Simulators

| Simulator | Connection | Telemetry Scope |
| --- | --- | --- |
| **X-Plane 12** (`12.1.1+`) | Local Web API (WebSocket with REST fallback, port `8086`) | Read-only aircraft state, fuel, weight, OOOI, and flight events |
| **Microsoft Flight Simulator 2024** | Bundled native SimConnect collector (`runtime/msfs/AkiEFBMSFS.exe`) | Read-only aircraft state, fuel, weight, OOOI, and per-frame touchdown sampling |

## Quick Start

### System Requirements

- **Host PC**: Windows 10 or Windows 11 (x64) running X-Plane 12 (`12.1.1+`) or MSFS 2024.
- **Display**: iPad / tablet on the same Wi-Fi network (Safari recommended) or any modern browser on the Windows PC.
- **Flight planning**: A free [SimBrief](https://www.simbrief.com/) account (Pilot ID).
- **Source development only**: [Node.js](https://nodejs.org/) `22.13+` and Windows `.NET Framework 4.x` (`csc.exe`, built into Windows). No external npm packages are required.

### Download & Install (Windows Portable)

The Windows portable archive bundles the launcher, Node.js runtime, MSFS SimConnect collector, and third-party license notices—no separate Node.js installation is needed.

1. Download `AkiEFB-<version>-win64.zip` from [**GitHub Releases**](https://github.com/Arknights-M0st1ma/AkiEFB/releases/latest).
2. Extract the entire archive to a writable folder (keep all folders together).
3. Double-click **`AkiEFBBridge.exe`**.
4. Open **Settings → Accounts** in the launcher and enter your **SimBrief Pilot ID**.
5. Under **Simulator**, select **X-Plane** or **MSFS 2024**.
6. Connect your iPad to the same Wi-Fi network and scan the pairing QR code (or open the LAN URL shown in the launcher). On the PC, open `http://localhost:4173`.
   - *Tip*: In iPad Safari, choose **Share → Add to Home Screen** to launch AkiEFB full screen with its app icon.
7. On first entry, review the fetched SimBrief flight card and select **Confirm flight**.

See [docs/portable.md](docs/portable.md) for the complete portable setup guide.

## Navigation Data & Optional Resources

AkiEFB does **not** bundle proprietary navigation databases, flight manuals, or cabin voice audio.

- **Navigation data (Little Navmap AIRAC)**: Obtain a current Little Navmap navigation database independently under your provider's license. In the launcher under **Settings → NAVDATA**, click **Browse…** and select the `.tar.xz` archive or `little_navmap_navigraph.sqlite` file. AkiEFB unpacks it locally and updates without restarting.
- **Flight manuals (`DOCS`)**: Place local PDFs named `ICAO AIRCRAFT TYPE.pdf` in `.local/manuals/` (or point `.local/manuals-path.txt` to an existing folder). Users with authorized read access to the separate private resources repository (`JapanCoastGuard114514/AkiEFB-manuals`) can optionally sign in via GitHub Device Flow on the Windows host.
- **Cabin voice packs**: Install locally under `.local/cabin-packs/` or download through the launcher's **Voice packs** tab when authorized for the separate private resources repository. See [docs/aircraft-cabin.md](docs/aircraft-cabin.md).

## Automatic Updates

In the Windows launcher, click **Check for updates** to check the latest GitHub Release—no GitHub token is required for public releases. When an update or file repair is available, click **Download and update**:

- Verifies the release ZIP size, SHA-256 digest, and internal manifest before staging changes.
- Replaces only changed application files and preserves `.local/` (settings, cached weather, navdata backups, and local resources).
- An optional read-only GitHub token remains supported for private pre-releases or avoiding unauthenticated GitHub API rate limits.

See [docs/updates.md](docs/updates.md) for details.

## Development & Contributing

AkiEFB uses standard ES modules with zero runtime npm dependencies and a C# WinForms desktop launcher compiled with Windows' built-in `.NET Framework 4.x` compiler.

```powershell
# Clone the repository
git clone https://github.com/Arknights-M0st1ma/AkiEFB.git
cd AkiEFB

# Run the automated test suite (Node.js 22.13+)
npm test

# Build and run the Windows launcher
./tools/bridge/build.ps1 -Run
```

To build a full portable release archive locally (requires `runtime/node.exe`, provisioned via `./tools/bridge/fetch-node.ps1`):

```powershell
./tools/bridge/build.ps1
./tools/release/build-release.ps1
```

### Contribution Guidelines

1. Keep changes focused and run `npm test` before opening a pull request.
2. Follow the interface guidelines in [AGENTS.md](AGENTS.md) (shared theme tokens across Original, Day, and Night modes; semantic state colors).
3. **Never commit** proprietary navigation databases (`.sqlite`, `.tar.xz`), flight manuals (`.pdf`), cabin audio (`.mp3`, `.wav`), `.local/` personal files, cached flight plans, or credentials.
4. When adding or updating any third-party dependency, asset, or external API integration, update [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [docs/third-party-apis.md](docs/third-party-apis.md).

## Documentation

| Guide | Topic |
| --- | --- |
| [Portable Installation](docs/portable.md) | Windows portable setup, manuals, and quick reference |
| [Updates & Publishing](docs/updates.md) | Automatic updates, optional tokens, and release workflow |
| [Technical Reference](docs/reference.md) | Navdata lookup order, SimBrief retries, DASH calculations, and defaults |
| [Windows Launcher](tools/bridge/README.md) | Bridge build, tabs, MSFS collector build, and portable Node setup |
| [LOG Page](docs/log-page.md) | Waypoint tracking and revised fuel/time estimates |
| [ARR Briefing](docs/arrival.md) | Arrival clearances, runway winds, approaches, and diversion fuel |
| [ENROUTE Diversion](docs/enroute.md) | Enroute diversion airport screening and nominated alternates |
| [Airport Ground Map](docs/ground-map.md) | Offline OpenStreetMap airport layouts and coverage |
| [Cabin Announcements](docs/aircraft-cabin.md) | Voice packs, boarding music, and automated triggers |
| [Telemetry & X-Plane](docs/realtime-aircraft-otp.md) | Real-time fields, OOOI logic, [X-Plane DataRefs](docs/xplane-integration.md), and [live testing](docs/xplane-live-test.md) |
| [External API Terms](docs/third-party-apis.md) | Provider references, usage constraints, and ATIS opt-in flags |

## License & Third-Party Notices

- **AkiEFB source code**: Licensed under the [**MIT License**](LICENSE) (included at `docs/LICENSE` in portable builds).
- **Third-party software, SDKs, fonts, data, and artwork**: AkiEFB's MIT License applies **only** to AkiEFB's original source code and does not grant rights in bundled third-party components, Microsoft Flight Simulator SDK / Visual C++ Runtime binaries, fonts, geographical datasets, or airline marks. See [**THIRD_PARTY_NOTICES.md**](THIRD_PARTY_NOTICES.md), [licenses/](licenses/), and [docs/third-party-apis.md](docs/third-party-apis.md) for full provenance, licenses, and disclosures.

---

> **Disclaimer**: AkiEFB is developed strictly for desktop flight simulation. It is **not** certified or approved for real-world aviation, navigation, or flight operations. AkiEFB is an independent project and is not affiliated with or endorsed by any airline, simulator developer, or aviation data provider.
