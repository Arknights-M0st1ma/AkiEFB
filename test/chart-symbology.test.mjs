import { strict as assert } from 'node:assert';
import test from 'node:test';
import {
  CHART_PRESETS,
  DEFAULT_MAP_PRESET,
  MORA_ZOOM_MAX,
  MORA_ZOOM_MIN,
  aircraftRunwayProfile,
  airportVisibleForFilter,
  airwayLabelDetails,
  boxIntersectsSegment,
  chartLod,
  createDefaultMapState,
  drawAltitudeBars,
  drawAirwayArrow,
  drawHoldingPattern,
  drawIcaoAirport,
  drawIcaoNdb,
  drawIcaoVor,
  drawIcaoWaypoint,
  drawMoraCell,
  drawTocTodMarker,
  eightDirectionAnchors,
  formatAirspaceLimits,
  formatAirwayMea,
  formatAltitudeLimit,
  formatCoord,
  formatMoraParts,
  matchChartPreset,
  placeChartLabels,
  pointInPolygon,
  pointToSegmentDist,
  procedureAltitudeRows,
  procedureSpeedRow,
  rangeRingRadii,
  sampleArcLeg,
  suaCategory,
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

test('createDefaultMapState matches the clean initial MAP layer and SIGWX defaults', () => {
  const state = createDefaultMapState();
  assert.equal(state.preset, DEFAULT_MAP_PRESET);
  assert.equal(state.sigwx, true);
  assert.equal(state.radar, true, 'Radar echo layer defaults to ON');
  assert.equal(state.vatsimCtr, false, 'VATSIM CTR map overlay defaults to OFF');
  const on = new Set(state.layers);
  for (const expectedOn of ['airports', 'vor', 'mora', 'fir', 'acc']) {
    assert.equal(on.has(expectedOn), true, `expected ${expectedOn} ON by default`);
  }
  for (const expectedOff of ['high', 'low', 'fixes', 'ndb', 'holdings', 'tma', 'ctr', 'sua']) {
    assert.equal(on.has(expectedOff), false, `expected ${expectedOff} OFF by default`);
  }
  assert.equal(on.size, 5);
});

test('SID and STAR constraints put ceilings above floors and preserve inspector text', () => {
  const ceiling = { text: '8000', limit: '8000B ft', overline: true, underline: false };
  const floor = { text: '6000', limit: '6000A ft', overline: false, underline: true };
  assert.deepEqual(procedureAltitudeRows(['B', 8000, 6000]), [ceiling, floor]);
  assert.deepEqual(procedureAltitudeRows(['B', 6000, 8000]), [ceiling, floor]);
  assert.deepEqual(procedureAltitudeRows(['-', 8000, 0]), [ceiling]);
  assert.deepEqual(procedureAltitudeRows(['+', 6000, 0]), [floor]);
  assert.deepEqual(procedureAltitudeRows(null), []);
});

test('SID and STAR speeds distinguish upper, lower and exact limits without changing inspector text', () => {
  assert.deepEqual(procedureSpeedRow(['-', 220]), { text: 'MAX 220 KT', limit: '220B kt' });
  assert.deepEqual(procedureSpeedRow(['+', 180]), { text: 'MIN 180 KT', limit: '180A kt' });
  assert.deepEqual(procedureSpeedRow([null, 210]), { text: 'AT 210 KT', limit: '210 kt' });
  assert.equal(procedureSpeedRow(null), null);
  assert.equal(procedureSpeedRow(['-', 0]), null);
  assert.equal(procedureSpeedRow(['+', NaN]), null);
});

test('altitude bars bracket exact heights and draw only the applicable side of one-sided limits', () => {
  const strokes = [];
  const ctx = {
    measureText: () => ({ width: 28 }),
    beginPath() {}, stroke() {},
    moveTo(x, y) { strokes.push([x, y]); },
    lineTo(x, y) { strokes.push([x, y]); },
  };
  const lines = code => {
    strokes.length = 0;
    drawAltitudeBars(ctx, procedureAltitudeRows([code, 7000, 0])[0], 100, 50, 'black', 'white');
    return strokes.slice();
  };
  const top = [[84, 43], [116, 43]], bottom = [[84, 56], [116, 56]];
  assert.deepEqual(lines('-'), top);
  assert.deepEqual(lines('+'), bottom);
  assert.deepEqual(lines('A'), [...top, ...bottom]);
  assert.deepEqual(lines('B'), [], 'missing second limit must not become an exact altitude');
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

  // Grid MORA hides when zoomed out (< MORA_ZOOM_MIN) and shows only at legible zoom scales.
  assert.equal(MORA_ZOOM_MIN, 6.5);
  assert.equal(chartLod(4.8, 'high').showMora, false);
  assert.equal(chartLod(5.5, 'high').showMora, false);
  assert.equal(chartLod(6.4, 'high').showMora, false);
  assert.equal(chartLod(MORA_ZOOM_MIN, 'high').showMora, true);
  assert.equal(chartLod(7.5, 'low').showMora, true);
  assert.equal(chartLod(MORA_ZOOM_MAX, 'high').showMora, true);
  assert.equal(chartLod(MORA_ZOOM_MAX + 0.3, 'high').showMora, false);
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

test('Phase 2 formatters handle Grid MORA, vertical limits, airway MEA, SUA classes, and coordinates', () => {
  assert.deepEqual(formatMoraParts(147), { major: '14', minor: '7', feet: 14700, high: true });
  assert.deepEqual(formatMoraParts(62), { major: '6', minor: '2', feet: 6200, high: false });
  assert.equal(formatMoraParts(0), null);
  assert.equal(formatMoraParts(65535), null);

  assert.equal(formatAltitudeLimit(0, 'AGL'), 'GND');
  assert.equal(formatAltitudeLimit(100000, 'UL'), 'UNL');
  assert.equal(formatAltitudeLimit(24500, 'MSL'), 'FL245');
  assert.equal(formatAltitudeLimit(6500, 'MSL'), '6500');
  assert.equal(formatAirspaceLimits({ minAlt: 0, minType: 'AGL', maxAlt: 24500, maxType: 'MSL' }), 'FL245 / GND');

  assert.equal(formatAirwayMea(29000), 'FL290');
  assert.equal(formatAirwayMea(8000, 18000), '8000–FL180');
  assert.equal(formatAirwayMea(0), null);

  // High airway map badges omit MEA text to stay clean; low airways retain MEA when zoomed in.
  assert.deepEqual(airwayLabelDetails('high', { minAlt: 29000 }, { showMea: true }), []);
  assert.deepEqual(airwayLabelDetails('high', { minAlt: 18000 }, { showMea: true }), []);
  assert.deepEqual(airwayLabelDetails('low', { minAlt: 8000 }, { showMea: true }), ['8000']);
  assert.deepEqual(airwayLabelDetails('low', { minAlt: 8000 }, { showMea: false }), []);
  assert.deepEqual(airwayLabelDetails('low', { minAlt: 0 }, { showMea: true }), []);

  assert.equal(suaCategory('P').label, 'Prohibited');
  assert.equal(suaCategory('R').style, 'r');
  assert.equal(suaCategory('DA').code, 'D');
  assert.equal(suaCategory('M').code, 'MOA');

  assert.equal(formatCoord(35.55, 139.78), "35°33.0'N  139°46.8'E");
  assert.equal(formatCoord(-33.95, -118.4), "33°57.0'S  118°24.0'W");
});

test('Phase 2 geometry hit-testing and canvas drawers execute cleanly', () => {
  assert.equal(pointToSegmentDist(50, 15, 0, 10, 100, 10), 5);
  assert.equal(pointToSegmentDist(120, 10, 0, 10, 100, 10), 20);
  const square = [[0, 0], [100, 0], [100, 100], [0, 100]];
  assert.equal(pointInPolygon(50, 50, square), true);
  assert.equal(pointInPolygon(150, 50, square), false);

  const ops = [];
  const fonts = [];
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
    fill: () => ops.push('fill'),
    stroke: () => ops.push('stroke'),
    strokeText: () => ops.push('strokeText'),
    fillText: () => ops.push('fillText'),
    measureText: text => ({ width: text.length * 7 }),
    set font(v) { fonts.push(v); },
    get font() { return fonts.at(-1) ?? ''; },
  };

  drawMoraCell(ctx, 100, 100, 147, '#4b687c', '#a84928', '#d7e6ee', 'sans-serif');
  assert.ok(fonts.some(f => f.includes('20px')), 'Grid MORA major digits use readable 20px font');
  assert.ok(fonts.some(f => f.includes('13px')), 'Grid MORA superscript digit uses readable 13px font');
  drawAirwayArrow(ctx, 0, 0, 100, 0, 'F', '#3d5d85');
  drawAirwayArrow(ctx, 0, 0, 100, 0, 'B', '#3d5d85');
  drawHoldingPattern(ctx, 200, 200, { course: 314, magVar: -7, turn: 'R', legPx: 24 }, '#1c697a', '#d7e6ee');
  drawHoldingPattern(ctx, 240, 200, { course: 120, magVar: 0, turn: 'L', legPx: 18 }, '#1c697a', '#d7e6ee');

  assert.equal(ops.filter(o => o === 'save').length, ops.filter(o => o === 'restore').length);
  assert.ok(ops.includes('fillText') && ops.includes('arc'));
});

test('SUA (P/R/D) defaults to unchecked in every built-in preset', () => {
  for (const [id, preset] of Object.entries(CHART_PRESETS)) {
    assert.equal(preset.layers.includes('sua'), false, `${id} preset must keep SUA unchecked by default`);
  }
});

test('aircraftRunwayProfile and airportVisibleForFilter filter short/narrow runways for heavy aircraft like B77W', () => {
  const b77w = aircraftRunwayProfile('B77W', 'auto');
  assert.equal(b77w.category, 'heavy');
  assert.equal(b77w.minLengthFt, 8000);
  assert.equal(b77w.minWidthFt, 145);
  assert.equal(b77w.requireHard, true);

  const a388 = aircraftRunwayProfile('A388', 'auto');
  assert.equal(a388.minLengthFt, 9000);

  const a320 = aircraftRunwayProfile('A320', 'auto');
  assert.equal(a320.category, 'medium');
  assert.equal(a320.minLengthFt, 5500);

  const manualHeavy = aircraftRunwayProfile('C172', 'heavy');
  assert.equal(manualHeavy.minLengthFt, 8000);

  const rjtt = { rwyLenFt: 11024, rwyWidFt: 197, ils: true, hard: true };
  const eglc = { rwyLenFt: 4948, rwyWidFt: 98, ils: true, hard: true };
  const rjtf = { rwyLenFt: 2625, rwyWidFt: 98, ils: false, hard: true };
  const grass = { rwyLenFt: 8500, rwyWidFt: 150, ils: false, hard: false };
  const heli = { rwyLenFt: 0, rwyWidFt: 0, ils: false, hard: false };

  // Heavy B77W at terminal zoom: keeps RJTT, filters EGLC, RJTF, unpaved grass, and heliport.
  assert.equal(airportVisibleForFilter('RJTT', rjtt, { zoom: 8, preset: 'terminal', filterEnabled: true, profile: b77w }), true);
  assert.equal(airportVisibleForFilter('EGLC', eglc, { zoom: 8, preset: 'terminal', filterEnabled: true, profile: b77w }), false);
  assert.equal(airportVisibleForFilter('RJTF', rjtf, { zoom: 8, preset: 'terminal', filterEnabled: true, profile: b77w }), false);
  assert.equal(airportVisibleForFilter('GRSS', grass, { zoom: 8, preset: 'terminal', filterEnabled: true, profile: b77w }), false);
  assert.equal(airportVisibleForFilter('RJTI', heli, { zoom: 8, preset: 'terminal', filterEnabled: true, profile: b77w }), false);

  // Turning filter off reveals short-runway airports at close zoom.
  assert.equal(airportVisibleForFilter('EGLC', eglc, { zoom: 8, preset: 'terminal', filterEnabled: false, profile: b77w }), true);
  assert.equal(airportVisibleForFilter('RJTF', rjtf, { zoom: 8, preset: 'terminal', filterEnabled: false, profile: b77w }), true);

  // Route & alternate airports are ALWAYS visible even if below threshold.
  assert.equal(airportVisibleForFilter('EGLC', eglc, {
    zoom: 4, preset: 'high', filterEnabled: true, profile: b77w, routeAirports: new Set(['EGLC']),
  }), true);

  // Enroute density thinning at zoom 4.5 hides 7,500 ft non-hub even when filter is off.
  const mid = { rwyLenFt: 7500, rwyWidFt: 150, ils: true, hard: true };
  assert.equal(airportVisibleForFilter('MID1', mid, { zoom: 4.5, preset: 'high', filterEnabled: false, profile: null }), false);
  assert.equal(airportVisibleForFilter('RJTT', rjtt, { zoom: 4.5, preset: 'high', filterEnabled: false, profile: null }), true);
});

test('sampleArcLeg generates smooth constant-radius curves in L/R turn directions and guards bad centers', () => {
  // Center at (0, 0), radius 0.1 deg. Start East (0.1, 0), End North (0, 0.1).
  const left = sampleArcLeg([0.1, 0], [0, 0.1], { center: [0, 0], turn: 'L', type: 'RF' });
  assert.ok(left.length >= 10, 'left 90-deg RF arc should have smooth intermediate samples');
  assert.deepEqual(left[0], [0.1, 0]);
  assert.deepEqual(left.at(-1), [0, 0.1]);
  const midL = left[Math.floor(left.length / 2)];
  assert.ok(midL[0] > 0.05 && midL[1] > 0.05, 'left turn from East to North passes through NE quadrant');

  // Same endpoints with Right turn sweeps 270 deg clockwise through SE -> S -> W -> NW -> N.
  const right = sampleArcLeg([0.1, 0], [0, 0.1], { center: [0, 0], turn: 'R', type: 'RF' });
  assert.ok(right.length > left.length, '270-deg right arc should have more points than 90-deg left arc');
  const midR = right[Math.floor(right.length / 2)];
  assert.ok(midR[0] < -0.05 && midR[1] < -0.05, 'right turn from East to North passes through SW quadrant');

  // Bad / wildly mismatched center falls back cleanly to straight line.
  const bad = sampleArcLeg([0.1, 0], [0, 0.1], { center: [5, 5], turn: 'L', type: 'RF' });
  assert.deepEqual(bad, [[0.1, 0], [0, 0.1]]);
});
