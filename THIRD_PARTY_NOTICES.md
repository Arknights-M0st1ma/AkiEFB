# Third-party notices

Last reviewed: 2026-12-03. This inventory applies to the source checkout and Windows portable distribution. AkiEFB's original source code is licensed under the MIT License (`LICENSE` in the repository root; `docs/LICENSE` in portable builds). That license does not cover the third-party software, proprietary SDK components, fonts, data, or artwork listed below; all third-party rights remain with their respective owners.

## Software and runtime

| Component / path | Origin and version | License / obligations |
| --- | --- | --- |
| Node.js — `runtime/node.exe` | [Node.js v24.22.2, Windows x64](https://nodejs.org/download/release/v24.22.2/), packed with UPX by `tools/bridge/fetch-node.ps1` | MIT and bundled dependency terms. Retain the complete upstream license in `runtime/NODE-LICENSE.txt` (portable: `docs/licenses/Node.js.txt`). |
| PDF.js — `public/vendor/pdfjs/` | [Mozilla PDF.js v6.5.438 legacy distribution](https://github.com/mozilla/pdf.js/releases/tag/v6.5.438) | Apache 2.0; preserve LICENSE and component-specific license files, including CMaps, ICC profiles, standard fonts and WASM. Viewer styling and same-origin network policy are modified; see bundled README. |
| QR encoder — `tools/bridge/QrCode.cs`, compiled into bridge | C# adaptation of [ksleungac/pids-jre-simulator qr.py](https://github.com/ksleungac/pids-jre-simulator/blob/master/qr.py); copyright (c) 2026 ksleungac | MIT; retain original notice in `licenses/QR-encoder-MIT.txt`. |
| tz-lookup — `src/vendor/tz-lookup.cjs` | [@photostructure/tz-lookup 11.7.0](https://github.com/photostructure/tz-lookup) | CC0 1.0; `src/vendor/tz-lookup.LICENSE`. |
| XZ Utils — `tools/xz/xz.exe` (portable: `runtime/xz/xz.exe`) | [XZ Utils 5.8.4 official Windows ZIP](https://github.com/tukaani-project/xz/releases/tag/v5.8.4), `bin_x86-64/xz.exe` | 0BSD with statically linked MinGW-w64 runtime. Retain `XZ-Utils.txt` and `COPYING.MinGW-w64-runtime.txt` in the license directory. |
| MSFS 2024 SimConnect — statically linked into `runtime/msfs/AkiEFBMSFS.exe` | [MSFS 2024 SDK](https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simconnect/simconnect-sdk/) Core 1.8.2 (`MSFS2024_SDK_Core_Installer_1.8.2.msi`), `SimConnect SDK/lib/static/SimConnect.lib` as specified in `tools/msfs/build.ps1` | Microsoft proprietary [SDK terms](https://docs.flightsimulator.com/msfs2024/flighting/introduction/sdk-eula/) (bundled `MS Flight Simulator SDK EULA (11/2019)`). Section 2(e) limits SDK redistribution to distributable code; section 1(c) preserves developer ownership of add-ons subject to Microsoft's existing rights. The SDK installer does not include a separate distributable-code list naming `SimConnect.lib`, and Microsoft has not explicitly granted redistribution permission in the bundled EULA. The project owner has reviewed this uncertainty and accepted the residual risk of retaining static `SimConnect.lib` distribution consistent with common community flight-simulation add-on practice. Not covered by AkiEFB's MIT License. |
| VC++ Runtime — `runtime/msfs/msvcp140.dll`, `vcruntime140.dll`, `vcruntime140_1.dll` | Microsoft-signed x64 VC143 CRT 14.42.34433.0 (Visual Studio 2022 17.12), from `VC/Redist/MSVC/<version>/x64/Microsoft.VC143.CRT` as recorded in `tools/msfs/build.ps1` | The [Visual Studio 2022 REDIST list](https://learn.microsoft.com/en-us/visualstudio/releases/2022/redistribution) covers this directory. Distribution with the application requires an applicable Visual Studio license and compliance with its terms. |

Build-only tools: [UPX](https://github.com/upx/upx) (GPL with executable-compression exception; tool not bundled), [d3-array 3.2.4](https://github.com/d3/d3-array/tree/v3.2.4) and [d3-geo 3.1.1](https://github.com/d3/d3-geo/tree/v3.1.1) (ISC; used to generate offline maps, not bundled as runtime libraries).

## Fonts, data and artwork

| Asset | Source and license / terms |
| --- | --- |
| Roboto and Roboto Mono in `public/fonts/` | SIL Open Font License 1.1 as supplied with the font files; preserve `roboto-OFL.txt` and `robotomono-OFL.txt`. Confirm exact font versions and copyright records when replacing. |
| Natural Earth basemaps (`public/chart-basemap/`, `public/otp-basemap.svg`) | [Natural Earth public-domain data](https://www.naturalearthdata.com/about/terms-of-use/); chart tiles generated from v5.1.2 land/lakes. |
| Airport layouts — `public/airport-layouts/*.json` | © OpenStreetMap contributors, [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/); retain attribution and provide the derived data under ODbL. See `public/airport-layouts/NOTICE.md`. |
| Airport time zones — `src/airport-timezones.json` | OpenFlights, ODbL 1.0 and DbCL 1.0; see `src/airport-timezones-NOTICE.md`. |
| FIR names — `src/fir-names.json` | VATSIM / VAT-Spy Data Project, CC BY-SA 4.0; retain `src/vendor/VATSpy.LICENSE` and source/changes in `src/vendor/README.md`. |
| Airline artwork — `public/logos/` | See `public/logos/NOTICE.md`. Airline marks are not licensed under the Soaring Symbols MIT code license. This inventory does not authorize redistribution of marks; permission or a valid legal basis must be established before public distribution. ADO and SKY provenance remains to be verified. |

Navigation databases, AIRAC archives, voice packs and flight manuals are not distributed with the current source or portable release. Obtain them independently through authorized sources and do not commit them to this repository. Do not redistribute user-provided proprietary data.

## Maintenance

When a third-party dependency or asset changes, record its exact version, origin, copyright holder and applicable license. Retain full license texts and notices in the source and portable archive. See `docs/third-party-apis.md` for external service terms. Unresolved redistribution permissions must be reviewed before public release.
