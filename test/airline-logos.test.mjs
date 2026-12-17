import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { airlineLogoPath, applyAirlineSymbol, iataToIcao, nightLogos, pngLogos } from '../public/airline-logos.js';

const logoDirectory = new URL('../public/logos/', import.meta.url);
const files = readdirSync(logoDirectory);
const codes = extension => files.filter(name => name.endsWith(extension))
  .map(name => name.slice(0, -extension.length)).sort();
const pngCodes = codes('.png');
const nightCodes = files.filter(name => name.endsWith('-night.svg'))
  .map(name => name.slice(0, -'-night.svg'.length)).sort();
const dayCodes = files.filter(name => name.endsWith('.svg') && !name.endsWith('-night.svg'))
  .map(name => name.slice(0, -'.svg'.length)).sort();

test('the raster list matches the PNG files that ship with the app', () => {
  assert.deepEqual([...pngLogos].sort(), pngCodes);
});

test('the night list matches the dark-background variants on disk', () => {
  assert.deepEqual([...nightLogos].sort(), nightCodes);
});

test('every night variant belongs to an airline that has a day icon', () => {
  for (const code of nightCodes) {
    assert.ok(dayCodes.includes(code), `${code} has a night variant but no day icon`);
  }
});

test('each airline resolves to the file that exists, and no airline has two formats', () => {
  for (const code of dayCodes) {
    assert.equal(airlineLogoPath(code, 'day'), `/logos/${code}.svg`);
    assert.ok(!pngCodes.includes(code), `${code} has both a PNG and an SVG`);
  }
  for (const code of pngCodes) {
    assert.equal(airlineLogoPath(code, 'day'), `/logos/${code}.png`);
    assert.equal(airlineLogoPath(code, 'night'), `/logos/${code}.png`);
  }
});

test('the night tone uses the dark-background variant and everything else the plain icon', () => {
  for (const code of nightLogos) {
    assert.equal(airlineLogoPath(code, 'night'), `/logos/${code}-night.svg`);
    assert.equal(airlineLogoPath(code, 'day'), `/logos/${code}.svg`);
    assert.equal(airlineLogoPath(code, undefined), `/logos/${code}.svg`);
  }
});

test('unknown and malformed airline codes get no mark rather than another airline mark', () => {
  for (const value of ['', '  ', 'AN', 'ANAA', '12A', null, undefined, 42]) {
    assert.equal(airlineLogoPath(value, 'day'), null, `${String(value)} should not resolve`);
  }
  assert.equal(airlineLogoPath(' zzz ', 'day'), '/logos/ZZZ.svg');
  assert.equal(airlineLogoPath(' klm ', 'night'), '/logos/KLM-night.svg');
});

test('the IATA-to-ICAO map covers every bundled airline mark with valid 2-letter keys', () => {
  const bundled = [...dayCodes, ...pngCodes].sort();
  assert.deepEqual(Object.values(iataToIcao).sort(), bundled);
  for (const [iata, icao] of Object.entries(iataToIcao)) {
    assert.match(iata, /^[A-Z]{2}$/u, `IATA key ${iata} must be two uppercase letters`);
    assert.match(icao, /^[A-Z]{3}$/u, `ICAO value ${icao} must be three uppercase letters`);
  }
  assert.equal(iataToIcao.CX, 'CPA');
});

function createFakeSymbolDom() {
  const srcLog = [];
  let srcAttr = null;
  let fallbackHidden = false;
  const logo = {
    hidden: true,
    complete: false,
    naturalWidth: 0,
    dataset: {},
    onload: null,
    onerror: null,
    getAttribute(name) { return name === 'src' ? srcAttr : null; },
    removeAttribute(name) {
      if (name === 'src') {
        srcAttr = null;
        this.complete = false;
        this.naturalWidth = 0;
        srcLog.push(null);
      }
    },
    get src() { return srcAttr ?? ''; },
    set src(value) {
      srcAttr = value;
      this.complete = false;
      this.naturalWidth = 0;
      srcLog.push(value);
    },
  };
  const fallback = {
    get hidden() { return fallbackHidden; },
    setAttribute(name) { if (name === 'hidden') fallbackHidden = true; },
    removeAttribute(name) { if (name === 'hidden') fallbackHidden = false; },
  };
  return { logo, fallback, srcLog };
}

test('applyAirlineSymbol retries the same URL after a failed load and ignores stale callbacks', () => {
  const { logo, fallback, srcLog } = createFakeSymbolDom();

  // Initial load for Cathay Pacific fails transiently.
  applyAirlineSymbol(logo, fallback, 'CPA', undefined);
  assert.equal(logo.getAttribute('src'), '/logos/CPA.svg');
  assert.equal(logo.hidden, true);
  assert.equal(fallback.hidden, false);
  const firstOnload = logo.onload;
  logo.complete = true;
  logo.naturalWidth = 0;
  logo.onerror();
  assert.equal(logo.hidden, true);
  assert.equal(fallback.hidden, false);

  // Re-rendering with the same carrier/URL must clear src and retry instead of returning early.
  applyAirlineSymbol(logo, fallback, 'CPA', undefined);
  assert.deepEqual(srcLog, ['/logos/CPA.svg', null, '/logos/CPA.svg']);

  // A stale onload from the earlier attempt must be ignored.
  firstOnload();
  assert.equal(logo.hidden, true);
  assert.equal(fallback.hidden, false);

  // When the retry succeeds, the mark appears and the fallback hides.
  logo.complete = true;
  logo.naturalWidth = 24;
  logo.onload();
  assert.equal(logo.hidden, false);
  assert.equal(fallback.hidden, true);

  // Subsequent re-renders with the same loaded URL do not reload.
  applyAirlineSymbol(logo, fallback, 'CPA', undefined);
  assert.deepEqual(srcLog, ['/logos/CPA.svg', null, '/logos/CPA.svg']);

  // Switching to an unknown carrier clears src, cancels pending callbacks, and restores the fallback.
  applyAirlineSymbol(logo, fallback, null, undefined);
  assert.equal(logo.getAttribute('src'), null);
  assert.equal(logo.hidden, true);
  assert.equal(fallback.hidden, false);
});
