# External services and API terms

Reviewed 2026-12-03. AkiEFB is a local flight-simulation application, not a real-world operational service. Access to an endpoint does not establish redistribution rights. Service terms may change; the provider's current terms govern. Do not include credentials, cached responses, flight plans or private resources in releases.

| Provider | Use in AkiEFB | Official reference / terms | Compliance and status |
| --- | --- | --- | --- |
| SimBrief | Import the user's latest OFP by Pilot ID | [OFP retrieval documentation](https://developers.navigraph.com/docs/simbrief/fetching-ofp-data) | Use the documented endpoint for the user's own plan; cache locally, coalesce requests, preserve source attribution and do not redistribute OFP/NOTAM contents in releases. |
| Hoppie ACARS | Pilot-initiated DCL, TELEX and CPDLC replies for flight simulation | [Server API](https://www.hoppie.nl/acars/system/tech.html), [registration and privacy](https://www.hoppie.nl/acars/system/register.html), [FAQ](https://www.hoppie.nl/acars/system/faq.html) | Each pilot must use a personal logon code for the intended network. Send only simulated flight information. Hoppie logs traffic. |
| NOAA Aviation Weather Center | METAR, TAF, international SIGMET | [Data API](https://aviationweather.gov/data/api/) | Respect published rate limits, cache results, identify source and observation/forecast time; distinguish third-party reports and fallback OFP data. |
| OpenFreeMap | On-demand airport geometry from `tiles.openfreemap.org/planet` | [Terms](https://openfreemap.org/tos/), [attribution](https://openfreemap.org/), [OpenStreetMap copyright](https://www.openstreetmap.org/copyright) | Reviewed 2026-12-12. Identify AkiEFB in requests. Fetch one airport at a time with three concurrent tile requests and a 16 MiB decoded tile budget. Keep the cache local and credit OpenFreeMap, OpenMapTiles and OpenStreetMap. See [Airport Map](ground-map.md). |
| RainViewer | MAP radar imagery | [API attribution](https://www.rainviewer.com/api.html) | Display a visible linked credit with radar tiles. If MAP falls back to interpolated GFS precipitation, display the Open-Meteo and CC BY 4.0 links instead. |
| Open-Meteo | GFS forecast grids (clouds, precipitation, wind) | [Terms](https://open-meteo.com/en/terms), [data license](https://open-meteo.com/en/license) | Free hosted API is for non-commercial use and subject to limits; API data CC BY 4.0 requires attribution and indication of modifications. Review a paid plan before commercial use. |
| VATSIM | Live simulation ATIS fallback | [Developer APIs](https://vatsim.dev/services/apis/), [user agreement](https://vatsim.net/docs/policy/user-agreement) | Mark reports as simulation data; minimize polling, avoid collecting unrelated member information, and comply with network policies. |
| ATIS.guru | Real-world digital ATIS | [Coverage and limitations](https://atis.guru/), [example airport](https://atis.guru/atis/EHAM) | For simulation only. Fetch the selected airport on demand and attribute the source. No public API contract or redistribution license was found. Keep reports out of release artifacts. |
| GitHub | User-authorized access to private manuals/voice resources and release updates | [Terms of service](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service), [developer agreement](https://docs.github.com/en/site-policy/github-terms/github-registered-developer-agreement), [acceptable use](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies) | Use least-privilege authentication, respect rate limits and repository permissions; no access by virtue of sign-in alone. Do not expose private assets, tokens or cached downloads. |
| X-Plane local Web API | Read-only telemetry from the user's simulator | [Laminar Research documentation](https://developer.x-plane.com/article/x-plane-web-api/) | Local REST/WebSocket connection; respect the simulator license and do not redistribute simulator assets. |
| MSFS SimConnect | Local telemetry from the user's simulator | [MSFS 2024 SDK documentation](https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simconnect/simconnect-sdk/) | Respect SDK EULA; see third-party notices for binary distribution. |

## Hoppie ACARS

The [DCL panel](reference.md#departure-clearance-via-hoppie) uses the [pre-departure TELEX format](https://docs.magknight.org/hoppie/). The Bridge posts the logon code, callsign, station, type and packet to the provider over HTTPS. The request contains the aircraft type, origin, destination, stand and ATIS. Replies include the selected response or text entered by the pilot. Do not send sensitive information. Check [Hoppie's current network and privacy terms](https://www.hoppie.nl/acars/system/register.html) before connecting.

Opening DEP never initiates a Hoppie session. Once a pilot selects Connect or sends a message, the Bridge shares a single polling deadline between visible tablets. The next check is due 20 seconds after a send, then at randomized 45–75 second intervals. Requests time out after 15 seconds. The Bridge never automatically retries an outgoing message. The logon code is excluded from tablet responses, URLs, history and backups.

## Real-world ATIS

The bridge uses `https://atis.guru/atis/XXXX` with the airport’s four-character ICAO code. **Auto** and **Real-world** share one request per airport and a 45-second in-memory cache. Only **Auto** falls back to VATSIM. Selecting **VATSIM** skips ATIS.guru.

ATIS.guru collects D-ATIS from aircraft requests over ACARS. Coverage and freshness vary. The tablet shows the request date and time in UTC alongside the broadcast information. Airport pages may change format. If the bridge finds no usable ATIS, [DEP and ARR](reference.md#atis-sources) allow a manual report in **Real-world** mode. Pasted reports remain in browser memory. METAR, TAF and SIGMET sources are unchanged.

## Release checks

- Confirm terms for any new endpoint and update this file.
- Keep network requests within provider limits; cache only as needed.
- Preserve source attribution and fallback labels; never present simulated data as certified operational data.
- Confirm unresolved provider permissions before publicly shipping or enabling those integrations.
