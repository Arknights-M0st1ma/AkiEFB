import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSimBrief } from '../src/simbrief.mjs';
import {
  buildOfpSigwx,
  formatIcaoFl,
  ofpSigmetsToWxFeatures,
  parseIcaoAltBand,
  parseIcaoCoordPair,
  parseIcaoMovement,
  parseIcaoPolygon,
  polygonNearRoute,
} from '../public/sigwx-model.js';
import {
  drawCatHatchPolygon,
  drawIcaoWindBarb,
  drawScallopedPolygon,
  drawSigwxCatCallout,
  drawSigwxCbCallout,
  drawSigwxJetStream,
  drawSigwxTropopauseBox,
} from '../public/chart-symbology.js';

function mockCtx() {
  const calls = [];
  const fn = name => (...args) => calls.push([name, ...args]);
  return {
    calls,
    save: fn('save'),
    restore: fn('restore'),
    beginPath: fn('beginPath'),
    closePath: fn('closePath'),
    moveTo: fn('moveTo'),
    lineTo: fn('lineTo'),
    quadraticCurveTo: fn('quadraticCurveTo'),
    rect: fn('rect'),
    roundRect: fn('roundRect'),
    fillRect: fn('fillRect'),
    strokeRect: fn('strokeRect'),
    fill: fn('fill'),
    stroke: fn('stroke'),
    clip: fn('clip'),
    translate: fn('translate'),
    rotate: fn('rotate'),
    scale: fn('scale'),
    setLineDash: fn('setLineDash'),
    fillText: fn('fillText'),
    measureText: text => ({ width: String(text).length * 6 }),
  };
}

test('parses ICAO SIGMET coordinates, polygons, flight level bands, and movement', () => {
  assert.deepEqual(parseIcaoCoordPair('N3130', 'E12845'), [128.75, 31.5]);
  assert.deepEqual(parseIcaoCoordPair('S0515', 'W07730'), [-77.5, -5.25]);
  assert.deepEqual(parseIcaoCoordPair('N34', 'E128'), [128, 34]);
  assert.equal(parseIcaoCoordPair('BAD', 'E128'), null);

  const text = 'RJJJ SIGMET C04 VALID 061051/061451 RJTD- RJJJ FUKUOKA FIR FRQ TS FCST WI N3130 E12845 - N3400 E12845 - N3620 E13830 - N3200 E13830 - N3130 E12845 TOP FL480 STNR NC=';
  const ring = parseIcaoPolygon(text);
  assert.equal(ring.length, 4, 'deduplicates closing vertex');
  assert.deepEqual(ring[0], [128.75, 31.5]);
  assert.deepEqual(parseIcaoAltBand(text), { baseFl: null, topFl: 480 });
  assert.equal(parseIcaoMovement(text), 'STNR');

  assert.deepEqual(parseIcaoAltBand('SEV TURB FL240/FL380 MOV NE 15KT'), { baseFl: 240, topFl: 380 });
  assert.equal(parseIcaoMovement('SEV TURB FL240/FL380 MOV NE 15KT'), 'MOV NE 15 kt');
  assert.deepEqual(parseIcaoAltBand('SFC/FL200'), { baseFl: 0, topFl: 200 });
  assert.equal(formatIcaoFl(480), '480');
  assert.equal(formatIcaoFl(null), 'XXX');
  assert.equal(formatIcaoFl(0), 'XXX');

  const circle = parseIcaoPolygon('VA ERUPTION PSN N1420 E12530 WI 60NM');
  assert.equal(circle.length, 16, 'synthesizes circular area for point advisory');
});

test('SimBrief parser extracts OFP SIGMETs, navlog wind profiles, shear, and tropopause, filtered strictly to route corridor', () => {
  const raw = {
    fetch: { status: 'Success' },
    params: { units: 'kgs', time_generated: '1796564757' },
    general: { flight_number: '1123', icao_airline: 'DKH', initial_altitude: '35000', route_distance: '700' },
    origin: { icao_code: 'RJOR', pos_lat: '35.53', pos_long: '134.16' },
    destination: { icao_code: 'RJTT', pos_lat: '35.55', pos_long: '139.78' },
    images: {
      directory: 'https://www.simbrief.com/ofp/uads/',
      map: [{ name: 'SigWx 1 of 1', link: 'RJORRJTT_SIGWX18.gif' }],
    },
    sigmets: {
      sigmet: [
        {
          fir: 'RJJJ',
          fir_name: 'FUKUOKA FIR',
          id: 'C04',
          hazard: 'TS',
          qualifier: 'FRQ',
          start: '1796554260',
          end: '1796568660',
          text: 'RJJJ SIGMET C04 WI N3130 E12845 - N3400 E12845 - N3620 E13830 - N3200 E13830 - N3130 E12845 TOP FL480 STNR NC=',
        },
        {
          // Distant European SIGMET far outside route corridor -> must be filtered out!
          fir: 'EDGG',
          fir_name: 'LANGEN FIR',
          id: '1',
          hazard: 'TURB',
          qualifier: 'SEV',
          text: 'EDGG SIGMET 1 WI N4900 E00700 - N5100 E00700 - N5100 E01000 - N4900 E01000 FL240/FL360',
        },
      ],
    },
    navlog: {
      fix: [
        {
          ident: 'MARUB', pos_lat: '35.67', pos_long: '134.58', altitude_feet: '35000',
          track_mag: '90', wind_dir: '270', wind_spd: '92', shear: '1', tropopause_feet: '44900', oat: '-51',
          wind_data: { level: [{ altitude: '30000', wind_dir: '268', wind_spd: '72' }, { altitude: '39000', wind_dir: '272', wind_spd: '115' }] },
        },
        {
          ident: 'KOMAK', pos_lat: '35.19', pos_long: '137.03', altitude_feet: '35000',
          track_mag: '90', wind_dir: '265', wind_spd: '98', shear: '3', tropopause_feet: '44000', oat: '-52',
          wind_data: { level: [{ altitude: '30000', wind_dir: '262', wind_spd: '74' }, { altitude: '39000', wind_dir: '270', wind_spd: '122' }] },
        },
        {
          ident: 'GAKKI', pos_lat: '35.22', pos_long: '139.00', altitude_feet: '35000',
          track_mag: '90', wind_dir: '264', wind_spd: '94', shear: '2', tropopause_feet: '43600', oat: '-53',
          wind_data: { level: [{ altitude: '30000', wind_dir: '260', wind_spd: '70' }, { altitude: '39000', wind_dir: '268', wind_spd: '110' }] },
        },
      ],
    },
  };

  const plan = parseSimBrief(raw);
  assert.equal(plan.ofpSigmets.length, 2);
  assert.equal(plan.sigwxChartUrl, 'https://www.simbrief.com/ofp/uads/RJORRJTT_SIGWX18.gif');
  assert.equal(plan.planned.navlog[1].shear, 3);
  assert.equal(plan.planned.navlog[1].tropopauseFt, 44000);
  assert.equal(plan.planned.navlog[1].maxWind.speedKt, 122);
  assert.equal(plan.planned.navlog[1].maxWind.altitudeFt, 39000);

  // Default MAP mode (`includeSigmets: false`) MUST exclude all SIGMET polygons while keeping
  // navlog wind-shear CAT, jet streams, and tropopause callouts.
  const mapSigwx = buildOfpSigwx(plan);
  assert.equal(mapSigwx.cbAreas.length, 0, 'MAP default excludes CB SIGMET polygons');
  assert.equal(mapSigwx.otherHazards.length, 0, 'MAP default excludes other SIGMET hazards');
  assert.equal(mapSigwx.catAreas.length, 1);
  assert.equal(mapSigwx.catAreas[0].source, 'SimBrief OFP Wind Shear');
  assert.equal(mapSigwx.catAreas[0].severity, 'moderate');
  assert.equal(mapSigwx.jetStreams.length, 1, 'extracts >= 80 kt jet stream core');
  assert.equal(mapSigwx.jetStreams[0].maxSpeedKt, 122);
  assert.equal(mapSigwx.jetStreams[0].fl, 390);
  assert.ok(mapSigwx.jetStreams[0].barbs.length >= 1);
  assert.ok(mapSigwx.tropopause.length >= 1, 'extracts boxed tropopause height callouts');
  assert.equal(mapSigwx.tropopause[0].fl, 449);

  // Explicit opt-in (`includeSigmets: true`) still classifies route-corridor SIGMETs cleanly.
  const withSigmets = buildOfpSigwx(plan, { includeSigmets: true });
  assert.equal(withSigmets.cbAreas.length, 1, 'opt-in includes route-corridor FRQ CB SIGMET');
  assert.equal(withSigmets.cbAreas[0].coverage, 'FRQ');
  assert.equal(withSigmets.cbAreas[0].topFl, 480);

  // WX view exclusively receives GeoJSON SIGMET polygons via ofpSigmetsToWxFeatures.
  const wxSigmets = ofpSigmetsToWxFeatures(plan);
  assert.equal(wxSigmets.length, 2, 'converts OFP SIGMETs into WX GeoJSON polygon features');
  assert.equal(wxSigmets[0].geometry.type, 'Polygon');
  assert.equal(wxSigmets[0].properties.firId, 'RJJJ');
  assert.equal(wxSigmets[0].properties.hazard, 'TS');
  assert.equal(wxSigmets[0].properties.top, 48000);
  assert.equal(wxSigmets[0].properties.source, 'SimBrief OFP');

  // Explicit polygonNearRoute check.
  const farRing = [[7, 49], [10, 49], [10, 51], [7, 51]];
  const routePts = [{ lat: 35.53, lon: 134.16 }, { lat: 35.55, lon: 139.78 }];
  assert.equal(polygonNearRoute(farRing, routePts, 220), false);
});

test('ICAO SIGWX vector symbology drawers execute cleanly across CB, CAT, Jet Stream barbs, and Tropopause', () => {
  const ctx = mockCtx();
  const poly = [[100, 100], [220, 100], [220, 180], [100, 180]];
  drawScallopedPolygon(ctx, poly, '#ff769c');
  assert.ok(ctx.calls.some(c => c[0] === 'quadraticCurveTo'), 'CB polygon draws scalloped cloud curves');

  ctx.calls.length = 0;
  drawCatHatchPolygon(ctx, poly, '#c8d6e6');
  assert.ok(ctx.calls.some(c => c[0] === 'clip'), 'CAT polygon clips diagonal hatch lines');
  assert.ok(ctx.calls.some(c => c[0] === 'setLineDash' && c[1].length === 2), 'CAT polygon uses dashed outline');

  ctx.calls.length = 0;
  drawSigwxCbCallout(ctx, 160, 140, { coverage: 'OCNL', cloudType: 'CB', topFl: '420', baseFl: 'XXX' }, '#ff769c', '#17222e', 'sans-serif', 'monospace');
  assert.ok(ctx.calls.some(c => c[0] === 'fillText' && c[1] === 'OCNL'));
  assert.ok(ctx.calls.some(c => c[0] === 'fillText' && c[1] === '420'));

  ctx.calls.length = 0;
  drawSigwxCatCallout(ctx, 160, 140, { severity: 'severe', topFl: '390', baseFl: '310' }, '#c8d6e6', '#17222e', 'monospace');
  assert.ok(ctx.calls.some(c => c[0] === 'fillText' && c[1] === '390'));

  ctx.calls.length = 0;
  // 125 kt = 2x 50kt pennants + 2x 10kt barbs + 1x 5kt half barb
  drawIcaoWindBarb(ctx, 200, 200, 270, 125, '#7cc7ff');
  assert.equal(ctx.calls.filter(c => c[0] === 'fill').length, 2, 'draws two 50 kt filled pennants for 125 kt');

  ctx.calls.length = 0;
  drawSigwxJetStream(ctx, [[50, 100], [150, 120], [260, 105]], [{ x: 150, y: 120, lat: 35, directionDeg: 270, speedKt: 115 }], { fl: 390, maxSpeedKt: 115 }, '#7cc7ff', '#0f1823', '#17222e', 'monospace');
  assert.ok(ctx.calls.some(c => c[0] === 'fillText' && c[1] === 'FL390'));

  ctx.calls.length = 0;
  drawSigwxTropopauseBox(ctx, 180, 90, 440, '#b7cbe0', '#17222e', 'monospace');
  assert.ok(ctx.calls.some(c => c[0] === 'fillText' && c[1] === '440'));
});
