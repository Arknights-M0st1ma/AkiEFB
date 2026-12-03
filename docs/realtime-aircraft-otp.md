# Live weights, Aircraft and OTP

## X-Plane connection

XP12.1.1+ serves its Web API on TCP 8086 by default. REST maps DataRef names to session IDs and provides the initial values. WebSocket upgrades from HTTP and streams changed values at about 10 Hz after the initial full snapshot. AkiEFB merges the deltas and sends a snapshot to the iPad over SSE about once per second.

The EFB retries a missing local simulator roughly every five seconds. When WebSocket fails, it polls REST about once per second and periodically retries WebSocket. A sample gap invalidates Efficiency data. Five seconds without fresh telemetry clears live fields. The Efficiency connection controls or `XPLANE_HOST` and `XPLANE_PORT` can set a custom endpoint. SR22 ground telemetry was checked on XP12. A full flight remains to be verified. [X-Plane Web API](https://developer.x-plane.com/article/x-plane-web-api/)

Open the launcher on Windows and use its local-network address on the iPad. The iPad communicates with AkiEFB on port 4173. X-Plane's incoming-traffic setting can block the PC bridge connection. A Windows firewall rule for the local EFB service and a DHCP reservation for the PC can help keep the iPad connection reachable.

## Weights and passengers

| Field | Source and timing |
|---|---|
| ZFW | `sim/flightmodel/weight/m_total` minus `sim/flightmodel/weight/m_fuel_total`, refreshed live. |
| TOW | Current total mass until actual OFF, then the captured mass. |
| LW | Mass at the first sustained touchdown, confirmed after three valid simulator seconds. A go-around clears the landing record. The final value survives gate arrival. |

Pause does not advance touchdown confirmation. Replay or disconnection clears a pending touchdown. Recorded TOW and LW remain in service memory for the active leg. kg plans display tonnes and lb plans display thousands of pounds, with telemetry converted into the same unit. Margin is actual or planned weight minus the corresponding SimBrief limit. A current airborne mass cannot serve as a captured landing weight. A landing prediction requires a fuel estimate.

XP12.0.6+ includes `sim/flightmodel2/misc/cg_offset_z_mac` for %MAC. Aircraft-specific validation is needed before using it on a loadsheet. Takeoff trim is a separate performance value. Standard total payload includes passengers, cargo and baggage. The loadsheet shows SimBrief PAX. An actual boarded count needs an aircraft or ground-service integration. [Official DataRef catalog](https://developer.x-plane.com/datarefs/)

## Aircraft times and fuel

ETD and ETA refer to departure from and arrival at the gate. OFF and ON record takeoff and landing. ETD uses `times.est_out` or falls back to planned `sched_out`. At actual OUT it displays the observed departure.

| Phase | Displayed arrival estimate |
|---|---|
| Before OUT | SimBrief `est_in` or planned `sched_in` |
| OUT before OFF | Actual OUT plus planned block time |
| OFF before ON | Actual OFF plus `est_time_enroute` and `taxi_in` |
| ON at the destination | Actual ON plus planned `taxi_in` |
| IN | Actual IN |

This estimate follows observed flight events and OFP durations. It does not recalculate reroutes, holding, wind changes or taxi congestion. An elapsed forecast is cleared if the aircraft has not arrived. Delay is planned IN minus estimated IN, formatted as HH:MM. Red is late, green is early, and a difference under half a minute displays neutral `00:00`.

Actual fuel is simulator total fuel. Before OFF, estimated uplift is the greater of zero or planned ramp fuel minus current fuel. The refueling indicator is yellow more than 200 kg below OFP Total Fuel, green within 200 kg, and shows **Above OFP Target** more than 200 kg above it.

MDD has no confirmed mapping and stays blank. ADD commonly means Acceptable Deferred Defect and refers to maintenance information. [AAIB use of ADD](https://www.gov.uk/aaib-reports/aaib-special-bulletin-s1-slash-2021-on-boeing-787-8-g-zbjb)

## OTP and record time

| Event | Capture |
|---|---|
| OUT | Manual Mark OUT or first ground speed above 1.5 kt, marked inferred. |
| OFF | Transition from ground contact to airborne. |
| ON | Start of sustained touchdown, confirmed after three valid simulator seconds. A go-around clears ON and IN. |
| IN | Within 5 NM of destination, on the ground at 0.1 kt or less for 60 valid simulator seconds. The displayed inferred time is the beginning of that stop. |

The IN rule can classify a long airport stop as arrival. Recording starts near the departure airport on the ground. A mid-flight connection cannot reconstruct earlier events. OTP shows actual and OFP times side by side, in UTC and local time, with placeholders before capture. OUT/OFF use the departure time zone, and ON/IN use the destination time zone. Offsets and time differences use the event date and IANA rules. Captured times survive a brief disconnection. [FAA OOOI definitions](https://aspmhelp.faa.gov/index/OOOI_Data.html)

In Settings, **Record time** selects simulator or PC receipt UTC. The shared setting persists in `.local/settings.json`. Simulator time uses `sim/time/zulu_time_sec` anchored to the OFP departure date and handles UTC midnight. It has no independent simulator year. The PC clock uses the actual date. OOOI and new PTS events save both clocks, while legacy simulator-only PTS records are blank in PC-clock mode. OFP times, Efficiency durations and ON/IN confirmation use their existing bases. Tracking excludes pause and replay from confirmation, and movement restarts the IN timer.

Each newly captured OUT, OFF, ON or IN opens a **Detected** notification with the actual UTC time and the matching OFP time minus actual time. Positive differences are early and negative differences are late. The progress bar runs for five seconds. Tapping outside dismisses the notification, and reopening the EFB seeds the notification history from the recorded events.

The PTS line projects the aircraft onto the great-circle leg, including date-line crossings. It stays centered while following and returns 15 seconds after timeline interaction. Stale data hides the line. Weight margins use original OFP units and turn red for exceedances or absolute margins below five display units. Runway- and weather-dependent performance limits are outside the current calculation.

## Active flights

On first entry without an active flight, the EFB uses the Pilot ID stored by the launcher under **Settings**, **Accounts** to fetch a SimBrief preview. Use **Confirm flight** to activate it. The active flight is held by the running desktop bridge and resumes on page reload. Use the header import button to fetch another plan. **Cancel flight** closes the preview and keeps any active flight available.
