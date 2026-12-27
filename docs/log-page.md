# LOG

LOG highlights the next waypoint in cyan with a **NEXT** label, independently of manual row selection. The calculation uses aircraft progress along the route, including the first leg from the departure airport. It keeps the target until the aircraft passes the waypoint, even after entering its capture radius. An active Direct to takes precedence. Skipped fixes and fixes without coordinates are excluded. The last waypoint clears the target after passage. Pause preserves it. A stale or disconnected stream and replay clear live estimates. An unfinished EFB direct stays visible so it can be cancelled. **Follow** controls automatic scrolling.

## Layout and sources

The page groups waypoint, leg, position and wind, fuel, and time columns. FIR separators show the name and code above each consecutive group. SimBrief provides FIR codes and winds. The name mapping is documented in `src/vendor/README.md`. Planned UTC is formatted as `HHMMz`, and smaller `HHMML` text gives local time. The offline time zone library uses coordinates to find an IANA zone, and Intl applies the rules for the event date. It can return nautical time at sea or a civil zone near islands. Boundary precision is appropriate for simulation. Hover over a local time to inspect its zone.

MTR is magnetic track, MORA is in hundreds of feet, TTR is cumulative planned minutes from OFF, and DTG is remaining route distance. GS and TAS are in knots. OFP Fuel shows planned onboard fuel, while Min Fuel shows the minimum required. The table uses platform fonts and tabular figures. `#7bc3e6` is the shared live-data accent for actual values and actual-based estimates. Limit and delay colors take precedence. Page transitions take 220 ms and honor reduced-motion settings, including automatic LOG and PTS positioning.

Actual fuel, GS, TAS and weight come from simulator telemetry. The active target can display live data and a passed point uses its captured snapshot. X-Plane ground speed comes from `sim/flightmodel/position/groundspeed` in m/s and is converted to kt. TAS comes from `sim/cockpit2/gauges/indicators/true_airspeed_kts_pilot`. Fuel and weight are stored in kg. Older records without speed snapshots remain blank. An estimated future fuel value carries `EST`, a sensed actual value `ACT`, and a manual override `MAN`. A positive time delta is late.

## Departure clearance

On DEP, select a runway, SID and transition. Each selection saves immediately. LOG updates as soon as the bridge resolves the departure using local Little Navmap navdata. You can also enter a clearance directly. **RV** and **NO SID** remove the filed departure legs. Use **Undo** after a selection or clear the runway, SID and transition to return to the filed departure.

LOG replaces the leading SID and transition fixes and keeps the remaining route. A shared exit appears once. New fixes show coordinates and calculated distances. Planned time, altitude and fuel remain blank where the OFP supplies no values. The original OFP stays available for comparison.

Checks and Direct to targets follow matching waypoints. If the bridge cannot resolve the procedure or a change would remove a recorded fix or active Direct to target, DEP and LOG show a warning and keep the last valid route. Correct the clearance or cancel the affected Direct to before trying again.

## Arrival clearance

On ARR, choose a runway, APP, STAR, APP VIA and STAR VIA. LOG calls the last field STAR TRANS. You can also type a clearance and leave the field to save it. Preview leaves LOG unchanged. **Undo** reverses the last picker selection. Clear the five fields to restore the filed arrival while keeping any changes on DEP.

Blank fields inherit the OFP when applicable. Changing the runway drops the previous runway's approach. A blank APP VIA or AUTO lets the bridge match the STAR exit to an approach entry, as on MAP. Choose **NO VIA** to suppress that connection. **NO STAR**, **NO STAR VIA** and **NO APP** explicitly omit those sections.

LOG replaces the filed arrival legs with the selected fixed waypoints and landing runway end from local Little Navmap navdata. Shared fixes appear once at each join. Vectors and missed approach legs are excluded. New fixes have coordinates and distances, with blank time and fuel where the OFP has no comparison. An existing destination airport row retains its OFP values and checks without adding distance beyond the runway.

If a lookup fails or a change would remove a recorded fix or Direct to target, ARR and LOG show a warning and keep the last valid route. Correct the clearance or cancel the affected Direct to before trying again.

## Direct to and manual checks

- On **MAP → ENROUTE**, tap a future plan fix. The menu shows its LOG row number and distance from the aircraft. Pick the desired occurrence from the list if fixes overlap. The information icon opens the original fix details. **CENTER MAP** moves the view to the fix. **CANCEL** closes the menu.
- Choose **DIRECT TO** or use **DCT TO** in LOG. You need fresh airborne position data with pause and replay off. Both pages track the same EFB route. Set your FMS separately. No route, guidance or autopilot command is sent to the simulator.
- MAP draws a dashed leg from the aircraft. **EFB DCT** identifies the target. LOG keeps the original OFP, marks omitted points **SKIPPED** without an ATA or fuel check, and shows the current leg and cumulative distance (Σ) from the aircraft. **PASSED** indicates a captured passage. A direct leaves all following fixes in order.
- While the shortcut is active, select another upcoming fix to retarget or use **EFB DCT ×** on either page to resume. Cancellation restores only provisional skips. Observed crossings, earlier completed skips and actual checks remain recorded. Reopening the flight restores the saved direct for the same route. On target passage the recorder advances automatically.
- In **MAP → ENROUTE → Route → Modify**, enter waypoints, airways and DCT. **Preview** draws a temporary route on that tablet. Reopen **Modify** to apply or discard it.
- **Apply to LOG** resolves the route with Little Navmap, updates MAP and LOG across connected tablets and saves it with the flight. DEP and ARR still control the procedures. **Revert to OFP** restores the filed enroute portion while retaining the current clearances. Set the aircraft FMS separately.
- Cancel any active Direct To before editing. A change that would remove a recorded waypoint is rejected. Distance, landing ETA and EFOB update on the revised route. New legs use the OFP’s average time and fuel per mile when available. Live estimates use present position, speed and measured fuel trend when available. The OFP columns retain their original comparisons.
- LOG estimates the direct leg from current ground speed and a measured fuel trend, with planned trip burn as a fallback. Unchanged legs use filed times and fuel differences where available. Missing inputs leave affected estimates blank. Check **DTG · ETE**, landing ETA and EFOB against the OFP. DASH and OTP can add planned taxi-in for a gate estimate. These are simulator aids. OPS continues to use measured events and actual flight data.
- Without a direct, a bypass requires continuous valid samples and observed passage of a later waypoint. Gaps, pause, replay and repositioning leave passage unknown.
- Turn on **Edit** to open a check by selecting the row, or select Actual Fuel or ATA/EST directly. **Current waypoint** jumps to the target. Manual scrolling pauses follow mode.
- Enter UTC date and time. Fuel input uses T for a kg plan or klb for an lb plan, to three decimal places. **Use current XP** fills fresh values and **Save check** records them. **Use sensed record** removes a manual override, leaving the sensed value or a blank. If the display clock changes with a check open, reopen the check before saving.

## Recording and estimates

`src/navlog.mjs` captures simulator UTC, PC receipt UTC, fuel and sample time on the server even when LOG and OTP are closed. LOG and PTS share the data over SSE. Old browser PTS records remain a display fallback.

Automatic passage requires continuous motion in flight within 1 NM of the fix or entry into a 0.5 NM capture radius. Indexes distinguish duplicate waypoint IDs. Pause, replay, stale telemetry, ground taxi, reversed or discontinuous time and repositioning do not create passage records. Parallel tracks, holding patterns and nearby fixes still need real-flight calibration.

`.local/navlog-records.json` retains up to 30 flights, keyed by flight and route coordinates. The server serializes temporary writes and renames the result. It preserves sensed and manual entries. A different route for the same callsign and departure time uses a separate record.

Time estimates add the remaining OFP timing differences to the latest actual passage or actual OFF. Fuel estimates subtract remaining OFP consumption from the latest actual fuel check. The same method extends to destination ETA and EFOB. These are projections from the OFP and the latest check. Unobserved reroutes require new data. Fuel trend uses 15 to 120 seconds of valid simulated elapsed time. Pause, replay, disconnection, refueling and clock jumps reset the sample window. Switching the display clock does not change the trend denominator.

## Compatibility and API

LOG uses the OFP confirmed for the current bridge session. Waypoint records match the flight and route signature. Missing values remain blank, with leg distances and durations derived from coordinates and adjacent cumulative times when available.

`POST /api/xplane/navlog` validates `flightKey` and `routeSignature`. Procedure changes use the active `flightId` and the original OFP signature. Send `action: 'departure'` with a `clearance` containing `rwy`, `sid` and `trans`, or `action: 'arrival'` with `rwy`, `star`, `trans`, `app` and `via`. Each edit replaces only the selected end. The bridge returns both resolved clearances and the active signature in `navlog`.

All other edits use the active signature. Direct and resume also include the active `flightId`, `simulator` and `expectedDirectId` (the current direct ID or `null`). This prevents stale actions from another tablet replacing a newer direct. Send `action: 'direct'` with an `index`, or `action: 'resume'` to cancel an unfinished Direct to. Manual edits use `index`, `timeSource`, `timeUnix`, `fuelKg` and `reset`. The API uses kg regardless of OFP display units. `reset: true` clears the manual override.

## Verification

Automated coverage includes runway, SID, STAR, transition and approach changes, overlapping fixes, repeated IDs, passage interpolation, invalid samples, fuel trend, overrides and resets, restoration, route isolation, estimates, units and older plans. Browser checks with synthetic navdata verified DEP and ARR selection, Undo, LOG, OTP, ENROUTE and arrival fuel estimates in Original, airline day and airline night modes. A bridge restart preserved both clearances and a manual check. A physical iPad and a live simulator flight remain to be checked.
