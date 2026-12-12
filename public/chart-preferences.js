import { CHART_PRESETS, createDefaultMapState, matchChartPreset } from './chart-symbology.js';

// Named presets follow their definitions across upgrades. Custom sets, including
// the empty set, retain exactly the layers the pilot selected.
export function readChartPreferences(layerNames) {
  const defaults = createDefaultMapState();
  let layers = defaults.layers;
  let theme = defaults.theme;
  try {
    if (localStorage.getItem('akiefb-chart-theme') === 'night') theme = 'night';
    const preset = localStorage.getItem('akiefb-chart-preset');
    if (Object.hasOwn(CHART_PRESETS, preset)) layers = CHART_PRESETS[preset].layers;
    const custom = JSON.parse(localStorage.getItem('akiefb-chart-layers'));
    if (Array.isArray(custom)) {
      const known = custom.filter(name => layerNames.includes(name));
      if (!custom.length || known.length) layers = known;
    }
  } catch { /* Keep the preset if custom data is damaged or storage is blocked. */ }
  const enabled = new Set(layers);
  return { enabled, preset: matchChartPreset(enabled), theme };
}

export function saveChartLayers(enabled) {
  const preset = matchChartPreset(enabled);
  try {
    if (preset === 'custom') {
      localStorage.setItem('akiefb-chart-layers', JSON.stringify([...enabled]));
    } else {
      localStorage.setItem('akiefb-chart-preset', preset);
      localStorage.removeItem('akiefb-chart-layers');
    }
  } catch { /* Keep the in-memory selection. */ }
  return preset;
}

export function saveChartTheme(theme) {
  try { localStorage.setItem('akiefb-chart-theme', theme); } catch { /* Session-only. */ }
}
