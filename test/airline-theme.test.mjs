import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveAirlineTheme } from '../public/airline-theme.js';

const stylesheet = readFileSync(new URL('../public/airline-theme.css', import.meta.url), 'utf8');
const markup = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('the priority ICAO codes resolve in both modes and CPA retains the stock palette', () => {
  for (const airline of ['JAL', 'ANA', 'SKY', 'CES', 'CCA', 'HKE', 'CSN', 'APJ',
    'ADO', 'FIN', 'AFR', 'BAW', 'KLM', 'DLH', 'DAL', 'AFL', 'UAL', 'DKH']) {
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

test('the flight header keeps the icing alert and leaves Notepad in the bottom navigation only', () => {
  const topbar = markup.match(/<header class="topbar">([\s\S]*?)<\/header>/u)?.[1];
  assert.match(topbar, /id="icing-pill"/u);
  assert.doesNotMatch(topbar, /notepad/iu);
  assert.match(markup, /<nav class="bottom-nav"[^>]*>[\s\S]*?id="notepad-nav"/u);
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /notepad-open/u);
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

test('Checklist uses compact centered column, omits rendered item notes, and follows all airline themes cleanly', () => {
  const css = readFileSync(new URL('../public/checklist.css', import.meta.url), 'utf8');
  const ui = readFileSync(new URL('../public/checklist-ui.js', import.meta.url), 'utf8');
  const colMatch = css.match(/--checklist-column-max:\s*(\d+)px/u);
  assert.ok(colMatch && Number(colMatch[1]) <= 600 && Number(colMatch[1]) >= 500, 'checklist column must be compact (500-600px)');
  assert.match(css, /\.checklist-card\s*\{[^}]*max-width:\s*var\(--checklist-column-max\)/u, 'checklist cards must remain constrained to compact column width');
  const dividerBlock = /\.checklist-divider\s*\{([^}]+)\}/u.exec(css)?.[1] ?? '';
  assert.match(dividerBlock, /width:\s*calc\(100%\s*\+\s*2\s*\*\s*var\(--checklist-pad-x\)\)/u, 'divider must span full right-pane width');
  assert.match(dividerBlock, /font-family:\s*"Microsoft YaHei",\s*"PingFang SC",\s*sans-serif/u, 'divider must use Microsoft YaHei');
  assert.match(dividerBlock, /font-weight:\s*400\b/u, 'divider must be normal weight (non-bold)');
  assert.match(dividerBlock, /font-size:\s*11\.5px\b/u, 'divider must keep existing 11.5px font size');
  assert.match(css, /\.checklist-divider::before,\s*\.checklist-divider::after\s*\{[^}]*border-top:/u, 'divider must render flanking horizontal lines');
  assert.match(css, /\.document-counts\s+#checklist-open\s*\{[^}]*background:\s*#15803d/u, 'DASH CHECKLIST button must have green highlight');
  assert.match(stylesheet, /\[data-airline-theme\]\s+\.document-counts\s+#checklist-open\s*\{[^}]*background:\s*#15803d/u, 'DASH CHECKLIST button must stay green across airline themes');
  assert.doesNotMatch(css, /\.checklist-note\b/u, 'checklist.css must not keep unused .checklist-note styles');
  assert.doesNotMatch(ui, /checklist-note/u, 'checklist-ui.js must not render gray operational sub-notes');
  assert.doesNotMatch(css, /color-scheme:\s*(dark|light)\s*;/u);
  for (const selector of [
    '[data-airline-theme] .checklist-sidebar',
    '[data-airline-theme] .checklist-phase-btn[aria-current="true"]',
    '[data-airline-theme] .checklist-card',
    '[data-airline-theme] .checklist-card[data-state="active"]',
    '[data-airline-theme] .checklist-card[data-state="done"]',
    '[data-airline-theme] .checklist-next-btn:hover',
    '[data-airline-theme][data-theme-tone="day"] .checklist-complete-banner',
  ]) {
    assert.ok(stylesheet.includes(selector), `public/airline-theme.css must define ${selector} for all airline themes`);
  }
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

test('every EFB dialog and key Day-mode text selectors have airline theme rules', () => {
  const dialogs = [...markup.matchAll(/<dialog[^>]*id="([^"]+)"/gu)].map(match => match[1]);
  assert.ok(dialogs.length >= 8, `expected EFB dialogs, found ${dialogs.length}`);
  for (const id of dialogs) {
    assert.ok(
      stylesheet.includes(`#${id}`) || id === 'metar-dialog',
      `public/airline-theme.css has no rules for #${id}`,
    );
  }
  for (const selector of [
    '.arr-diversion-table',
    '.arr-eta-periods',
    '.log-actual > button',
    '.ats-plan',
    '.enroute-airport footer',
    '.gm-empty',
    '.flight-preview',
    '.dialog-heading .icon-button',
  ]) {
    assert.ok(stylesheet.includes(selector), `public/airline-theme.css must theme ${selector}`);
  }
});

test('all airline Day and Night palette tokens meet WCAG AA (4.5:1) text contrast', () => {
  const hexToRgb = hex => {
    let h = hex.replace('#', '');
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    const n = parseInt(h.slice(0, 6), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const mix = (c1, p1, c2) => {
    const a = hexToRgb(c1), b = hexToRgb(c2), f = p1 / 100;
    return a.map((v, i) => Math.round(v * f + b[i] * (1 - f)));
  };
  const lum = ([r, g, b]) => {
    const c = [r, g, b].map(v => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const contrast = (c1, c2) => {
    const l1 = lum(Array.isArray(c1) ? c1 : hexToRgb(c1));
    const l2 = lum(Array.isArray(c2) ? c2 : hexToRgb(c2));
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  const airlines = [...stylesheet.matchAll(/\[data-airline-theme="([A-Z]+)"\]\s*\{([^}]+)\}/gu)]
    .map(([, code, body]) => ({
      code,
      base: body.match(/--brand-base:\s*(#[0-9a-fA-F]+)/u)?.[1],
      day: body.match(/--brand-day:\s*(#[0-9a-fA-F]+)/u)?.[1],
      night: body.match(/--brand-night:\s*(#[0-9a-fA-F]+)/u)?.[1],
    }));
  assert.equal(airlines.length, 18);

  const customDay = {
    JAL: { raised: '#f9efef', text: '#272124', muted: '#64575d' },
    ANA: { raised: '#ecf5fd', text: '#162638', muted: '#465d76' },
    AFL: { raised: '#e8eef7', text: '#152236', muted: '#475870' },
    BAW: { raised: '#eaeff7', text: '#162235', muted: '#4a5a72' },
    UAL: { raised: '#e7f0fb', text: '#142338', muted: '#455b75' },
    DAL: { raised: '#f3edf1', text: '#1c2233', muted: '#54566b' },
    DKH: { raised: '#f8eef1', text: '#281c22', muted: '#664f59' },
    FIN: { raised: '#eef1fa', text: '#0f1636', muted: '#454f73' },
  };
  const customNight = {
    JAL: { raised: '#34262b', text: '#fff3f5', muted: '#cdbbc1' },
    ANA: { raised: '#233651', text: '#f0f6ff', muted: '#b1c5dc' },
    AFL: { raised: '#21324c', text: '#f0f5fc', muted: '#b2c2d9' },
    BAW: { raised: '#22314a', text: '#f0f5fc', muted: '#b4c4da' },
    UAL: { raised: '#1f324e', text: '#eef5ff', muted: '#b1c6de' },
    DAL: { raised: '#262e46', text: '#f5f4fa', muted: '#bcc2d6' },
    DKH: { raised: '#33232d', text: '#fdf2f5', muted: '#d2bac4' },
    FIN: { raised: '#1c244a', text: '#f3f6ff', muted: '#b6c2e2' },
  };

  for (const a of airlines) {
    const dayRaised = customDay[a.code] ? hexToRgb(customDay[a.code].raised) : mix('#ffffff', 93, a.base);
    const dayText = customDay[a.code]?.text ?? '#202631';
    const dayMuted = customDay[a.code]?.muted ?? '#505d6f';
    assert.ok(contrast(dayText, dayRaised) >= 4.5, `${a.code} Day text/raised contrast`);
    assert.ok(contrast(dayMuted, dayRaised) >= 4.5, `${a.code} Day muted/raised contrast`);
    assert.ok(contrast(a.day, dayRaised) >= 4.5, `${a.code} Day accent/raised contrast`);
    assert.ok(contrast('#ffffff', a.day) >= 4.5, `${a.code} Day on-accent/accent contrast`);
    assert.ok(contrast('#24684a', dayRaised) >= 4.5, `${a.code} Day positive/raised contrast`);
    assert.ok(contrast('#875012', dayRaised) >= 4.5, `${a.code} Day warning/raised contrast`);
    assert.ok(contrast('#a82532', dayRaised) >= 4.5, `${a.code} Day danger/raised contrast`);

    const nightRaised = customNight[a.code] ? hexToRgb(customNight[a.code].raised) : mix('#21212a', 66, a.base);
    const nightText = customNight[a.code]?.text ?? '#f4f5fa';
    const nightMuted = customNight[a.code]?.muted ?? '#bfc6d4';
    assert.ok(contrast(nightText, nightRaised) >= 4.5, `${a.code} Night text/raised contrast`);
    assert.ok(contrast(nightMuted, nightRaised) >= 4.5, `${a.code} Night muted/raised contrast`);
    assert.ok(contrast(a.night, nightRaised) >= 4.5, `${a.code} Night accent/raised contrast`);
    assert.ok(contrast('#15151d', a.night) >= 4.5, `${a.code} Night on-accent/accent contrast`);
  }
});
