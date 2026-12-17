// Airline marks are local files under /logos. Every mark is a 24x24 SVG icon except
// the two airlines that have no icon in the source collection and keep a raster PNG.
// Airlines with a dark-background variant use it on the night tone.
export const pngLogos = Object.freeze(['ADO', 'SKY']);

export const nightLogos = Object.freeze([
  'AFL', 'AFR', 'BAW', 'CCA', 'CES', 'CPA', 'CSN', 'DAL', 'DKH', 'DLH', 'FIN', 'JAL', 'KLM', 'SIA', 'UAL',
]);

// Unambiguous 2-letter IATA designators for bundled airline marks so SimBrief OFPs
// entered with an IATA airline or callsign (e.g. CX / CX584) resolve to their ICAO code.
export const iataToIcao = Object.freeze({
  AA: 'AAL',
  AF: 'AFR',
  AY: 'FIN',
  BA: 'BAW',
  BC: 'SKY',
  BR: 'EVA',
  CA: 'CCA',
  CI: 'CAL',
  CX: 'CPA',
  CZ: 'CSN',
  DL: 'DAL',
  HD: 'ADO',
  HO: 'DKH',
  JL: 'JAL',
  KE: 'KAL',
  KL: 'KLM',
  LH: 'DLH',
  MM: 'APJ',
  MU: 'CES',
  NH: 'ANA',
  OZ: 'AAR',
  QF: 'QFA',
  SQ: 'SIA',
  SU: 'AFL',
  UA: 'UAL',
  UO: 'HKE',
});

/** Path of the mark for a SimBrief ICAO airline code, or null when there is none. */
export function airlineLogoPath(icao, tone) {
  const code = typeof icao === 'string' ? icao.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/u.test(code)) return null;
  if (pngLogos.includes(code)) return `/logos/${code}.png`;
  if (tone === 'night' && nightLogos.includes(code)) return `/logos/${code}-night.svg`;
  return `/logos/${code}.svg`;
}

/**
 * Bind an airline mark <img> paired with a fallback <svg>, retrying on re-render if a
 * previous load failed and guarding against stale out-of-order load/error callbacks.
 */
export function applyAirlineSymbol(logo, fallback, icao, tone) {
  if (!logo || !fallback) return;
  const src = airlineLogoPath(icao, tone);
  const currentSrc = logo.getAttribute('src');
  if (!src) {
    logo.onload = null;
    logo.onerror = null;
    delete logo.dataset.logoState;
    logo.hidden = true;
    fallback.removeAttribute('hidden');
    if (currentSrc !== null) logo.removeAttribute('src');
    return;
  }
  if (currentSrc === src) {
    if (logo.dataset.logoState === 'loaded' || (logo.complete && logo.naturalWidth > 0)) {
      logo.dataset.logoState = 'loaded';
      logo.hidden = false;
      fallback.setAttribute('hidden', '');
      return;
    }
    if (logo.dataset.logoState === 'loading' && !logo.complete) return;
  }
  const attempt = String((Number(logo.dataset.logoAttempt) || 0) + 1);
  logo.dataset.logoAttempt = attempt;
  logo.dataset.logoState = 'loading';
  logo.hidden = true;
  fallback.removeAttribute('hidden');
  logo.onload = () => {
    if (logo.dataset.logoAttempt !== attempt) return;
    logo.dataset.logoState = 'loaded';
    logo.hidden = false;
    fallback.setAttribute('hidden', '');
  };
  logo.onerror = () => {
    if (logo.dataset.logoAttempt !== attempt) return;
    logo.dataset.logoState = 'error';
    logo.hidden = true;
    fallback.removeAttribute('hidden');
  };
  if (currentSrc === src) logo.removeAttribute('src');
  logo.src = src;
}
