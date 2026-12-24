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

OUT and OFF both retain the first qualifying sample, including its clocks and fuel. A mid-flight join skips unavailable times. A confirmed go-around clears automatic ON and keeps the original OFF. IN requires all available engine signals to agree on shutdown, including N1 below 3% when reported.

## Departing the stand

The simulator must report live ground contact near the departure airport. Two paths can confirm OUT.

- **Brake release.** Observe a stopped aircraft and a parking brake transition from engaged to released, with the beacon on when reported, followed by two rolling samples above 0.75 kt at distinct simulator times. An unavailable brake value breaks the observed release sequence.
- **Displacement.** Observe at least two seconds parked within 0.75 m, then at least three increases in distance from the stand. With speed above 0.75 kt and another cue (observed brake release, beacon on or engine running), require at least three seconds and 6 m. With speed alone or a cue alone, require five seconds and 10 m. This accommodates engine-off towing and aircraft with ground speed stuck at zero. Position alone cannot confirm OUT.

The displacement check uses net movement from the stand. It tolerates two seconds between position advances, so speed can lead the first position update. A jump inconsistent with taxi speed discards the observation. Pausing, replay, leaving the ground, disconnection and session restore also discard pending OUT evidence. Joining during a roll without a witnessed departure may require manual OUT.

The MSFS collector reads `BRAKE PARKING POSITION`, `LIGHT ON STATES`, `GROUND VELOCITY`, `SIM ON GROUND`, position and engine telemetry. It omits non-finite brake values while keeping the rest of the frame. Pushback is inferred from movement. The collector has no dedicated tug subscription. Valid ground contact, position and a finite ground-speed field remain required for a live MSFS sample.

Cabin PA uses the recorded OUT to close boarding and start the departure sequence. If OUT is missed, flight confirmation skips expired boarding and pushback announcements. OFF, ON and IN can still be recorded. OPS leaves missing OUT and dependent fuel totals blank. Efficiency retains independent trip fuel and arrival metrics while omitting taxi-out time.

## Interruptions

- Pausing freezes contact confirmation. Replay cannot supply an event. A contact already observed before replay must qualify again on the live stream.
- A gap or session restore discards incomplete departure observations. Reconnecting on the ground after missing the entire touchdown requires manual ON. A witnessed contact can resume within ten seconds on both simulator and computer clocks, allowing for a five-second X-Plane REST retry. Disconnected time never counts toward confirmation.
- A UTC adjustment re-anchors the clock without losing flight history. A simulator time reversal also breaks sample continuity.

`node --test test/oooi-detection.test.mjs test/out-compatibility.test.mjs` exercises all six nonterminal states, the two OUT paths and downstream consumers with synthetic telemetry.

## MSFS 2024 acceptance

Use the same test build, departure stand and route for the affected aircraft (including FSL A321neo) and a known-working aircraft.

1. Load a fresh flight, let the aircraft settle, then operate lights, engines and brakes without moving. Check that OUT stays blank through a tug attachment and a pause.
2. Push back with engines off, then taxi. In a separate flight, try a powered taxi from a stand. Compare the first movement with the stored OUT time and check for a single Cabin departure sequence. Settings → Simulator shows the confirmation path and the diagnostic export includes relative displacement in metres.
3. Fly through OFF, ON and IN. Verify the recorded times, taxi duration and fuel totals in OPS. Check that an edited OUT remains authoritative and does not replay boarding or pushback in flight.
4. If detection fails, export diagnostics before changing flights. Note the aircraft, simulator and build versions, tug method and when actual movement began. Simulated samples and a successful native build do not validate the aircraft's live signals.
