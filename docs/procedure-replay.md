# SID and STAR offline comparison

The opt-in command `node tools/evaluate-procedure-advice.mjs --cached-ofps` reads the local saved SimBrief plans and Little Navmap database and prints aggregate counts only. The Git history must contain PR #55 commit `f9c2451`. Tests use synthetic fixtures and do not require the user's database.

The local comparison used five plans, four distinct airport pairs and eight airports across Japan, Denmark, the Netherlands and Russia. All ten planned procedures were available for the filed runway. All plans used 2612 against local 2611. Every such comparison displayed the cycle warning. The comparison holds the runway fixed. It tests agreement with a filed plan, not real-world runway assignment.

| Measure across 10 terminal ends | PR #55 | Revised |
| --- | ---: | ---: |
| Filed procedure first, original plan | 10 | 10 |
| Filed procedure verified against its enroute endpoint | 8 | 10 |
| First equals filed, terminal details masked | 7 | 7 |
| First equals filed and its endpoint verified, masked | 5 | 7 |
| Explicit suggestions agreeing with the plan, masked | No separate badge | 5 of 5 issued |

The masked pass removes the filed terminal names, terminal legs, inbound label on the first retained fix and ATC flight plan. It keeps the original enroute portion between the identified endpoints. The previous matcher missed the main exit on two RJOO departures because optional branches existed. The new first row agreed with the plan more often at RJTT 34L and UUEE 24L, but disagreed at RJTT 34R, RJCC 19R and UHSS 01. All three disagreements were among the five ends with competing valid candidates where the new matcher withheld an explicit recommendation. A list position alone has no operational meaning.

No plan specified an approach or enroute transition in its structured fields. A separate hypothetical sweep tested combinations from the five arrival ends with the procedure labels masked. Of 35 AUTO cases, 18 received a suggestion, with 14 VIA joins and 4 direct entries. Of 78 named VIA cases, 19 received one. None of 35 nonexistent VIA cases did. All 37 issued suggestions had a matching published endpoint. This checks connection geometry only. The sample is small, includes repeated flights and contains no ATC clearance labels. It gives no general accuracy estimate.
