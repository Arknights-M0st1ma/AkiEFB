import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DARK, LIGHT, PALETTES, paletteFor } from '../public/map-palette.js';

test('the night and day palettes expose the same keys', () => {
  assert.deepEqual(Object.keys(LIGHT).sort(), Object.keys(DARK).sort());
});

test('every palette entry is a usable colour', () => {
  for (const [name, palette] of Object.entries(PALETTES)) {
    for (const [key, value] of Object.entries(palette)) {
      assert.match(value, /^(?:#[0-9a-f]{6}|rgba?\([\d.,\s]+\))$/u, `${name}.${key} = ${value}`);
    }
  }
});

test('the day tone selects the light palette and the stock map keeps the dark one', () => {
  assert.equal(paletteFor('day'), LIGHT);
  assert.equal(paletteFor('night'), DARK);
  assert.equal(paletteFor(undefined), DARK);
  assert.equal(paletteFor('original'), DARK);
});

test('every palette key the ground map paints exists in both palettes', () => {
  const source = readFileSync(new URL('../public/ground-map.js', import.meta.url), 'utf8');
  const keys = [...source.matchAll(/(?:fill|stroke|casing): '([A-Za-z]+)'/gu)].map(match => match[1]);
  assert.ok(keys.length > 20, `expected the layer styles, found ${keys.length}`);
  for (const key of new Set(keys)) {
    assert.ok(key in DARK, `the dark palette has no ${key}`);
    assert.ok(key in LIGHT, `the light palette has no ${key}`);
  }
});
