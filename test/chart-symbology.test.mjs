import { strict as assert } from 'node:assert';
import test from 'node:test';
import {
  CHART_PRESETS,
  boxIntersectsSegment,
  chartLod,
  drawIcaoAirport,
  drawIcaoNdb,
  drawIcaoVor,
  drawIcaoWaypoint,
  drawTocTodMarker,
  eightDirectionAnchors,
  matchChartPreset,
  placeChartLabels,
  rangeRingRadii,
} from '../public/chart-symbology.js';

test('CHART_PRESETS and matchChartPreset round-trip every built-in preset and custom sets', () => {
  for (const [id, preset] of Object.entries(CHART_PRESETS)) {
    assert.equal(matchChartPreset(new Set(preset.layers)), id);
  }
  assert.equal(matchChartPreset(new Set(['high', 'low'])), 'custom');
  assert.equal(matchChartPreset(new Set()), 'custom');
  assert.equal(CHART_PRESETS.vfr.vfrLand, true);
  assert.equal(CHART_PRESETS.high.vfrLand, false);
});

test('chartLod applies progressive detail thresholds and terminal zoom bias', () => {
  const far = chartLod(3.5, 'high');
  assert.equal(far.showMajorAirports, true);
  assert.equal(far.showVor, false);
  assert.equal(far.showVorFreq, false);
  assert.equal(far.showIlsFeather, false);

  const midHigh = chartLod(6.4, 'high');
  assert.equal(midHigh.showVor, true);
  assert.equal(midHigh.showVorFreq, false);
  assert.equal(midHigh.showIlsFeather, true);

  // Terminal preset biases navaid frequency boxes & fixes to appear 0.6 zoom levels earlier.
  const midTerminal = chartLod(6.4, 'terminal');
  assert.equal(midTerminal.showVorFreq, true);
  assert.equal(midTerminal.showMinorAirports, true);
  assert.equal(midTerminal.showFixLabels, true);
});

test('rangeRingRadii produces clean concentric NM steps fitting viewport', () => {
  assert.deepEqual(rangeRingRadii(0, 800), []);
  assert.deepEqual(rangeRingRadii(NaN, 800), []);

  // At 0.5 NM/px on an 800px viewport: maxNm = 0.5 * 336 = 168 -> outer=160, mid=80, inner=40 (all >= 26px radius).
  assert.deepEqual(rangeRingRadii(0.5, 800), [40, 80, 160]);

  // Zoomed closely (0.04 NM/px, 600px viewport): maxNm = 10.08 -> outer=10, mid=5, inner=2.5.
  assert.deepEqual(rangeRingRadii(0.04, 600), [2.5, 5, 10]);
});

test('boxIntersectsSegment detects crossing, contained, and clear segments', () => {
  const box = { x0: 100, y0: 100, x1: 140, y1: 120 };
  assert.equal(boxIntersectsSegment(box, [80, 110, 160, 110], 0), true);
  assert.equal(boxIntersectsSegment(box, [110, 110, 120, 115], 0), true);
  assert.equal(boxIntersectsSegment(box, [80, 80, 160, 80], 0), false);
  assert.equal(boxIntersectsSegment(box, [100, 97, 140, 97], 4), true);
});

test('placeChartLabels uses 8-direction fallback, protects route corridor, and avoids obstacles', () => {
  const measure = () => ({ width: 36, height: 12 });
  assert.equal(eightDirectionAnchors(100, 100, 7, 36, 12).length, 8);

  // Horizontal route corridor running across y=200; aircraft obstacle at (100, 200).
  const corridor = [[50, 200, 350, 200]];
  const obstacles = [{ x0: 82, y0: 182, x1: 118, y1: 218 }];

  const placed = placeChartLabels([
    // Priority 0.1 route label is allowed near the corridor, and should dodge the aircraft obstacle via 8-direction probing.
    { kind: 'route', text: 'BEKOL', x: 100, y: 200, priority: 0.1, pointAnchor: true, anchorPad: 8 },
    // Priority 3.0 background VOR sitting right on the route corridor should shift off the line (N/S) instead of overlapping it.
    { kind: 'vor', text: 'SMT', x: 200, y: 200, priority: 3.0, pointAnchor: true, anchorPad: 8 },
    // Priority 4.0 fixed-anchor label sitting directly on top of the route corridor should be suppressed.
    { kind: 'airway', text: 'A461', x: 260, y: 200, priority: 4.0 },
  ], measure, { width: 500, height: 400, corridor, obstacles, corridorPriority: 2 });

  const byText = Object.fromEntries(placed.map(item => [item.text, item]));
  assert.ok(byText.BEKOL, 'high-priority route waypoint should be placed');
  assert.ok(Math.abs(byText.BEKOL.y - 200) > 10 || Math.abs(byText.BEKOL.x - 100) > 10, 'BEKOL should dodge aircraft obstacle');

  assert.ok(byText.SMT, 'background VOR with 8-direction anchor should move clear of corridor');
  assert.ok(Math.abs(byText.SMT.y - 200) >= 12, 'SMT label should sit clear of the route line');

  assert.equal(byText.A461, undefined, 'fixed background label directly on route corridor should be suppressed');
});

test('ICAO Annex 4 vector drawers execute cleanly across all symbol variants', () => {
  const ops = [];
  const ctx = {
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    translate: () => ops.push('translate'),
    rotate: () => ops.push('rotate'),
    beginPath: () => ops.push('beginPath'),
    closePath: () => ops.push('closePath'),
    moveTo: () => ops.push('moveTo'),
    lineTo: () => ops.push('lineTo'),
    arc: () => ops.push('arc'),
    rect: () => ops.push('rect'),
    fillRect: () => ops.push('fillRect'),
    strokeRect: () => ops.push('strokeRect'),
    fill: () => ops.push('fill'),
    stroke: () => ops.push('stroke'),
    setLineDash: () => ops.push('setLineDash'),
  };

  for (const kind of ['vor', 'vordme', 'vortac', 'tacan']) {
    drawIcaoVor(ctx, 100, 100, kind, '#254f85', '#d7e6ee');
  }
  drawIcaoNdb(ctx, 120, 120, '#74447f', '#d7e6ee');
  drawIcaoWaypoint(ctx, 140, 140, { rnav: true, flyover: true, filled: true }, '#8b1e78', '#d7e6ee');
  drawIcaoWaypoint(ctx, 140, 160, { rnav: false, flyover: false, filled: false }, '#1e2e42', '#d7e6ee');
  drawIcaoAirport(ctx, 160, 160, { ils: true, rwyHdg: 73, rwyLenFt: 12000 }, '#26486b', '#d7e6ee');
  drawIcaoAirport(ctx, 180, 160, { mil: true, rwyLenFt: 8000 }, '#26486b', '#d7e6ee');
  drawTocTodMarker(ctx, 200, 200, 'TOC', '#8b1e78', '#d7e6ee');
  drawTocTodMarker(ctx, 220, 200, 'TOD', '#8b1e78', '#d7e6ee');

  assert.ok(ops.filter(o => o === 'save').length === ops.filter(o => o === 'restore').length, 'save/restore calls must be balanced');
  assert.ok(ops.includes('stroke') && ops.includes('fill'), 'drawers should emit fill and stroke operations');
});
