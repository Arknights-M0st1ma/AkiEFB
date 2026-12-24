# ARR arrival briefing

Open **ARR** from the bottom navigation or select the **Airport** heading on DASH. ARR uses the DEP layout. Airport information, Clipboard and the Arrival form are at the top. The lower panels show runways, approaches, weather and ATIS, with diversion fuel and airport information on the right.

| Section | Content | Source |
|---|---|---|
| Arrive at | Destination ICAO and IATA codes, name, time zone, ETA and estimated on-block time, in UTC and local time | OFP. A LOG fuel or time check can revise the ETA, shown in blue. |
| Arrival | RWY, APP, STAR, APP VIA, STAR VIA, LEVEL, QNH, COMS, BAY, ATIS, MINIMA and OTHER | Crew entries are saved for the current plan in this browser when a field loses focus. |
| Procedure choices | STAR and approach choices filtered by runway and transitions filtered by STAR and runway. A mismatch displays a warning. | Little Navmap Navigraph database |
| Form hints | OFP STAR and runway, METAR QNH and the latest arrival ATIS code | Reference values displayed in gray. |
| Runways | Landing runway ends and wind components. Select a runway for LDA, width, true heading, threshold elevation, displacement and ILS details. | Navigraph database and METAR or TAF |
| Approaches | Procedures for the selected or planned runway, including ILS or LOC frequency, magnetic course, available glide slope and initial transitions. Select one to fill APP. | Navigraph database |
| Weather | Live METAR, TAF and forecast groups valid at ETA, with cached or OFP reports as fallbacks | NOAA Aviation Weather Center, sharing the DEP and WX cache |
| Airport ATIS | Arrival first, then combined and departure broadcasts | [Choose Auto, VATSIM or Real-world](reference.md#atis-sources) separately from DEP. Paste a report when a real-world feed is unavailable. |
| Diversion | Destination EFOB, MDF, Hold, Time and ETA for each alternate, final reserve, landing weight and margin to MLW | OFP, with EFOB and Hold revised when LOG checks are available |
| Airport Brief | Elevation, transition altitude and level, magnetic variation, and ATIS, APP, DIR, TWR and GND frequencies | Navigraph database |

## Selecting procedures

Choose a runway from the left list after checking ATIS and wind. EXP is a suggestion. **Compare map** opens the current runway without saving anything.

- **DEP** follows RWY → SID → TRANS → REVIEW. Select **RV** for radar vectors or **NO SID** to omit the SID.
- **ARR** follows RWY → APPROACH → STAR → APP VIA → STAR VIA → REVIEW. APP VIA joins the approach. STAR VIA is the transition into the STAR, shown as STAR TRANS in LOG. A verified STAR exit can suggest a matching APP VIA. Other runway-compatible STARs stay available for vectors.
- On desktop, hover to preview and click to save. On touch, tap to preview and tap the same card again or choose **Apply**. The eye pins a preview. Use ↑ / ↓ to compare candidates, ← / → to inspect branches, Enter to select or Esc to dismiss.
- Each selection updates the top fields, MAP and [LOG](log-page.md#arrival-clearance). REVIEW shows the combination without an extra confirmation. Choose a row to edit it or use **Undo** to restore the previous edit and its dependent fields.

**ACTIVE** marks a saved choice. **OFP** and gray field hints identify the imported plan. **MATCH** on a STAR means its entry fits the OFP and, when an approach is selected, its exit connects to that approach. **ENTRY** confirms only the OFP entry. An approach connection alone can appear in the detail line without a badge. **SUGGESTED** marks a [supported recommendation](procedure-advice.md). Always check the actual ATC clearance separately. Hovering, previewing, updating weather and reopening the same plan leave saved choices intact. Clearing a field restores the applicable OFP default. **NONE** explicitly omits the component.

Changing the runway or approach retains compatible choices. Blank or **AUTO** APP VIA uses only an exact published STAR join. **NO VIA** suppresses it. A step with no published transitions shows **None** and is skipped. **Unknown** indicates insufficient information. Use manual fields if the database lacks a procedure. No published geometry means no inferred track. Check any gaps and ambiguous approach suffixes before continuing. LOG keeps its last valid route when a change cannot be resolved.

## Calculations

- **Runway wind** uses true wind direction and true runway heading. Yellow `TW` indicates a tailwind. L or R indicates where the crosswind comes from. Gusts are shown in the crosswind component. **AUTO** chooses the source by time and availability. **TAF ETA** uses the prevailing forecast valid at ETA. See [runway advice](runway-advice.md) for overrides and conflicting winds. The selected source is saved in the browser.
- **LDA** is runway length minus threshold displacement and excludes stopways and clearways. Use the published chart for the official value.
- **ILS course** converts the database's true localizer heading using station magnetic variation. The result can differ from the published value by 1°.
- **Minimum diversion fuel (MDF)** is alternate fuel plus final reserve. **Hold** is destination EFOB minus MDF and is red when negative. **Time** divides Hold by the final-reserve fuel rate, based on the OFP's reserve duration. Time displays `--` below MDF. **ETA** is destination ETA plus flight time to the alternate after a missed approach.
- Each SimBrief alternate gets a row. Older locked plans without alternate-leg details show MDF and Hold for the first alternate. Reload the plan for alternate ETAs.

## Scope

- Landing reference speed, autobrake and landing distance require aircraft performance data.
- Clipboard and Curfew are placeholders.
- ARINC 424 `RWxxB` applies to all parallel arrival runways with that number, including C. This covers three-runway airports such as VHHH. DEP uses its own SID matching rules.

Code entry points are `readArrivalNavdata` in `src/navdata.mjs`, `/api/airport-arrival`, `public/arrival-model.js` and `public/arrival-ui.js`. Tests are in `test/arrival.test.mjs`.
