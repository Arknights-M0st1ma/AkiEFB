# Changelog

All notable changes to AkiEFB are documented in this file.

## [0.9.0] - 2026-12-04

### Added
- **Aero Chart Pro — Aeronautical MAP Redesign (Phases 1 & 2)**:
  - Introduced European-inspired Day (low-glare warm parchment) and Night (balanced cockpit dark) aeronautical chart palettes with a dedicated bottom-right Day/Night toggle button and condensed industrial sans-serif + tabular numeral typography.
  - Added ICAO Annex 4 vector symbology for VOR, VOR/DME, VORTAC, NDB, RNAV/fly-over waypoints, oriented runway-scaled airports, boxed frequency/channel callouts, flown vs. upcoming route leg styling, `TOC`/`TOD` markers, leg track/distance badges, alternate airport tags, arrival ILS localizer feathers, and concentric aircraft range rings.
  - Added Chart Style Presets (**High Enroute**, **Low Enroute**, **Terminal**, **VFR**) inside a compact 2-column **Layers** popover with live layer counts, progressive LOD scaling, and 8-direction label collision avoidance with active route corridor protection.
  - Added Phase 2 aeronautical overlays: 1°×1° **Grid MORA** numerals, **Special-Use Airspaces (`P`/`R`/`D`)** (unchecked by default) with vertical limit stacks and primary COM frequencies, **airway directional arrows & MEA**, **holding patterns & dashed missed approaches**, and a theme-aware **tap/click-to-inspect** detail card.
- **Airport Display Density & Heavy Aircraft Runway Filter**:
  - Reduced enroute airport clutter and added an intelligent aircraft-aware runway compatibility filter (e.g., filtering short/narrow runways automatically when flying heavy widebodies like `B77W`, with a dedicated toggle in Settings → Map & Layers).
- **Categorized EFB Settings Dialog**:
  - Refactored `#settings-dialog` into a 5-category tabbed interface (**General**, **Simulator**, **Map & Layers**, **Cabin & Audio**, **System**) with full support across Original mode and all airline Day/Night themes.
- **Dedicated Manuals Tab in `AkiEFBBridge.exe` with Airline Logos**:
  - Added a dedicated **Manuals** tab alongside **Voice packs** in the Windows Bridge launcher (`Status | Voice packs | Manuals | Settings | About`) backed by `GET`/`POST /api/manuals-catalog` with SHA-256 verified offline caching and live byte download progress.
  - Displayed airline logos on each manual row (`public/logos/bridge/` and `public/logos/` with Night variants), falling back to crisp GDI+ rounded ICAO monogram badges for carriers without raster assets and a minimal vector document emblem for generic manuals.

### Changed
- **Strict Sign-In Only Access for Manuals & Voice Packs**:
  - Enforced verified GitHub sign-in and repository access across all `/api/manuals`, `/api/manuals-catalog`, and `/api/cabin-packs` endpoints (`401`/`403` returns zero listings), while preserving offline runtime playback (`/api/cabin`) for already-installed local voice packs.
  - Updated the Web EFB `DOCS` sign-in prompt to guide users to the Bridge **Manuals** tab.
- **Redesigned Bridge Flight Recovery Window (`FlightRecoveryForm`)**:
  - Overhauled the session recovery dialog in `AkiEFBBridge.exe` to match the Bridge's Light/Night themes with structured card hierarchy, formatted OOOI timestamps, and modern `Restore Flight` / `Start Fresh` action buttons.

### Fixed
- Added resilient core-layer fallback in `public/chart-ui.js` when a backend service rejects optional Phase 2 chart layers, preventing `"Invalid chart request"` from hiding enroute navdata.

## [0.8.0] - 2026-12-04

### Added
- **Incremental Updates & Mainland China Mirror Support (#1)**:
  - Implemented HTTP `Range` (`206 Partial Content`) partial ZIP extraction (`scripts/zip-range.mjs`) so updates download only new or modified files instead of the full portable ZIP, with automatic fallback to full-ZIP downloads when a host or proxy does not honor `Range` requests.
  - Added automatic fallback through public GitHub release mirrors (`gh-proxy.org`, `edgeone.gh-proxy.org`, `gh-proxy.com`, `hk.gh-proxy.org`) and the jsDelivr package version index (`data.jsdelivr.com`), plus optional `AKIEFB_UPDATE_MIRROR` override.
  - Redesigned the Windows launcher **Software Update** dialog (`UpdateForm`) with light/night theme support, release notes, incremental vs. full download size display, and a flat themed progress bar; removed the obsolete GitHub token input UI for public releases.
- **Opt-In Minimize to Tray (#3)**:
  - Added a **Minimize to tray on close** toggle under Settings → Window (off by default, persisted in `.local/bridge-prefs.txt`).
  - Closing the launcher (`×` or `Alt+F4`) while enabled hides it to the Windows notification area (`NotifyIcon`) with **Open AkiEFB Bridge**, **Open EFB in Browser**, and **Exit** menu actions while keeping the Node service running.
  - Added a session-scoped named `EventWaitHandle` (`Local\AkiEFBBridge.ShowWindow`) so re-launching `AkiEFBBridge.exe` while hidden in the tray reliably restores and focuses the existing window.
- **Flight Session Auto-Save & 1-Hour Recovery (#4)**:
  - Implemented atomic flight session persistence (`.local/flight-session.json`) capturing active OFP data, `LiveFlight` OOOI events, `EfficiencyTracker`, `OpsRecorder`, `FlightTrack`, and `Cabin` / `CabinRules` state (deduplicating fired cues so boarding announcements do not replay on restore).
  - Added startup recovery checking with a 1-hour expiry window, `GET`/`POST /api/flight-recovery` endpoints, SSE synchronization, and cohesive recovery prompt dialogs in both the Windows launcher (`FlightRecoveryForm`) and the Web EFB (`#flight-recovery-dialog`).
- **Historical Flight Track on MAP**:
  - Added server-side `FlightTrack` recording with ground/enroute distance and heading-turn downsampling, automatic segment breaks on pause/replay/teleports, and full session recovery integration.
  - Added `GET /api/flight-track`, `POST /api/flight-track/clear`, real-time MAP trail rendering in Day (`#00897b`) and Night (`#4be3c8`) chart modes, a **Track** visibility toggle (default on), and a **Clear Track** toolbar button.

### Changed
- **Cabin Announcements (#2)**: Changed `doors_closed` to a manual trigger across all 9 cabin announcement packs (`jal-domestic`, `jal-domestic-haneda-departure`, `jal-international`, `ana-domestic`, `ana-international`, `hk-express`, `china-eastern`, `cathay-pacific`, and `lufthansa`) while keeping manual playback and pre-pushback queue cleanup intact.

### Fixed
- **Theme Text Contrast & Readability**: Audited all 15 airline Day/Night themes and Original mode; mapped un-overridden dark-mode text styles across DASH, DEP, ARR, LOG, FMC/ATS, ENROUTE, OTP, NOTAM, Airport Ground Map, and all modal `<dialog>` elements onto WCAG AA (≥ 4.5:1) semantic theme tokens, and fixed the `akiefb-theme` event recursion in `public/app.js`.

## [0.7.7] - 2026-12-03

### Added
- Replaced DASH placeholders with a live **Flight Status** card.
- Added Munich Airport (`EDDM`) offline OpenStreetMap airport ground layout.
- Added a first-launch **User Agreement** dialog to `AkiEFBBridge.exe`.
- Adopted the MIT License for AkiEFB's original source code and portable release packages.
