export function pastedAtis(text, kind) {
  const code = text.match(/\b(?:ATIS(?:\s+INFO)?|INFO(?:RMATION)?)\s+([A-Z])\b/iu)?.[1]?.toUpperCase();
  const time = text.match(/\b(?:[01]\d|2[0-3])[0-5]\dZ\b/iu)?.[0]?.toUpperCase();
  return { kind, code, time, text: text.trim() };
}

export function bindAirportAtis(side, onReports, refreshPage) {
  const get = name => document.getElementById(side + '-atis-' + name);
  const buttons = [...get('source').querySelectorAll('button')];
  const status = get('status'), list = get('reports'), refresh = get('refresh'), entry = get('entry');
  const field = document.getElementById(side + '-field-atis');
  const key = 'akiefb-' + side + '-atis-source';
  const kind = side.toUpperCase();
  let airport, flight, request, manual = false, source = 'auto';
  try {
    const saved = localStorage.getItem(key);
    if (buttons.some(button => button.value === saved)) source = saved;
  } catch { /* Storage is optional. */ }

  function show(reports, message, error = false) {
    status.textContent = message;
    status.dataset.error = String(error);
    // A single broadcast can be filed under either heading. Keep its original label.
    const applicable = reports.length === 1 ? reports[0]
      : reports.find(report => report.kind === kind) ?? reports.find(report => report.kind === 'ATIS');
    const visible = applicable ? [applicable] : [];
    field.placeholder = applicable?.code ?? '';
    entry.hidden = !airport || source !== 'real' || !!applicable || !message;
    list.replaceChildren(...visible.map(report => {
      const article = document.createElement('article');
      const heading = document.createElement('small');
      const body = document.createElement('pre');
      heading.textContent = [report.kind, report.code, report.time, report.requestedAt && 'Requested ' + report.requestedAt]
        .filter(Boolean).join(' · ');
      body.textContent = report.text;
      article.append(heading, body);
      return article;
    }));
    onReports(visible);
  }

  function reset() {
    request?.abort();
    request = null;
    manual = false;
    entry.reset();
    refresh.textContent = 'Refresh';
    refresh.disabled = !airport;
    for (const button of buttons) {
      button.disabled = !airport;
      button.setAttribute('aria-pressed', String(button.value === source));
    }
    show([], airport ? '' : 'Load a flight plan to check ATIS');
  }

  async function load() {
    if (!airport || request || manual || entry.elements.report.value.trim()) return;
    const current = request = new AbortController();
    refresh.disabled = true;
    if (!list.childElementCount && entry.hidden) {
      status.dataset.error = 'false';
      status.textContent = 'Checking ATIS…';
    }
    try {
      const query = new URLSearchParams({ icao: airport, source });
      const response = await fetch('/api/airport-atis?' + query, { signal: current.signal });
      if (!response.ok) throw new Error('ATIS request failed');
      const data = await response.json();
      if (request !== current) return;
      const simulation = data.source === 'VATSIM';
      // An older bridge may ignore the requested source.
      if (data.source && (source === 'real' && simulation || source === 'vatsim' && !simulation)) {
        show([], 'Restart the updated bridge to switch ATIS sources.', true);
      } else if (data.source && data.reports?.length) {
        show(data.reports, airport + ' · ' + (simulation ? 'VATSIM · Simulation' : data.source));
      } else if (data.reason === 'disabled') {
        show([], 'Real-world feed disabled on bridge (' + data.setting + ').');
      } else if (data.reason === 'unsupported') {
        show([], 'No real-world feed for ' + airport);
      } else if (data.reason === 'offline') {
        show([], 'ATIS provider unavailable for ' + airport, true);
      } else {
        show([], 'No current ATIS for ' + airport);
      }
    } catch {
      if (request === current) show([], 'ATIS could not be loaded', true);
    } finally {
      if (request === current) {
        request = null;
        refresh.disabled = !!entry.elements.report.value.trim();
      }
    }
  }

  for (const button of buttons) button.onclick = () => {
    if (source === button.value) return;
    source = button.value;
    try { localStorage.setItem(key, source); } catch { /* Keep this session's selection. */ }
    reset();
    load();
  };
  entry.oninput = () => {
    // Keep an automatic refresh from hiding a report while the crew is typing.
    const drafting = !!entry.elements.report.value.trim();
    if (drafting) {
      request?.abort();
      request = null;
    }
    refresh.disabled = drafting;
  };
  entry.onsubmit = event => {
    event.preventDefault();
    const text = entry.elements.report.value.trim();
    if (!text || !airport || source !== 'real') return;
    reset();
    manual = true;
    refresh.textContent = 'Clear';
    show([pastedAtis(text, kind)], airport + ' · Pasted report');
  };
  refresh.onclick = () => {
    if (manual) reset();
    refreshPage();
  };
  return {
    load,
    setFlight(icao, flightKey) {
      if (airport === icao && flight === flightKey) return;
      airport = icao;
      flight = flightKey;
      reset();
    },
  };
}
