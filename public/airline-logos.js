// Airline marks are local files under /logos. Every mark is a 24x24 SVG icon except
// the two airlines that have no icon in the source collection and keep a raster PNG.
// Airlines with a dark-background variant use it on the night tone.
export const pngLogos = Object.freeze(['ADO', 'SKY']);

export const nightLogos = Object.freeze([
  'AFL', 'AFR', 'BAW', 'CCA', 'CPA', 'CSN', 'DAL', 'DKH', 'DLH', 'FIN', 'JAL', 'KLM', 'SIA', 'UAL',
]);

/** Path of the mark for a SimBrief ICAO airline code, or null when there is none. */
export function airlineLogoPath(icao, tone) {
  const code = typeof icao === 'string' ? icao.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/u.test(code)) return null;
  if (pngLogos.includes(code)) return `/logos/${code}.png`;
  if (tone === 'night' && nightLogos.includes(code)) return `/logos/${code}-night.svg`;
  return `/logos/${code}.svg`;
}
