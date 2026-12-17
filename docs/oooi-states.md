# OOOI detection

Settings → Simulator shows the detector reason. Export OOOI diagnostics saves up to 120 state changes from this tab for the current flight, with relative time and the relevant sensor values. It omits coordinates, flight identifiers and absolute timestamps. Nothing is uploaded.

`LiveFlight` tracks the observed phase separately from the pilot's four timestamps. `live.detection` exposes the phase and a short reason. An automatic observation updates `autoEvents` even when a manual time takes precedence in `events`. Editing a time never creates a wheel contact.

| State | Live ground sample | Live airborne sample |
| --- | --- | --- |
| `waiting` | Enter `ground`. A manual ON enables `taxi-in`. | Rejoin `airborne` if flight was already established, otherwise start `liftoff`. |
| `ground` | Watch for OUT near departure. Missing OUT never blocks takeoff. | Start `liftoff`. Only an observed departure can supply OFF. |
| `liftoff` | Reject a transient airborne report. A mid-flight join may reach three seconds on this contact. | Confirm a witnessed departure on a second distinct simulator time. A mid-flight join or go-around needs three seconds. |
| `airborne` | Start `touchdown` immediately, at any airport and regardless of OUT or OFF. | Remain airborne. |
| `touchdown` | After three observed seconds, save ON at the first settled contact and enter `taxi-in`. | Discard the pending contact and return to `airborne`. |
| `taxi-in` | Enter `complete` on shutdown within 5 NM of the destination. | Start go-around confirmation. Keep ON until confirmed. |
| `complete` | Retain all four recorded values. | Retain all four recorded values until a new flight starts. |

OUT requires an observed parking brake release, beacon on when available and two consecutive rolling samples above 0.75 kt. OUT and OFF both retain the first qualifying sample. A mid-flight join skips unavailable times. A confirmed go-around clears automatic ON and keeps the original OFF. IN requires all available engine signals to agree on shutdown, including N1 below 3% when reported.

## Interruptions

- Pausing freezes contact confirmation. Replay cannot supply an event. A contact already observed before replay must qualify again on the live stream.
- A gap or session restore discards incomplete departure observations. Reconnecting on the ground after missing the entire touchdown requires manual ON. A witnessed contact can resume within ten seconds on both simulator and computer clocks, allowing for a five-second X-Plane REST retry. Disconnected time never counts toward confirmation.
- A UTC adjustment re-anchors the clock without losing flight history. A simulator time reversal also breaks sample continuity.

`node --test test/oooi-detection.test.mjs` exercises all six nonterminal states with uninterrupted samples, disconnection, pause, replay and restore. The OPS comparison uses the same synthetic frames. On actual aircraft, compare each event and the detection reason against a known working aircraft on the same simulator and Bridge version.
