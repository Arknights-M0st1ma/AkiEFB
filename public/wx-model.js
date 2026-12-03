const finite = Number.isFinite;
export function weatherTime(value) {
  const date = new Date(finite(value) ? value * 1000 : value ?? NaN);
  if (!finite(date.getTime())) return '—';
  const iso = date.toISOString();
  return iso.slice(8, 10) + ' ' + iso.slice(11, 16).replace(':', '') + 'Z';
}

export function windLabel({ wdir, wspd, wgst } = {}) {
  if (!finite(wspd)) return '—';
  const direction = finite(wdir) ? String(wdir).padStart(3, '0') : wdir === 'VRB' ? 'VRB' : '—';
  return direction + '/' + String(wspd).padStart(2, '0') + (finite(wgst) ? 'G' + wgst : '');
}

export function visibilityLabel(data, raw = '') {
  if (/\b(?:9999|CAVOK)\b/u.test(raw)) return '≥10 km';
  const metres = raw.match(/\b(\d{4})(?:NDV)?\b/u)?.[1];
  if (metres) return (Number(metres) / 1000).toLocaleString('en-US') + ' km';
  return data?.visib == null || data.visib === '' ? '—' : data.visib + ' SM';
}

export function cloudLabel(data) {
  if (finite(data?.vertVis)) return 'VV ' + data.vertVis.toLocaleString('en-US') + ' ft';
  const layers = data?.clouds ?? [];
  const ceilings = layers.filter(layer => ['BKN', 'OVC', 'VV'].includes(layer.cover) && finite(layer.base));
  const ceiling = ceilings.reduce((lowest, layer) => Math.min(lowest, layer.base), Infinity);
  return finite(ceiling) ? 'Ceiling ' + ceiling.toLocaleString('en-US') + ' ft'
    : layers.map(layer => layer.cover + (finite(layer.base) ? String(Math.round(layer.base / 100)).padStart(3, '0') : '')).join(' ') || '—';
}

export function tafPeriods(taf, target) {
  return (taf?.data?.fcsts ?? []).filter(p => finite(p.timeFrom) && finite(p.timeTo) && p.timeFrom < p.timeTo).map(p => {
    const change = p.probability ? p.fcstChange?.replace(/^PROB(?:\d+)?\s*/u, '') : p.fcstChange;
    return {
      ...p, label: [p.probability ? 'PROB' + p.probability : '', change].filter(Boolean).join(' ') || 'Prevailing',
      applies: finite(target) && target >= p.timeFrom && target < p.timeTo,
    };
  });
}

export function weatherFrame(times, selected) {
  if (!times?.length) return -1;
  return times.reduce((best, time, index) => Math.abs(time - selected) < Math.abs(times[best] - selected) ? index : best, 0);
}
