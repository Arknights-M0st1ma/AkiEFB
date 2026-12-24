# Changelog

All notable changes to AkiEFB are documented in this file.

## [0.19.0] - 2026-12-24

### Added
- **Direct To on MAP and LOG (#57)**. Tap a future fix in ENROUTE to inspect it, center the map or track a shortcut. See skipped fixes, revised distances, ETA and fuel estimates in LOG. Cancel with **EFB DCT ×** before reaching the target. The original OFP is preserved. Set the aircraft FMS separately.
- **Heading Up on ENROUTE (#53)**. Tap **N ↑** to follow aircraft heading. Labels stay upright. If heading data drops out, the map temporarily returns to north up. ENROUTE and AIRPORT MAP remember their settings independently.
- **What's New**. Follow the six-step guide after loading a flight or replay it from **Settings → System**.

### Changed
- **DEP and ARR (#55)**. Review the selected procedure and transitions. Compare runway and route suggestions with the OFP. ACTIVE identifies a saved selection. ENTRY identifies a STAR that matches the route entry without a verified approach connection.
- **Map sources (#56)**. Credits stay in place during zoom, layout and radar refreshes. Check the AIRAC cycle in **Layers** and tap airport map credits to see their sources.

### Fixed
- **OUT detection (#54)**. Track sustained departure from the stand when brake data is missing or unreliable. Reject loading jumps and reset movement evidence after telemetry gaps.
- **Procedure tracking (#55, #57)**. Replacing an arrival removes obsolete approach legs. A repeated waypoint remains visible when an earlier occurrence was skipped.

## [0.18.0] - 2026-12-22

### Added
- **11 New Airbus & Boeing Normal Checklist Packs (#50)**:
  - Expanded fleet coverage to **16 packs** (adding **Airbus A220**, **A320ceo**, **A320neo**, **A380**, **Boeing 737 NG**, **737 MAX**, **767**, and separate passenger and freighter packs for **747-400** and **747-8**), with SimBrief type + model disambiguation, A220 missed-approach phase linking, portrait-tablet header wrapping, and [docs/checklists.md](docs/checklists.md).
- **Redesigned DEP/ARR Procedure Picker, Legs Inspector & Bidirectional Dropdown Sync (#51)**:
  - Replaced redundant procedure tabs and the `Done` button with a guided breadcrumb stepper (`RWY › SID › TRANS` / `RWY › APP › STAR › VIA`), a quiet `✕` close icon, a legend-embedded `Ghosts` toggle, and a subtle footer that appears only when `Undo` or a contextual `Next` step applies.
  - Built a balanced 4-column desktop workspace (`260px` widened `Runways` column with single-line details | `244px` compact Navigraph-style procedure list | `286px` **Procedure Brief & Legs Inspector** with crisp `11px` EFB Mono `FIX | TRK | DIST | ALT / SPD` table, `±NM` preview delta & `Missed:` summary | live map) with thin scrollbars and responsive `<= 1100px` / `<= 860px` tablet stacking.
  - Added `computeProcedureFitView()` and smooth 240ms pan/zoom auto-fit for previewed procedures without zooming out for inactive ghost routes.
- **Real-World Airport ATIS & DEP/ARR LOG Synchronization (#48)**:
  - Added Real-world / VATSIM / manual-paste Airport ATIS selection on **DEP** and **ARR** with US D-ATIS `RY`/`RYS` runway parsing.
  - Automatically synced departure SID and arrival procedure changes from **DEP** and **ARR** into **LOG** with one-click `Undo` reversal.

### Fixed
- **Bidirectional DEP/ARR Top-Dropdown Sync (#51)**: Highlighted and scrolled to the active value on dropdown open, kept the workspace open and synchronized on synced clearance edits, cleared stale `TRANS`/`VIA` values on procedure switches, and reconciled cross-runway ARR selections cleanly.
- **Same-Type Checklist Flight Reset (#50)**: Cleared completed checklist items and active phase when starting a new flight in the same aircraft family while preserving saved marks and manual overrides across refreshes.

## [0.17.0] - 2026-12-21

### Added
- **Interactive DEP/ARR Procedure Comparison Map (#42)**:
  - Embedded an interactive split procedure comparison workspace directly on **DEP** and **ARR** backed by AkiEFB's offline Natural Earth 10m basemap, `MAP` ICAO symbology, dual-wing ILS feathers, collision-free altitude/speed constraint callouts, and Clean Initial State with an optional **Show route-matched ghosts** toggle.
  - Added single-query batch navdata reading (`/api/airport-procedure-preview`) with graceful OFP-first fallback when optional Little Navmap navdata is not installed (#29).
  - Added conservative live ATIS expected-runway parsing (ignoring `CLSD`/`CLOSED`, `RVR`, braking, and NOTAM clauses) with METAR/TAF wind estimates and an expandable ATIS inspection drawer.
  - Supported desktop hover live preview + click-to-apply, prominent header/footer **`DONE`** and **`Undo`** controls, deduplicated card subtitles, and touch/iPad non-committing **`Preview`** buttons + **`Preview on tap`** mode with `>= 44px` hit targets.

### Changed
- **Unified Speed-Restriction Formatting Across `MAP`, `DEP`, and `ARR`**: Aligned `APP` and `APP VIA` leg speed tags (`MAX / MIN / AT NNN KT` in the route speed accent) with `STAR` and `SID` styling across both the enroute `MAP` and DEP/ARR procedure preview maps, with expanded vertical breathing room between fix names, altitude bars, and speed labels.

### Fixed
- **Cabin PA Music Readiness & Deboarding Lifecycle (#41)**: Allowed boarding/deboarding cabin music controls across active and completed cabin flight states with deterministic playback lifecycle transitions.
- **AIRAC Navdata Banner False-Outdated Warnings (#43)**: Prevented expiring-but-still-valid AIRAC cycles from warning as out of date in `AkiEFBBridge`, and surfaced explicit metadata-inconsistent notices when cycle fields disagree.
- **OOOI Estimated-Time Consistency (#44)**: Aligned OOOI planned timestamps and OTP deviation comparisons consistently to SimBrief OFP estimated times across **DASH**, **OPT**, and **OOOI** views without mixing scheduled fallbacks.

## [0.16.0] - 2026-12-17

### Added
- **Cabin PA** starts in AUTO once a tablet is connected and the simulator sends advancing cockpit data. An imported OFP selects an installed voice pack. You can override the selection for the current flight.
- **Five voice pack presets** support Aeroflot, Air China, China Southern and two bilingual China Eastern variants. Mainland China flights prefer the original China Eastern pack. International and regional flights can use either bilingual variant. Install recordings separately through the Bridge. The new packs shuffle boarding and arrival playlists independently.
- **Backup** in Settings lets you export and restore preferences and OPS history. Encrypted cloud backup is optional and requires a configured service and an invitation.
- **Ground de-icing** on DEP compares fluid options and tracks holdover time for simulated flights.
- **Flight tools** add heading-up airport maps, a return-to-aircraft control, inHg equivalents for Japanese QNH reports and gold touchdown grades in OPS.

### Changed
- OOOI detection recovers across telemetry interruptions and exposes diagnostics in Simulator settings. MAP switches to the arrival airport once after confirmed touchdown.
- Landing announcements take priority over music. ANA and the original China Eastern pack can rotate arrival recordings between flights.
- The seven-step update tour opens the new controls directly. Replay it from **Settings → System → What’s new**.

## [0.15.1] - 2026-12-14

### Added
- **Auto-Start with MSFS 2020 & 2024**: Added an **MSFS AUTO-START** card in `AkiEFBBridge` Settings supporting MSFS 2024 and MSFS 2020 (MS Store & Steam) via safe, idempotent `exe.xml` management (with `.akiefb.bak` backups, third-party add-on preservation, and malformed-XML protection) plus silent tray-minimized launch (`--autostart --minimized`) without stealing simulator focus.
- **AIRPORT MAP Departure/Arrival Traffic Colors & Legend**: Color-coded `DEP` (cyan/sky blue), `ARR` (amber), and `OTHER` (slate gray) VATSIM aircraft chevrons, callsign tags, and inspect badges, paired with a compact bottom-right traffic legend across Original, Airline Day, and Airline Night modes.
- **AIRPORT MAP Auto-Apron Supplement & `EDDM` T1 Pier Layout**: Automatically generates buffered apron polygons beneath uncovered AIRAC stands worldwide when OSM lags behind navdata, updates Munich (`EDDM`) Terminal 1 Pier stands `99–108` and connecting taxilanes, and prioritizes stand labels over apron names.

### Fixed
- **OOOI Telemetry Gap & Clock-Jump Resilience**: Kept `LiveFlight` armed across mid-flight MSFS/X-Plane telemetry gaps so downstream `ON` and `IN` events are reliably captured, re-anchored `FlightClock` cleanly on backward simulator time adjustments, and enabled downstream `ON`/`IN` detection after sustained airborne flight or manual upstream entries.
- **Airline IATA Logo Resolution (#20)**: Resolved IATA carrier prefixes such as `CX584` to their ICAO airline theme/logo (`CPA`) and retried failed logo loads cleanly.

## [0.15.0] - 2026-12-12

### Added
- **What’s new** highlights changed controls after you activate a flight. Tap a highlight to use it, or replay the tour from **Settings → System**.
- **Original OFP** opens from the flight preview or the OFP button in the header. Route edits leave the imported document unchanged.
- **DEP and ARR** now start with a runway. Choose an approach on ARR, then pick the applicable procedures and transitions. Labels identify the planned procedure and matches to the OFP route.
- **AIRPORT MAP** can load additional ground detail on demand from OpenFreeMap. Local runways and stands remain available if the tile service is unreachable.
- **NOTAM** adds locally generated headlines for supported international notices. The original text and operating conditions remain available.

### Changed
- **MAP** adapts airport and navaid density to zoom, simplifies procedure constraints and moves VATSIM traffic controls to **Layers**. ENROUTE shows airborne callsigns only. Airport labels retain aircraft type and omit altitude on the ground.
- Updated the Bridge launcher and update card, shortened the startup update check and kept Notepad in the bottom bar.
- Reduced repeated weather requests, bounded track and telemetry buffers and compressed map responses.

### Fixed
- Preserve OPS recovery data until the report is saved and keep deleted reports out of history after a restart.
- Wait for MSFS radio tuning confirmation, validate replacement AIRAC data before switching and retry failed runway lookups.
- Restore missing direct legs for SID-only or STAR-only routes and show the correct cabin playback status.

## [0.14.0] - 2026-12-11

### Added
- **Enlarged Bottom-Center Map Switcher, Liftoff Auto-Switch & Dynamic Auto-Zoom (#9)**:
  - Repositioned and enlarged the `ENROUTE | AIRPORT MAP` pill switcher to the bottom-center of the map viewport for effortless iPad and desktop tapping across Original, Airline Day, and Airline Night modes.
  - Added automatic switching from `AIRPORT MAP` to `ENROUTE` on liftoff / takeoff while preserving manual pilot mode toggles afterward.
  - Added altitude and ground-speed dynamic auto-zoom while following the aircraft in `ENROUTE` mode (zooming closer during low-altitude climb/approach and smoothly zooming out for high-altitude cruise), pausing cleanly on manual pan/zoom with one-tap recenter/resume.
- **Navigraph-Style `Route → Modify` Live Route Editor & Procedure Linkage (#9)**:
  - Added a **`Modify`** button in the right-side **ROUTE** drawer opening a floating top-center route editor bar pre-populated with the active OFP route string.
  - Added backend navdata airway/waypoint resolution and validation with live MAP route redraw, revert-to-OFP support, and seamless linkage with `DEP` (SID) and `ARR` (STAR/Approach) clearances while keeping **LOG** tied to the original OFP.

## [0.13.1] - 2026-12-11

### Fixed
- **Flight-Phase METAR Alert Lifecycle (#11)**:
  - Departure METAR update pop-ups now stay active during initial climb below the departure Transition Altitude (resolved from SimBrief OFP `origin.trans_alt`, local Little Navmap navdata, or a `10,000 ft` fallback) and latch permanently off once passing Transition Altitude or outside climb range (`> 60 NM`).
  - Arrival METAR update pop-ups now stop immediately upon touchdown/landing (via flight-key-matched OOOI `ON`/`IN` events or airborne-to-ground touchdown detection, including after post-landing browser reloads) while automatically re-enabling in the event of a go-around.

## [0.13.0] - 2026-12-09

### Added
- **Manual OOOI Time Editing & Provenance Badges (`AUTO` / `MAN`)**:
  - Added an inline UTC time editor (`HH:MM`, `Now`, save, restore `Auto`, `Clear`) for `OUT`, `OFF`, `ON`, and `IN` on the **OTP** page (`IOC` Flight Status rail), backed by `POST /api/xplane/oooi`.
  - Tracked per-leg OOOI provenance (`auto` vs. `manual`) across live flight state, OPS conclusion reports, and AppData history archives, preventing auto-detection or airborne resets from overwriting pilot-entered times while preserving cached auto-detected timestamps for one-tap restoration.
  - Added distinct `AUTO` (cyan) and `MAN` (amber) provenance badges across **OTP**, the **DASH** OTP overview card, and **OPS Conclusion** reports (live & archived) in Original, Airline Day, and Airline Night modes.
- **Native In-Process Bridge Cabin Audio Engine (`NativeAudioServer`)**:
  - Replaced external `powershell.exe` child processes (`scripts/play-cabin.ps1`) with an in-process WPF `MediaPlayer` audio server (`tools/bridge/NativeAudio.cs`) running on a dedicated STA `Dispatcher` thread inside `AkiEFBBridge.exe`.
  - Routed Node Cabin PA playback, live volume, 20% ducking, pause/resume, 1.5 s music fade-out, and completion waiting over an authenticated loopback Bridge HTTP endpoint (`X-AkiEFB-Audio-Key`).
- **Embraer E-Jets (`E170` / `E175` / `E190` / `E195`) Normal Checklist & Reminder Gate**:
  - Added the complete **Embraer E-Jets** strictly manual normal checklist (9 phases / 61 items) with ICAO auto-match (`E170`, `E175`, `E75L`, `E75S`, `E190`, `E195`, `E290`, `E295`, `ERJ170`–`ERJ195`) and OOOI prerequisite mapping (`OUT`, `OFF`, `ON`, `IN`).
  - Added a persistent **`Enable Checklist Reminders`** toggle in **Settings → Simulator** (default **OFF**), suppressed OOOI checklist warnings for unmatched/unsupported aircraft types, and added a theme-aware **`Checklist Reminders Off`** modal notice when opening **CHECKLIST** while reminders are disabled (`Dismiss`, `Open Settings`, `Turn On`).
- **Frontend Version Mismatch Detection & Update Banner**:
  - Exposed running `appVersion` and `bootId` via `GET /api/status`, `GET /api/simbrief`, SSE `/api/xplane/events`, and `X-AkiEFB-Version` response headers with `no-cache, must-revalidate` static entry assets.
  - Added a theme-aware update banner (`AkiEFB updated to vX.Y.Z — Reload now to use the latest version`) for iPad / background tabs & PWAs with a one-tap cache-bypassing **`Reload Now`** button and temporary **`Later`** dismiss.

### Fixed
- **Persist GitHub Authorization Across Bridge Updates**:
  - Migrated DPAPI-encrypted GitHub credentials (`github-login.bin`) for Cabin PA voice packs and Manuals from the install-relative `.local/` directory into stable `%LOCALAPPDATA%\AkiEFB\` with automatic one-time migration from legacy `.local\github-login.bin`.
  - Defaulted `"Remember me on this PC"` to ON, loaded valid persisted sessions automatically on Bridge startup, and added silent background refresh (`--resume`) for expired 8-hour access tokens using valid refresh tokens.

## [0.12.0] - 2026-12-08

### Added
- **Interactive QRH / Normal Checklists (`A330`, `A350`, `A350-ENH`, `B777`)**:
  - Added a green-highlighted **`CHECKLIST`** entry button left of `DOCS` on **DASH**.
  - Built a two-column strictly manual checklist workspace (`560px` centered cards, full-width non-bold `Microsoft YaHei` Below-the-Line dividers, automatic highlight advancement on click, and bold green `Checklist Complete` banner), compatible across all 18 airline themes (Day & Night) and Original mode.
  - Added complete English checklists for **Airbus A330** (10 phases / 69 items), **Airbus A350** (Classic ECL 9 phases / 55 items & 2021 Enhanced ECL 10 phases / 34 items), and **Boeing B777** (10 phases / 45 items).
  - Added automatic flight-plan aircraft matching alongside persistent manual checklist override and an **`Auto-Match`** reset button.
- **OOOI Prerequisite Checklist Verification**:
  - Added automatic prerequisite checklist checks on `OUT`, `OFF`, `ON`, and `IN` OOOI events, displaying a pale-yellow warning card with an enlarged yellow warning triangle (`⚠`) and `<Phase Name> Checklist not complete` alert when prerequisite phases are unfinished.
- **VATSIM Enroute Control (`CTR`) Sector Overlay, Entry Alert & One-Click `COM1 STBY` Tuning**:
  - Added toggleable VATSIM `CTR`-only sector polygons on **MAP** (default OFF in the **Layers** popover) paired with an independent 5-minute airborne English entry alert (`Entering XXX_CTR Airspace`), styled with a pale-blue card and enlarged ATC control tower watermark.
  - Added end-to-end one-click **`Tune COM1 STBY`** tuning for both **MSFS 2024** (SimConnect `COM_STBY_RADIO_SET_HZ`) and **X-Plane 12** (Web API 8.33 kHz `PATCH`).
- **Approaching Runway / Runway Incursion Prevention Alert**:
  - Added ground taxi runway-approach detection displaying a centered 5-second **`APPROACHING RWY XX`** warning banner with amber striping.
- **MAP Weather Radar Echo Layer**:
  - Added a default-ON zero-config hybrid **Weather Radar Echo Layer** on **MAP** (RainViewer primary + automatic Open-Meteo GFS precipitation fallback).

### Changed
- **MAP Grid MORA Zoom Visibility Threshold**:
  - Raised the Grid MORA minimum zoom level (`MORA_ZOOM_MIN = 6.5`) so MORA labels stay hidden when zoomed out and appear cleanly at legible regional scales.
- **Cabin PA Boarding Music Volume Boost**:
  - Boosted boarding music playback gain (`0.48`) across all non-JAL cabin audio packs while keeping JAL packs untouched at `0.22`.

## [0.11.0] - 2026-12-07

### Added
- **Finnair (`FIN`) Branding & Nordic Day/Night Themes (+ Carrier Theme Polish)**:
  - Updated Finnair (`FIN`) branding with official corporate navy (`#0B1560`) and crisp Nordic white Day/Night UI palettes, updated [FIN.svg](public/logos/FIN.svg), and new Windows Bridge launcher icons (`FIN.png` / `FIN-night.png`).
  - Added Bridge launcher icons and refined Day/Night themes for British Airways (`BAW`), United (`UAL`), Delta (`DAL`), and Juneyao Air (`DKH`).
- **Detailed Airport Ground Charts (`EFHK` & `LFPG`)**:
  - Added bundled high-resolution OpenStreetMap-derived airport ground layouts for **Helsinki-Vantaa (`EFHK`)** (18 aprons, 70 taxiway groups, 14 terminal/hangar structures, 177 stands) and **Paris Charles de Gaulle (`LFPG`)** (53 aprons, 191 taxiway groups, 51 terminal/hangar structures, 669 stands).
- **New Cabin Audio Packs (`Cathay Pacific (Regional)` & `Finnair`)**:
  - Added **Cathay Pacific (Regional)** and **Finnair** to the Cabin PA engine, online GitHub `cabin-packs` release catalog, EFB PA selector, and Windows Bridge Voice Packs tab.
  - Added randomized distinct 2-of-4 boarding/deplaning music selection per flight for the **Finnair** pack with full session persistence.
- **Environmental Icing Conditions Weather Advisory**:
  - Added an objective FCOM environmental icing detector (`src/icing-detector.mjs`) consuming simulator OAT/SAT, TAT, cloud, precipitation, visibility, and ground surface contamination telemetry (`src/xplane.mjs` & `tools/msfs/AkiEFBMSFS.cpp`).
  - Added a frosted ice-blue topbar `#icing-pill` and an automatic **ICE CONDITIONS ADVISORY** warning modal (`#icing-dialog`) with subtle snowflake watermark and full Original, Day, and Night theme support.
- **Local AppData Persistence, OPS Flight History & Recent OFPs**:
  - Added persistent OS AppData storage (`%LOCALAPPDATA%\AkiEFB\` on Windows with cross-platform fallback) via local REST APIs so saved records survive restarts and updates.
  - Automatically archives completed **OPS Conclusion** reports (OOOI times, fuel burn, landing analysis, efficiency summary, and downsampled flight track) with a Day/Night **Flight History List** UI and offline SVG track map on the **OPS** page.
  - Added a rolling 5-flight **Recent OFPs** cache in the Flight Setup dialog for instant offline/repeat loading.
- **ICAO SIGWX Overlays on MAP**:
  - Added vector ICAO SIGWX weather overlays (SIGMETs, CB, CAT, jet streams, tropopause) sourced from OFP and AWC feeds.

### Changed
- **Cleaner Enroute MAP Startup Defaults & Prominent Airport Map Switcher**:
  - Updated initial MAP filter defaults to a clean startup set (`Airports`, `VOR/DME`, `Grid MORA`, `FIR`, `ACC/CTA`, and `SIGWX` ON; other airways, fixes, holdings, and lower airspaces OFF by default).
  - Upgraded the `ENROUTE | AIRPORT MAP` toggle into a prominent segmented pill switcher on the MAP toolbar.
  - Removed minimum enroute altitude (MEA) text from High Airway map labels so badges display clean airway identifiers only.

## [0.10.0] - 2026-12-05

### Added
- **Live VATSIM V3 Traffic on MAP & Airport Map**:
  - Added a 15-second cached `/api/vatsim/traffic` feed powered by the official VATSIM V3 data API with smooth dead-reckoning and position blend interpolation across both enroute/terminal **MAP** and **Airport Map**.
  - Added a **VATSIM CID** setting in `AkiEFBBridge.exe` (synced via `/api/bridge-settings`) to automatically filter out the user's own aircraft, falling back to the active OFP callsign when CID is blank.
  - Designed sleek, minimalist directional chevron traffic markers (no heavy outer border) with automatic ground-traffic hiding on Enroute/Terminal **MAP**, two-line `Callsign / Altitude` compact labels on **MAP**, uncluttered `Callsign`-only compact labels on **Airport Map**, a **Detailed Labels** toggle in Layers / Toolbar / Settings, and tap-to-inspect traffic detail cards.
- **Curved RNP AR (`RF` / `AF`) Procedure Legs on MAP**:
  - Resolved `RF` and `AF` arc centers from navdata recommended fixes and navaid/waypoint lookups, rendering smooth constant-radius curved procedure arcs across primary and missed approaches.
- **Aeroflot (`AFL`) Airline Theme & Sheremetyevo (`UUEE`) Airport Map**:
  - Added WCAG AA Day and Night Aeroflot (`AFL`) theme palettes, SVG airline marks, and Bridge PNG logos (16 themed airlines total).
  - Added a detailed offline OpenStreetMap airport layout for **Moscow Sheremetyevo (`UUEE`)** covering Terminals A–F, aprons, named taxiway groups, and stands alongside navdata runways (`06L/24R`, `06C/24C`, `06R/24L`).
- **Automatic Bridge Startup Update Check & Owner-Anchored Modals**:
  - `AkiEFBBridge.exe` now silently checks for newer releases shortly after launch and opens a themed update prompt with release highlights when an update is available.
  - Anchored `FlightRecoveryForm` and `UpdateForm` cleanly to the main Bridge window bounds, safely clamped inside the active monitor's working area.
- **Auto-Switch to Airport Map on Ground & Prominent Ownship Marker**:
  - Opening **MAP** while fresh telemetry indicates the aircraft is on the ground automatically switches to the **Airport Map**, re-selecting the nearest airport and re-enabling ownship follow.
  - Upgraded the Airport Map ownship icon with larger minimum sizing, a subtle locator halo ring, and crisp high-contrast outer casing drawn above labels and traffic.
- **Cabin PA Queue & Trigger Preview Strip**:
  - Added a responsive 3-column **Previous / Now Playing / Up Next** status strip on the **PA** page showing the next upcoming announcement alongside its automatic trigger condition and timing.

### Changed
- **Streamlined MAP Toolbar**:
  - Removed the redundant preset dropdown from the main MAP toolbar, keeping presets inside the `Layers` popover.
  - Moved **Clear Track** into the `Layers` popover footer with a 2-tap `"Confirm Clear Track"` safety guard to prevent accidental taps in flight.

### Fixed
- **Bridge SimBrief Pilot ID Startup Persistence**: Eliminated a startup/save race in `AkiEFBBridge.exe` and `scripts/server.mjs` that could clear the saved SimBrief Pilot ID on relaunch, adding per-field dirty tracking, pre-fetch merging, and atomic temp-file writes.
- **Hoppie ACARS Full-Length Input**: Increased the Bridge Hoppie ACARS code limit from 12 to 64 characters with clipped horizontal scrolling, scroll-aware caret positioning, and clipboard copy support.
- **Conclusion Page `PLAN` Times**: Updated SimBrief OFP parsing (`est_off`, `est_block`) and Conclusion / header schedules to strictly use SimBrief **`ESTIMATED`** dispatch times (`OUT`, `OFF`, `ON`, `IN`, `AIRBORNE`, `BLOCK`), falling back to `SKED` only when an estimated field is absent.
- **OPS Touchdown Distance & Displaced-Threshold Runway Diagram**: Explicitly advanced touchdown runway origin along true heading by navdata `offset_threshold` without double-counting, rendered displaced-threshold pavement and threshold piano keys, and positioned aiming point markings per ICAO Annex 14 Table 5-1 (`400 m` for LDA ≥ 2,400 m).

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
