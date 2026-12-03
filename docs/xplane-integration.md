# X-Plane 12 integration and Efficiency

The bridge uses the official read-only X-Plane 12.1.1+ Web API. It looks up DataRef names through `/api/v1/datarefs`, fetches initial values through `/api/v1/datarefs/{id}/value` and subscribes to changes over WebSocket. The simulator sends deltas at about 10 Hz. The adapter merges them and the Node service sends SSE from `/api/xplane/events` about once per second. IDs are session-specific and are rediscovered after reconnect. REST fallback makes parallel requests about once per second, so that snapshot can span multiple simulator frames. The iPad stops displaying live data after five seconds without a fresh sample. [Official Web API](https://developer.x-plane.com/article/x-plane-web-api/)

SimBrief HTTPS and simulator telemetry converge in the Windows service on port 4173. The iPad uses HTTP and SSE on the local network. The simulator's Web API usually stays on `127.0.0.1:8086`. The existing site runs in Safari and requires no native iPad build.

## Data ownership

| Area | Source |
|---|---|
| Callsign, airline logo, airports, IATA and planned times | SimBrief and the local airport time zone lookup. |
| FMC type, registration, fuel factor, cruise plan, route, TOC, temperature, planned winds and fuel | SimBrief. Standard XP aircraft type and registration may be available for a future plan-versus-actual check. |
| Runways, procedures, approach and cost index | SimBrief plan. A simulator FMS can expose waypoints, but reading full active procedures and performance data requires aircraft-specific support. |
| MEL/CDL penalties, EOG margin and highest Trip MSA | Aircraft performance rules or terrain and route analysis. These fields require their own sources. |
| Fuel & Weight | SimBrief planned fuel buckets and limits. Actual total fuel and mass come from standard DataRefs. ZFW is total mass minus fuel, TOW is captured at OFF and LW at ON. Actual trip fuel uses OFF minus ON fuel. A taxi burn measurement would use OUT minus OFF fuel. |
| CG, trim and loading | A CG offset in metres and `cg_offset_z_mac` in %MAC are distinct values. Takeoff trim requires aircraft geometry or a performance source. SimBrief, manual input or an aircraft payload interface supplies the loadsheet. `m_fixed` is total payload. |
| NOTOC, crew actions, MDD/ADD, SNN and DOCS | Operational systems or documents. Unsupported values are blank. |
| Destination and alternate fuel | SimBrief provides the plan. LOG can revise destination EFOB from observed fuel and the remaining OFP burn. Dynamic FMC-like predictions require route, weather and aircraft performance. |
| Refueling and aircraft fuel | Simulator total fuel supports current fuel and progress against the OFP target. Menu changes can also change fuel. |
| OTP | Air-ground transitions and inferred or manual gate events. See [live fields](realtime-aircraft-otp.md) for rules and date handling. |
| Airport weather and ATIS | DEP and WX use external reports independent of simulator weather. |

## Standard DataRefs

The official catalog defines their types and units. Availability can vary by simulator version and aircraft. Missing data remains blank or reports an error. [Laminar Research DataRef catalog](https://developer.x-plane.com/datarefs/)

| Data | DataRef | Unit or type |
|---|---|---|
| Elapsed simulation time | `sim/time/total_flight_time_sec` | s since flight reset |
| Pause and replay | `sim/time/paused`, `sim/time/is_in_replay` | integer flags |
| Latitude and longitude | `sim/flightmodel/position/latitude`, `sim/flightmodel/position/longitude` | degrees |
| Ground contact | `sim/flightmodel/failures/onground_any` | integer flag |
| Ground speed | `sim/flightmodel/position/groundspeed` | m/s |
| Parking brake | `sim/cockpit2/controls/parking_brake_ratio` | 0–1 |
| Total fuel and total mass | `sim/flightmodel/weight/m_fuel_total`, `sim/flightmodel/weight/m_total` | kg |
| UTC within day | `sim/time/zulu_time_sec` | s |
| Optional payload | `sim/flightmodel/weight/m_fixed` | kg |
| Optional engine data | `sim/cockpit2/engine/indicators/fuel_flow_kg_sec`, `sim/flightmodel2/engines/engine_is_burning_fuel` | kg/s and flags per engine |
| Optional aircraft identity | `sim/aircraft/view/acf_ICAO`, `sim/aircraft/view/acf_tailnum` | strings, base64 over Web API |
| Altitudes | `sim/flightmodel/position/elevation`, `sim/cockpit2/gauges/indicators/altitude_ft_pilot` | m MSL and indicated ft |
| Optional pilot altimeter and weather | `sim/cockpit2/gauges/actuators/barometer_setting_in_hg_pilot`, `sim/weather/aircraft/temperature_ambient_deg_c`, `sim/weather/aircraft/wind_direction_degt`, `sim/weather/aircraft/wind_speed_kts` | inHg, °C, degrees true and kt |
| Optional actual simulation rate | `sim/time/sim_speed_actual` | ratio |

Durations use simulated elapsed time, excluding pause. Acceleration follows the simulator clock. Repositioning and clock resets require a fresh record. Simulator UTC currently uses the OFP departure date. `local_date_days` is a local day of year and XP12.4.1+'s `zulu_date_days` still lacks a year. Full simulator date synchronization requires explicit date and time zone context.

## Efficiency

In **DASH → Efficiency**, start a record on the ground before takeoff. Add source information when entering an unimpeded reference. The record is bound to callsign and planned OUT and lives in service memory. Use **Mark OUT** at gate departure for an explicit timestamp. Efficiency also supports movement-based OUT inference using ground contact, parking brake below 0.1 and ground speed above 0.5 m/s. Ground movement and actual gate departure can differ.

| Metric | Formula | Availability |
|---|---|---|
| Taxi extra, min | `(OFF − OUT) / 60 − unimpeded taxi reference` | After takeoff if a reference is entered. Details also show actual taxi out and deviation from OFP taxi. |
| Fuel Δ, kg | `(fuel at OFF − fuel at ON) − OFP Trip fuel` | At planned destination touchdown after three valid simulator seconds. Convert lb plans to kg. |
| ASMA extra, min | `(ON − last entry into the destination 40 NM radius) / 60 − unimpeded ASMA reference` | At the destination with an ASMA reference. Reentry resets the boundary time. |

Positive differences show yellow and zero or negative differences show green. These signs do not encode a performance rating. An unimpeded reference is measured for relevant airport, runway and operating conditions. An OFP taxi duration is a different quantity. Reference values and sources are fixed when starting a record. Recheck them if the plan or runway changes. The app does not estimate airport reference samples by sector, aircraft or traffic.

Only records sampled continuously from near the planned departure airport are comparable. Gaps, failed samples, backward time and replay invalidate a record. Paused intervals are excluded, including their boundary samples. A landing outside 5 NM of the destination is treated as a diversion for fuel comparison. More than 5 kg of fuel increase between airborne samples invalidates Fuel Δ. Three seconds of ground contact filter brief bounces, and the 40 NM entry is approximated from samples. Airborne starts, repositioning and flights that never leave the destination's 40 NM area are unsuitable for standard ASMA measurement.

Fuel Δ compares actual and planned fuel for the same phase and can reflect routing, weather and payload. ASMA extra includes sequencing and vectoring as well as actual holding. [ICAO GANP KPI02](https://ganpportal.icao.int/asbu/kpi) · [EUROCONTROL Additional ASMA Time](https://ansperformance.eu/library/pru-adasma-pi.pdf)

## Test and extension points

Start the EFB, load SimBrief, enter the planned departure aircraft on X-Plane, verify the connection in Efficiency, and start the record before departure. If X-Plane uses `--web_server_port=`, set the same port in AkiEFB. HTTP 403 can indicate that X-Plane blocks incoming traffic. Keep the PC service and simulator running throughout the test. The iPad can reconnect without interrupting sampling. [Live test procedure](xplane-live-test.md)

Synthetic telemetry and mock REST/WebSocket verified connection behavior, phase rules and metric calculations. SR22 ground telemetry was checked locally. A complete flight, pause and acceleration scenarios, and simulator date boundaries remain test targets.

Future integrations can use UDP Data Output/RREF to collect numeric DataRefs with packet-age handling, or a Windows XPL plugin to read exposed aircraft-specific FMS and performance data. A plugin uses XPLM on simulator callbacks and separates network sends from simulator reads. These integrations would feed the same normalized snapshot on the PC. [XP12 desktop manual](https://www.x-plane.com/manuals/desktop/) · [XPLM Data Access](https://developer.x-plane.com/sdk/XPLMDataAccess/) · [XPLM Navigation](https://developer.x-plane.com/sdk/XPLMNavigation/)
