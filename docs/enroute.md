# ENROUTE

Select a point on the route strip to view up to three diversion candidates. The left panel contains Step Below, a fuel check chart and the OFP leg MORA. The lower scenario and wind controls are reserved for future rules.

## Data and controls

- Select a waypoint to screen nearby airports. Drag the route strip to move selection towards the center of the visible waypoints. **Current location** returns to the aircraft, or to the OFP reference when telemetry is unavailable.
- **Nominate** saves the selection in the browser for the plan's generation time, flight and route. Select again to clear it.
- The fuel chart shows Actual − OFP using automatic and manual LOG waypoint checks. Two or more checks produce a linear trend by waypoint index. Plans in kg display tonnes, and plans in lb display thousands of pounds.
- Distance is great-circle distance to the airport. The direct-time estimate uses live ground speed, or OFP ground speed at a selected waypoint. Speeds at or below 60 kt and missing speeds leave the estimate blank. Airport cards show the selected runway's published approach type, estimated LDA, width and elevation.
- Step Below lists the planned FL and levels 1,000 and 2,000 ft below it. Time and fuel deltas require aircraft performance and winds at those levels. OFP Route MORA is taken from the selected leg. Diversion MRA requires a route and terrain calculation.

## Initial runway screening

The simulation screening thresholds in `src/enroute-airports.mjs` are defined in metres by aircraft type.

| Aircraft examples | Minimum landing length | Minimum width |
|---|---:|---:|
| A388, B748 | 3,000 | 60 |
| A350, B777, A340, other B747 | 3,000 | 45 |
| A330, B787, B767 | 2,800 | 45 |
| A320, B737, B757 | 2,200 | 45 |
| Selected regional jets | 1,800 | 30 |
| ATR, Dash 8 | 1,400 | 30 |
| Configured light aircraft, including C172 and SR22 | 1,000 | 18 |

Unsupported aircraft return no candidates. SQL checks length, width, landing eligibility and closure on the same runway end. Length accounts for displaced thresholds with a 0.5 m conversion tolerance. Regional jets and larger aircraft also require a published instrument approach on that end.

The search returns the three closest eligible airports within 600 NM, excluding closed and military airports, known unpaved runways and historical Kai Tak (VHHX). The Navigraph SQLite source may omit surface data. Check weather, NOTAMs, pavement strength, aircraft approvals and landing performance at the current weight before using a candidate.

The read-only endpoint `GET /api/enroute-airports?lat=...&lon=...&aircraft=...` uses the Little Navmap SQLite database and works while the simulator is disconnected. Replacing the database at the same path updates subsequent queries.

