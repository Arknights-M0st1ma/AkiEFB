// Shared by the tablet preview and Bridge. Build the actual packet again on
// the Bridge from the confirmed flight, never from a browser-supplied identity.
const clean = value => typeof value === 'string' ? value.trim().toUpperCase() : '';
const alphabet = 'ALFA BRAVO CHARLIE DELTA ECHO FOXTROT GOLF HOTEL INDIA JULIETT KILO LIMA MIKE NOVEMBER OSCAR PAPA QUEBEC ROMEO SIERRA TANGO UNIFORM VICTOR WHISKEY XRAY YANKEE ZULU'.split(' ');

export function atisLetter(value) {
  const name = clean(value).replace(/^(?:ATIS|INFO|INFORMATION) +/u, '').replace(/^X-RAY$/u, 'XRAY');
  if (/^[A-Z]$/u.test(name)) return name;
  const index = alphabet.indexOf(name.replace(/^ALPHA$/u, 'ALFA').replace(/^JULIET$/u, 'JULIETT'));
  return index < 0 ? '' : String.fromCharCode(65 + index);
}

export function dclCallsign(flight) {
  const callsign = clean(flight?.airline?.callsign || flight?.registration);
  if (!/^[A-Z0-9][A-Z0-9-]{1,9}$/u.test(callsign)) throw new Error('Load a flight with a valid callsign.');
  return callsign;
}

export function departureRequest(flight, fields) {
  const from = dclCallsign(flight), to = clean(fields.station);
  const origin = clean(flight.origin), destination = clean(flight.destination), type = clean(flight.aircraft);
  if (![origin, destination].every(code => /^[A-Z0-9]{4}$/u.test(code)) || !/^[A-Z0-9]{2,4}$/u.test(type)) {
    throw new Error('Check the OFP airports and aircraft type.');
  }
  if (!/^[A-Z]{4}$/u.test(to) || to === from) throw new Error('Enter the four-letter DCL station.');
  const stand = clean(fields.stand);
  if (!/^[A-Z0-9][A-Z0-9 -]{0,11}$/u.test(stand)) throw new Error('Enter a stand, e.g. A36.');
  const atis = atisLetter(fields.atis);
  if (!atis) throw new Error('Enter the departure ATIS letter.');
  return {
    from, to, type: 'telex',
    packet: ['REQUEST PREDEP CLEARANCE', from + ' ' + type + ' TO ' + destination,
      'AT ' + origin + ' STAND ' + stand, 'ATIS ' + atis].join('\n'),
  };
}

export function telexReply(value) {
  const text = clean(value);
  if (!text || text.length > 220 || !/^[A-Z0-9 .,?/'()+:\n-]+$/u.test(text) || /^HC\d{3}/u.test(text)) {
    throw new Error('Use up to 220 characters of plain ACARS text.');
  }
  return text;
}
