# AkiEFB

AkiEFB is an iPad electronic flight bag for X-Plane and Microsoft Flight Simulator 2024 running on a Windows PC. It uses a four-column layout for airline operational workflows. SimBrief supplies the flight plan, and simulator telemetry fills live fields when available.

## Start AkiEFB

Extract the [Windows portable package](https://github.com/Arknights-M0st1ma/AkiEFB/releases) and double-click `AkiEFBBridge.exe`. In the **Simulator** card, choose **X-Plane** or **MSFS 2024**, then enter the cockpit to check the connection. The selection is saved locally. The package includes the MSFS 2024 SimConnect collector and the portable Node runtime. [Portable installation guide](docs/portable.md) · [Updates](docs/updates.md)

For source development, use Node.js 22.13 or newer. No third-party npm dependencies are required.

```powershell
# Run from the repository root.
./tools/bridge/build.ps1
./AkiEFBBridge.exe
```

Open `http://localhost:4173` on the PC. On the iPad, join the same Wi-Fi network and open `http://<PC-WLAN-IPv4>:4173`. The launcher displays the address, or run `ipconfig` on the PC to find it. Keep AkiEFB running and allow the connection on your local network. On the iPad, localhost points to the iPad. In Safari, choose **Share → Add to Home Screen** to open AkiEFB full screen with its own icon.

On first entry with no active flight, the EFB fetches the latest SimBrief OFP using your saved Pilot ID and opens a flight card. Save the ID in the launcher under **Settings**, **Accounts** when configuring SimBrief for the first time. **Confirm flight** activates the preview. **Cancel flight** closes it so you can import later from the header. Reopening the EFB resumes the active flight for the lifetime of the desktop bridge.

## Views

- **DASH** summarizes the aircraft, registration, cruise schedule, route, SID and STAR, fuel, weights, loadsheet, alternate and crew. The arrival runway shows an approach type when the plan specifies one. Dep Rwy and SID start from the OFP and switch to the runway and SID entered in the DEP clearance, marked **DEP**. Arr Rwy (with the approach) and STAR do the same with the ARR clearance, marked **ARR**. Clearing a field brings back the OFP value. Fuel and weight use thousands of the original plan unit. Unknown operating values stay blank. Refueling, aircraft weight and OOOI use live telemetry. OTP displays planned and actual UTC and local times.
- **DEP** saves crew-entered clearance in the current browser per plan. Little Navmap provides runways, runway-filtered SIDs, coded transitions, dimensions, true heading, elevation, transition altitude and level, and magnetic variation. The ATC Flight Plan shows the SimBrief message. Live METAR and TAF come from NOAA AWC, with per-report OFP fallbacks. VATSIM supplies simulation ATIS by default; real-world ATIS connectors are disabled unless authorized and explicitly enabled on the host. See [API terms](docs/third-party-apis.md). DEP works while the simulator is disconnected.
- **LOG** tracks waypoints, actual time and fuel checks, and OFP-based revised estimates. [LOG behavior](docs/log-page.md)
- **WX** shows live airport reports, ETA-linked TAF periods and international SIGMET. Switch between departure, destination, planned alternates, the nominated airport or another ICAO code. The route map can display Open-Meteo GFS cloud, hourly precipitation and 10 m wind, plus SIGMETs, for the selected forecast time. The offline basemap stays local. Weather requests bypass the Node global proxy, and recent results are cached in `.local/wx/`. Airport weather shares the DEP cache.
- **NOTAM** reads the briefing included in the active SimBrief OFP. Use **Include NOTAMs** in SimBrief and optionally enable **FIR NOTAMs** before generating the flight. The page shows the OFP generation time, departure, arrival, alternate and FIR filters, decoded validity and common abbreviations, and the original briefing text. The LIDO layout provides the airport and FIR headings used by the filters. Fetch and confirm a new OFP to update the briefing. [SimBrief options](https://developers.navigraph.com/docs/simbrief/using-the-api)
- **ENROUTE** screens nearby diversion candidates by aircraft and runway, supports a nominated alternate and shows fuel checks. [ENROUTE behavior](docs/enroute.md)
- **ARR** saves arrival clearance per plan and filters STARs and approaches by runway. Runway cards show wind components, landing distance available and ILS details. Diversion shows minimum diversion fuel, holding fuel and duration, and ETA per alternate. [ARR briefing](docs/arrival.md)
- **MAP** opens the enroute chart. Its **Airport** view shows Little Navmap runways and stands, with offline OpenStreetMap layouts for selected airports. The **Airport map** buttons on DEP and ARR open the corresponding airport and highlight the saved BAY. [Airport map and coverage](docs/ground-map.md)
- **OPS** saves the latest flight conclusion on the PC after confirmed parking and main engine shutdown. It shows planned and actual OOOI, touchdown sink rate, sampled peak load, bounces, flare curves and the touchdown position when those data were recorded. The MSFS collector samples each simulated frame near touchdown.
- **DOCS** opens from DASH and reads PDF manuals from the private GitHub library
  or a local folder, grouped by aircraft. The
  reader supports text search, the PDF outline and personal bookmarks.
- **Notepad** saves notes in the browser by Pilot ID, flight and date.

## Manuals

On the Windows host, open DOCS and select **Sign in for cloud manuals** when needed. The `manuals` Release in
`JapanCoastGuard114514/AkiEFB-manuals` provides PDFs on demand. The DOCS catalog
uses the original filename stored in each asset's GitHub label.

Place PDFs named `ICAO AIRCRAFT TYPE.pdf` (for example, `CES A350 FCTM.pdf`) in
`.local/manuals/` on the Windows host. To use an existing folder, save its absolute
path in `.local/manuals-path.txt` or set `AKIEFB_MANUALS_PATH`.
Restart the EFB service after changing the folder. DOCS saves personal bookmarks
in the browser.

## Little Navmap navigation data

Navigation databases and AIRAC packages are not distributed with AkiEFB. Obtain them independently under the data provider's license; do not commit or redistribute them. The AIRAC cycle changes every 28 days. Load it once from the launcher **Settings** page, under **NAVDATA**:

1. Download the current AIRAC package for Little Navmap.
2. Select **Browse…** and pick the `.tar.xz` package, or its `little_navmap_navigraph.sqlite` file.
3. The card turns green with the loaded cycle. An out-of-date package shows amber with the latest cycle, and the Status page repeats the warning in red or amber.

The launcher unpacks `.tar.xz` with the bundled `xz.exe`, keeps the previous database in `.local/navdata-backup/` and the service picks the new file up without a restart. To update, download the next cycle and load it the same way.

AkiEFB checks these locations in order:

1. The SQLite path in `AKIEFB_NAVDATA_PATH`.
2. `navdata/little_navmap_db/little_navmap_navigraph.sqlite` in the project.
3. `.local/little_navmap_navigraph.sqlite` in the project.
4. `%APPDATA%\ABarthel\little_navmap_db\little_navmap_navigraph.sqlite` on Windows.

Airport queries use the original SQLite database read-only. For a source checkout, load a package through the launcher once or extract one into `navdata/`. Clearance fields remain editable when the database is unavailable.

## SimBrief and airline logos

The PC calls the official SimBrief HTTPS API and provides same-origin responses to the iPad. Requests use a fresh connection and retry network failures and HTTP 429, 502, 503 and 504 up to three attempts with an eight-second limit per attempt. Terminal client errors such as HTTP 400 are returned immediately.

Concurrent fetches for the same Pilot ID are combined. The launcher stores the ID under **Settings**, **Accounts** and the pages read it back from the bridge, where the Hoppie ACARS logon code is also kept for later CPDLC work. Each fetched OFP opens as a preview, and confirmation sets the active flight in bridge memory. If a fetch fails, the flight card offers a retry. An existing active flight remains available while reviewing a replacement. Node 24.14+ can use `HTTP_PROXY` or `HTTPS_PROXY` with TLS verification. Git and the static web server exclude `.local/`.

The DASH settings button shows a symbol from `public/logos/` selected by the OFP's ICAO airline code or callsign prefix. The bundled SVGs load from the bridge. Airlines without a bundled symbol use the aircraft icon. The OFP badge displays the flight callsign.

The ANA symbol uses the stripes from the official logo. The other symbols come from Soaring Symbols, with the lettering removed from the JAL crane. Airline marks are used to identify the operator and belong to their respective owners. [ANA logo](https://www.ana.co.jp/common-layout2/images/www2/logo_ana_tagline.svg) · [Soaring Symbols source](https://github.com/soaring-symbols/soaring-symbols/tree/58ced6f2844af4b761d09e915bfcf496d6bd207b/airlines) · [Asset terms](https://github.com/soaring-symbols/soaring-symbols/blob/58ced6f2844af4b761d09e915bfcf496d6bd207b/DISCLAIMER.md)

## Telemetry and Efficiency

X-Plane 12.1.1 or newer provides a read-only Web API on port 8086 by default. AkiEFB prefers WebSocket and falls back to REST. The service sends snapshots, flight events and metrics to the iPad over SSE. ZFW is live, TOW locks at OFF and LW is captured at ON. Aircraft ETD and ETA use gate departure and arrival. Delay compares estimated with scheduled IN. [Real-time fields](docs/realtime-aircraft-otp.md) · [X-Plane and iPad test procedure](docs/xplane-live-test.md)

Open **Efficiency** to start a new record before takeoff, enter any sourced unimpeded reference values and mark OUT. Taxi extra and ASMA extra use minutes. Fuel Δ compares actual trip fuel with OFP Trip in kg after landing at the planned destination. Efficiency records remain in service memory. [DataRefs and calculations](docs/xplane-integration.md)

The Aircraft detail page includes cabin audio controls. The Windows PC plays the audio. [Voice pack installation](docs/aircraft-cabin.md)

## Interface and calculations

The dashboard uses a 1108×808 design viewport. The column proportions are 108:160:156:114. It includes Roboto 400/500/700 and Roboto Mono 400/500. Font licenses are in `public/fonts/`.

Fuel Reqs uses `min_takeoff + taxi`. Tankering uses the `TANKERING` bucket. Extra uses `extra_optional` minus tankering, or the `EXTRA` bucket when the aggregate is unavailable. Margin uses the available actual weight or planned weight minus the corresponding limit. Missing values remain blank. IATA codes come from SimBrief origin and destination. The loadsheet counts CPT, FO, PU and FA roster entries, excluding dispatch. Passenger weight is `pax_count × pax_weight`, excluding baggage.

Airport local time uses the event date and bundled IANA time zone mapping. The DASH Crew card shows CAPT Aki Chen, FO Naruse Shiroha and REL Hitachi Mako by default. Tap the card to edit the names, leave a name blank to hide that seat, or restore the defaults. The names are saved on the PC in `.local/settings.json`, so every device shows the same crew. The SimBrief roster drives loadsheet counts independently.

## Development and verification

```powershell
npm test
npm run simbrief -- --pilot-id YOUR_PILOT_ID
```

Takeoff and landing performance, charts and annotations, a fully offline PWA and native distribution are pending.

- [SimBrief OFP API](https://developers.navigraph.com/docs/simbrief/fetching-ofp-data)
- [X-Plane Web API](https://developer.x-plane.com/article/x-plane-web-api/)

## Third-party terms

AkiEFB is for flight simulation only; it is not an approved real-world flight operations tool. Third-party components and assets retain their respective terms. See [third-party notices](THIRD_PARTY_NOTICES.md) and [external API terms](docs/third-party-apis.md). These notices do not grant a license to AkiEFB's own code.
