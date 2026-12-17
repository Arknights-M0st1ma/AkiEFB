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

AkiEFB pairs a lightweight Windows desktop launcher (`AkiEFBBridge.exe`) with a touch-friendly web EFB designed for iPad and desktop browsers. It imports your SimBrief operational flight plan, streams live telemetry from X-Plane 12 or MSFS 2024, and brings interactive fleet checklists, environmental icing advisories, Aero Chart Pro enroute & airport maps, live weather radar & VATSIM situational awareness, departure/arrival briefings, persistent OPS flight history, and automated cabin PA playback into one cohesive workspace.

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
      <img src="docs/screenshots/map-airport.png" alt="AkiEFB MAP offline OpenStreetMap airport layout for Munich (EDDM)" />
      <p align="center"><strong>MAP</strong> — Offline airport ground layouts with runways, taxiways &amp; stands (EDDM)</p>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <img src="docs/screenshots/dash-night.png" alt="AkiEFB DASH in airline night mode showing Flight Status, fuel, loadsheet, and OTP" />
      <p align="center"><strong>Night Theme</strong> — Airline-aware day, night, and original cockpit palettes</p>
    </td>
  </tr>
</table>

## Core Capabilities

### Live Simulator Telemetry & Three-Gate ACARS OOOI
- **X-Plane 12 & MSFS 2024**: Streams real-time aircraft position, attitude, ground speed, altitude, fuel, gross weight, wind, OAT/TAT, cloud/precipitation, and surface contamination telemetry.
- **Three-Gate OOOI Detection & Manual Editing**: Accurately detects **OUT** (Beacon ON + dynamic Parking Brake release + roll gate), **OFF** (liftoff), **ON** (touchdown), and **IN** (on-blocks shutdown) with live UTC/local OTP comparisons against the SimBrief OFP, inline manual UTC editing on **OTP**, and distinct `AUTO` vs. `MAN` provenance badges across **OTP**, **DASH**, and **OPS Conclusion** reports.
- **Landing Analysis**: Captures touchdown vertical speed (fpm), peak G-load, bounce count, flare profile curves, touchdown runway/distance, and rollout telemetry.
- **Flight Session Auto-Save & Recovery**: Persists active flights locally with 1-hour session recovery across launcher or browser restarts.

### Objective FCOM Icing Conditions Advisory
- **Real-Time Environmental Icing Detector**: Evaluates simulator ground OAT / in-flight TAT alongside visible moisture (clouds, precipitation, low visibility) and ground surface contamination with anti-flicker debounce.
- **Topbar Status Pill & Interactive Modal**: Displays a frosted ice-blue topbar status pill (`#icing-pill`) whenever icing conditions are active and opens an **ICE CONDITIONS ADVISORY** modal (`#icing-dialog`) with live telemetry breakdowns across Original, Airline Day, and Airline Night modes.

### Ground de-icing for simulation
Open **DEP → De-icing** or use the ground icing alert. Check the wing and local weather, then compare supported Type IV mixes against the expected wait. Select the actual mix and the UTC start of the final application to track estimated holdover time (HOT) in the header. [Coverage, assumptions and data sources](docs/portable.md#ground-de-icing).

### Enroute & Airport Maps (Aero Chart Pro)
- **Dual-Mode Bottom-Center Switcher, Auto-Switch & Dynamic Auto-Zoom**: Enlarged bottom-center `ENROUTE | AIRPORT MAP` pill switcher with Day, Night, Original, and chart-style palettes, automatic ground-view transitions & liftoff switch to `ENROUTE`, and smooth altitude/ground-speed dynamic auto-zoom while following.
- **Navigraph-Style Live Route Modification**: Edit routes directly on **MAP** via **`Route → Modify`** with navdata airway/waypoint parsing, instant map redraw, revert-to-OFP support, and live `DEP`/`ARR` procedure linkage.
- **Aeronautical Symbology & Weather Layers**:
  - Clean decluttered High Airway labels, curved RNP AR (`RF`/`AF`) procedure arcs, zoom-gated **Grid MORA** (`zoom >= 6.5`), airspace boundaries (FIR, ACC/CTA, TMA, CTR, SUA), holdings, heavy-aircraft runway filtering, and tap-to-inspect detail cards.
  - Default-ON zero-config hybrid **Weather Radar Echo Layer** (RainViewer primary + automatic Open-Meteo GFS precipitation fallback).
  - Route-scoped **ICAO SIGWX** vector overlays (SIGMETs, CB, CAT, jet streams, and tropopause) from SimBrief OFP and AWC feeds.
- **Live VATSIM Traffic, Enroute `CTR` Sectors & Runway Safety**:
  - Toggle **Layers → VATSIM Traffic**. Enroute labels show the callsign only. Tap an arrow or label for details. Airport Map also shows ground traffic, aircraft type and airborne altitude, with optional **Detail** labels. Your **VATSIM CID** filters out your own aircraft.
  - Toggleable **VATSIM Enroute `CTR`** sector boundaries (default OFF in **Layers**) paired with an independent 5-minute airborne English entry alert (`Entering XXX_CTR Airspace`) styled with a pale-blue card, ATC tower watermark, and one-click **`Tune COM1 STBY`** tuning for both MSFS 2024 and X-Plane 12.
  - Ground taxi **`APPROACHING RWY XX`** runway incursion prevention alert banner when taxiing toward a runway holding position/boundary.
- **[Airport Map](docs/ground-map.md)** includes 16 offline layouts. At other airports Bridge loads available OpenStreetMap detail on demand through OpenFreeMap, caches it locally and preserves Little Navmap runways, stands and BAY linking.

### Interactive Normal Checklists & OOOI Verification
- **Fleet Checklists**: Strictly manual, compact centered checklists (`560px` single-line Challenge / Response cards with full-width Below-the-Line dividers and bold green `Checklist Complete` banners) covering **Airbus A330** (10 phases / 69 items), **Airbus A350** (Classic ECL 9 phases / 55 items & 2021 Enhanced ECL 10 phases / 34 items), **Boeing B777** (10 phases / 45 items), and **Embraer E-Jets (`E170`/`E175`/`E190`/`E195`)** (9 phases / 61 items).
- **Auto-Match & Manual Override**: Launches from the green **`CHECKLIST`** button on **DASH**, automatically matching the active flight plan aircraft type while allowing persistent manual pack switching and one-click **`Auto-Match`** reset.
- **Opt-In OOOI Prerequisite Warnings**: Controlled by the **`Enable Checklist Reminders`** toggle in **Settings → Simulator** (default OFF) and automatically suppressed for unmatched aircraft types; when enabled for a matched or manually selected checklist, alerts the crew with a pale-yellow warning card (`<Phase Name> Checklist not complete`) on `OUT`, `OFF`, `ON`, and `IN` events.

### SimBrief OFP Integration & Local OFP Vault
- **One-Click OFP Import**: Imports flight routing, navlog, fuel & weight margins, alternates, weather, NOTAMs, and ATC flight plans directly from SimBrief.
- Open **View OFP** on the flight preview or tap **OFP** in the header during a flight. The reader shows the original SimBrief PDF or the same release’s imported HTML. Edits in AkiEFB never change this document. Older saved plans may lack an original.
- **Rolling 5-Flight Recent OFP Vault**: Automatically caches the **5 most recent OFPs** locally in OS AppData (`%LOCALAPPDATA%\AkiEFB\`) so active or previous plans remain loadable offline even after newer plans are generated on SimBrief.

### Persistent OPS Flight Logbook & Conclusion Reports
- **Automatic Flight Archiving**: Records and archives every completed **OPS Conclusion** report (planned vs. actual OOOI, fuel burn, landing metrics, efficiency gauges, and downsampled flight track) in OS AppData so flight logs survive restarts and app updates.
- **Browsable Flight History & Offline Track Preview**: Browse, inspect, and delete archived flights directly on the **OPS** page with lightweight offline SVG flight-track preview maps.

### Local backup and restore

On the Windows PC running Bridge, open the EFB at its **localhost** address and go to **Settings → Backup**. Choose the categories you want and select **Export backup**. The downloaded `.akiefb` file is **unencrypted**. Keep it private and store a copy on a separate drive. No cloud account is required.

- The default selection covers archived OPS flights, display and map preferences, weather and traffic layers, reminders, arrival wind, record time and cabin volumes. Select launcher preferences, manual bookmarks or pilot IDs and crew names separately. Credentials, active flight state, original OFPs, navdata, voice packs and manuals stay out of the file.
- On a tablet, export the current browser's preferences directly. To include its display preferences in future PC exports, enable **Include this display in PC backups** on a trusted local network. The PC retains the latest display settings for up to 12 browsers. Bookmarks require a separate export from that browser. Turning the option off removes that display from future exports.
- Choose **Open backup…** to preview a file. Choose a display profile if available, review the categories and select **Restore selected**. Settings replace the selected preferences. Bookmarks merge, and OPS skips existing, active or recoverable flights. A previously deleted flight can return if you explicitly import its history from an older file. Changes to record time are blocked during an active or recoverable flight.
- Reload the EFB after restoring. Restart the launcher if you restored launcher preferences or account identifiers. Each browser can restore its own display settings from the same file. Only the PC can import OPS and host settings.

### Optional encrypted cloud backups

Cloud requires an operator-provided HTTPS destination. This checkout ships without one. The [operator guide](cloud/README.md) covers the standalone storage service, invitations and revocation. No Microsoft or GitHub account is involved.

1. On the Bridge PC, open **Settings → Backup → Cloud**. Generate a recovery key and keep a separate offline copy before activating with your one-time invitation. Anyone holding the key can access your backups. The operator cannot recover a lost key.
2. The first connection starts in **Manual** mode. Choose **Back up now** or select **Automatic**, review the categories and save. The Bridge waits for local writes to finish, compresses the selected data and encrypts each snapshot on the PC. **Off** stops cloud transfers. Local export still works.
3. On a new PC, connect with the recovery key and open **Versions** before enabling automatic backup. Preview a version and select the items to restore. Review any conflicts on another PC before reconnecting. **Disconnect** forgets this PC's credentials and leaves existing server copies in place.

Automatic backup runs while Bridge is running. Browser preference updates require that browser to be open and connected. Enabling tablet display copies also includes the matching categories in PC cloud backups. The default server retains five versions. Keep an independent local export for long-term retention.

### Multi-Airline Themes & Automated Cabin PA
- **18 WCAG AA Airline Themes (Day & Night + Original)**: Dynamic airline branding with custom marks and Bridge launcher icons for `JAL`, `ANA`, `SKY`, `CES`, `CCA`, `HKE`, `CSN`, `APJ`, `ADO`, `FIN`, `AFR`, `BAW`, `KLM`, `DLH`, `DAL`, `AFL`, `UAL`, and `DKH`, alongside the stock Original cockpit theme (`CPA` and unconfigured carriers).
- **Automated & Manual Cabin PA (Native Bridge Audio)**: Supports 11 airline cabin announcement packs (`JAL Domestic`, `JAL Domestic Haneda Departure`, `JAL International`, `ANA Domestic`, `ANA International`, `HK Express`, `China Eastern`, `Cathay Pacific`, `Cathay Pacific Regional`, `Lufthansa`, and `Finnair`) played natively in-process inside `AkiEFBBridge.exe` (WPF `MediaPlayer`, zero external PowerShell processes) with automated flight-phase cues, manual `doors_closed` trigger, Previous / Now Playing / Up Next queue preview, Finnair randomized 2-of-4 music pool, and balanced boarding music playback.

## Workspace Pages

- **DASH** — Four-column operational overview with aircraft & route summary, live-linked DEP/ARR clearances, fuel & weight margins, loadsheet, green `CHECKLIST` & `DOCS` launchers, live Flight Status, OTP, refueling, efficiency readout, editable crew card, and persistent notepad.
- **CHECKLIST** — Two-column interactive fleet normal checklists with auto-matching, manual override, and OOOI prerequisite verification.
- **MAP** — Aero Chart Pro enroute chart and offline Airport Map with weather radar, SIGWX, Grid MORA, VATSIM traffic & `CTR` sectors, runway incursion alert, and historical flight track.
- **DEP & ARR** — Runway-filtered SIDs, STARs, coded transitions, approaches, ILS details, wind components, NOAA AWC METAR/TAF, VATSIM simulation ATIS, ATC flight plan, and diversion fuel calculations.
  - Tap a runway, then choose a SID on **DEP**, or an approach followed by a STAR on **ARR**. A single TRANS is shown on its card. Multiple branches open a separate choice. The final tap applies the selection immediately. **Undo** restores the previous selection.
  - **OFP** marks a planned procedure or branch. **MATCH** marks an alternative with a matching route fix and position. **APP VIA** selects an approach transition independently of **STAR TRANS**. You can still type clearances directly.
- **LOG** — Waypoint progress tracking with actual time/fuel checks and OFP-based revised estimates.
- **WX** — Airport weather, ETA-linked TAF periods, international SIGMETs, and an offline route basemap with Open-Meteo GFS cloud, precipitation, and 10 m wind overlays.
- **NOTAM** — Filter SimBrief departure, arrival, alternate and FIR notices by category. Summaries cover common international wording, including partial taxiway closures, conditional drone operations and approach chart changes. Check the displayed limits and conditions and expand the original notice for full details. Unrecognized wording keeps the decoded text.
- **ENROUTE** — Real-time diversion screening by aircraft and runway suitability with fuel checks and nominated alternate support.
- **OPS** — Post-flight conclusion recorded on engine shutdown, touchdown & flare analysis, and persistent AppData Flight History with offline SVG track previews.

## Supported Simulators

| Simulator | Connection | Telemetry & Radio Scope |
| --- | --- | --- |
| **X-Plane 12** (`12.1.1+`) | Local Web API (WebSocket with REST fallback, port `8086`) | Live aircraft state, fuel, weight, weather/icing, OOOI, flight events, and opt-in `COM1 Standby` tuning |
| **Microsoft Flight Simulator 2024** | Bundled native SimConnect collector (`runtime/msfs/AkiEFBMSFS.exe`) | Live aircraft state, fuel, weight, weather/icing, OOOI, per-frame touchdown sampling, and opt-in `COM1 Standby` tuning |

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
3. Double-click **`AkiEFBBridge.exe`** and review and accept the first-launch User Agreement.
4. Open **Settings → Accounts** in the launcher and enter your **SimBrief Pilot ID** (and optional **VATSIM CID** for traffic self-filtering).
5. Under **Simulator**, select **X-Plane** or **MSFS 2024**.
6. Connect your iPad to the same Wi-Fi network and scan the pairing QR code (or open the LAN URL shown in the launcher). On the PC, open `http://localhost:4173`.
   - *Tip*: In iPad Safari, choose **Share → Add to Home Screen** to launch AkiEFB full screen with its app icon.
7. On first entry, review the fetched SimBrief flight card (or pick a cached plan from **Recent OFPs**) and select **Confirm flight**.

See [docs/portable.md](docs/portable.md) for the complete portable setup guide.

## Navigation Data, Manuals & Optional Audio

AkiEFB does **not** bundle proprietary navigation databases, flight manuals, or cabin audio files.

- **Navigation data (Little Navmap AIRAC)**: Obtain a current Little Navmap navigation database independently under your provider's license. In the launcher under **Settings → NAVDATA**, click **Browse…** and select the `.tar.xz` archive or `little_navmap_navigraph.sqlite` file. AkiEFB unpacks it locally and updates without restarting.
- **Cabin announcements & manuals**: Cabin PA supports automated flight-phase cues, manual triggers, and boarding music played on the Windows host. Optional voice packs and flight manuals can be managed from the launcher's **Voice Packs** and **Manuals** tabs (GitHub sign-in required for private catalog access) or supplied locally by the user.

## Automatic Updates

The Windows launcher checks for newer GitHub Releases on startup. Choose **Update now** on the release card, or use **Check for updates** for a manual check and file repair. Public releases require no GitHub token.

- Downloads only changed files via HTTP Range requests (with automatic mirror and verified full-ZIP fallbacks) and verifies size, SHA-256 digest, and internal manifest before staging changes.
- Preserves `.local/` (settings, cached weather, navdata backups, and local resources) and OS AppData (`%LOCALAPPDATA%\AkiEFB\` OPS history, Recent OFPs, and DPAPI-encrypted GitHub authorization), while notifying open iPad/browser tabs with a one-tap **Reload Now** banner whenever the Bridge version advances.
- An optional read-only GitHub token remains supported for private pre-releases or avoiding unauthenticated GitHub API rate limits.

See [docs/updates.md](docs/updates.md) for details.

## Development & Contributing

AkiEFB uses standard ES modules with zero runtime npm dependencies, an automated Node test suite, and a C# WinForms desktop launcher compiled with Windows' built-in `.NET Framework 4.x` compiler.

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
3. **Never commit** proprietary navigation databases (`.sqlite`, `.tar.xz`), PDF documents (`.pdf`), audio files (`.mp3`, `.wav`), `.local/` personal files, cached flight plans, or credentials.
4. When adding or updating any third-party dependency, asset, or external API integration, update [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [docs/third-party-apis.md](docs/third-party-apis.md).

## Documentation

| Guide | Topic |
| --- | --- |
| [Changelog](CHANGELOG.md) | Release history and version highlights |
| [Portable Installation](docs/portable.md) | Windows portable setup and quick reference |
| [Updates & Publishing](docs/updates.md) | Automatic updates, optional tokens, and release workflow |
| [Technical Reference](docs/reference.md) | Navdata lookup order, SimBrief retries, DASH calculations, and defaults |
| [Windows Launcher](tools/bridge/README.md) | Bridge build, tabs, MSFS collector build, and portable Node setup |
| [Cabin PA & Audio](docs/aircraft-cabin.md) | Cabin announcement packs, flight-phase rules, and music playback |
| [LOG Page](docs/log-page.md) | Waypoint tracking and revised fuel/time estimates |
| [ARR Briefing](docs/arrival.md) | Arrival clearances, runway winds, approaches, and diversion fuel |
| [ENROUTE Diversion](docs/enroute.md) | Enroute diversion airport screening and nominated alternates |
| [Airport Ground Map](docs/ground-map.md) | Offline OpenStreetMap airport layouts and coverage |
| [Telemetry & X-Plane](docs/realtime-aircraft-otp.md) | Real-time fields, OOOI logic, [X-Plane DataRefs](docs/xplane-integration.md), and [live testing](docs/xplane-live-test.md) |
| [External API Terms](docs/third-party-apis.md) | Provider references, usage constraints, and ATIS opt-in flags |

## License & Third-Party Notices

- **AkiEFB source code**: Licensed under the [**MIT License**](LICENSE) (included at `docs/LICENSE` in portable builds).
- **Third-party software, SDKs, fonts, data, and artwork**: AkiEFB's MIT License applies **only** to AkiEFB's original source code and does not grant rights in bundled third-party components, Microsoft Flight Simulator SDK / Visual C++ Runtime binaries, fonts, geographical datasets, or airline marks. See [**THIRD_PARTY_NOTICES.md**](THIRD_PARTY_NOTICES.md), [licenses/](licenses/), and [docs/third-party-apis.md](docs/third-party-apis.md) for full provenance, licenses, and disclosures.

---

> **Disclaimer**: AkiEFB is developed strictly for desktop flight simulation. This application is not intended or approved for real-world flight operations. It is not affiliated with, endorsed by, or sponsored by any airline, aircraft manufacturer, or commercial EFB provider.
