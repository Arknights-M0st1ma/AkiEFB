# External services and API terms

Reviewed 2026-12-03. AkiEFB is a local flight-simulation application, not a real-world operational service. Access to an endpoint does not establish redistribution rights. Service terms may change; the provider's current terms govern. Do not include credentials, cached responses, flight plans or private resources in releases.

| Provider | Use in AkiEFB | Official reference / terms | Compliance and status |
| --- | --- | --- | --- |
| SimBrief | Import the user's latest OFP by Pilot ID | [OFP retrieval documentation](https://developers.navigraph.com/docs/simbrief/fetching-ofp-data) | Use the documented endpoint for the user's own plan; cache locally, coalesce requests, preserve source attribution and do not redistribute OFP/NOTAM contents in releases. |
| NOAA Aviation Weather Center | METAR, TAF, international SIGMET | [Data API](https://aviationweather.gov/data/api/) | Respect published rate limits, cache results, identify source and observation/forecast time; distinguish third-party reports and fallback OFP data. |
| OpenFreeMap | On-demand airport geometry from `tiles.openfreemap.org/planet` | [Terms](https://openfreemap.org/tos/), [attribution](https://openfreemap.org/), [OpenStreetMap copyright](https://www.openstreetmap.org/copyright) | Reviewed 2026-12-12. Identify AkiEFB in requests. Fetch one airport at a time with three concurrent tile requests and a 16 MiB decoded tile budget. Keep the cache local and credit OpenFreeMap, OpenMapTiles and OpenStreetMap. See [Airport Map](ground-map.md). |
| RainViewer | MAP radar imagery | [API attribution](https://www.rainviewer.com/api.html) | Display a visible linked credit with radar tiles. If MAP falls back to interpolated GFS precipitation, display the Open-Meteo and CC BY 4.0 links instead. |
| Open-Meteo | GFS forecast grids (clouds, precipitation, wind) | [Terms](https://open-meteo.com/en/terms), [data license](https://open-meteo.com/en/license) | Free hosted API is for non-commercial use and subject to limits; API data CC BY 4.0 requires attribution and indication of modifications. Review a paid plan before commercial use. |
| VATSIM | Live simulation ATIS fallback | [Developer APIs](https://vatsim.dev/services/apis/), [user agreement](https://vatsim.net/docs/policy/user-agreement) | Mark reports as simulation data; minimize polling, avoid collecting unrelated member information, and comply with network policies. |
| Hong Kong Civil Aviation Department | Published ATIS at covered airports | [ATIS endpoint](https://atis.cad.gov.hk/ATIS/ATISweb/atis.php), [CAD important notices](https://www.cad.gov.hk/english/important_notices.html) | CAD permits government copyright materials to be copied for personal/internal use subject to conditions (accurate reproduction, attribution, non-commercial distribution and third-party rights). Public dissemination requires prior written authorization. Automated third-party access terms are not established. Disabled by default; enable only within applicable permission. Do not archive or republish bulk reports. |
| ATIS.info | ATIS for covered airports | [Provider](https://atis.info/), [API endpoint](https://atis.info/api/) | No express third-party API or redistribution permission was located. Disabled by default; enable only after confirming permission from the provider. |
| GitHub | User-authorized access to private manuals/voice resources and release updates | [Terms of service](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service), [developer agreement](https://docs.github.com/en/site-policy/github-terms/github-registered-developer-agreement), [acceptable use](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies) | Use least-privilege authentication, respect rate limits and repository permissions; no access by virtue of sign-in alone. Do not expose private assets, tokens or cached downloads. |
| X-Plane local Web API | Read-only telemetry from the user's simulator | [Laminar Research documentation](https://developer.x-plane.com/article/x-plane-web-api/) | Local REST/WebSocket connection; respect the simulator license and do not redistribute simulator assets. |
| MSFS SimConnect | Local telemetry from the user's simulator | [MSFS 2024 SDK documentation](https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simconnect/simconnect-sdk/) | Respect SDK EULA; see third-party notices for binary distribution. |

Hoppie credentials may be stored in settings for future work, but this does not document an active ACARS/CPDLC integration. Add terms and authorization requirements before activating any new provider.

## Real-world ATIS

The Windows bridge enables VATSIM simulation ATIS by default. An authorized operator can set the relevant environment variable on the Windows host and restart the bridge.

| Provider | Coverage | Setting |
| --- | --- | --- |
| Hong Kong CAD | VHHH | `AKIEFB_HK_ATIS=1` |
| ATIS.info | Covered US airports | `AKIEFB_US_ATIS=1` |

Enable a connector only if the relevant provider permits that use. These settings do not confer permission for public redistribution. Contact CAD at enquiry@cad.gov.hk.

Choosing **Real-world** on [DEP or ARR](reference.md#atis-sources) respects these host settings and never falls back to VATSIM. Pasted reports remain in the browser's memory. METAR, TAF and SIGMET sources are unaffected.

## Release checks

- Confirm terms for any new endpoint and update this file.
- Keep network requests within provider limits; cache only as needed.
- Preserve source attribution and fallback labels; never present simulated data as certified operational data.
- Confirm unresolved provider permissions before publicly shipping or enabling those integrations.
