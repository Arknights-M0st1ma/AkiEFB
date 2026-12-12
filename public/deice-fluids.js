// Flight simulation only. FAA Winter 2026–27, original issue (11 August 2026).
// https://www.faa.gov/other_visit/aviation_industry/airline_operators/airline_safety/deicing/FAA-2026-27_Holdover_Tables.pdf
// Tables 32, 33, 61 and 64. High-speed Type IV, flaps/slats retracted before
// treatment. The caller must confirm aircraft eligibility and configuration.
export const SEASON = '2026–27';

export function seasonCurrent(nowMs = Date.now()) {
  // App review cutoff ahead of the next winter edition, not a regulatory expiry.
  return Number.isFinite(nowMs) && nowMs >= Date.UTC(2026, 7, 11) && nowMs < Date.UTC(2027, 7, 1);
}

// Each row starts with the inclusive lower OAT in °C, then min/max minutes
// in this order. Omitted cells have no supported holdover time. The last row
// of each mix respects both the published temperature band and its LOUT.
const weather = ['fog', 'snowVeryLight', 'snowLight', 'snowModerate', 'fzdz', 'fzraLight'];
const tables = {
  launch: {
    // 50/50 has a LOUT of −3.5°C but the application table stops at −3°C.
    '50/50': [
      [-3,    [85, 165],  [85, 100],  [45, 85],   [25, 45],  [30, 50],  [20, 25]],
    ],
    '75/25': [
      [-3,    [220, 240], [180, 180], [105, 180], [60, 105], [100, 120], [45, 75]],
      [-8,    [40, 80],   [160, 180], [90, 160],  [50, 90],  [25, 70],   [25, 45]],
      [-14,   [40, 80],   [145, 175], [85, 145],  [45, 85],  [25, 70],   [25, 45]],
    ],
    '100/0': [
      [-3,    [240, 240], [170, 180], [105, 170], [65, 105], [90, 120],  [60, 100]],
      [-8,    [60, 115],  [145, 170], [90, 145],  [55, 90],  [35, 100],  [25, 45]],
      [-14,   [60, 115],  [130, 150], [80, 130],  [50, 80],  [35, 100],  [25, 45]],
      [-18,   [30, 50],   [75, 105],  [20, 75],   [6, 20]],
      [-25,   [30, 50],   [30, 45],   [9, 30],    [2, 9]],
      [-28.5, [30, 50],   [20, 30],   [6, 20],    [1, 6]],
    ],
  },
  joba: {
    '100/0': [
      [-3,  [195, 240], [180, 180], [100, 180], [50, 100], [90, 120], [45, 65]],
      [-8,  [150, 240], [165, 180], [85, 165],  [40, 85],  [50, 120], [35, 70]],
      [-14, [150, 240], [145, 180], [75, 145],  [35, 75],  [50, 120], [35, 70]],
      [-18, [35, 100],  [120, 155], [55, 120],  [25, 55]],
      [-25, [35, 100],  [80, 105],  [35, 80],   [15, 35]],
      [-29, [35, 100],  [70, 90],   [30, 70],   [15, 30]],
    ],
  },
};

export const FLUIDS = [
  { id: 'launch', name: 'Clariant Safewing MP IV LAUNCH', mixes: Object.keys(tables.launch) },
  { id: 'joba', name: 'Chongqing Joba Chemical FW-IV', mixes: Object.keys(tables.joba) },
];

export function mixInRange(product, mix, oatC) {
  if (!Number.isFinite(oatC) || oatC > 0 || !FLUIDS.some(fluid => fluid.id === product && fluid.mixes.includes(mix))) return false;
  return oatC >= tables[product][mix].at(-1)[0];
}

// Table 1 only covers actively forming frost. For an ongoing treatment use
// the lowest observed OAT since application, even if it has since warmed.
const activeFrost = {
  '50/50': [[-3, 180]],
  '75/25': [[-10, 300], [-14, 60]],
  '100/0': [[-3, 720], [-10, 600], [-21, 360], [-25, 240]],
};

export function fluidOptions(input) {
  const { product, oatC, code, coldSoaked, nowMs } = input ?? {};
  const fluid = FLUIDS.find(item => item.id === product);
  // This simulation only covers OAT at or below freezing with cold soak ruled out.
  if (!fluid || !seasonCurrent(nowMs) || !Number.isFinite(oatC) || oatC > 0 || coldSoaked !== false) return [];
  const column = weather.indexOf(code);
  if (column < 0 && code !== 'frost') return [];
  // Tables 32/33, note 10 overrides the −14°C row for these two columns.
  if ((code === 'fzdz' || code === 'fzraLight') && oatC < -10) return [];

  const options = [];
  for (const mix of fluid.mixes) {
    if (code === 'frost') {
      const minutes = activeFrost[mix].find(([floor]) => oatC >= floor)?.[1];
      if (minutes) options.push({ mix, low: minutes, high: minutes });
    } else {
      const band = tables[product][mix].find(([floor]) => oatC >= floor);
      const range = band?.[column + 1];
      if (range) options.push({ mix, low: range[0], high: range[1] });
    }
  }
  return options;
}
