import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveAirlineTheme } from '../public/airline-theme.js';

const stylesheet = readFileSync(new URL('../public/airline-theme.css', import.meta.url), 'utf8');
const markup = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('the priority ICAO codes resolve in both modes and CPA retains the stock palette', () => {
  for (const airline of ['JAL', 'ANA', 'SKY', 'CES', 'CCA', 'HKE', 'CSN', 'APJ',
    'ADO', 'FIN', 'AFR', 'BAW', 'KLM', 'DLH', 'DAL']) {
    assert.deepEqual(resolveAirlineTheme(airline, 'system', false), { airline, tone: 'day' });
    assert.deepEqual(resolveAirlineTheme(airline, 'system', true), { airline, tone: 'night' });
  }
  assert.equal(resolveAirlineTheme('CPA', 'day', false), null);
  assert.equal(resolveAirlineTheme('ZZZ', 'night', true), null);
  assert.equal(resolveAirlineTheme(null, 'system', true), null);
});

test('day, night and original override the device choice', () => {
  assert.deepEqual(resolveAirlineTheme(' jal ', 'night', false), { airline: 'JAL', tone: 'night' });
  assert.deepEqual(resolveAirlineTheme('ANA', 'day', true), { airline: 'ANA', tone: 'day' });
  assert.equal(resolveAirlineTheme('ANA', 'original', false), null);
});

test('OPS can draw in the stock palette used by Cathay Pacific and Original mode', () => {
  const ops = readFileSync(new URL('../public/ops.css', import.meta.url), 'utf8');
  const stock = /:root:not\(\[data-airline-theme\]\) #ops-view\s*\{[^}]*\}/u.exec(ops);
  const plots = /^[ \t]*\.analysis\s*\{[^}]*\}/mu.exec(ops);
  assert.ok(stock, 'OPS needs neutral surface tokens when the theme attributes are absent');
  assert.ok(plots, 'OPS needs a default plot palette');
  const brandTokens = new Set([...ops.matchAll(/var\((--brand-[a-z-]+)\)/gu)].map(match => match[1]));
  for (const token of brandTokens) assert.ok(stock[0].includes(token + ':'), `Stock OPS has no ${token}`);
  for (const key of ['line', 'axis', 'grid', 'event', 'input']) {
    assert.ok(plots[0].includes(`--plot-${key}:`), `Stock OPS has no plot ${key} color`);
  }
});

test('the palette tokens sit on the root so every page inherits the theme', () => {
  const root = /\[data-airline-theme\]\s*\{[^}]*\}/u.exec(stylesheet);
  assert.ok(root, 'public/airline-theme.css must declare the palette tokens on [data-airline-theme]');
  for (const token of ['--bg', '--panel', '--line', '--text', '--muted']) {
    assert.match(root[0], new RegExp(`${token}:\\s*var\\(--brand-`, 'u'), `${token} must follow the brand palette`);
  }
});

test('Cabin PA surfaces, highlights and native controls follow the active EFB palette', () => {
  const pa = readFileSync(new URL('../public/cabin-pa.css', import.meta.url), 'utf8');
  const page = /^#aircraft-view\s*\{[^}]*\}/mu.exec(pa)?.[0] ?? '';
  const panel = /^\.cabin-console\s*\{[^}]*\}/mu.exec(pa)?.[0] ?? '';
  assert.match(page, /background:\s*var\(--bg\)/u);
  assert.match(panel, /background:\s*var\(--panel\)/u);
  assert.match(panel, /color:\s*var\(--text\)/u);
  assert.match(page, /--cabin-key:\s*var\(--brand-raised,/u);
  assert.match(page, /--cabin-accent:\s*var\(--brand-accent,\s*var\(--green\)\)/u);
  assert.doesNotMatch(pa, /color-scheme:\s*(dark|light)\s*;/u);
});

test('the brand badge sits straight on the header with no plate of its own', () => {
  assert.doesNotMatch(stylesheet, /--logo-plate|--logo-ring|--logo-seat/u, 'the badge must not paint a plate');
  assert.match(stylesheet, /\[data-airline-theme\] \.brand img \{[^}]*background: transparent/u,
    'the logo must sit on the theme surface, not on a box');
  // Night legibility comes from the mark's own dark-background variant, not from an effect.
  assert.doesNotMatch(stylesheet, /\.brand img \{[^}]*filter:/u,
    'the badge must not add a glow or filter around the mark');
});

test('every EFB page has airline theme rules', () => {
  const views = [...markup.matchAll(/<section[^>]*class="([^"]+)"/gu)]
    .flatMap(match => match[1].split(/\s+/u))
    .filter(name => name === 'flight-log' || name.endsWith('-view'));
  assert.ok(views.length >= 12, `expected the page sections, found ${views.length}`);
  for (const view of views) {
    assert.ok(stylesheet.includes(`.${view}`), `public/airline-theme.css has no rules for .${view}`);
  }
});
