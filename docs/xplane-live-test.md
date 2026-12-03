# X-Plane 12 and iPad live test

Run X-Plane and AkiEFB on the same Windows PC and connect the iPad to the same Wi-Fi network.

## Start the simulator API

1. Use X-Plane 12.1.1 or newer. Load a parked aircraft at the planned SimBrief departure airport. The main menu may not register flight DataRefs.
2. The built-in Web API defaults to port **8086**. Use `--web_server_port=8088` and configure the same port in AkiEFB if 8086 is in use. The normal integration uses WebSocket and requires no plugin or UDP output.
3. On the PC, open `http://127.0.0.1:8086/api/v1/datarefs/count`. A loaded flight should return a positive numeric `data` field. Connection refused means no service is listening at that address. HTTP 403 can mean **Disable Incoming Traffic** in X-Plane's network settings. A zero count usually means the flight has not loaded. [Official Web API](https://developer.x-plane.com/article/x-plane-web-api/)

## Start AkiEFB

1. Extract the portable package and run `AkiEFBBridge.exe`. For source development, run `npm run dev` with Node.js 22.13+ or use `Start-AkiEFB.cmd`. AkiEFB has no npm dependencies.
2. On the PC, open `http://localhost:4173`. `EADDRINUSE` usually means another EFB service already occupies the port.
3. Save your SimBrief Pilot ID in the launcher under **Settings**, **Accounts**. Review the automatically fetched flight card and choose **Confirm flight**.
4. Open **Efficiency** and verify **Connected** and **WebSocket**. REST is a working fallback. AkiEFB retries the default `127.0.0.1:8086` connection.
5. Use a simulator date that matches the OFP for midnight checks. Captured times use simulator UTC seconds and the OFP departure date. Start on the ground before pushback, with pause and replay off. Use **Start new record** after testing ground loading or recovering from a connection gap.

## Open the iPad

1. Use the same Wi-Fi network and avoid guest networks that isolate devices.
2. Open the iPad address shown in the launcher, for example `http://192.168.1.50:4173`. `ipconfig` on the PC shows its current Wi-Fi IPv4 address. Use the PC's address on the iPad.
3. Safari can add the page to the Home Screen. Leave the EFB service running. If the PC works and the iPad does not, check the address, the Windows firewall rule for local TCP 4173 and Wi-Fi isolation. A DHCP reservation can keep the bookmark stable.

## Verification sequence

| Stage | Action | Expected result |
|---|---|---|
| Parked | Open Fuel & Weight and Aircraft | Live ZFW, pre-takeoff TOW and actual fuel update around once per second in OFP units. |
| Ground loading | Adjust a small amount of fuel and restore it before starting Efficiency | Total fuel and TOW change. ZFW stays roughly constant when fuel is the only change. LW remains blank. |
| OUT | Push back through 1.5 kt at about 2 kt | OUT is recorded once without manual marking. |
| OFF | Take off | OFF occurs at wheel lift and captures TOW. |
| En route | Change speed | ETA follows actual flight events and OFP durations. |
| ON | Land at the planned destination | Three valid simulator seconds confirm ON, stamped at first touchdown, and capture LW. |
| Brief stop | Stop for under 60 seconds, then taxi | IN remains unset and movement resets the timer. |
| IN | Stop at the destination at 0.1 kt or below for 60 valid simulator seconds | IN confirms after a minute with the original stop time. Pause and replay do not advance confirmation. |
| Flight session | Reopen the EFB during a flight, then restart the bridge | Reopening resumes the active flight and its times. A bridge restart opens flight setup. |
| Event notifications | Observe each OOOI event during capture | The dialog shows actual UTC and the signed OFP difference, closes after five seconds, and dismisses on a tap outside. |
| Interruption | Close X-Plane temporarily | Live fields clear after five seconds. Reconnection does not invent missing events. |

IN is inferred from a sustained stop near the destination. A long taxi hold can trigger it. A model-specific gate test can use door, gate or chock signals when available. Refueling or repositioning in flight, replay or a simulator clock reset can invalidate Efficiency comparisons. Taxi extra and ASMA extra require sourced unimpeded references. Fuel Δ appears after valid destination touchdown.

## Diagnose results

- **ECONNREFUSED**. Verify that X-Plane is running on the configured port and version.
- **HTTP 403**. Check X-Plane's incoming traffic setting.
- **DataRefs unavailable / 404**. Load an aircraft. If it persists, record the X-Plane version, aircraft and missing field.
- **Connected with blank Efficiency**. Check the phase, references and whether a connection gap invalidated the record.
- **Missing actual weight or fuel**. Verify that the telemetry is fresh and the displayed plan matches the tracked flight.
- **Blank ETA**. The forecast may have elapsed or the aircraft may have diverted.

Record the simulator version, aircraft, EFB connection state and flight phase when reproducing an issue. Automated tests and ground telemetry cover part of this sequence. The complete live flight remains to be verified.
