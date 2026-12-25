<div align="center">

<img src="public/icons/akiefb.svg" alt="AkiEFB logo" width="84" height="84" />

# AkiEFB

**A desktop-bridged iPad & web Electronic Flight Bag for MSFS 2020/2024 and X-Plane 12.**

[![Latest Release](https://img.shields.io/github/v/release/Arknights-M0st1ma/AkiEFB?style=flat-square&label=release)](https://github.com/Arknights-M0st1ma/AkiEFB/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/Arknights-M0st1ma/AkiEFB/release.yml?style=flat-square&label=build)](https://github.com/Arknights-M0st1ma/AkiEFB/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![Tests](https://img.shields.io/badge/tests-778%20passing-2ea043?style=flat-square)](#testing--contributing)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20iPad%20%2F%20Web-4a5568?style=flat-square)](#getting-started--installation)
[![Simulators](https://img.shields.io/badge/simulators-MSFS%202020%2F2024%20%7C%20X--Plane%2012-2b6cb0?style=flat-square)](#supported-simulators)

</div>

---

AkiEFB pairs a lightweight Windows desktop launcher (`AkiEFBBridge.exe`) with a zero-dependency, touch-friendly web EFB designed for iPad and desktop browsers. It imports your SimBrief OFP, streams live simulator telemetry, and unifies fleet checklists, ground de-icing & HOT tracking, Aero Chart Pro enroute & airport maps, live weather radar & VATSIM situational awareness, OOOI flight tracking, automated Cabin PA audio, and persistent OPS flight history in one cockpit workspace.

<p align="center">
  <img src="docs/screenshots/dash.png" alt="AkiEFB DASH view showing flight summary, fuel and weights, loadsheet, OTP, and crew" width="100%" />
</p>

<details>
<summary><strong>More Interface Previews (De-Icing &amp; HOT, Airport Traffic, Checklists, Route Modify, WX, Night Theme)</strong></summary>

<br />

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/deice-hot.png" alt="AkiEFB Ground De-Icing modal in Airline Day showing FAA Generic Type IV 75/25 active Holdover Time countdown, New treatment, and Clear record controls" />
      <p align="center"><strong>Ground De-Icing &amp; HOT</strong> — FAA Winter 2026–27 tables, active topbar countdown &amp; quick record controls</p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/airport-traffic-legend.png" alt="AkiEFB EDDM Airport Map showing Terminal 1 Pier stands 99–108, color-coded DEP, ARR, and OTHER VATSIM traffic, and the bottom-right legend" />
      <p align="center"><strong>Airport Map Traffic</strong> — EDDM T1 Pier stands 99–108, color-coded <code>DEP</code>/<code>ARR</code>/<code>OTHER</code> traffic &amp; legend</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/checklist.png" alt="AkiEFB two-column Airbus A350 Checklist view showing completed green cards above a full-width Below the Line divider" />
      <p align="center"><strong>Fleet Checklists</strong> — Auto-matched two-column A350 checklist with full-width Below-the-Line divider</p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/route-modify.gif" alt="Animated loop of AkiEFB Route Modify editing a SimBrief route and redrawing it live on the Enroute map" />
      <p align="center"><strong>Live <code>Route → Modify</code></strong> — Navdata-validated floating route editor with instant Enroute redraw</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/wx.png" alt="AkiEFB WX route weather map with GFS clouds, SIGMETs, METAR, and TAF timeline" />
      <p align="center"><strong>WX</strong> — Route basemap, Open-Meteo GFS layers, SIGMETs, METAR &amp; TAF</p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/map-airport.png" alt="AkiEFB MAP offline OpenStreetMap airport layout for Munich (EDDM)" />
      <p align="center"><strong>MAP</strong> — Offline OpenStreetMap airport ground layouts with runways, taxiways &amp; stands</p>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <img src="docs/screenshots/dash-night.png" alt="AkiEFB DASH in airline night mode showing Flight Status, fuel, loadsheet, and OTP" />
      <p align="center"><strong>Night Theme</strong> — Airline-aware Day, Night, and Original cockpit palettes</p>
    </td>
  </tr>
</table>

</details>

---

## Feature Overview

### 1. Flight Planning & Checklist System
- **SimBrief OFP Import & Original Reader**: One-click import of routing, navlog, fuel/weight margins, alternates, weather, NOTAMs, and ATC flight plans. Open **View OFP** on the preview or tap **OFP** in the header to read the original SimBrief PDF/HTML untouched by in-app route edits.
- **Rolling 5-Flight OFP Vault**: Automatically caches the **5 most recent OFPs** in `%LOCALAPPDATA%\AkiEFB\` so active and previous plans remain loadable offline.
- **Interactive Fleet Normal Checklists** are available from **DASH**. Open **CHECKLIST**, confirm the matched aircraft and tap each item to check it off. AkiEFB highlights the next item and shows a completion banner at the end of each phase. See [checklist sources and matching rules](docs/checklists.md) for the simulator adaptations and their limits.

| Fleet pack | Phases | Items | Auto-Match examples |
| :--- | :---: | :---: | :--- |
| **Airbus A220** | 13 | 87 | `BCS1`, `BCS3`, A220-100/300 |
| **Airbus A320ceo** | 11 | 51 | `A318`, `A319`, `A320`, `A321` |
| **Airbus A320neo** | 11 | 44 | `A19N`, `A20N`, `A21N`, A320neo |
| **Airbus A330 Family** | 10 | 69 | `A330`, `A332`, `A333`, `A338`, `A339` |
| **Airbus A350 Family (Classic ECL)** | 9 | 55 | `A350`, `A359`, `A35K` |
| **Airbus A350 Enhanced (2021)** | 10 | 34 | Manual selection |
| **Airbus A380** | 10 | 33 | `A388`, A380-800 |
| **Boeing 737 NG** | 10 | 56 | `B736`, `B737`, `B738`, `B739` |
| **Boeing 737 MAX** | 10 | 57 | `B37M`, `B38M`, `B39M`, `B3XM` |
| **Boeing 747-400 Passenger** | 10 | 37 | `B744`, 747-400ER |
| **Boeing 747-400 Freighter** | 10 | 39 | 747-400F, 747-400ERF, 747-400BCF, 747-400BDSF |
| **Boeing 747-8 Passenger** | 11 | 62 | `B748`, 747-8I |
| **Boeing 747-8 Freighter** | 11 | 62 | 747-8F or `B748` with a freighter designation |
| **Boeing 767** | 10 | 41 | `B762`, `B763`, `B764` |
| **Boeing 777 Family** | 10 | 45 | `B777`, `B772`, `B773`, `B77L`, `B77W`, `B77F` |
| **Embraer E-Jets** | 9 | 61 | `E170`, `E175`, `E75L`, `E75S`, `E190`, `E195`, `E290`, `E295`, ERJ170–195 |

- **Auto-Match, Persistent Override & Opt-In OOOI Warnings**: Automatically selects the matching checklist for the imported OFP while preserving manual pack overrides (`Auto-Match` reset included). An opt-in **`Enable Checklist Reminders`** toggle (**Settings → Simulator**, default OFF) warns with a pale-yellow `<Phase Name> Checklist not complete` card on `OUT`, `OFF`, `ON`, and `IN` while automatically suppressing alerts for unmatched aircraft types.

### 2. Flight Phases, Maps & Operational Data
- **OOOI tracking** records OUT through a brake release followed by sustained roll or confirmed ground displacement with independent movement cues. OFF, ON and IN can still be captured when OUT was missed. Inspect the detection path in **Settings → Simulator** or correct a time in **OTP**. See [OOOI diagnostics and simulator checks](docs/oooi-states.md).
- **Live METAR Alerts & Japanese QNH Conversion**: Flight-phase-aware METAR change pop-ups keep departure alerts active below Transition Altitude and mute arrival alerts upon touchdown (re-arming on go-around). Explicit Japanese QNH reports automatically display `inHg` equivalents on **DEP** and **ARR**.
- **[Departure and arrival procedures](docs/arrival.md#selecting-procedures)** share a runway-first selector. Preview a candidate, select the procedure and its transitions, then check the published legs in REVIEW. Check [SID and STAR suggestions](docs/procedure-advice.md) against the original OFP and [runway advice](docs/runway-advice.md) before selecting.
- **Aero Chart Pro (`ENROUTE` & `AIRPORT MAP`)**:
  - Tap an upcoming flight plan fix for [DIRECT TO](docs/log-page.md#direct-to-and-manual-checks). MAP and LOG share the target, skipped fixes and revised projections. Cancel with **EFB DCT ×** on either page. Set the aircraft FMS separately.
  - Switch between **ENROUTE** and **AIRPORT MAP** at the bottom of the map. AkiEFB switches to ENROUTE at liftoff and to the arrival airport after touchdown. Both maps offer independent orientation controls, aircraft follow and automatic zoom.
  - On **ENROUTE**, tap **N ↑** to rotate the map with the aircraft’s true heading. Tap **HDG ↑** to return to north up. **N ↑ · No heading** means the map will stay north up until a fresh heading is available. The map remembers your selection separately from **AIRPORT MAP**.
  - **Navigraph-Style `Route → Modify`**: Live route editing validated against local Little Navmap navdata with instant redraw, revert-to-OFP, and `DEP` (SID) / `ARR` (STAR & Approach) linkage.
  - **Weather & Aeronautical Layers**: Default-ON hybrid **Weather Radar** (RainViewer primary + Open-Meteo GFS fallback), route-scoped **ICAO SIGWX**, zoom-gated **Grid MORA** (`zoom >= 6.5`), RNP AR curved arcs, airspace layers, and **16 offline OSM airport layouts** plus on-demand OpenFreeMap detail with automatic buffered apron supplements for uncovered AIRAC stands worldwide.
  - **VATSIM Traffic, `CTR` Sectors & Runway Safety**: Color-coded **`DEP`** (cyan/sky blue), **`ARR`** (amber), and **`OTHER`** (slate) traffic on `AIRPORT MAP` with a compact bottom-right legend and inspect role badges; toggleable **VATSIM `CTR`** sector polygons (default OFF in **Layers**) with an independent 5-minute airborne entry alert (`Entering XXX_CTR Airspace`) and one-click **`Tune COM1 STBY`**; plus ground taxi **`APPROACHING RWY XX`** runway incursion warnings.
- **OPS Conclusion, Touchdown Grading & Persistent History**: Captures touchdown rate, peak G, bounce count, flare curve, runway/rollout metrics, and smooth-touchdown **gold grades** (honoring reduced motion), automatically archiving reports with offline SVG track previews in `%LOCALAPPDATA%\AkiEFB\`.
- **Objective FCOM Icing Conditions Advisory**: Evaluates ground OAT / in-flight TAT, clouds, precipitation, low visibility, and surface contamination to surface an ice-blue topbar status pill (`#icing-pill`) and interactive **ICE CONDITIONS ADVISORY** modal.

### 3. Ground De-Icing & Holdover Time (HOT) Tool
Open **DEP → De-icing** or jump directly from a ground icing alert ([docs/portable.md#ground-de-icing](docs/portable.md#ground-de-icing)):
- **FAA Winter 2026–27 Tables**: Implements Tables 1 (active frost), **20 (`FAA Generic Type IV` conservative baseline)**, 32 & 33 (`Clariant Safewing MP IV LAUNCH`, `Chongqing Joba Chemical FW-IV`), and 57 (prevailing-visibility + OAT + solar daylight/night snow intensity).
- **Preflight METAR Preview**: Inspect departure METAR conditions, OAT, and recommended fluid mixes (`Suggested` least-concentrated valid mix) before simulator telemetry connects (`PREFLIGHT PREVIEW` badge; recording unlocks once live ground telemetry is active).
- **Accurate HOT Tracking & Resilient State Machine**:
  - Preserves exact seconds on default current-UTC spray start, allows **same-minute corrections** via **New treatment** (keeping weather & product selected), and provides a **`Clear record`** button to discard accidental or cancelled treatments.
  - Tracks monotonic HOT in the topbar (`#hot-pill`, collapsing `#icing-pill` to a compact icon) with explicit shortening explanations (`Shortened by <weather> · min <OAT>`), distinct **`HOT · Invalid`** (danger) vs. **`HOT · Review`** (amber) states, mild above-`0°C` taxi warming tolerance (clamped to the `−3°C and above` band without adding time), `<= 5 s` backward clock-jitter tolerance, and non-destructive temporary review on telemetry gaps. Clears automatically at liftoff.

### 4. UI, Themes, Cabin PA & Backups
- **19 Airline Profiles (18 WCAG AA Day/Night Themes + Original)**: Dynamic branding, logos (with IATA→ICAO prefix resolution such as `CX584 → CPA`), and Bridge icons for `JAL`, `ANA`, `SKY`, `CES`, `CCA`, `HKE`, `CSN`, `APJ`, `ADO`, `FIN`, `AFR`, `BAW`, `KLM`, `DLH`, `DAL`, `AFL`, `UAL`, `DKH`, and stock `CPA` / Original cockpit palettes.
- **Replayable What's New Tour**: Highlights newly changed controls after flight activation; replay anytime via **Settings → System → What's new**.
- **Automated Cabin PA (16 Voice Pack Presets)**: Starts in `AUTO` once connected, automatically matches an installed voice pack to the imported OFP airline & route (with per-flight override), plays natively in-process inside `AkiEFBBridge.exe` (WPF `MediaPlayer`, zero external PowerShell windows), supports shuffled boarding/arrival playlists, and prioritizes landing announcements over music ([docs/aircraft-cabin.md](docs/aircraft-cabin.md)).
- **Local & Optional Encrypted Cloud Backups**: Export/restore preferences, display profiles (up to 12 paired tablet browsers), bookmarks, and OPS history via `.akiefb` archives in **Settings → Backup**, or connect an optional operator-hosted encrypted Cloud backup service ([cloud/README.md](cloud/README.md)).

### 5. Desktop Bridge & simulator auto-start (`AkiEFBBridge.exe`)

In the Windows launcher, open **Settings → Bridge Auto-Start**. Turn on each simulator installation that should start Bridge in the Windows tray. The next launch starts the service without opening a browser, changing your saved simulator choice or bringing an existing Bridge window to the front.

- **MSFS 2020 and 2024** — Bridge detects Microsoft Store and Steam installations. It backs up `exe.xml` as `exe.xml.akiefb.bak` and manages its own launch entry. Use **Repair** if the path or launch settings need updating.
- **X-Plane 12** — If your copy is missing, click **Find X-Plane…** and select `X-Plane.exe`. Enabling the switch installs a small startup plug-in under `Resources/plugins/AkiEFBBridge`. Close X-Plane and turn off the switch to remove it.
- **Incremental Range Auto-Updates & Upgrade Resilience**: Downloads only changed files via HTTP Range requests with SHA-256 verification and automatic mirror/full-ZIP fallbacks ([docs/updates.md](docs/updates.md)), preserves `.local/` and `%LOCALAPPDATA%\AkiEFB\` (including DPAPI-encrypted GitHub credentials), and prompts open iPad/browser tabs with a one-tap **Reload Now** banner whenever Bridge updates.

<p align="center">
  <img src="docs/screenshots/bridge-msfs-autostart.png" alt="Bridge Settings showing separate auto-start switches for MSFS 2024 and X-Plane 12" width="380" />
</p>

<details>
<summary><strong>Workspace Pages & Supported Simulators Reference</strong></summary>

#### Workspace Pages
| Page | Purpose |
| :--- | :--- |
| **DASH** | Four-column operational hub: aircraft/route summary, DEP/ARR clearances, fuel & weight margins, loadsheet, `CHECKLIST` & `DOCS` launchers, Flight Status, OTP, refueling, efficiency gauges, crew card, and persistent notepad. |
| **CHECKLIST** | Interactive two-column fleet normal checklists with auto-matching, manual overrides, and opt-in OOOI prerequisite verification. |
| **MAP** | Aero Chart Pro enroute and airport maps with independent heading-up modes, Weather Radar, SIGWX, Grid MORA, `Route → Modify`, color-coded VATSIM traffic & legend, `CTR` sectors, runway incursion banner, and flight track. |
| **DEP & ARR** | Runway-first SID/STAR/Approach & transition selectors with `OFP` / `MATCH` / `ENTRY` / `SUGGESTED` tags, wind components, METAR/TAF (with Japanese QNH `inHg`), separate [ATIS source choices](docs/reference.md#atis-sources) for departure and arrival, Ground De-icing advisor, and diversion fuel. |
| **LOG** | Follow the [departure](docs/log-page.md#departure-clearance) and [arrival](docs/log-page.md#arrival-clearance) selected on DEP and ARR, including transitions, approach and runway. Record actual times and fuel for updated OFP-based estimates. |
| **WX** | Airport METAR/TAF, ETA-linked TAF windows, international SIGMETs, and Open-Meteo GFS cloud/precip/wind route map. |
| **NOTAM** | Categorized SimBrief departure, arrival, alternate, and FIR notices with local plain-language headlines and raw text expansion. |
| **ENROUTE** | Real-time diversion airport screening by aircraft/runway suitability and fuel margins. |
| **OPS** | Post-flight conclusion report, touchdown/flare analysis with gold grades, and searchable AppData Flight History with SVG track previews. |

#### Supported Simulators
| Simulator | Connection | Telemetry, Radio & Auto-Start Scope |
| :--- | :--- | :--- |
| **MSFS 2024** (MS Store & Steam) | Bundled native SimConnect collector (`runtime/msfs/AkiEFBMSFS.exe`) | Live state, fuel/weight, icing, OOOI, per-frame touchdown sampling, opt-in `COM1 STBY` tuning, `exe.xml` auto-start |
| **MSFS 2020** (MS Store & Steam) | `exe.xml` auto-start via `AkiEFBBridge.exe` (SimConnect worker) | `exe.xml` auto-start integration (`BRIDGE AUTO-START` card) & SimConnect bridge |
| **X-Plane 12** (`12.1.1+`) | Local Web API (WebSocket with REST fallback, port `8086`) | Live state, fuel/weight, icing, OOOI, flight events, opt-in `COM1 STBY` tuning, optional Bridge startup plug-in |

</details>

---

## Getting Started & Installation

### Path A: End Users (Windows Portable Release)
The portable `win64` ZIP bundles `AkiEFBBridge.exe`, the Node.js runtime, `AkiEFBMSFS.exe`, `xz.exe`, and third-party notices—**no separate Node.js installation required**.

- **Prerequisites**: Windows 10/11 (x64), MSFS 2020/2024 or X-Plane 12 (`12.1.1+`), a free [SimBrief](https://www.simbrief.com/) Pilot ID, and an iPad/tablet (Safari recommended) or desktop browser on the same Wi-Fi network.

1. Download **`AkiEFB-0.19.0-win64.zip`** (or latest) from [**GitHub Releases**](https://github.com/Arknights-M0st1ma/AkiEFB/releases/latest).
2. Extract the entire archive to a writable folder (keep all subdirectories together).
3. Double-click **`AkiEFBBridge.exe`** and accept the first-launch User Agreement.
4. In Bridge **Settings → Accounts**, enter your **SimBrief Pilot ID** (and optional **VATSIM CID** to filter out ownship traffic).
5. In Bridge **Settings → Simulator**, pick **MSFS 2024** or **X-Plane**.
6. *(Optional)* In the Windows launcher, open **Settings → Bridge Auto-Start** and turn on MSFS or X-Plane to start Bridge in the tray with that simulator.
7. *(Optional)* In Bridge **Settings → NAVDATA**, import your Little Navmap AIRAC database (`.tar.xz` or `little_navmap_navigraph.sqlite`). AkiEFB does not bundle proprietary navdata, manuals, or audio packs.
8. Open `http://localhost:4173` on your PC or scan the launcher's QR code from your iPad (*Tip*: in iPad Safari, tap **Share → Add to Home Screen** for full-screen mode).

See [docs/portable.md](docs/portable.md) for the complete portable setup guide.

### Path B: Local Development & Build
AkiEFB uses native ES modules with **zero runtime npm dependencies**. For a local build, install [Node.js](https://nodejs.org/) 22.13 or newer, PowerShell 7, and Visual Studio Build Tools with **Desktop development with C++** (x64) and a Windows SDK. The build uses Windows' .NET Framework 4.x compiler for the Bridge and MSVC for its embedded X-Plane plug-in.

```powershell
# 1. Clone the repository
git clone https://github.com/Arknights-M0st1ma/AkiEFB.git
cd AkiEFB

# 2. Run the full automated test suite (Node + native C# Bridge tests)
npm test

# 3. Build and run AkiEFBBridge.exe
./tools/bridge/build.ps1 -Run

# Optional: test silent tray-minimized auto-start mode
./AkiEFBBridge.exe --autostart --minimized
./AkiEFBBridge.exe --autostart --minimized --xplane
```

To stage and package a full portable Windows release archive locally (provision `runtime/node.exe` once via `./tools/bridge/fetch-node.ps1`):

```powershell
./tools/bridge/build.ps1
./tools/release/build-release.ps1
```

---

## Recent Highlights

| Release | Date | Key Changes |
| :--- | :--- | :--- |
| [**v0.16.0**](https://github.com/Arknights-M0st1ma/AkiEFB/releases/tag/v0.16.0) | 2026-12-17 | Ground De-Icing & HOT advisor (`FAA Generic Type IV`, preflight preview, `Clear record`, warming/clock resilience); local & optional encrypted Cloud backups (`Settings → Backup`); 5 new Cabin PA voice pack presets (16 total) with OFP airline/route auto-matching & shuffled music; heading-up Airport Map & return-to-aircraft control; Japanese QNH `inHg` display; OPS gold touchdown grades; OOOI diagnostics & 7-step What's New tour. |
| [**v0.15.1**](https://github.com/Arknights-M0st1ma/AkiEFB/releases/tag/v0.15.1) | 2026-12-14 | MSFS 2020 & 2024 `exe.xml` auto-start card & silent `--autostart --minimized` tray boot; `AIRPORT MAP` `DEP`/`ARR`/`OTHER` color-coding & bottom-right legend; auto-supplemented aprons for uncovered AIRAC stands + `EDDM` T1 Pier stands `99–108`; OOOI mid-flight gap & clock-jump resilience; IATA callsign logo resolution (`CX584 → CPA`). |
| [**v0.15.0**](https://github.com/Arknights-M0st1ma/AkiEFB/releases/tag/v0.15.0) | 2026-12-12 | Replayable What's New tour; Original SimBrief OFP PDF/HTML reader; runway-first `DEP`/`ARR` selectors with `OFP`/`MATCH` tags; on-demand OpenFreeMap airport detail; international NOTAM headlines. |
| [**v0.14.0**](https://github.com/Arknights-M0st1ma/AkiEFB/releases/tag/v0.14.0) | 2026-12-11 | Enlarged bottom-center `ENROUTE \| AIRPORT MAP` switcher, liftoff auto-switch, altitude/ground-speed dynamic auto-zoom, and Navigraph-style `Route → Modify` live editor. |

Full release history: [CHANGELOG.md](CHANGELOG.md) · [All GitHub Releases](https://github.com/Arknights-M0st1ma/AkiEFB/releases)

---

## Project Structure & Tech Stack

- **Stack**: Vanilla HTML/CSS/ES Modules frontend · Node.js `22.13+` zero-dependency HTTP/SSE backend (`node:sqlite`, `node:test`) · C# `.NET Framework 4.x` WinForms + WPF `MediaPlayer` desktop Bridge · Native C++ MSFS SimConnect collector.

```text
AkiEFB/
├── public/                 # Web & iPad EFB frontend (74 JS modules, CSS themes, icons, 16 offline airport layouts)
│   ├── deice-*.js / .css   #   Ground De-Icing & FAA 2026–27 HOT advisor
│   ├── checklist-*.js      #   Fleet normal checklists & OOOI prerequisite gate
│   ├── chart-*.js / ground-*#  Aero Chart Pro enroute & Airport Map renderers
│   └── airport-layouts/    #   16 bundled offline OpenStreetMap airport layouts
├── src/                    # Backend services (52 ESM modules: telemetry, OOOI, navdata, SimBrief, VATSIM, radar, Cabin PA, backups)
├── scripts/                # HTTP/SSE entry server (server.mjs), SimBrief CLI, Range updater
├── tools/
│   ├── bridge/             # C# tray launcher, simulator auto-start and native X-Plane startup plug-in
│   ├── msfs/               # Native C++ SimConnect telemetry & COM1 worker (AkiEFBMSFS.exe)
│   └── release/            # Portable win64 build, internal manifest generator & release planner
├── cloud/                  # Optional standalone operator-hosted encrypted Cloud backup service
├── docs/                   # Operational, integration & setup guides + UI screenshots
├── test/                   # Automated test suite (109 test files, 778 passing tests)
└── .github/workflows/      # Windows CI dry-run & automated portable release publishing (release.yml)
```

---

## Testing & Contributing

```powershell
# Run the full test suite (778 tests across 109 test files, including C# Bridge tests)
npm test

# Run a single test file directly
node --test test/deice-model.test.mjs
```

### Contribution Guidelines
1. Keep pull requests focused and ensure `npm test` passes (`0` failures) before opening a PR (PRs automatically trigger the Windows build & test dry-run in `.github/workflows/release.yml`).
2. Follow the UI and theming standards in [AGENTS.md](AGENTS.md) (use shared `--bg`, `--panel`, `--line`, `--text`, `--muted` tokens, verify **Original**, **Airline Day**, and **Airline Night** modes, and update `public/update-tour.js` when user interactions change).
3. **Never commit** proprietary navigation databases (`.sqlite`, `.tar.xz`), PDFs (`.pdf`), audio files (`.mp3`, `.wav`), `.local/` personal files, cached OFPs, or credentials.
4. Update [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [docs/third-party-apis.md](docs/third-party-apis.md) whenever adding external APIs, datasets, or third-party assets.

---

## Documentation

<details>
<summary><strong>Browse All Guides (14 Documents)</strong></summary>

| Guide | Topic |
| :--- | :--- |
| [CHANGELOG.md](CHANGELOG.md) | Full version history and release highlights |
| [docs/portable.md](docs/portable.md) | Windows portable setup, Ground De-Icing scope, and quick reference |
| [docs/updates.md](docs/updates.md) | HTTP Range incremental updates, optional tokens, and release workflow |
| [docs/reference.md](docs/reference.md) | Navdata lookup order, SimBrief retries, DASH calculations, and defaults |
| [tools/bridge/README.md](tools/bridge/README.md) | Bridge build, tabs, MSFS collector build, and portable Node setup |
| [cloud/README.md](cloud/README.md) | Operator guide for optional encrypted Cloud backup storage |
| [docs/aircraft-cabin.md](docs/aircraft-cabin.md) | Cabin PA voice packs, OFP matching, flight-phase rules, and music playback |
| [docs/oooi-states.md](docs/oooi-states.md) | OOOI state transitions, recovery behavior, and diagnostics |
| [docs/ground-map.md](docs/ground-map.md) | Offline OpenStreetMap airport layouts, OpenFreeMap detail, and coverage |
| [docs/arrival.md](docs/arrival.md) | Arrival clearances, runway winds, approaches, and diversion fuel |
| [docs/enroute.md](docs/enroute.md) | Enroute diversion airport screening and nominated alternates |
| [docs/log-page.md](docs/log-page.md) | Waypoint tracking and revised fuel/time estimates |
| [docs/realtime-aircraft-otp.md](docs/realtime-aircraft-otp.md) | Real-time telemetry fields, [X-Plane DataRefs](docs/xplane-integration.md), and [live testing](docs/xplane-live-test.md) |
| [docs/third-party-apis.md](docs/third-party-apis.md) | External API terms, provider references, and ATIS opt-in flags |

</details>

---

## License, Credits & Disclaimer

- **Source Code**: Licensed under the [**MIT License**](LICENSE) (included at `docs/LICENSE` in portable releases).
- **Third-Party Components & Data**: The MIT License applies **only** to AkiEFB's original source code and does not grant rights in bundled third-party components, Microsoft Flight Simulator SDK / Visual C++ Runtime binaries, fonts, OpenStreetMap/aeronautical datasets, or airline marks. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), [licenses/](licenses/), and [docs/third-party-apis.md](docs/third-party-apis.md) for full provenance and attribution.

> **Disclaimer**: **For desktop flight simulation (MSFS / X-Plane / VATSIM) ONLY.** AkiEFB—including its Ground De-Icing & Holdover Time estimates, checklists, maps, weather overlays, and performance readouts—is **not** intended, certified, or approved for real-world aviation operations. It is not affiliated with, endorsed by, or sponsored by any airline, aircraft manufacturer, aviation authority, or commercial EFB provider.
