import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeNotamBriefing, ofpNotamBriefing } from '../public/notam-model.js';

function read(text) {
  const plan = { flight: { origin: 'AAAA', destination: 'BBBB' }, notamBriefing: '[ NOTAM ]\nA0123/26\n' + text };
  return decodeNotamBriefing(plan)[0];
}

test('LIDO Hong Kong notices preserve taxiway, taxilane, and stand limits with the original intact', () => {
  const source = [
    'A1101/26 VALID: 11-DEC-26 1200 - 13-DEC-26 1400',
    '  TXL S2 ABM STAND N1, STAND N2 AND STAND N3 CLSD DUE WIP',
    'A1102/26', '  THE FLW TWY AND TXL CLSD DUE WIP:',
    '  TWY X BTN TXL X1 AND TWY Y', '  TWY A WEST OF TWY B', '  TXL L2',
    'A1103/26', '  TWY G BTN TWY G1 AND TWY H DOWNGRADE TO CODE E',
  ].join('\n');
  for (const icao of ['VHHH', 'WSSS', 'EGLL']) {
    const html = '<pre>[ NOTAM ]\nDESTINATION AIRPORT\n' + icao + ' /---   AIRPORT\n' + source + '\n[ WX ]</pre>';
    const plan = { flight: { origin: 'RJTT', destination: icao }, notamBriefing: ofpNotamBriefing(html) };
    const [lane, group, code] = decodeNotamBriefing(plan);
    assert.equal(lane.icao, icao);
    assert.equal(lane.scope, 'arr');
    assert.equal(lane.headline, 'Taxilane S2 closed abeam stands N1, N2 and N3 for works.');
    assert.equal(lane.details[1][1], '2026-12-13 14:00 UTC');
    assert.equal(group.headline, '3 taxiway and taxilane closures for works.');
    assert.deepEqual(group.details.at(-1), ['Affected', 'TWY X between TXL X1 and TWY Y · TWY A west of TWY B · TXL L2']);
    assert.equal(code.headline, 'Taxiway G downgraded to Code E between taxiways G1 and H.');
    assert.equal([lane, group, code].map(n => n.raw).join('\n'), source);
  }
  assert.equal(read('TXL P ABM STAND E11 CLSD DUE WIP').headline, 'Taxilane P closed abeam stand E11 for works.');
  assert.equal(read('TWY E BTN TWY E1 AND TXL B CLSD').headline, 'Taxiway E closed between taxiway E1 and taxilane B.');
});

test('drone operation conditions remain visible, with times and vertical limits outside the headline', () => {
  const text = [
    'DLY 2300-2359', 'SMALL UNMANNED AIRCRAFT (DRONE) OPS WILL TAKE PLACE AT AREAS',
    'NORTH OF TXL Q1 (221800N 1135300E)', 'THE OPS IS SUBJECT TO THE FLW CONDITIONS:',
    '1) ADJ RWY NON-OPR', '2) ACTUAL STATUS OF OPS SUBJ TO ATC', 'F) SFC G) 90FT AGL',
  ].join('\n');
  const drone = read(text);
  assert.match(drone.headline, /Conditional drone operations planned north of taxilane Q1\./u);
  assert.deepEqual(drone.details.slice(0, 3), [
    ['Schedule', 'Daily 2300-2359'], ['Lower limit', 'Surface'], ['Upper limit', '90FT above ground level'],
  ]);
  assert.equal(drone.details[3][0], 'Conditions');
  assert.match(drone.details[3][1], /NON-OPR.*ATC/su);
  assert.equal(drone.raw, 'A0123/26\n' + text);
  assert.doesNotMatch(drone.headline, /runway closed/iu);
});

test('approach chart notices retain the actual instructions; ambiguous conditions never imply closure', () => {
  const note = read('REF AIP EXAMPLE IAC RNP Z RWY 19L (AR)(AD 2-XXXX-IAC-1), USE RNP VALUES SHOWN ON PLAN VIEW. DISREGARD TYPO IN CHART NOTE NO.2.');
  assert.match(note.headline, /RNP Z runway 19L \(AR\).*chart note/iu);
  assert.match(note.details.at(-1)[1], /USE RNP VALUES.*DISREGARD TYPO/u);
  const transition = read('REF APPROACH TRANSITION CHART - RNAV TRANSITION TO ILS RWY 01R ON AIP EXAMPLE. RNAV TRANSITION FOR ILS RWY01R AVBL FOR BOTH RNP 1 AND RNAV 1 CAPABLE ACFT.');
  assert.equal(transition.headline, 'RNAV transition for ILS runway 01R available to both RNP 1 and RNAV 1 capable aircraft.');
  assert.match(transition.details.at(-1)[1], /RNP 1 AND RNAV 1/iu);
  const exception = read('REF APPROACH TRANSITION CHART - RNAV TRANSITION TO ILS RWY 01R ON AIP EXAMPLE. RNAV TRANSITION FOR ILS RWY01R AVBL FOR BOTH RNP 1 AND RNAV 1 CAPABLE ACFT. EXC NIGHT.');
  assert.doesNotMatch(exception.headline, /available/iu);
  assert.match(exception.details.at(-1)[1], /except NIGHT/iu);
  assert.equal(read('REF AIP AD 1.5, DATE OF CERTIFICATION OF WSSS IS REVISED TO 04 MAY 2026').headline,
    'WSSS certification date revised to 04 May 2026.');
  for (const text of [
    'THE FLW TWY CLSD DUE WIP:\nTWY N\nEXC EMERG ACFT', 'TXL S2 ABM STAND N1 NOT CLSD',
    'UAS OPS WILL NOT TAKE PLACE AT THE AD', 'TWY X BTN TXL Y AND TWY Z DOWNGRADE TO CODE E EXC PPR',
    'DLY 0100-0500\nTWY B CLSD EXC SUN', 'TWY V ABM STAND L2 CLSD IF RWY 09 IN USE',
  ]) assert.equal(read(text).headline, null, text);
});

test('NOTAM headlines retain the precise subject, exceptions, limits and reason', () => {
  for (const [text, expected] of [
    ['RWY 07R/25L CLSD DUE TO WIP.', 'Runway 07R/25L closed for works.'],
    ['AD AP CLSD EXC EMERG ACFT', 'Airport closed except for emergency aircraft.'],
    ['RWY 01 CLSD TO TKOF', 'Runway 01 closed to takeoffs.'],
    ['RWY 21 THR DSPLCD 200FT', 'Runway 21 threshold displaced by 200 ft.'],
    ['TWY A1 BTN TWY B AND\nTWY C2 CLSD DUE TO WIP', 'Taxiway A1 closed between taxiways B and C2 for works.'],
    ['TWY A CLSD BTN RWY 05L AND RWY 05R', 'Taxiway A closed between runways 05L and 05R.'],
    ['ACFT STAND 12A NOT AVBL', 'Stand 12A unavailable.'],
    ['TWY A WIP', 'Taxiway A works in progress.'],
    ['ILS RWY 34R LOC U/S.', 'Runway 34R ILS localizer out of service.'],
    ['RWY 25L PAPI INOP', 'Runway 25L PAPI inoperative.'],
    ['RWY 25L THR LGT U/S', 'Runway 25L threshold lights out of service.'],
    ['TWY C LGT U/S', 'Taxiway C lighting out of service.'],
    ['OBST LGT U/S', 'Obstacle lighting out of service.'],
    ['NAV VOR/DME ABC UNREL', 'VOR/DME ABC unreliable.'],
  ]) assert.equal(read(text).headline, expected, text);
});

test('a compound notice is shortened only when all clauses have exact interpretations', () => {
  const text = 'RWY 07R/25L CLSD.\nTWY A & TWY B AVBL.';
  const notice = read(text);
  assert.equal(notice.headline, 'Runway 07R/25L closed and taxiways A and B available.');
  assert.equal(notice.raw, 'A0123/26\n' + text);
  assert.equal(notice.summary, 'Runway 07R/25L closed.\ntaxiway A & taxiway B available.');
  for (const source of [
    'RWY 07R NOT CLSD.', 'TWY A LGT NOT U/S', 'RWY 13 CLSD EXC PPR', 'RWY 13 CLSD.\nEXC SAT.',
    'RWY 07R CLSD TO ACFT WITH WINGSPAN ABV 36M', 'RWY 07R CLSD BTN 1200 AND 1600',
    'RWY 07R CLSD. TWY A CLSD. TWY B OPEN.', 'RWY 07R CLSD EXC ACFT OPR WITH ATC PERMISSION.',
    'SEE AIP SUP 12/26 FOR RWY 07R CLOSURES.', 'RWY 37 CLSD', 'E) EXC EMERG E) AD CLSD',
  ]) {
    const fallback = read(source);
    assert.equal(fallback.headline, null, source);
    assert.equal(fallback.raw, 'A0123/26\n' + source);
    assert.ok(fallback.summary);
  }
  assert.match(read('E) EXC EMERG E) AD CLSD').summary, /except EMERG/u);
  const numbered = read('E) RWY 34R CLSD A) EXC EMERG ACFT');
  assert.equal(numbered.headline, null);
  assert.match(numbered.summary, /except EMERG aircraft/u);
});

test('ICAO schedules, estimated validity and levels stay separate and amendments keep their meaning', () => {
  const raw = [
    '(A0123/26 NOTAMR A0119/26',
    'A) AAAA B) 2612120100 C) 2612140200EST D) DAILY 0100-0200 EXC SUN',
    'E) RWY 34R CLSD F) GND G) 300FT AGL)',
  ].join('\n');
  const plan = { flight: { origin: 'AAAA', destination: 'BBBB' }, notamBriefing: '[ NOTAM ]\n' + raw };
  const before = structuredClone(plan);
  const [notice] = decodeNotamBriefing(plan);
  assert.equal(notice.scope, 'dep');
  assert.equal(notice.headline, 'Runway 34R closed.');
  assert.deepEqual(notice.details, [
    ['Effective', '2026-12-12 01:00 UTC'], ['Until', '2026-12-14 02:00 UTC (estimated)'],
    ['Schedule', 'DAILY 0100-0200 except SUN'], ['Lower limit', 'Ground'],
    ['Upper limit', '300FT above ground level'], ['Replaces', 'A0119/26'],
  ]);
  assert.deepEqual(plan, before);
  const [cancel] = decodeNotamBriefing({ ...plan, notamBriefing: raw.replace('NOTAMR', 'NOTAMC') });
  assert.equal(cancel.headline, 'Cancels NOTAM A0119/26.');
  assert.equal(cancel.raw, raw.replace('NOTAMR', 'NOTAMC'));
});
