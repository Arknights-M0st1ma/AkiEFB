# Airport timezone mapping

`airport-timezones.json` is a derived subset of the OpenFlights airport database, containing ICAO codes and IANA timezone identifiers. The pinned source commit is recorded in the JSON metadata. 6,671 entries were retained after validating their identifiers with Intl.

Source and attribution: [OpenFlights Airport Database](https://openflights.org/data.php), maintained by OpenFlights and its contributors.

The derived mapping is provided under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Individual database contents are licensed under the [Database Contents License 1.0](https://opendatacommons.org/licenses/dbcl/1-0/).

Only the IANA identifiers are used. Legacy numeric UTC offsets and country DST flags are not used. The user's runtime Intl timezone rules determine the offset at each flight event's actual date. This is a static airport mapping; airports absent from the mapping have no assumed local timezone and display no local time until mapped.
