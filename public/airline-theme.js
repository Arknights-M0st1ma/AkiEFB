export const themedAirlines = Object.freeze([
  'CPA', 'JAL', 'ANA', 'SKY', 'CES', 'CCA', 'HKE', 'CSN',
  'APJ', 'ADO', 'FIN', 'AFR', 'BAW', 'KLM', 'DLH', 'DAL', 'AFL', 'UAL', 'DKH',
]);

export function resolveAirlineTheme(icao, preference, prefersDark) {
  const airline = typeof icao === 'string' ? icao.trim().toUpperCase() : '';
  if (airline === 'CPA' || !themedAirlines.includes(airline) || preference === 'original') return null;
  const tone = preference === 'day' || preference === 'night' ? preference : prefersDark ? 'night' : 'day';
  return { airline, tone };
}

export function bindAirlineTheme(select, savedPreference, savePreference) {
  const root = document.documentElement;
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
  let airline;
  if ([...select.options].some(option => option.value === savedPreference)) select.value = savedPreference;

  function apply() {
    const theme = resolveAirlineTheme(airline, select.value, systemDark.matches);
    if (theme) {
      root.dataset.airlineTheme = theme.airline;
      root.dataset.themeTone = theme.tone;
    } else {
      delete root.dataset.airlineTheme;
      delete root.dataset.themeTone;
    }
    // Canvas maps cannot read custom properties, so they repaint on this event.
    document.dispatchEvent(new CustomEvent('akiefb-theme', {
      detail: { airline: theme?.airline ?? null, tone: theme?.tone ?? null },
    }));
  }

  select.addEventListener('change', () => {
    savePreference(select.value);
    apply();
  });
  systemDark.addEventListener('change', apply);
  return icao => {
    airline = icao;
    apply();
  };
}
