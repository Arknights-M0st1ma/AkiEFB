import { reportWind, windComponents } from '/arrival-model.js';

const REFRESH_MS = 60_000;
const icaoPattern = /^[A-Z0-9]{4}$/u;
const windGlyphs = {
  head: 'M12 4v15m-6-6 6 6 6-6',
  tail: 'M12 20V5m-6 6 6-6 6 6',
  fromLeft: 'M4 12h15m-6-6 6 6-6 6',
  fromRight: 'M20 12H5m6-6-6 6 6 6',
  cross: 'M4 12h16m-12-4-4 4 4 4m8-8 4 4-4 4',
  calm: 'M17 12a5 5 0 1 0-10 0 5 5 0 1 0 10 0',
  gust: 'M3 8h11a3 3 0 1 0-3-3M3 12h15a2.5 2.5 0 1 1-2.5 2.5M3 16h7a2 2 0 1 1-2 2',
};

function windIcon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', windGlyphs[name]);
  svg.append(path);
  return svg;
}

function windValue(icon, speed, label, gust) {
  const value = document.createElement('span');
  value.className = 'chart-wind-value';
  value.setAttribute('role', 'img');
  const title = `${label} ${speed} kt${gust > speed ? `, gust ${gust} kt` : ''}`;
  value.setAttribute('aria-label', title);
  value.title = title;
  value.append(windIcon(icon), String(speed));
  if (gust > speed) {
    const peak = document.createElement('span');
    peak.className = 'chart-wind-gust';
    peak.append(windIcon('gust'), String(gust));
    value.append(peak);
  }
  if (icon === 'tail') value.dataset.tailwind = 'true';
  return value;
}

function windValues(components) {
  if (!components) return [];
  if (components.calm) return [windValue('calm', 0, 'Calm wind')];
  if (components.variable) return [windValue('cross', components.speed, 'Variable wind', components.gust)];
  const { headwind, crosswind, side, gustCrosswind } = components;
  return [
    windValue(headwind < 0 ? 'tail' : 'head', Math.abs(headwind), headwind < 0 ? 'Tailwind' : 'Headwind'),
    windValue(side === 'L' ? 'fromLeft' : side === 'R' ? 'fromRight' : 'cross', crosswind,
      side ? `Crosswind from ${side === 'L' ? 'left' : 'right'}` : 'Crosswind', gustCrosswind),
  ];
}

export function createChartWeather(box) {
  const reports = new Map();
  let flight = null, terminals = {}, visible = false, timer;

  function airports() {
    return [...new Set([flight?.flight.origin, flight?.flight.destination].filter(icao => icaoPattern.test(icao ?? '')))];
  }

  function render() {
    if (!visible) return;
    const entries = ['departure', 'arrival'].flatMap(side => {
      const icao = side === 'departure' ? flight?.flight.origin : flight?.flight.destination;
      if (!icaoPattern.test(icao ?? '')) return [];
      const state = reports.get(icao);
      const live = state?.metar;
      const ofp = flight.weather?.find(report => report.icao === icao)?.metar;
      const text = live?.text || ofp;
      const source = live?.cached ? 'Cached' : !live?.text && ofp ? 'OFP' : '';
      const runway = terminals[side]?.runway;
      const heading = terminals[side]?.result?.runway?.headingTrue;
      const wind = reportWind(live?.data, text);
      const components = runway && (Number.isFinite(heading) || wind?.speed === 0) ? windComponents(wind, heading) : null;
      const item = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'chart-weather-title';
      const airport = document.createElement('b');
      airport.dataset.side = side;
      airport.textContent = icao;
      title.append(airport);
      if (source) {
        const badge = document.createElement('small');
        badge.textContent = source;
        title.append(badge);
      }
      const metar = document.createElement('p');
      metar.className = 'chart-weather-report';
      metar.textContent = text || (state?.request ? 'Loading METAR…' : 'METAR unavailable');
      item.append(title, metar);
      if (runway) {
        const runwayWind = document.createElement('p');
        runwayWind.className = 'chart-weather-wind';
        const runwayLabel = document.createElement('span');
        runwayLabel.textContent = `RWY ${runway}`;
        runwayWind.append(runwayLabel, ...windValues(components));
        item.append(runwayWind);
      }
      return [item];
    });
    box.hidden = entries.length === 0;
    box.replaceChildren(...entries);
  }

  async function load(icao, state) {
    const request = new AbortController();
    state.request = request;
    state.checkedAt = Date.now();
    try {
      const response = await fetch('/api/airport-weather?' + new URLSearchParams({ icao }), { signal: request.signal });
      if (!response.ok) throw new Error('METAR unavailable');
      const { metar } = await response.json();
      if (!request.signal.aborted) state.metar = metar?.text ? metar : state.metar && { ...state.metar, cached: true };
    } catch {
      if (!request.signal.aborted && state.metar) state.metar = { ...state.metar, cached: true };
    } finally {
      if (state.request === request) {
        state.request = null;
        render();
      }
    }
  }

  function refresh() {
    if (!visible) return;
    for (const icao of airports()) {
      if (!reports.has(icao)) reports.set(icao, { checkedAt: 0 });
      const state = reports.get(icao);
      if (!state.request && Date.now() - state.checkedAt >= REFRESH_MS) load(icao, state);
    }
    render();
  }

  function cancel(state) {
    if (!state.request) return;
    state.request.abort();
    state.request = null;
    state.checkedAt = 0;
  }

  return {
    update(plan, selections) {
      flight = plan;
      terminals = selections;
      const active = airports();
      for (const [icao, state] of reports) {
        if (active.includes(icao)) continue;
        cancel(state);
        reports.delete(icao);
      }
      refresh();
    },
    show(open) {
      if (visible !== open) {
        clearInterval(timer);
        if (open) timer = setInterval(refresh, REFRESH_MS);
      }
      visible = open;
      if (open) refresh();
      else for (const state of reports.values()) cancel(state);
    },
  };
}
