import { checklist, item, phase } from './pack.js';

// Enhanced normal checklists. The A320 engines differ, but the checklist revision
// is an operator choice, not a consequence of fitting CEO or NEO engines.
const pins = item('pins', 'Gear pins / covers', 'Removed', 'Account for safety pins and protective covers after the walkaround.');
const fuel = item('fuel', 'Fuel on board', '___ kg / lb', 'Read the indicated quantity and compare with the release in the same units.');
const belts = item('belts', 'Seat belt sign', 'ON', 'Check the cabin sign selection.');
const baro = item('baro', 'Barometric reference', '___', 'Compare both primary references and the standby indication.');
const brake = item('brake', 'Parking brake', '___', 'Confirm the actual brake state with the ground crew.');
const speeds = item('speeds', 'Takeoff speeds / thrust', 'V1 ___ VR ___ V2 ___ / ___',
  'Compare the speeds and thrust selection with the final takeoff calculation.');
const beacon = item('beacon', 'Beacon lights', 'ON', 'Check the beacon selection before pushback or start.');
const ice = item('ice', 'Anti-ice selection', '___', 'State the engine and wing selections for the conditions.');
const rudder = item('rudder', 'Rudder trim', 'Neutral', 'Confirm the trim indication is centered.');
const controls = item('controls', 'Flight controls', 'Checked', 'Verify correct movement and sense on the flight controls page.');
const flaps = item('flaps', 'Takeoff flaps', 'CONF ___', 'Compare the indicated flap configuration with performance data.');
const mode = item('mode', 'Engine mode', '___', 'Read the position of the engine mode selector.');
const runway = item('runway', 'Takeoff runway', '___', 'Compare the clearance, runway markings and navigation display.');
const packs = item('packs', 'Air packs 1 / 2', '___ / ___', 'Check the selected configuration against takeoff performance.');
const minimums = item('minimums', 'Minimums', '___', 'Read the selected minimum and verify the reference against the chart.');
const autobrake = item('braking', 'Autobrake mode', '___', 'Compare the selected mode with the landing assessment.');
const departureChange = phase('departure-change', 'Departure Change', 'After recalculation and rebriefing', [
  item('route', 'Runway / SID', '___ / ___', 'Verify the new runway, departure and first route segment.'),
  flaps, speeds,
  item('altitude', 'FCU altitude', '___', 'Cross-check the selected initial altitude against the clearance.'),
], { badge: 'If Required' });

function takeoffMemo(a380) {
  return item('memo', 'ECAM takeoff memo', 'No blue items', 'Read each applicable line on the simulated ECAM.', {
    subItems: a380
      ? ['Belts ON', 'Cabin checked', 'Spoilers armed', 'Takeoff flaps', 'Brakes RTO', 'Config test']
      : ['Brakes MAX', 'Belts ON', 'Cabin ready if fitted', 'Spoilers armed', 'Takeoff flaps', 'Config normal'],
  });
}

function landingMemo(a380) {
  return item('memo', 'ECAM landing memo', 'No blue items', 'Confirm the indicated landing configuration against the briefing.', {
    subItems: a380
      ? ['Belts ON', 'Cabin checked', 'Gear down', 'Spoilers armed', 'Landing flaps']
      : ['Gear down', 'Belts ON', 'Cabin ready if fitted', 'Spoilers armed', 'Landing flaps'],
  });
}

const wingLights = item('lights', 'Wing lights', 'OFF', 'Check the wing lighting selection.');
const exteriorLights = item('exterior', 'Exterior lighting', 'Set', 'Verify exterior lights for the parking stand.');
const oxygenOff = item('oxygen', 'Crew oxygen supply', 'OFF', 'Check the crew oxygen supply control.');
const emergencyOff = item('lights', 'Emergency lighting', 'OFF', 'Verify the emergency exit light selection.');
const efbsOff = item('efb', 'EFBs', 'OFF', 'Check the installed flight bags.');
const batteriesOff = item('batteries', 'Batteries', 'OFF', 'Confirm shutdown is complete before checking the battery switches.');

function parking(engines, lights) {
  return phase('parking', 'Parking', 'After the parking flow', [
    item('brake', 'Brake or chocks', 'Secured', 'Confirm how the aircraft is secured at the stand.'),
    item('engines', 'Engines', engines, 'Verify all engine master switches and indications.'),
    lights,
    item('pumps', 'Fuel pumps', 'OFF', 'Check the fuel panel after shutdown.'),
  ]);
}

function securing(items) {
  return phase('securing', 'Securing the Aircraft', 'When leaving the flight deck', items);
}

// The two example operators use the same phase sequence but distribute some tasks differently.
function a320(neo) {
  const engines = neo ? 'LEAP-1A or PW1100G' : 'CFM56 or V2500';
  const cabin = neo
    ? item('cabin', 'Cabin report', 'Ready', 'Check the cabin crew readiness report.')
    : item('cabin', 'Cabin', 'Secured / signaled', 'Confirm the cabin is secure or the applicable signal has been given.');
  return checklist({
    id: neo ? 'A320-NEO' : 'A320-CEO', family: neo ? 'Airbus A320neo' : 'Airbus A320ceo',
    source: neo ? 'CPA21 · QRH C3' : 'A320-214 · QTR Rev 40',
    variants: neo ? ['A19N', 'A20N', 'A21N', 'A319neo', 'A320neo', 'A321neo', 'A321LR', 'A321XLR']
      : ['A318', 'A319', 'A320', 'A321', 'A320ceo'],
    oooiPrerequisites: {
      out: ['cockpit-prep', 'before-start'], off: ['after-start', 'taxi', 'line-up'],
      on: ['approach', 'landing'], in: ['after-landing'],
    },
    phases: [
      phase('cockpit-prep', 'Cockpit Preparation', 'After the departure briefing', [
        pins, fuel, belts,
        item('adirs', 'ADIRS selectors', 'NAV', 'Check all three mode selectors and verify the alignment status.'),
        baro,
      ]),
      phase('before-start', 'Before Start', 'Pushback or start clearance received', neo ? [
        item('load', 'Final loadsheet', 'Accepted', 'Compare final weight and balance with the FMGS.'),
        item('harness', 'Harnesses', 'Secure', 'Check the flight deck restraints.'),
        brake, speeds,
        item('doors', 'Windows / doors', 'Closed', 'Check the windows and the ECAM door indications.'),
        beacon,
      ] : [
        brake, speeds,
        item('windows', 'Flight deck windows', 'Closed', 'Check both windows and latches.'),
        beacon,
        item('steering', 'Nose steering disconnect', '___', 'Compare the ECAM steering memo with the towing arrangement.'),
      ]),
      phase('after-start', 'After Start', engines + ' stabilized at idle', [
        ice,
        item('status', 'ECAM status', 'Reviewed', 'Check for restrictions affecting the departure.'),
        ...(neo ? [] : [controls]),
        item('pitch', 'Pitch trim', '___ %', 'Compare the trim wheel setting with the takeoff center of gravity.'),
        rudder,
        item('ground', 'Ground crew', 'Clear', 'Confirm the disconnect signal and steering pin removal.'),
      ]),
      phase('taxi', 'Taxi', 'Once the taxi checks are complete', [
        ...(neo ? [controls] : []), flaps,
        item('radar', 'Weather radar / PWS', 'ON / AUTO', 'Confirm the radar and predictive windshear selections.'),
        mode, takeoffMemo(false),
      ]),
      departureChange,
      phase('line-up', 'Line-Up', 'Cleared onto the runway', [
        ...(neo ? [runway, cabin] : [cabin, runway]),
        item('tcas', 'TCAS mode', '___', 'Verify the traffic advisory mode for departure.'),
        packs,
      ]),
      phase('approach', 'Approach', 'After setting the local pressure reference', [baro, belts, minimums, autobrake, mode]),
      phase('landing', 'Landing', 'Landing configuration established',
        neo ? [landingMemo(false), cabin] : [cabin, landingMemo(false)]),
      phase('after-landing', 'After Landing', 'Clear of the runway', [
        item('radar', 'Weather radar / PWS', 'OFF', 'Confirm the radar and predictive windshear are off.'),
      ]),
      parking('Both OFF', neo ? exteriorLights : wingLights),
      securing(neo ? [oxygenOff, emergencyOff, batteriesOff] : [
        item('brake', 'Parking brake', 'ON', 'Check the parking brake indication.'),
        item('adirs', 'ADIRS selectors', 'OFF', 'Confirm all three selectors are off.'),
        oxygenOff, exteriorLights,
        item('bus', 'Maintenance bus', 'As needed', 'Verify the power arrangement for maintenance.'),
        item('gpu', 'External power', 'As needed', 'Confirm the ground supply arrangement.'),
        item('bleed', 'APU bleed air', 'OFF', 'Check the pneumatic panel.'),
        item('apu', 'APU master', 'OFF', 'Check the APU shutdown selection.'),
        emergencyOff, efbsOff, batteriesOff,
      ]),
    ],
  });
}

export const A320_CEO = a320(false);
export const A320_NEO = a320(true);

export const A380 = checklist({
  id: 'A380', family: 'Airbus A380', source: 'Enhanced ECL', variants: ['A380', 'A388', 'A380-800'],
  oooiPrerequisites: {
    out: ['cockpit-prep', 'before-start'], off: ['after-start', 'taxi', 'line-up'],
    on: ['approach', 'landing'], in: [],
  },
  phases: [
    phase('cockpit-prep', 'Cockpit Preparation', 'After the departure briefing', [pins, fuel, belts, baro]),
    phase('before-start', 'Before Start', 'Pushback or start clearance received', [brake, speeds, beacon]),
    phase('after-start', 'After Start', 'After the engine start flow', [
      ice,
      item('pitch', 'Pitch trim', 'T.O', 'Verify stabilizer trim is in the takeoff position.'),
      rudder,
    ]),
    phase('taxi', 'Taxi', 'Once the taxi checks are complete', [
      controls, flaps,
      item('radar', 'Weather radar', 'ON', 'Check the surveillance radar selection.'),
      takeoffMemo(true),
    ]),
    departureChange,
    phase('line-up', 'Line-Up', 'Cleared onto the runway', [runway, packs]),
    phase('approach', 'Approach', 'Local pressure reference set', [baro, belts, minimums, autobrake]),
    phase('landing', 'Landing', 'Landing configuration and cabin report confirmed', [landingMemo(true)]),
    parking('All four OFF', wingLights), securing([oxygenOff, emergencyOff, efbsOff, batteriesOff]),
  ],
});
