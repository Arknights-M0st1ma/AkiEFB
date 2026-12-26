# Technical Reference

Implementation notes, data lookup rules, and calculation details for AkiEFB.

## Navigation data lookup order

AkiEFB queries a user-supplied Little Navmap SQLite database read-only. When the launcher imports a `.tar.xz` package, it extracts the database using the bundled `xz.exe`, keeps the previous copy in `.local/navdata-backup/`, and picks up the new file without restarting the service.

AkiEFB checks these locations in order:

1. The SQLite path in `AKIEFB_NAVDATA_PATH`.
2. `navdata/little_navmap_db/little_navmap_navigraph.sqlite` in the application directory.
3. `.local/little_navmap_navigraph.sqlite` in the application directory.
4. `%APPDATA%\ABarthel\little_navmap_db\little_navmap_navigraph.sqlite` on Windows.

Clearance fields remain editable when no navigation database is installed.

## SimBrief integration

- The Windows bridge fetches OFPs over HTTPS from the official SimBrief XML/JSON fetcher and exposes same-origin responses to connected browsers.
- Requests retry transient network failures and HTTP `429`, `502`, `503`, and `504` up to three times (8-second timeout per attempt); client errors such as HTTP `400` return immediately.
- Concurrent fetches for the same Pilot ID are coalesced. Each fetched OFP opens as a preview before confirmation sets the active flight in bridge memory.
- Node.js 24.14+ honors `HTTP_PROXY` and `HTTPS_PROXY` with TLS verification. Weather requests bypass the Node global proxy and cache recent results in `.local/wx/`.
- The SimBrief Pilot ID and Hoppie ACARS logon code are stored locally in `.local/settings.json` (excluded from Git and static serving). The tablet receives only the Hoppie setup status.

## Dashboard calculations & defaults

- **Viewport & typography**: Four-column layout (`108:160:156:114` proportions, `1108×808` reference viewport) bundled with Roboto (`400`/`500`/`700`) and Roboto Mono (`400`/`500`).
- **Clearances on DASH**: `Dep Rwy` and `SID` start from the OFP and switch to DEP clearance values (marked **DEP**) when entered; `Arr Rwy` (with approach) and `STAR` do the same for ARR (marked **ARR**). Clearing a field restores the OFP value.
- **Fuel & weight**: Displayed in thousands of the original plan unit.
  - `Fuel Reqs = min_takeoff + taxi`
  - `Tankering` reads the `TANKERING` bucket; `Extra` uses `extra_optional - tankering` (falling back to the `EXTRA` bucket).
  - `Margin` compares actual (when live) or planned weight against the corresponding structural limit; missing values stay blank.
  - Loadsheet crew counts `CPT`, `FO`, `PU`, and `FA` entries (excluding dispatch). Passenger weight is `pax_count × pax_weight`, excluding baggage.
- **Live telemetry weights & times**: ZFW updates live, TOW locks at OFF, and LW locks at ON. Airport local times use the event date and bundled IANA timezone mapping.
- **Crew card**: Defaults to CAPT Aki Chen, FO Naruse Shiroha, and REL Hitachi Mako; tap the card to edit, leave a seat blank to hide it, or reset to defaults. Saved on the PC in `.local/settings.json`.
- **Airline themes & marks**: Selected automatically from the OFP's ICAO airline code or callsign prefix, with **Original**, **Day**, and **Night** theme modes. See `public/logos/NOTICE.md`.

## Manuals configuration

- **Local manuals**: Place PDF files named `ICAO AIRCRAFT TYPE.pdf` (for example, `CES A350 FCTM.pdf`) in `.local/manuals/`, or save an absolute directory path in `.local/manuals-path.txt` (or set `AKIEFB_MANUALS_PATH`) and restart the bridge.
- **Cloud manuals (private)**: On the Windows host, select **Sign in for cloud manuals** in **DASH → DOCS** using a GitHub account with read access to `JapanCoastGuard114514/AkiEFB-manuals`. The catalog reads PDF assets from the `manuals` release and caches verified downloads in `.local/manuals-cache/`. Personal bookmarks are stored in the browser.

## Departure clearance via Hoppie

For flight simulation only. Use your own [Hoppie logon code](https://www.hoppie.nl/acars/system/register.html) for the network you fly on. In **Bridge › Settings › Accounts**, enter the code exactly as issued. Re-enter it if an older Bridge capitalized it. Use one ACARS client per callsign and a trusted local network. The Bridge shares the flight and inbox across connected tablets.

1. Confirm a flight, then open **DEP › Clearance › DCL**. Check the callsign, aircraft, station, stand and ATIS. The station defaults to the departure airport. Stand and ATIS start with your DEP entries or the suggested ATIS letter.
2. Select **Review request**. **Send via Hoppie** submits the displayed TELEX and starts receiving. **Connect** starts receiving without sending a clearance request. Opening the panel or dismissing a preview has no effect on Hoppie.
3. Check **Messages** for the responding station, instructions and UTC time. Network acceptance of a request does not mean ATC has issued clearance. **Mark reviewed** records a local review. **Save to DEP Other** appends the message to existing notes on this tablet. Enter any route or clearance changes manually.
4. Choose **Reply** for a TELEX message or select an offered CPDLC response. Review the recipient and text, then explicitly send. If delivery is uncertain, check with the controller before resending.
5. **Disconnect** stops receiving on all tablets. The Bridge retains the latest 50 messages in memory until a flight or account change, flight completion or restart. A visible tablet must be running to check for messages.

DCL supports departure requests, incoming messages, TELEX replies and the displayed standard CPDLC responses. Enroute CPDLC logon, automatic handoffs and automated route entry are outside this workflow.

## ATIS sources

Choose a source under **Airport ATIS** on DEP and ARR. Each page remembers its own choice.

- **Auto** checks ATIS.guru first, then VATSIM if no real-world report is available.
- **VATSIM** shows simulation reports only.
- **Real-world** uses [ATIS.guru](third-party-apis.md#real-world-atis) only. If there is no report, paste one and select **Use report**. **Clear** checks the feed again.

At airports with separate broadcasts, such as [Amsterdam (EHAM)](https://atis.guru/atis/EHAM), DEP shows the departure report and ARR shows the arrival report. If the airport has only one report, both pages show it with its original label.

Check the **Requested** date and time in UTC. ATIS.guru collects messages when aircraft request them, so the latest available report can be from an earlier day. The time ending in **Z** comes from the broadcast.

The report supplies the suggested ATIS letter and expected runways. Your typed clearance stays intact. A pasted report stays on this page until you clear it, change source or flight, or reload the page.

## Pending / roadmap items

Takeoff and landing performance calculators, in-EFB terminal charts and annotations, a fully offline PWA mode, and native mobile distribution are not yet implemented.
