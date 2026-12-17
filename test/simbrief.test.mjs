import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSimBrief, resolveAirline, normalizePlanAirline, fetchSimBrief } from '../src/simbrief.mjs';
import { decodeNotamBriefing } from '../public/notam-model.js';
import { readFlightReply } from '../public/flight-reply.js';

// Synthetic fixture, not a downloaded flight or a real user's information.
const fixture = () => ({
  fetch: { status: 'Success' },
  params: { units: 'KGS' },
  general: { icao_airline: 'CPA', flight_number: '840', route: 'DCT', initial_altitude: '35000', costindex: '0' },
  atc: { callsign: 'CPA840' },
  origin: { icao_code: 'VHHH' }, destination: { icao_code: 'KJFK' },
  aircraft: { icaocode: 'B77W', reg: 'B-TEST' },
  fuel: { plan_ramp: '100000', taxi: '0', plan_takeoff: '', enroute_burn: 'bad' },
  navlog: { fix: { ident: 'TEST', pos_lat: '0', pos_long: '120.5' } },
});

test('retains navigation log planning data without confusing minimum and planned fuel',()=>{
  const f=fixture();Object.assign(f.navlog.fix,{name:'TEST VOR',type:'vor',frequency:'113.20',fir:'VHHK',mora:'7200',distance:'45',track_mag:'182',true_airspeed:'450',groundspeed:'430',wind_dir:'270',wind_spd:'35',time_leg:'360',fuel_min_onboard:'9000',fuel_plan_onboard:'12000'});
  const row=parseSimBrief(f).planned.navlog[0];
  assert.equal(row.name,'TEST VOR');assert.equal(row.moraFt,7200);assert.equal(row.distanceNm,45);
  assert.equal(row.minimumFuel,9000);assert.equal(row.fuelRemaining,12000);assert.equal(row.windSpeedKt,35);
  assert.equal(row.frequency,'113.20');assert.equal(row.trackMagDeg,182);assert.equal(row.timeLegSeconds,360);
});

test('parses numeric strings, preserves zero, leaves missing/invalid values null', () => {
  const p = parseSimBrief(fixture());
  assert.equal(p.planned.weightUnit, 'kg');
  assert.equal(p.planned.fuel.ramp, 100000);
  assert.equal(p.planned.fuel.taxi, 0);
  assert.equal(p.planned.fuel.takeoff, null);
  assert.equal(p.planned.fuel.trip, null);
  assert.equal(p.flight.costIndex, 0);
  assert.equal(p.actual, null);
  assert.equal(p.planned.navlog[0].latitude, 0);
});
test('normalizes singleton and array navlogs and accepts serialized JSON', () => {
  const f = fixture();
  f.navlog.fix = [f.navlog.fix, { ident: 'NEXT' }];
  assert.equal(parseSimBrief(JSON.stringify(f)).planned.navlog.length, 2);
});

test('retains SimBrief bulletin text and decodes departure, arrival, alternate and FIR notices', () => {
  const f = fixture();
  f.alternate = { icao_code: 'KEWR' };
  f.text = { plan_html: [
    '<pre>[ OFP ]',
    'PLANNED FUEL',
    '<b>[ NOTAM ]</b>',
    'LIDO-NOTAM-BULLETIN INCLUDES NOTAM, COMP NOTAM AND AIP-REGULATION',
    'VALID: 2611292300 - 2611300500',
    'DEPARTURE AIRPORT - DETAILED INFO',
    'VHHH /HKG   AIRPORT',
    '++++++++++++++++++++++++++++ RUNWAY ++++++++++++++++++++++++++++',
    'A0123/26       VALID: 29-NOV-26 2350 - 30-NOV-26 0100',
    '  RWY 07R/25L CLSD. TWY A &amp; TWY B AVBL.',
    'DESTINATION AIRPORT',
    'KJFK /JFK   AIRPORT',
    '11/999<br>  TWY C LGT U/S',
    'DESTINATION ALTERNATE AIRPORT(S)',
    'KEWR /EWR   AIRPORT',
    'A0124/26        VALID: 30-NOV-26 0000 - UFN',
    '  OBST LGT U/S',
    'AREA ENROUTE DEPARTURE - DESTINATION',
    'KZNY NEW YORK FIR/UIR',
    '---------------------',
    'A0125/26',
    '  UAS WI THE PUBLISHED AREA. F) SFC  G) 400FT AGL',
    '============== END OF LIDO-NOTAM-BULLETIN ==============',
    'Crew Information</pre>',
  ].join('\r\n') };
  const plan = parseSimBrief(f);
  assert.doesNotMatch(plan.notamBriefing, /PLANNED FUEL|Crew Information/u);
  const notices = decodeNotamBriefing(plan);
  assert.deepEqual(notices.map(notice => [notice.scope, notice.icao, notice.id]), [
    ['dep', 'VHHH', 'A0123/26'], ['arr', 'KJFK', '11/999'],
    ['altn', 'KEWR', 'A0124/26'], ['fir', 'KZNY', 'A0125/26'],
  ]);
  assert.equal(notices[0].raw, 'A0123/26       VALID: 29-NOV-26 2350 - 30-NOV-26 0100\n  RWY 07R/25L CLSD. TWY A & TWY B AVBL.');
  assert.match(notices[0].summary, /^Runway 07R\/25L closed\./u);
  assert.equal(notices[0].headline, 'Runway 07R/25L closed and taxiways A and B available.');
  assert.deepEqual(notices[0].details, [['Effective', '2026-11-29 23:50 UTC'], ['Until', '2026-11-30 01:00 UTC']]);
  assert.deepEqual(notices[1].details, []);
  assert.deepEqual(notices[2].details.at(-1), ['Until', 'Until further notice']);
  assert.deepEqual(notices[3].details, [['Lower limit', 'Surface'], ['Upper limit', '400FT above ground level']]);
  assert.doesNotMatch(notices[3].raw, /END OF LIDO/u);
});

test('decodes labelled ICAO fields and keeps the unchanged message available', () => {
  const f = fixture();
  const raw = [
    '(A2345/26 NOTAMR A2344/26',
    'A) VHHH B) 2611292340 C) 2611300410EST',
    'D) DAILY 0100-0400',
    'EXC SAT',
    'E) TWY LGT CLSD.',
    'TWY A WIP.',
    'F) GND G) 120FT AGL)',
  ].join('\n');
  f.text = { plan_html: '<pre>[ NOTAM ]\n' + raw + '\n[ ATC Flight Plan ]\nOTHER OFP TEXT</pre>' };
  const plan = parseSimBrief(f);
  const [notice] = decodeNotamBriefing(plan);
  assert.equal(notice.raw, raw);
  assert.equal(notice.scope, 'dep');
  assert.equal(notice.summary, 'Taxiway LGT closed.\ntaxiway A work in progress.');
  assert.deepEqual(notice.details, [
    ['Effective', '2026-11-29 23:40 UTC'], ['Until', '2026-11-30 04:10 UTC (estimated)'],
    ['Schedule', 'DAILY 0100-0400\nexcept SAT'], ['Lower limit', 'Ground'], ['Upper limit', '120FT above ground level'],
    ['Replaces', 'A2344/26'],
  ]);
  assert.equal(parseSimBrief(fixture()).notamBriefing, null);
});
test('does not assume units when missing; supports pounds', () => {
  const f = fixture();
  f.params.units = 'LBS';
  assert.equal(parseSimBrief(f).planned.weightUnit, 'lb');
  delete f.params;
  assert.equal(parseSimBrief(f).planned.weightUnit, null);
});
test('selects supplied airline logo and preserves alphanumeric callsign', () => {
  const f = fixture();
  f.general.icao_airline = '';
  f.atc.callsign = 'dlh4AB';
  assert.deepEqual(resolveAirline(f, { DLH: { name: 'Lufthansa', logo: '/logos/DLH.svg' } }), {
    icao: 'DLH', callsign: 'DLH4AB', name: 'Lufthansa', logo: '/logos/DLH.svg',
  });
  assert.equal(resolveAirline(f).logo, null);
  assert.equal(resolveAirline({}).name, 'AkiEFB');
});

test('resolves known 2-letter IATA airline codes and callsigns such as CX584 to ICAO carriers', () => {
  const cpaExplicitIata = fixture();
  cpaExplicitIata.general.icao_airline = 'CX';
  cpaExplicitIata.general.flight_number = '584';
  cpaExplicitIata.atc.callsign = 'CX584';
  assert.deepEqual(resolveAirline(cpaExplicitIata), {
    icao: 'CPA', callsign: 'CX584', name: 'CPA', logo: null,
  });

  const cpaCallsignOnly = fixture();
  cpaCallsignOnly.general.icao_airline = {};
  cpaCallsignOnly.general.flight_number = '584';
  cpaCallsignOnly.atc.callsign = 'CX584';
  assert.deepEqual(resolveAirline(cpaCallsignOnly), {
    icao: 'CPA', callsign: 'CX584', name: 'CPA', logo: null,
  });

  const cpaFlightNumberOnly = fixture();
  cpaFlightNumberOnly.general.icao_airline = '';
  cpaFlightNumberOnly.general.flight_number = 'CX584';
  cpaFlightNumberOnly.atc = {};
  assert.equal(resolveAirline(cpaFlightNumberOnly).icao, 'CPA');

  const cpaExplicitIcaoWithIataCallsign = fixture();
  cpaExplicitIcaoWithIataCallsign.general.icao_airline = 'CPA';
  cpaExplicitIcaoWithIataCallsign.atc.callsign = 'CX584';
  assert.deepEqual(resolveAirline(cpaExplicitIcaoWithIataCallsign), {
    icao: 'CPA', callsign: 'CX584', name: 'CPA', logo: null,
  });

  const jalIata = fixture();
  jalIata.general.icao_airline = '';
  jalIata.atc.callsign = 'JL005';
  assert.equal(resolveAirline(jalIata).icao, 'JAL');

  // Unknown 2-letter codes and registration callsigns must stay null (airplane fallback).
  const unknown = fixture();
  unknown.general.icao_airline = 'XY';
  unknown.atc.callsign = 'XY123';
  assert.equal(resolveAirline(unknown).icao, null);

  const regCallsign = fixture();
  regCallsign.general.icao_airline = '';
  regCallsign.general.flight_number = '';
  regCallsign.atc.callsign = 'CA123';
  regCallsign.aircraft.reg = 'CA-123';
  assert.equal(resolveAirline(regCallsign).icao, null);

  // Legacy cached OFPs with null ICAO and CX584 callsign backfill to CPA.
  const cached = parseSimBrief(cpaCallsignOnly);
  cached.flight.airline.icao = null;
  cached.flight.airline.name = 'AkiEFB';
  const repaired = normalizePlanAirline(cached);
  assert.equal(repaired.flight.airline.icao, 'CPA');
  assert.equal(repaired.flight.airline.callsign, 'CX584');
});
test('rejects API error and structurally invalid response', () => {
  for (const f of [null, [], {}, { fetch: { status: 'Error: invalid user' } }]) {
    assert.throws(() => parseSimBrief(f));
  }
});
test('uses official fetch endpoint, safely encodes username, checks HTTP error', async () => {
  let requested;
  const fetcher = async url => { requested = url; return { ok: true, json: async () => fixture() }; };
  await fetchSimBrief({ username: 'name & example', fetcher });
  assert.equal(requested.searchParams.get('username'), 'name & example');
  assert.equal(requested.searchParams.get('json'), '1');
  assert.equal(requested.searchParams.get('client'), 'akiefb');
  await assert.rejects(fetchSimBrief({ pilotId: '123', fetcher: async () => ({ ok: false, status: 400 }) }), /HTTP 400.*generate a flight plan/u);
  await assert.rejects(fetchSimBrief({ pilotId: '123', username: 'someone', fetcher }), /exactly one/u);
});

test('reports an unreadable SimBrief response without exposing the parser error', async () => {
  await assert.rejects(fetchSimBrief({
    pilotId: '123', fetcher: async () => new Response('<html>Unavailable</html>'),
  }), /SimBrief returned an unreadable plan/u);
});

test('ignores empty records in optional SimBrief collections', () => {
  const f = fixture();
  f.navlog.fix = [null, f.navlog.fix];
  f.origin.atis = [null, { network: 'vatsim', message: 'Test ATIS' }];
  f.fuel_extra = { bucket: [null, { label: 'TANKERING', fuel: '500' }] };
  const plan = parseSimBrief(f);
  assert.equal(plan.planned.navlog.length, 1);
  assert.equal(plan.weather[0].atis[0].message, 'Test ATIS');
  assert.equal(plan.planned.fuel.tankering, 500);
});

test('flight import explains malformed replies and preserves JSON error details', async () => {
  await assert.rejects(readFlightReply(new Response('<html>Unavailable</html>', { status: 502 })), /desktop bridge response \(HTTP 502\)/u);
  await assert.rejects(readFlightReply(new Response('', { headers: { 'Content-Type': 'application/json' } })), /desktop bridge response \(HTTP 200\)/u);
  await assert.rejects(readFlightReply(Response.json({ error: 'Generate an OFP first.' }, { status: 400 })), /Generate an OFP first/u);
  assert.deepEqual(await readFlightReply(Response.json({ bridgeId: 'bridge', flight: null })), { bridgeId: 'bridge', flight: null });
  assert.equal(await readFlightReply(Response.json(null), true), null);
});

test('maps OFP briefing data without manufacturing live telemetry', () => {
  const f = fixture();
  f.params.time_generated = '1793678868';
  f.params.airac = '2611';
  f.origin.metar = 'RJTT TEST METAR';
  f.origin.taf = {};
  f.origin.plan_rwy = '34R';
  f.origin.trans_alt = '14000';
  f.destination.trans_level = '6000';
  f.origin.atis = [{ network: 'vatsim', letter: 'C', message: 'RJTT ATIS C', issued: {} }];
  f.general.route_distance = '4931';
  f.general.avg_wind_comp = '103';
  f.navlog.fix.ident = 'TOC';
  f.navlog.fix.oat = '-45';
  f.fuel.avg_fuel_flow = '7224';
  f.weights = { pax_count: '386', oew: '167541', max_tow: '314508' };
  f.fuel.contingency = '3161';
  const p = parseSimBrief(f);
  assert.equal(p.generatedUnix, 1793678868);
  assert.equal(p.flight.departureRunway, '34R');
  assert.equal(p.flight.originTransitionAltitudeFt, 14000);
  assert.equal(p.flight.destinationTransitionLevelFt, 6000);
  assert.equal(p.flight.passengers, 386);
  assert.equal(p.flight.distanceNm, 4931);
  assert.equal(p.flight.averageWindComponentKt, 103);
  assert.equal(p.flight.topOfClimbTemperatureC, -45);
  assert.equal(p.flight.averageFuelFlow, 7224);
  assert.equal(p.planned.weights.operatingEmpty, 167541);
  assert.equal(p.planned.weights.maxTakeoff, 314508);
  assert.equal(p.planned.fuel.contingency, 3161);
  assert.equal(p.weather[0].metar, 'RJTT TEST METAR');
  assert.equal(p.weather[0].taf, null);
  assert.equal(p.weather[0].atis[0].letter, 'C');
  assert.equal(p.weather[0].atis[0].issued, null);
  assert.equal(p.weather[0].atis[0].message, 'RJTT ATIS C');
  assert.equal(p.actual, null);
});

test('keeps an explicitly planned arrival approach, without inferring one from runway equipment', () => {
  const f = fixture();
  f.destination.plan_rwy = '24R';
  f.destination.ils_frequency = '108.50';
  assert.equal(parseSimBrief(f).flight.arrivalApproach, null);
  f.destination.plan_approach = 'ILS Y';
  assert.equal(parseSimBrief(f).flight.arrivalApproach, 'ILS Y');
  assert.equal(parseSimBrief(f).flight.registration, 'B-TEST');
});

test('separates required fuel, tankering and optional extra without double counting', () => {
  const f = fixture();
  f.fuel = { taxi: '1000', min_takeoff: '99000', plan_ramp: '103000', extra_optional: '3000' };
  f.fuel_extra = { bucket: [
    { label: 'TANKERING', fuel: '2000', time: '200' },
    { label: 'EXTRA', fuel: '1000', time: '100' },
  ] };
  f.times = { extrafuel_time: '300', endurance: '10000' };
  const p = parseSimBrief(f);
  const fuel = p.planned.fuel;
  assert.equal(fuel.requirements, 100000);
  assert.equal(fuel.tankering, 2000);
  assert.equal(fuel.discretionaryExtra, 1000);
  assert.equal(fuel.requirements + fuel.tankering + fuel.discretionaryExtra, fuel.ramp);
  assert.equal(p.planned.times.requiredFuelSeconds, 9700);
  assert.equal(p.planned.times.tankeringSeconds, 200);
  assert.equal(p.planned.times.discretionaryExtraSeconds, 100);
  const missing = parseSimBrief(fixture()).planned.fuel;
  assert.equal(missing.requirements, null);
  assert.equal(missing.tankering, null);
  assert.equal(missing.discretionaryExtra, null);
});

test('keeps airport IATA codes independent of ICAO codes', () => {
  const f = fixture();
  assert.equal(parseSimBrief(f).flight.originIata, null);
  f.origin.iata_code = 'hkg';
  f.destination.iata_code = 'jfk';
  const p = parseSimBrief(f);
  assert.equal(p.flight.originIata, 'HKG');
  assert.equal(p.flight.destinationIata, 'JFK');
  assert.equal(p.flight.origin, 'VHHH');
  assert.equal(p.flight.originTimeZone, 'Asia/Hong_Kong');
  assert.equal(p.flight.destinationTimeZone, 'America/New_York');
});

test('separates passenger weight from crew roster count and excludes the dispatcher', () => {
  const f = fixture();
  f.crew = { cpt: 'CAPTAIN', fo: 'FIRST OFFICER', pu: 'PURSER', fa: ['FA ONE', 'FA TWO'], dx: 'DISPATCHER' };
  f.weights = { pax_count: '2', pax_weight: '80', bag_weight: '25', bag_count: '2' };
  const p = parseSimBrief(f);
  assert.equal(p.flight.passengers, 2);
  assert.equal(p.planned.weights.passengers, 160);
  assert.deepEqual(p.crew, { flightDeckCount: 2, cabinCount: 3, totalCount: 5, countSource: 'roster' });
  f.crew = { dx: 'DISPATCHER' };
  assert.equal(parseSimBrief(f).crew.totalCount, null);
  delete f.weights.pax_weight;
  assert.equal(parseSimBrief(f).planned.weights.passengers, null);
});
