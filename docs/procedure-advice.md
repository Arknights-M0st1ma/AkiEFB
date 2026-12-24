# Checking SID and STAR suggestions

AkiEFB compares the **original OFP** with the local navigation database for the chosen runway. Select a runway or use **Compare map** on [DEP or ARR](arrival.md#selecting-procedures). Read the reason below a procedure, preview its legs, and check transitions and REVIEW. Confirm the ATC clearance separately.

| Display | Meaning |
| --- | --- |
| EXP | An operating runway estimate from [ATIS and weather](runway-advice.md). The pilot chooses the runway. |
| OFP | A filed name or plan hint. It may need checking against the local AIRAC. |
| MATCH | A SID reaches the OFP exit or a STAR starts at the OFP entry. With an approach selected, the STAR must also connect directly or through the applicable APP VIA. On APP and APP VIA cards, this label refers to the STAR exit. |
| ENTRY | The STAR starts at the OFP entry but its connection to the selected approach is unverified. An approach connection alone earns no STAR badge. |
| SUGGESTED | The leading eligible option has sufficient evidence. A procedure and its transitions are evaluated separately. |
| ACTIVE | Saved in AkiEFB by the user. A later weather report or a new ranking cannot change this choice. |

For instance, if the main SID ends at the outbound fix, **NO TRANS** can be the best match even though a transition is available. Selecting the SID does not apply a suggested branch. A known break in the SID or its transition disqualifies that path from MATCH and SUGGESTED. A saved selection keeps ACTIVE even when REVIEW warns about the track. When the STAR ends at the initial fix of a differently named APP VIA, select that VIA explicitly. A blank or AUTO VIA retains MAP's existing exact-name rule. A vector, missing geometry or an unresolved join may require manual review.

## How ranking works

1. **Check applicability.** Use the airport response for this side and runway, including common and parallel-runway procedures. Keep a saved choice available for inspection if ATIS reports a restriction. Suppress suggestions on restricted runways. Compare the named approach on its runway, including the selected VIA and the main path belonging to each STAR transition.
2. **Find the enroute boundaries.** Structured SimBrief fields take priority. Check exact terminal tokens in the route and [ICAO flight plan field 15](https://www.faa.gov/air_traffic/publications/atpubs/fs_html/appendix_a.html), using consecutive inbound navlog labels. Use the last SID fix and the fix before the first STAR leg. Ignore cruise speed and level groups, airports, airway identifiers and synthetic climb/descent markers. Preserve the position of repeated identifiers. A text-only name with no position remains a hint.
3. **Verify and compare paths.** A named route fix needs the same identifier with latitude and longitude each within 0.01°. An explicit coordinate can match a local name within 0.001° per axis. An approach join requires the same identifier and position within 0.001°. Check the main path and all published branches separately. Exclude ambiguous endpoints, known branch breaks, unsupported approach joins and turns of 150° or more from suggestions. Retain runway-compatible alternatives for manual handling.
4. **Order the evidence.** Verified enroute matches come first. Favor the filed combination, then check the selected approach connection, turn at the enroute boundary and the distance flown in excess of the straight distance between the published path endpoints. Use only continuous located legs for distance. A vector or missing leg breaks the measurement. Never draw a new route segment to compute this score. Resolve a difference of fewer than 10 points between eligible candidates as inconclusive. Ranking weights and cutoffs are simulator heuristics, independent of aircraft performance, procedure authorization and local ATC rules.

A different OFP cycle prompts a warning even if the same route still matches. A mismatch between the airport listing and preview cycles disables suggestions until the data agree. No name similarity search or nearest-neighbor substitution is used. MAP, LOG and the original OFP remain unchanged until the existing selection workflow is used.
