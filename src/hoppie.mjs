// https://www.hoppie.nl/acars/system/tech.html
// Keep logon, transport, CPDLC references and polling on the Bridge.
import { randomUUID } from 'node:crypto';
import { dclCallsign, departureRequest, telexReply } from '../public/dcl-model.js';

const endpoint = 'https://www.hoppie.nl/acars/system/connect.html';
const responses = new Map([['WU', ['WILCO', 'UNABLE']], ['AN', ['AFFIRM', 'NEGATIVE']], ['R', ['ROGER']]]);
const failure = (message, stop = false) => Object.assign(new Error(message), { stop });
const malformed = () => failure('Unrecognized response from Hoppie.');

export function parseHoppie(value) {
  const raw = value.trim();
  if (/^error\b/iu.test(raw)) {
    if (/callsign.*(?:in use|locked)/iu.test(raw)) throw failure('Callsign already in use on Hoppie.', true);
    if (/logon|password|credential/iu.test(raw)) throw failure('Check the Hoppie logon code in Bridge Settings.', true);
    throw failure('Hoppie rejected the request.');
  }
  if (!/^ok(?:\s|$)/iu.test(raw)) throw malformed();
  // Some servers include a numeric network ID before the sender.
  const envelope = /\s*\{(?:(\d+)\s+)?([A-Z0-9_-]{1,24})\s+([\w-]+)\s+\{([\s\S]*?)\}\s*\}/iyu;
  const messages = [];
  let offset = 2;
  while (offset < raw.length) {
    envelope.lastIndex = offset;
    const match = envelope.exec(raw);
    if (!match) throw malformed();
    offset = envelope.lastIndex;
    const [, networkId, source, kind, packet] = match;
    const type = kind.toLowerCase(), station = source.toUpperCase();
    const data = type === 'cpdlc' && /^\/data2\/(\d{1,5})\/\d{0,5}\/([A-Z]{1,2})\/([\s\S]+)$/iu.exec(packet);
    const text = (data ? data[3].replaceAll('@', '') : packet).replace(/\r\n?/gu, '\n').trim();
    if (!text) continue;
    const choices = data && responses.get(data[2].toUpperCase());
    messages.push({ station, type, text, ...(networkId && { networkId }),
      ...(choices && { reference: data[1], choices }) });
  }
  return messages;
}

async function exchange(fetcher, logon, packet, signal) {
  // A POST keeps the code out of URLs. Never forward a redirect or expose
  // upstream response bodies, errors or request details to the tablet.
  let response, raw = '';
  try {
    response = await fetcher(endpoint, {
      method: 'POST', redirect: 'error', body: new URLSearchParams({ logon, ...packet }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    if (!response.ok) throw new Error();
    const decoder = new TextDecoder();
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 65536) throw new Error();
      raw += decoder.decode(chunk, { stream: true });
    }
    raw += decoder.decode();
  } catch {
    throw failure('No confirmation from Hoppie.');
  }
  return parseHoppie(raw);
}

// A visible tablet checks the local session. Only an explicit Connect or Send
// can start a session. All tablets share one deadline and one in-flight request.
export function createHoppie({ flight, logon, fetcher = fetch, now = Date.now, random = Math.random }) {
  let session;
  function reset() {
    session?.pending?.abort();
    session = null;
  }

  function current(id) {
    const active = flight(), code = logon();
    if (session && (session.id !== active?.id || session.code !== code)) reset();
    if (!active?.id || id !== active.id) throw failure('The active flight changed. Reopen DEP.');
    return session ??= {
      id, code, flight: active.plan.flight, messages: [], connected: false, lastCheck: null,
      due: 0, sendAfter: 0, nextId: 1, warning: '', pending: null,
    };
  }

  function state(s) {
    return {
      flightId: s.id, configured: Boolean(s.code), connected: s.connected, busy: Boolean(s.pending),
      lastCheck: s.lastCheck, warning: s.warning, messages: s.messages,
    };
  }

  function add(s, message) {
    s.messages.push({ id: randomUUID(), at: now(), ...message });
    if (s.messages.length > 50) s.messages.shift();
  }

  function outbound(s, body, original) {
    if (body.action === 'request') return departureRequest(s.flight, body);
    if (!original || original.answered) throw failure('Select an unanswered uplink.');
    const from = dclCallsign(s.flight), to = original.station;
    if (original.type === 'telex') return { from, to, type: 'telex', packet: telexReply(body.text) };
    if (!original.choices?.includes(body.text)) throw failure('Choose a permitted CPDLC reply.');
    return { from, to, type: 'cpdlc', packet: '/data2/' + s.nextId + '/' + original.reference + '/N/' + body.text };
  }

  async function command(body) {
    const s = current(body?.flightId);
    const { action } = body;
    if (action === 'status') return state(s);
    const original = s.messages.find(m => m.id === body.messageId && m.direction === 'in');
    if (action === 'review') {
      if (!original) throw failure('Select an incoming message.');
      original.reviewed = true;
      return state(s);
    }
    const poll = action === 'connect' || action === 'sync';
    if (action === 'sync' && (!s.connected || s.pending || now() < s.due)) return state(s);
    if (s.pending) throw failure('Wait for the current Hoppie request.');
    if (action === 'disconnect') {
      s.connected = false;
      s.warning = '';
      return state(s);
    }
    if (!poll && action !== 'request' && action !== 'reply') throw failure('Unknown DCL action.');
    if (!s.code) throw failure('Set the Hoppie logon code in Bridge Settings.');
    const from = dclCallsign(s.flight);
    if (poll && now() < s.due) {
      if (!s.lastCheck || s.warning) throw failure(s.warning || 'Wait before reconnecting to Hoppie.');
      s.connected = true;
      return state(s);
    }
    if (!poll && now() < s.sendAfter) throw failure('Wait a few seconds before sending again.');
    const packet = poll ? { from, to: 'SERVER', type: 'poll', packet: '' } : outbound(s, body, original);
    const text = packet.type === 'cpdlc' ? body.text : packet.packet;
    if (!poll) {
      if (body.preview !== text || body.recipient !== packet.to) throw failure('Check the message preview again.');
      if (action === 'request' && s.messages.some(m => m.direction === 'out' && m.text === text &&
        m.station === packet.to && now() - m.at < 60_000)) throw failure('This request was already sent. Wait for a reply.');
      if (packet.type === 'cpdlc') s.nextId = (s.nextId + 1) % 64;
      s.sendAfter = now() + 3000;
    }
    s.pending = new AbortController();
    try {
      const incoming = await exchange(fetcher, s.code, packet, s.pending.signal);
      if (s !== current(s.id)) throw failure('Flight or account changed.');
      s.connected = true;
      s.lastCheck = now();
      s.due = now() + (poll ? 45_000 + Math.round(random() * 30_000) : 20_000);
      s.warning = '';
      if (!poll) {
        add(s, { direction: 'out', type: packet.type, station: packet.to, text });
        if (action === 'reply') original.answered = original.reviewed = true;
      }
      for (const message of incoming) {
        if (message.networkId && s.messages.some(m => m.networkId === message.networkId)) continue;
        message.text = message.text.replaceAll(s.code, '[redacted]');
        add(s, { direction: 'in', reviewed: false, ...message });
      }
    } catch (error) {
      if (s !== session) throw failure('Flight or account changed. Reopen DEP.');
      s.due = now() + 45_000 + Math.round(random() * 30_000);
      if (error.stop) s.connected = false;
      s.warning = error.message + (!poll && !error.stop ? ' Check delivery before resending.' : '');
      throw failure(s.warning);
    } finally {
      s.pending = null;
    }
    return state(s);
  }

  return { command, reset };
}
