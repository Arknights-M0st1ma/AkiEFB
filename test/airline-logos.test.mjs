import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { airlineLogoPath, nightLogos, pngLogos } from '../public/airline-logos.js';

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
