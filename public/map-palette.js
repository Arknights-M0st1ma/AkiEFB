// Airport surface colors stay consistent across airlines. Original and Night share a low-glare chart.
export const DARK = {
  background: '#16252e', water: '#0d203a', land: '#1b3034', shoulder: '#2c404e',
  apron: '#334758', apronEdge: '#536d81', serviceRoad: '#485866',
  construction: 'rgba(214,170,60,.13)', deicing: 'rgba(80,150,230,.13)', deicingLine: 'rgba(90,160,240,.4)',
  stand: '#344f59', standEdge: '#4f6c77', taxiway: '#536477', taxiwayEdge: '#687e91',
  blastPad: '#283742', displaced: '#273441', runway: '#0b131e', runwayEdge: '#a2b6c5',
  marking: '#e4edf4', thresholdPaint: '#eef6ff',
  fato: 'rgba(70,190,110,.12)', fatoLine: 'rgba(70,190,110,.45)',
  terminal: '#516d91', terminalEdge: '#87a7c7', building: '#3c5166', buildingEdge: '#5a7387',
  standLine: '#829ba2', exitLine: '#d8b766', guidance: '#f1ca67',
  guidanceOrange: '#ff9d52', guidanceBlue: '#7dbbff',
  guidanceWhite: 'rgba(222,222,230,.42)', intersection: 'rgba(222,222,230,.42)',
  holding: '#ffe292', holdingLowVis: '#ffc383',
  hotspot: 'rgba(255,92,92,.65)', hotspotFill: 'rgba(255,80,80,.08)',
  standDot: '#8eb9bf', selected: '#60ffe0',
  labelRunway: '#ffffff', labelRunwayFill: '#0c1624', labelRunwayEdge: '#d8e7f5',
  labelTaxiway: '#ffdd72', labelTaxiwayFill: '#171c22', labelTaxiwayEdge: '#d5af50',
  labelTerminal: '#f3f8ff', labelApron: '#c3d3dd', labelDeicing: '#afd7ff', labelHotspot: '#ff9191',
  labelStand: '#b9f4ee', labelStandFill: '#1b3440', labelStandEdge: '#527582',
  labelSelected: '#072d32', labelSelectedFill: '#60ffe0', labelSelectedEdge: '#efffff',
  labelAircraft: '#97ddff', halo: '#14212f',
  selectedHalo: 'rgba(96,255,224,.24)', touchdownFill: '#18232b',
  aircraftBody: '#29b6ff', aircraftOutline: '#061529', aircraftCasing: '#ffffff', aircraftHalo: 'rgba(41,182,255,.26)',
  track: '#4be3c8', trackCasing: 'rgba(12,20,28,.75)',
  trafficBody: '#ffab73', trafficOutline: '#211920',
  labelTraffic: '#ffcfaa', labelTrafficFill: 'rgba(42,31,32,.94)', labelTrafficEdge: '#976148',
};

// Daylight chart with a muted field and cooler pavement.
export const LIGHT = {
  background: '#e5ece8', water: '#b7d7e8', land: '#dbe6dc', shoulder: '#b6c3ca',
  apron: '#cad5de', apronEdge: '#9bafbd', serviceRoad: '#b0bfc8',
  construction: 'rgba(196,142,32,.20)', deicing: 'rgba(40,110,220,.14)', deicingLine: 'rgba(30,95,205,.55)',
  stand: '#c1d4d7', standEdge: '#90a9af', taxiway: '#748392', taxiwayEdge: '#62707e',
  blastPad: '#87949f', displaced: '#647381', runway: '#2b3949', runwayEdge: '#233343',
  marking: '#ffffff', thresholdPaint: '#ffffff',
  fato: 'rgba(24,150,80,.14)', fatoLine: 'rgba(24,140,80,.55)',
  terminal: '#8aa9c7', terminalEdge: '#6285a6', building: '#aebfcd', buildingEdge: '#8d9fab',
  standLine: '#809a9f', exitLine: '#ffdc65', guidance: '#ffe57c',
  guidanceOrange: '#ff9d32', guidanceBlue: '#215fbe',
  guidanceWhite: 'rgba(255,255,255,.85)', intersection: 'rgba(255,255,255,.9)',
  holding: '#ffec84', holdingLowVis: '#ffbe47',
  hotspot: 'rgba(214,45,45,.8)', hotspotFill: 'rgba(214,45,45,.10)',
  standDot: '#52797e', selected: '#00675d',
  labelRunway: '#ffffff', labelRunwayFill: '#223346', labelRunwayEdge: '#ffffff',
  labelTaxiway: '#ffda5d', labelTaxiwayFill: '#252c34', labelTaxiwayEdge: '#eac153',
  labelTerminal: '#17334f', labelApron: '#415366', labelDeicing: '#164e9a', labelHotspot: '#a51f2f',
  labelStand: '#16535d', labelStandFill: '#f4fffe', labelStandEdge: '#78a3a8',
  labelSelected: '#ffffff', labelSelectedFill: '#00675d', labelSelectedEdge: '#efffff',
  labelAircraft: '#0b4ea8', halo: '#ffffff',
  selectedHalo: 'rgba(0,103,93,.24)', touchdownFill: '#ffffff',
  aircraftBody: '#0068e6', aircraftOutline: '#061a38', aircraftCasing: '#ffffff', aircraftHalo: 'rgba(0,104,230,.20)',
  track: '#008272', trackCasing: 'rgba(255,255,255,.85)',
  trafficBody: '#ff8843', trafficOutline: '#612e1b',
  labelTraffic: '#7b310e', labelTrafficFill: 'rgba(255,248,241,.96)', labelTrafficEdge: '#cf8c64',
};

export const PALETTES = { dark: DARK, light: LIGHT };

export function paletteFor(tone) {
  return tone === 'day' ? LIGHT : DARK;
}
