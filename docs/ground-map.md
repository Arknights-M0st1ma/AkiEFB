# Airport map

Open **MAP → Airport** and choose **DEP**, **ARR**, **ALTN**, or an ICAO code. The first view starts at the flight airport nearest the aircraft when it is within 8 NM, otherwise at the departure airport. Drag or pinch to move around. The lower-right controls follow the aircraft, fit the airport, and zoom.

Enter a **BAY** on DEP or ARR and choose **Airport map** on that page to center and highlight the saved position. The **DEP** and **ARR** buttons on the map also apply their respective BAY. Automatic matching accepts common forms such as `24`, `Gate 24` and `Bay 24`. **Stand → Find** searches the displayed airport.

Little Navmap supplies runway ends, widths, displaced thresholds and published stand positions. When its stand list is empty, the map uses named OpenStreetMap parking positions from the local layout. Displaced sections show schematic centerline arrows pointing toward the threshold bar. Runway paint scales with zoom. White numbers identify runway ends. Zoom in for yellow taxiway signs and teal stand labels. A ring marks the selected stand. See [the navdata setup](../README.md#navigation-data--optional-audio).

## Airport layouts

Tap the attribution at the lower left to see the airport name, AIRAC and sources of taxiway and stand IDs. Tap the map or press Escape to close it. A dash means no labels of that type are available in the loaded data.

Taxiway IDs come from the OpenStreetMap layout where a taxiway has a reference. The local Little Navmap parking list takes priority for the entire airport. Only an empty list falls back to parking positions in a bundled layout. The online tiles do not supply stand IDs. Zoom in to see more labels. The map hides overlapping labels.

AkiEFB includes 16 offline OpenStreetMap layouts in `public/airport-layouts/`. These take priority. Taxiway outlines use mapped surface geometry or centerlines buffered to the tagged width. Centerlines without a width use a nominal 23 m.

For other airports in the local navigation database, opening the airport map displays runways and stands first. Bridge requests nearby vector tiles from [OpenFreeMap](https://openfreemap.org/) at `tiles.openfreemap.org` and adds available taxiways, aprons, buildings and water. The OpenStreetMap copyright link is independent of tile loading. The view stays in place when detail arrives. Coverage, taxiway labels and building outlines vary. Unavailable or incomplete downloads leave the local map usable. Runway alerts never initiate tile downloads.

The service can see the requesting IP address and map tile area. Bridge sends no flight plan, credentials or local navigation records. To disable automatic detail, set `AKIEFB_AIRPORT_DETAIL=0` before starting Bridge. This also skips the downloaded cache and leaves bundled maps enabled.

Bridge caches up to 64 derived airport layouts in `.local/airport-layouts/`. It checks for fresh data on the next visit after 30 days and can reuse an older layout offline. One request covers at most 30 tiles, downloaded three at a time, with a 16 MiB decompressed limit and a 20-second deadline. Airports outside these limits retain the local view.

Map data from [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Online detail uses [OpenFreeMap](https://openfreemap.org/) and the [© OpenMapTiles](https://openmaptiles.org/) schema.

## Code entry points

- `src/navdata.mjs` reads runway and stand coordinates for `/api/ground-map`.
- `src/ground-map.mjs` combines runway and stand data with the local airport layout.
- `src/airport-detail.mjs` downloads and caches airport geometry. `src/airport-vector.mjs` decodes and clips it.
- `public/ground-map.js` draws the ground geometry using the shared map gesture component.
- `public/ground-model.js` matches BAY entries and places labels.
- `public/ground-ui.js` selects the airport and applies the saved DEP or ARR BAY.
