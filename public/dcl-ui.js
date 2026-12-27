import { atisLetter, dclCallsign, departureRequest, telexReply } from '/dcl-model.js';

const $ = id => document.getElementById(id);
const utc = ms => new Date(ms).toISOString().slice(11, 16) + 'Z';
function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function bindDcl({ saveNote, toast }) {
  const dialog = $('dcl-dialog'), open = $('dep-dcl-open'), connect = $('dcl-connect');
  const list = $('dcl-messages'), error = $('dcl-error');
  let active, state, pending, draft, rendered, previousDefaults;
  const saved = new Set();

  function warn(message = '') {
    error.hidden = !message;
    error.textContent = message;
  }

  function fields() {
    return { station: $('dcl-station').value, stand: $('dcl-stand').value, atis: $('dcl-atis').value };
  }

  function preview() {
    let ready = false;
    try {
      $('dcl-preview').textContent = departureRequest(active.plan.flight, fields()).packet;
      ready = true;
    } catch (e) { $('dcl-preview').textContent = e.message; }
    $('dcl-review').disabled = !ready || !state?.configured || Boolean(pending || state.busy);
  }

  function confirm(next) {
    draft = next;
    $('dcl-work').hidden = Boolean(draft);
    $('dcl-confirm').hidden = !draft;
    if (!draft) return;
    warn();
    $('dcl-recipient').textContent = draft.type.toUpperCase() + ' to ' + draft.recipient;
    $('dcl-original').hidden = !draft.original;
    $('dcl-original').textContent = draft.original ?? '';
    $('dcl-reply').value = '';
    $('dcl-reply').hidden = !draft.freeText;
    $('dcl-packet').hidden = Boolean(draft.freeText);
    $('dcl-packet').textContent = draft.preview;
    $('dcl-send').disabled = Boolean(draft.freeText);
    $(draft.freeText ? 'dcl-reply' : 'dcl-back').focus();
    render();
  }

  function card(message) {
    const { direction, id, type, station, text, at, reviewed, answered } = message;
    const incoming = direction === 'in';
    const item = document.createElement('article');
    const header = document.createElement('header');
    header.append(element('b', (incoming ? 'From ' : 'To ') + station), element('span', type.toUpperCase()), element('time', utc(at)));
    item.append(header, element('pre', text));
    if (!incoming) return item;
    item.toggleAttribute('data-unread', !reviewed);
    if (reviewed) header.append(element('span', answered ? 'Replied' : 'Reviewed'));
    const actions = document.createElement('div');
    actions.className = 'dcl-actions';
    function action(label, handler, group = actions) {
      const button = element('button', label);
      button.type = 'button';
      button.onclick = handler;
      group.append(button);
      return button;
    }
    if (!reviewed) action('Mark reviewed', () => send('review', { messageId: id }));
    const note = action(saved.has(id) ? 'Saved to DEP' : 'Save to DEP Other', () => {
      try {
        saveNote(utc(at) + ' ' + station + ' ' + text);
        saved.add(id);
        note.textContent = 'Saved to DEP';
        note.disabled = true;
        warn();
      } catch (e) { warn(e.message); }
    });
    note.disabled = saved.has(id);
    if (!answered && (type === 'telex' || message.choices)) {
      const replies = document.createElement('span');
      replies.className = 'dcl-replies';
      actions.append(replies);
      for (const choice of type === 'telex' ? ['Reply'] : message.choices ?? []) {
        action(choice, () => confirm({
          action: 'reply', type, recipient: station, original: text, messageId: id,
          freeText: type === 'telex', preview: type === 'telex' ? '' : choice,
        }), replies);
      }
    }
    item.append(actions);
    return item;
  }

  function render() {
    const busy = pending || state?.busy;
    const messages = state?.messages ?? [];
    const unread = messages.filter(m => m.direction === 'in' && !m.reviewed).length;
    open.textContent = unread ? 'DCL · ' + unread : 'DCL';
    open.toggleAttribute('data-unread', unread > 0);
    if (!dialog.open) return;
    const status = $('dcl-status');
    status.toggleAttribute('data-connected', Boolean(state?.connected));
    status.textContent = !state ? 'Checking Bridge…' : !state.configured ? 'Set the Hoppie logon code in Bridge › Settings › Accounts'
      : 'Hoppie · ' + (state.connected ? 'Connected' : 'Offline') + (state.lastCheck ? ' · Last check ' + utc(state.lastCheck) : '');
    connect.textContent = state?.connected ? 'Disconnect' : 'Connect';
    connect.disabled = !state?.configured || Boolean(busy || draft);
    $('dcl-send').disabled = !state?.configured || Boolean(busy || (draft?.freeText && !$('dcl-reply').value.trim()));
    preview();
    const signature = JSON.stringify(messages);
    if (signature !== rendered) {
      rendered = signature;
      list.replaceChildren(...(messages.length ? [...messages].reverse().map(card) : [element('p', 'No messages for this flight')]));
    }
  }

  async function send(action, data = {}) {
    if (!active || pending) return;
    const controller = new AbortController();
    pending = controller;
    const timeout = setTimeout(() => controller.abort(), 20_000);
    const background = action === 'status' || action === 'sync';
    if (!background) warn();
    render();
    try {
      const response = await fetch('/api/dcl', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AkiEFB-DCL': '1' },
        body: JSON.stringify({ ...data, action, flightId: active.id }),
        signal: controller.signal,
      });
      const result = await response.json();
      if (pending !== controller) return;
      if (!response.ok) { warn(result.error); return; }
      if (result.flightId !== active.id) return;
      if (!dialog.open && state && result.messages.some(m => m.direction === 'in' && !m.reviewed && !state.messages.some(old => old.id === m.id))) {
        toast('New DCL message on DEP');
      }
      if (error.textContent === state?.warning || result.warning || error.textContent === 'Bridge unavailable.') warn(result.warning);
      if (draft && (!result.configured || (draft.messageId && !result.messages.some(m => m.id === draft.messageId && !m.answered)))) {
        confirm(null);
      }
      state = result;
      if (action === 'request' || action === 'reply') confirm(null);
    } catch {
      if (pending === controller) warn(background ? 'Bridge unavailable.' : 'No confirmation. Check Messages before sending again.');
    } finally {
      clearTimeout(timeout);
      if (pending === controller) { pending = null; render(); }
    }
  }

  open.onclick = () => {
    if (!active) return;
    const flight = active.plan.flight;
    const defaults = {
      station: flight.origin || '', stand: $('dep-field-bay').value,
      atis: atisLetter($('dep-field-atis').value || $('dep-field-atis').placeholder),
    };
    for (const [key, value] of Object.entries(defaults)) {
      const field = $('dcl-' + key);
      if (!previousDefaults || !field.value || field.value === previousDefaults[key]) field.value = value;
    }
    previousDefaults = defaults;
    $('dcl-flight').textContent = [flight.airline?.callsign || flight.registration, flight.aircraft,
      flight.origin + ' → ' + flight.destination].filter(Boolean).join(' · ');
    confirm(null);
    warn(state?.warning);
    dialog.showModal();
    render();
    void send('status');
  };

  $('dcl-close').onclick = () => dialog.close();
  dialog.onclose = () => confirm(null);
  connect.onclick = () => {
    try { dclCallsign(active.plan.flight); }
    catch (e) { warn(e.message); return; }
    void send(state.connected ? 'disconnect' : 'connect');
  };
  for (const id of ['dcl-station', 'dcl-stand', 'dcl-atis']) $(id).oninput = preview;
  $('dcl-review').onclick = () => {
    const data = fields();
    const { to, type, packet } = departureRequest(active.plan.flight, data);
    confirm({ ...data, action: 'request', type, recipient: to, preview: packet });
  };
  $('dcl-back').onclick = () => { confirm(null); warn(); render(); };
  $('dcl-reply').oninput = render;
  $('dcl-send').onclick = () => {
    if (!draft) return;
    try {
      const { action, messageId, recipient } = draft;
      const text = draft.freeText ? telexReply($('dcl-reply').value) : draft.preview;
      const data = action === 'request' ? { station: draft.station, stand: draft.stand, atis: draft.atis } : { messageId, text };
      void send(action, { ...data, recipient, preview: text });
    } catch (e) { warn(e.message); }
  };

  // No background network client. Only visible tablets keep an opted-in
  // session alive, and the Bridge enforces one shared Hoppie poll deadline.
  function sync() {
    if (!active || document.hidden) return;
    if (state?.connected) void send('sync');
    else if (dialog.open || !$('departure-view').hidden) void send('status');
  }
  setInterval(sync, 5000);
  document.addEventListener('visibilitychange', sync);

  return {
    setFlight(flight) {
      if (active?.id === flight?.id) return;
      pending?.abort();
      if (dialog.open) dialog.close();
      active = flight;
      pending = state = previousDefaults = rendered = null;
      saved.clear();
      list.replaceChildren();
      open.disabled = !active;
      render();
      if (active) void send('status');
    },
  };
}
