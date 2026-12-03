import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Small labels read as if their letters were pulled apart when the tracking is a
// noticeable share of the font size. Only a light eyebrow (up to .1em) is allowed.
const sheets = ['style.css', 'chart.css', 'docs.css', 'airline-theme.css'];
const root = new URL('../public/', import.meta.url);

function declarations() {
  const found = [];
  for (const sheet of sheets) {
    const css = readFileSync(new URL(sheet, root), 'utf8');
    for (const rule of css.matchAll(/([^{}\n]+)\{([^}]*)\}/gu)) {
      const spacing = /letter-spacing:\s*([^;}]+)/u.exec(rule[2]);
      if (!spacing) continue;
      found.push({ sheet, selector: rule[1].trim(), value: spacing[1].trim() });
    }
  }
  return found;
}

test('no rule spreads small text apart', () => {
  const offenders = declarations().filter(({ value }) => {
    const em = /^(-?\d*\.?\d+)em$/u.exec(value);
    if (em) return Math.abs(Number(em[1])) > 0.1;
    const px = /^(-?\d*\.?\d+)px$/u.exec(value);
    if (px) return Number(px[1]) > 1;
    return false;
  });
  assert.deepEqual(offenders, [], 'these rules track their letters too far apart');
});

test('the light eyebrow tracking is still the intended accent', () => {
  const eyes = declarations().filter(({ value }) => /em$/u.test(value) && Number.parseFloat(value) > 0);
  for (const eye of eyes) {
    assert.ok(Number.parseFloat(eye.value) <= 0.1, `${eye.selector} tracks ${eye.value}`);
  }
  assert.ok(declarations().length > 15, 'the audit should see the stylesheet tracking');
});
