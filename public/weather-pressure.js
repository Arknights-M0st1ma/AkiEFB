// The pressure group belongs to the report on this row, never to a nearby station or another forecast.
export function japanPressure(airport, report) {
  const icao = airport?.toUpperCase();
  if (!/^(?:RJ|RO)[A-Z]{2}$/.test(icao) || typeof report !== 'string') return '';
  const body = report.toUpperCase().split(/=|\bRMK\b/, 1)[0].trim();
  const station = /^(?:(?:METAR|SPECI|TAF|COR|AMD)\s+)*([A-Z]{4})\b/.exec(body)?.[1];
  if (station && station !== icao) return '';
  const hPa = Number(/(?:^|\s)Q(\d{4})(?=\s|$)/.exec(body)?.[1]);
  if (!(hPa >= 800 && hPa <= 1100)) return '';
  return 'QNH ' + hPa + ' hPa ≈ ' + (hPa / 33.86389).toFixed(2) + ' inHg';
}
