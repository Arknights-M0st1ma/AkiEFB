# DEP and ARR runway advice

For simulator use. **EXP** estimates operating runways. **OFP** identifies the plan. The crew's chosen runway remains selected through report changes. Check ATC instructions separately. AkiEFB neither receives clearance through this feature nor evaluates aircraft performance limits.

## Reading the estimate

1. The local airport queries limit candidates to open runway ends marked for the relevant operation. A direct ATIS closure or a restriction for that operation removes the end from both the ATIS result and the wind fallback. **RESTRICTED** keeps the runway visible for review.
2. Side-specific ATIS takes priority over a combined report. An active runway absent from local navigation data prompts a check if no reported runway matches. An opposite wind can trigger a warning while ATIS stays visible. A current ATIS cannot predict which runway will operate several hours later.
3. Without an active ATIS match, directional wind of at least 3 kt can suggest an alignment. The estimate uses true headings (°T). The ILS course (°M) and the painted runway number never substitute for a missing true heading.
4. Among candidates with no displayed tailwind, the score uses headwind minus half the crosswind, using gust crosswind when greater. Explicit ATIS preference adds 2 points and a matching OFP adds 0.5. Longer available landing length on ARR or physical runway length on DEP breaks a tie. Up to three aligned ends within 15° and 3 points of the best appear together. These weights and thresholds are simulator heuristics.

## Wind source

**AUTO** uses the observation near the event and prefers a covering prevailing TAF more than one hour ahead or if current wind is unavailable. DEP uses estimated takeoff, scheduled takeoff or off-block plus taxi. ARR uses the LOG-based ETA when available, then the planned flight times. ARR can pin **METAR** or **TAF ETA**. Select **AUTO** to clear the override. The wind line names the source in use.

Forecast periods use UTC start inclusive and end exclusive. A temporary or probability group alone cannot set the prevailing wind. An opposing secondary wind or the strongest conditional group can prompt a tailwind warning. The weather panel retains the full text for review. A METAR older than two hours or an undated cached observation is excluded from the estimate. A plan METAR, when used, is marked **OFP METAR**. Only decoded TAF periods are used for timed estimates.

## Regression examples

Tests use synthetic runway geometry and weather, with airport codes to identify representative layouts. These examples check deterministic behavior. They do not measure agreement with real ATC.

| Scenario | Previous result | Revised result |
| --- | --- | --- |
| RJTT, 330° METAR followed by 160° prevailing TAF and temporary 330° | Default METAR or strongest ETA group favored 34 | AUTO favors 16 for the later event and warns about the opposing wind |
| EDDF, combined closure for takeoff after a separate departure report | Both 07C and 07R retained | Only 07R suggested on DEP, arrival permission evaluated separately |
| VHHH, 07L/R reported active and then closed | Closed runways could survive in the estimate | Both excluded, 07C still eligible despite a PAPI outage |
| KJFK, parallel runways with different landing lengths | Physical length favored 04L | Landing length favors 04R in a tie, explicit preference can favor 04L |

Run `node --test test/runway-context.test.mjs test/arrival.test.mjs test/departure-data.test.mjs`.

## Limits and references

The parser recognizes common English runway statements. It skips recognized conditional and scheduled clauses. Unrecognized wording, local noise procedures, runway use programs, complex NOTAM time windows and aircraft-specific restrictions require manual review. No global airport preference database is assumed. Missing heading or directional wind prevents a wind-only estimate.

The [FAA AIM weather key](https://www.faa.gov/air_traffic/publications/atpubs/aim_html/chap7_section_1.html) describes true wind direction and forecast change groups. The [FAA runway selection section](https://www.faa.gov/Air_Traffic/publications/atpubs/atc_html/chap3_section_5.html) illustrates how operational considerations and runway use programs affect assignment in the US. The bridge uses existing [Aviation Weather Center reports](https://aviationweather.gov/data/api/).
