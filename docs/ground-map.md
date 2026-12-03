# Airport map

Open **MAP → Airport** and choose **DEP**, **ARR**, **ALTN**, or an ICAO code. The first view starts at the flight airport nearest the aircraft when it is within 8 NM, otherwise at the departure airport. Drag or pinch to move around. The lower-right controls follow the aircraft, fit the airport, and zoom.

Enter a **BAY** on DEP or ARR and choose **Airport map** on that page to center and highlight the saved position. The **DEP** and **ARR** buttons on the map also apply their respective BAY. Automatic matching accepts common forms such as `24`, `Gate 24` and `Bay 24`. **Stand → Find** searches the displayed airport.

Little Navmap supplies runway ends, widths, displaced thresholds and published stand positions. When its stand list is empty, the map uses named OpenStreetMap parking positions from the local layout. Displaced sections show schematic centerline arrows pointing toward the threshold bar. Runway paint scales with zoom. Stands appear as green labels as you zoom in. The selected position uses a gold marker. See [the navdata setup](../README.md#navigation-data--optional-audio).

## Offline airport layouts

AkiEFB includes OpenStreetMap layouts for `VHHH`, `RJTT`, `RJAA`, `RJOO`, `RJCC`, `RJFF`, `ROAH`, `ZSPD`, `KJFK`, `KSEA`, `EGLL`, `RJBB` and `EDDM`. They include taxiway centerlines, apron polygons, buildings and surrounding water where mapped. Taxiway outlines use mapped surface geometry or centerlines buffered to the tagged width. Centerlines without a width use a nominal 23 m.

Airport layouts are loaded by ICAO from `public/airport-layouts/`. Airports with runway and stand data alone use a plain background. The OpenStreetMap layout files are distributed under the Open Database License 1.0. [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) · [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)

## Code entry points

- `src/navdata.mjs` reads runway and stand coordinates for `/api/ground-map`.
- `src/ground-map.mjs` combines runway and stand data with the local airport layout.
- `public/ground-map.js` draws the ground geometry using the shared map gesture component.
- `public/ground-model.js` matches BAY entries and places labels.
- `public/ground-ui.js` selects the airport and applies the saved DEP or ARR BAY.
