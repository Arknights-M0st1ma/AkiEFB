// Airport map palette. The MAP page paints onto a canvas, so it cannot read the CSS
// custom properties the airline theme sets: the two palettes live here and
// ground-map.js picks one per draw from [data-theme-tone].
export const DARK = {
  background: '#182128', water: '#111f2d', land: '#242f2c', shoulder: '#29323b',
  apron: '#353e46', apronEdge: '#59656e', serviceRoad: '#3c4849',
  construction: 'rgba(214,170,60,.13)', deicing: 'rgba(80,150,230,.13)', deicingLine: 'rgba(90,160,240,.4)',
  stand: '#333d36', standEdge: '#526256', taxiway: '#252e38', taxiwayEdge: '#4d5d6b',
  blastPad: '#292f36', displaced: '#282d34', runway: '#15191e', runwayEdge: '#444f58',
  marking: '#858c93', thresholdPaint: '#c8cdd1',
  fato: 'rgba(70,190,110,.12)', fatoLine: 'rgba(70,190,110,.45)',
  terminal: '#575047', terminalEdge: '#8b7a63', building: '#424850', buildingEdge: '#5a646f',
  standLine: '#5d6c74', exitLine: '#505d6b', guidance: '#63717e',
  guidanceOrange: 'rgba(236,160,72,.5)', guidanceBlue: 'rgba(92,152,240,.55)',
  guidanceWhite: 'rgba(222,222,230,.42)', intersection: 'rgba(222,222,230,.42)',
  holding: '#a17842', holdingLowVis: '#b09655',
  hotspot: 'rgba(255,92,92,.65)', hotspotFill: 'rgba(255,80,80,.08)',
  standDot: '#809a6d', selected: '#ffd47e',
  labelRunway: '#ff654a', labelTaxiway: '#bbc8d2', labelTerminal: '#e1cfb6', labelApron: '#a9b6bf',
  labelDeicing: 'rgba(120,180,250,.85)', labelHotspot: '#ff7a7a',
  labelStand: '#a9c28e', labelStandFill: '#253229', labelStandEdge: '#506653',
  labelSelected: '#ffd47e', labelSelectedFill: '#312919', labelSelectedEdge: '#c59b54',
  labelAircraft: '#8fd2ff', halo: '#162027',
  selectedHalo: 'rgba(255,212,126,.24)', touchdownFill: '#18232b',
  aircraftBody: '#29b6ff', aircraftOutline: '#061529', aircraftCasing: '#ffffff', aircraftHalo: 'rgba(41,182,255,.26)',
  track: '#4be3c8', trackCasing: 'rgba(12,20,28,.75)',
  trafficBody: '#f7b84b', trafficOutline: 'rgba(12,18,26,.55)',
  labelTraffic: '#ffd88a', labelTrafficFill: 'rgba(34,26,14,.92)', labelTrafficEdge: '#b8832c',
};

// Daylight palette for airport charts: pale ground, mid-grey pavement, white paint.
export const LIGHT = {
  background: '#edf0f1', water: '#b9d4e6', land: '#e2e7d8', shoulder: '#d5d9dd',
  apron: '#d8dce0', apronEdge: '#a6b0b7', serviceRoad: '#cdd3d6',
  construction: 'rgba(196,142,32,.20)', deicing: 'rgba(40,110,220,.14)', deicingLine: 'rgba(30,95,205,.55)',
  stand: '#d3d9cd', standEdge: '#a3af98', taxiway: '#c8ccd0', taxiwayEdge: '#98a2a9',
  blastPad: '#d0d4d7', displaced: '#d0d4d7', runway: '#8e9499', runwayEdge: '#6b7378',
  marking: '#f7f8f9', thresholdPaint: '#ffffff',
  fato: 'rgba(24,150,80,.14)', fatoLine: 'rgba(24,140,80,.55)',
  terminal: '#cfc4b2', terminalEdge: '#a2917c', building: '#c3c9ce', buildingEdge: '#9aa3aa',
  standLine: '#8d98a0', exitLine: '#8d98a0', guidance: '#7b868d',
  guidanceOrange: 'rgba(206,124,20,.75)', guidanceBlue: 'rgba(28,96,208,.75)',
  guidanceWhite: 'rgba(255,255,255,.85)', intersection: 'rgba(255,255,255,.9)',
  holding: '#9c6f10', holdingLowVis: '#a3852f',
  hotspot: 'rgba(214,45,45,.8)', hotspotFill: 'rgba(214,45,45,.10)',
  standDot: '#5f7a4b', selected: '#b4690a',
  labelRunway: '#c23a1f', labelTaxiway: '#3e4a52', labelTerminal: '#6b5a41', labelApron: '#4f5b63',
  labelDeicing: 'rgba(24,84,196,.9)', labelHotspot: '#b02525',
  labelStand: '#3f6b32', labelStandFill: '#ffffff', labelStandEdge: '#8aab77',
  labelSelected: '#b4690a', labelSelectedFill: '#fff4d6', labelSelectedEdge: '#c49a37',
  labelAircraft: '#0b4ea8', halo: '#ffffff',
  selectedHalo: 'rgba(180,105,10,.24)', touchdownFill: '#ffffff',
  aircraftBody: '#0068e6', aircraftOutline: '#061a38', aircraftCasing: '#ffffff', aircraftHalo: 'rgba(0,104,230,.20)',
  track: '#008272', trackCasing: 'rgba(255,255,255,.85)',
  trafficBody: '#d97706', trafficOutline: 'rgba(20,14,4,.48)',
  labelTraffic: '#7c3f00', labelTrafficFill: 'rgba(255,250,240,.94)', labelTrafficEdge: '#d98a2b',
};

export const PALETTES = { dark: DARK, light: LIGHT };

/** The airline theme publishes "day" and "night" tones; anything else keeps the stock map. */
export function paletteFor(tone) {
  return tone === 'day' ? LIGHT : DARK;
}
