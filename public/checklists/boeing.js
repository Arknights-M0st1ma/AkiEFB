import { checklist, item, phase } from './pack.js';

// Shared challenge/response checks. Each pack defines its phase order and applicable equipment.
const oxygen = item('oxygen', 'Crew oxygen', 'Tested / 100%', 'Check mask test indications and the regulator setting.');
const instruments = item('instruments', 'Instruments', 'HDG ___ / BARO ___', 'Compare headings, barometric settings and altitudes.');
const park = item('park', 'Parking brake', 'Set', 'Confirm brake application and the corresponding indication.');
const cutoff = item('cutoff', 'Fuel controls', 'Cutoff', 'Check each engine fuel control switch.');
const door = item('door', 'Flight deck door', 'Locked', 'Verify the flight deck security indication.');
const windows = item('windows', 'Flight deck windows', 'Locked', 'Check the latches at both stations.');
const signs = item('signs', 'Passenger signs', '___', 'Read the cabin sign selections for departure.');
const mcp = item('mcp', 'MCP', 'V2 ___ / HDG ___ / ALT ___', 'Compare the panel with the departure clearance and takeoff data.');
const speeds = item('speeds', 'Takeoff speeds', 'V1 ___ / VR ___ / V2 ___', 'Cross-check the displayed speeds with the final calculation.');
const cdu = item('cdu', 'CDU setup', 'Complete', 'Verify route and performance entries on the flight management computer.');
const trim = item('trim', 'Pitch / rudder / aileron trim', '___ / 0 / 0', 'Check stabilizer units against takeoff data and confirm lateral trims centered.');
const briefing = item('brief', 'Taxi and departure brief', 'Complete', 'Review the taxi route, runway, departure and threats.');
const ground = item('ground', 'Ramp equipment', 'Clear', 'Confirm tug, tow pin and servicing equipment are clear.');
const controls = item('controls', 'Flight controls', 'Checked', 'Verify movement, direction and return to neutral.');
const recall = item('recall', 'Recall', 'Reviewed', 'Review recalled alerts and account for any remaining indications.');
const ice = item('ice', 'Anti-ice', '___', 'State the actual selections for the conditions.');
const rto = item('rto', 'Autobrake mode', 'RTO', 'Verify the rejected takeoff setting and indications.');
const takeoffFlaps = item('flaps', 'Takeoff flaps', '___ Indicating', 'Compare lever and actual flap position with the takeoff data.');
const gearUp = item('gear', 'Gear lever', 'UP', 'Confirm normal gear retraction indications.');
const gearOff = item('gear', 'Gear / lever', 'Up / OFF', 'Verify retraction and the OFF detent on the three-position lever.');
const flapsUp = item('flaps', 'Flap indication', 'UP', 'Check the lever and retracted indication.');
const landingAltitude = item('pressure', 'Landing altitude', '___ ft', 'Compare the pressurization panel with destination elevation.');
const landingData = item('data', 'Landing data', 'VREF ___ / MIN ___', 'Verify reference speed, minimums and the selected approach.');
const autoBrake = item('brakes', 'Landing autobrake', '___', 'State the selection used in the landing assessment.');
const approachBrief = item('brief', 'Approach brief', 'Complete', 'Review arrival, approach, landing and missed approach.');
const altimeters = item('altimeters', 'Altimeters', '___ Cross-checked', 'Verify the local setting and compare all indications.');
const speedbrake = item('speedbrake', 'Speedbrake lever', 'Armed', 'Check the lever and armed indication.');
const gearDown = item('gear', 'Gear indication', 'Down / locked', 'Verify every landing gear indicates down.');
const landingFlaps = item('flaps', 'Landing flaps', '___ Indicating', 'Read the flap position and compare with the landing data.');
const hydraulic = item('hyd', 'Hydraulic pumps', 'Set', 'Verify the hydraulic configuration for parking.');
const pumps = item('pumps', 'Fuel pumps', 'OFF', 'Check the applicable pump switches and indications.');
const brakeStatus = item('park', 'Parking brake', '___', 'Confirm brake and chock status for the stand.');
const radarOff = item('radar', 'Weather radar', 'OFF', 'Check the radar at both stations.');
const irsOff = item('irs', 'IRS selectors', 'OFF', 'Verify all inertial reference selectors are off.');
const emergencyOff = item('lights', 'Emergency lighting', 'OFF', 'Check the emergency light switch.');
const windowsOff = item('heat', 'Window heating', 'OFF', 'Verify all window heat switches are off.');
const packsOff = item('packs', 'Air packs', 'OFF', 'Confirm the pack selections for an unattended aircraft.');

const normalGates = {
  out: ['preflight', 'before-start'], off: ['before-taxi', 'before-takeoff'],
  on: ['approach', 'landing'], in: ['shutdown'],
};
const approach = phase('approach', 'Approach', 'After setting local pressure', [altimeters]);

function b737(max) {
  const startLevers = item('levers', 'Start levers', 'Cutoff', 'Check both engine start levers in the cutoff detent.');
  const ignition = item('ignition', 'Start switches', 'CONT', 'Verify the ignition selection for the installed start panel.');
  const isolation = item('isolation', 'Bleed isolation valve', 'AUTO', 'Confirm the normal two-engine pneumatic configuration.');
  return checklist({
    id: max ? 'B737-MAX' : 'B737-NG', family: max ? 'Boeing 737 MAX' : 'Boeing 737 NG',
    source: max ? '737-8 · Normal' : '737NG · Normal',
    variants: max ? ['B37M', 'B38M', 'B39M', 'B3XM', '737 MAX 7', '737 MAX 8', '737 MAX 9', '737 MAX 10']
      : ['B736', 'B737', 'B738', 'B739', '737-600', '737-700', '737-800', '737-900ER'],
    oooiPrerequisites: normalGates,
    phases: [
      phase('preflight', 'Preflight', 'After the flight deck preflight flow', [
        item('pins', 'Gear pins / probe covers', 'Removed', 'Check the walkaround report and account for pins and covers.'),
        item('release', 'Dispatch and maintenance', 'Reviewed', 'Verify the aircraft release and any deferred items.'),
        oxygen,
        item('nav', 'NAV transfer / displays', 'Normal / Auto', 'Verify the transfer and display source selections.'),
        item('heat', 'Window heating', 'ON', 'Check all four heat selections.'),
        item('pressure', 'Pressurization mode', 'AUTO', 'Confirm the mode selector and flight and landing altitude windows.'),
        instruments, park, startLevers,
      ]),
      phase('before-start', 'Before Start', 'After final load and departure setup', [
        door,
        item('fuel', 'Fuel / pumps', '___ / ON', 'Check the indicated amount and applicable pumps against the load.'),
        signs, windows, mcp, speeds, cdu,
        item('trim', 'Rudder / aileron trims', 'Free / Zero', 'Check freedom of movement and centered indications.'),
        briefing,
        item('beacon', 'Anti-collision light', 'ON', 'Confirm the beacon is selected before pushback or start.', {
          section: 'below-line', dividerLabel: 'When cleared for start',
        }),
      ]),
      phase('before-taxi', 'Before Taxi', max ? 'After both LEAP-1B engines stabilize' : 'After both CFM56 engines stabilize', [
        item('gen', 'Engine generators', 'Online', 'Check both transfer buses are powered from their engine generators.'),
        item('probe', 'Probe heating', max ? 'Lights out' : 'ON / AUTO', 'Verify heat operation and annunciators for the fitted panel.'),
        ice, isolation, ignition, recall, rto,
        item('levers', 'Start levers', 'Idle detents', 'Verify both levers and stable idle indications.'),
        controls, ground,
      ]),
      phase('before-takeoff', 'Before Takeoff', 'At the departure runway', [
        item('flaps', 'Takeoff flaps', '___ / Green', 'Confirm the selected setting and leading edge indication.'),
        item('trim', 'Stabilizer trim', '___ units', 'Compare the trim indicator with the final takeoff data.'),
      ]),
      phase('after-takeoff', 'After Takeoff', 'After flap retraction', [
        item('bleeds', 'Engine bleed air', 'ON', 'Check both bleed switches after any modified takeoff configuration.'),
        ...(max ? [isolation] : []),
        item('packs', 'Air packs', 'AUTO', 'Confirm both pack switches are in their normal flight position.'),
        max ? gearUp : gearOff,
        item('flaps', 'Flaps / LE lights', 'UP / Out', 'Check retraction and absence of leading edge transit or extended lights.'),
      ]),
      phase('descent', 'Descent', 'After descent preparation', [landingAltitude, recall, autoBrake, landingData, approachBrief]),
      approach,
      phase('landing', 'Landing', 'When configured for landing', [
        ignition, speedbrake, gearDown,
        item('flaps', 'Landing flaps', '___ / Green', 'Check the flap gauge and leading edge indication.'),
      ]),
      phase('shutdown', 'Shutdown', 'After both engines have shut down', [
        pumps,
        item('probe', 'Probe heating', max ? 'AUTO' : 'OFF / AUTO', 'Check the ground position for the fitted probe heat panel.'),
        hydraulic, flapsUp, brakeStatus, startLevers, radarOff,
      ]),
      phase('secure', 'Secure', 'When leaving the aircraft', [irsOff, emergencyOff, windowsOff, packsOff]),
    ],
  });
}

export const B737_NG = b737(false);
export const B737_MAX = b737(true);

// Chapter NC layouts for the 747-400 and 767. Freighter checks include the
// applicable main-deck door checks from the normal before-start procedure.
const freightDoors = [
  item('side', 'Main deck cargo door', 'Closed / locked', 'Confirm the side cargo door and access panels are secured.'),
  item('nose', 'Nose door if fitted', 'Latched / locked', 'Confirm the latch panel report on aircraft with a nose cargo door.'),
];
const extraCrew = item('crew', 'Supernumerary signs', '___', 'Verify sign selection for the additional crew seating area.');

function classicWidebody({ id, family, source, variants }) {
  const is767 = id === 'B767';
  const freighter = id === 'B744F';
  return checklist({
    id, family, source, variants, oooiPrerequisites: normalGates,
    phases: [
      phase('preflight', 'Preflight', 'Preflight flow complete', [oxygen, instruments, park, cutoff]),
      phase('before-start', 'Before Start', 'When ready for pushback or start', [
        freighter ? item('door', 'Flight deck door if fitted', 'Secured', 'Check the applicable door security configuration.') : door,
        ...(freighter ? [extraCrew, ...freightDoors] : [signs]),
        ...(is767 ? [windows] : []),
        mcp, speeds, cdu, trim, briefing,
        is767 ? item('beacon', 'Red anti-collision light', 'ON', 'Confirm the red beacon selection.')
          : item('beacon', 'Beacon switch', 'BOTH', 'Check the beacon switch position.'),
      ]),
      phase('before-taxi', 'Before Taxi', 'After the engine start flow', [
        ice,
        ...(is767 ? [item('isolation', 'L / R duct isolation', 'OFF', 'Confirm both isolation switches for normal two-engine operation.')] : []),
        recall, rto, controls, ground,
      ]),
      phase('before-takeoff', 'Before Takeoff', 'At the departure runway', [takeoffFlaps]),
      phase('after-takeoff', 'After Takeoff', 'After flap retraction', [
        is767 ? item('gear', 'Gear / lever', 'Up / OFF if fitted', 'Verify the gear indications and the applicable lever position.') : gearOff,
        flapsUp,
      ]),
      phase('descent', 'Descent', 'After descent preparation', [
        ...(is767 ? [landingAltitude] : []), recall, autoBrake, landingData, approachBrief,
      ]),
      approach,
      phase('landing', 'Landing', 'When configured for landing', [speedbrake, gearDown, landingFlaps]),
      phase('shutdown', 'Shutdown', 'After the shutdown flow', [hydraulic, pumps, flapsUp, brakeStatus, cutoff, radarOff]),
      phase('secure', 'Secure', 'When leaving the aircraft', [
        irsOff, emergencyOff, ...(is767 ? [windowsOff] : []), packsOff,
      ]),
    ],
  });
}

export const B744 = classicWidebody({
  id: 'B744', family: 'Boeing 747-400 Passenger', source: '747-400 · NC',
  variants: ['B744', '747-400', '747-400ER'],
});
export const B744F = classicWidebody({
  id: 'B744F', family: 'Boeing 747-400 Freighter', source: '747-400F · NC',
  variants: ['B744F', '747-400F', '747-400ERF', '747-400BCF', '747-400BDSF'],
});
export const B767 = classicWidebody({
  id: 'B767', family: 'Boeing 767', source: '767-300 · NC',
  variants: ['B762', 'B763', 'B764', '767-200', '767-300', '767-300ER', '767-400ER'],
});

// 747-8 POM 5.11 uses After Start and After Landing. The lower recirculation
// controls are passenger-only. Include the freighter door verification from 5.3.
function b748(freighter) {
  const cabin = freighter ? 'Supernumeraries' : 'Cabin crew';
  return checklist({
    id: freighter ? 'B748F' : 'B748', family: freighter ? 'Boeing 747-8 Freighter' : 'Boeing 747-8 Passenger',
    source: '747-8 · POM', variants: freighter ? ['B748F', '747-8F'] : ['B748', 'B748I', '747-8', '747-8I'],
    oooiPrerequisites: {
      out: ['preflight', 'before-start'], off: ['after-start', 'before-takeoff'],
      on: ['approach', 'before-landing'], in: ['after-landing'],
    },
    phases: [
      phase('preflight', 'Preflight', 'After the flight deck setup', [
        item('security', 'Security inspection', 'Complete', 'Verify the required checks for this departure.'),
        oxygen,
        item('fms', 'FMS setup', 'Verified', 'Review the route, weights, speeds and performance entries on the CDU.'),
        item('panel', 'Instruments / MCP', 'Set', 'Cross-check heading, altitude, pressure references and guidance selections.'),
        item('fuel', 'Fuel on board', '___ / Diff ___', 'Compare indicated and planned fuel in the same units.'),
        park, cutoff,
        item('belts', freighter ? 'Supernumerary belts' : 'Seat belt sign', 'ON', 'Check the sign for the occupied seating area.'),
        rto,
        item('pins', 'Gear pins', 'Accounted for', 'Verify the pins are on board after the walkaround.'),
        briefing,
      ]),
      phase('before-start', 'Before Start', 'Ready for pushback or start', [
        ...(freighter ? [
          item('doors', 'Exterior doors', 'Closed', 'Check the EICAS door indications and upper deck access.'),
          ...freightDoors,
        ] : [item('doors', 'Cabin doors / slides', 'Closed / Auto', 'Check the door synoptic and cabin report.')]),
        item('hyd', 'Demand pumps 4 / 1', 'AUX / AUX for pushback', 'Confirm the hydraulic selections for the planned start and pushback.'),
        item('fuel', 'Fuel panel', 'Set', 'Verify the pump and crossfeed configuration for the fuel distribution.'),
        ...(freighter ? [] : [item('recirc', 'Lower recirculation', 'OFF', 'Check the lower recirculation fan selection for start.')]),
        item('packs', 'Packs for start', 'Two or all OFF', 'Verify the required pneumatic start configuration.'),
        item('status', 'EICAS status', 'Reviewed', 'Account for status messages before starting.'),
        item('engines', 'Engine indications', 'Checked', 'Verify the indications for all four engines.'),
        item('beacon', 'Beacons', 'BOTH', 'Check the beacon selector.'),
        item('xpdr', 'Transponder mode', 'XPNDR', 'Check the transponder code and the applicable ground mode.'),
      ]),
      phase('after-start', 'After Start', 'After the normal engine start flow', [
        item('apu', 'APU', 'OFF', 'Check the APU after generator transfer.'),
        item('hyd', 'Hydraulic demand pumps', 'AUTO', 'Confirm normal automatic pump selection.'),
        item('ice', 'Engine anti-ice', '___', 'Check the four engine selections for the conditions.'),
        ...(freighter ? [] : [item('recirc', 'Lower recirculation', 'ON', 'Check the lower fans after engine start.')]),
        item('packs', 'Air packs', 'ON', 'Verify all three pack selections for normal taxi.'),
        recall, trim, takeoffFlaps, controls, ground,
      ]),
      phase('before-takeoff', 'Before Takeoff', 'At runway entry', [
        item('cabin', cabin, freighter ? 'Secured' : 'Report received', 'Confirm readiness of everyone on board.'),
        item('strobes', 'Strobes', 'ON', 'Verify the runway entry lighting.'),
        item('radar', 'Weather radar', 'ON', 'Verify the departure radar configuration.'),
        takeoffFlaps,
        item('tcas', 'TCAS mode', 'TA/RA', 'Confirm the departure surveillance selection.'),
      ]),
      phase('after-takeoff', 'After Takeoff', 'Aircraft clean', [gearUp, flapsUp]),
      phase('descent', 'Descent', 'After landing preparations', [
        recall,
        item('notes', 'Notes', 'Reviewed', 'Check outstanding items that affect the arrival.'),
        landingData, autoBrake, approachBrief,
        item('cabin', cabin, 'Advised', 'Confirm the arrival advisory has been passed to those on board.'),
      ]),
      phase('approach', 'Approach', 'During approach setup', [
        item('lights', 'Landing / turnoff / taxi lights', 'ON', 'Confirm the approach lighting configuration.'),
        item('belts', 'Seat belt sign', 'ON', 'Confirm the sign for the occupied seating area.'),
        altimeters,
      ]),
      phase('before-landing', 'Before Landing', 'Final landing configuration', [speedbrake, gearDown, landingFlaps]),
      phase('after-landing', 'After Landing', 'Clear of the runway', [radarOff, flapsUp]),
      phase('shutdown', 'Shutdown', 'At the stand', [
        park, hydraulic, cutoff,
        item('belts', 'Seat belt sign', 'OFF', 'Check the sign after the aircraft is secured.'),
        pumps,
        item('beacon', 'Beacons', 'OFF', 'Verify the beacon selection after engine shutdown.'),
        item('status', 'EICAS status', 'Reviewed', 'Review messages for the technical log.'),
        item('xpdr', 'Transponder mode', 'STBY', 'Verify the stand selection.'),
        irsOff,
      ]),
      phase('secure', 'Secure', 'When leaving the aircraft', [emergencyOff, packsOff]),
    ],
  });
}

export const B748 = b748(false);
export const B748F = b748(true);
