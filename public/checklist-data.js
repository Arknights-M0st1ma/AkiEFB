// Structured QRH / Normal Checklist data registry, OOOI prerequisite verification,
// and pure manual progression state machine.
import { A220 } from './checklists/a220.js';
import { A320_CEO, A320_NEO, A380 } from './checklists/airbus.js';
import { B737_NG, B737_MAX, B744, B744F, B748, B748F, B767 } from './checklists/boeing.js';

const A330_CHECKLIST = Object.freeze({
  id: 'A330',
  family: 'Airbus A330',
  label: 'A330 Family',
  source: 'A330 SOP · Appendix J',
  variants: Object.freeze([
    'A330', 'A332', 'A333', 'A338', 'A339', 'A33F',
    'A330-200', 'A330-300', 'A330-800', 'A330-900', 'A330-200F',
  ]),
  phases: Object.freeze([
    {
      id: 'before-start',
      title: 'Before Start',
      trigger: 'Takeoff briefing completed',
      belowLineTrigger: 'Pushback or start clearance received',
      items: [
        {
          id: 'bs-cockpit-prep',
          challenge: 'Cockpit Prep',
          response: 'Completed',
          note: 'Verify all white lights on the overhead panel are extinguished.',
        },
        {
          id: 'bs-gear-pins',
          challenge: 'Gear Pins and Covers',
          response: 'Removed',
          note: 'Confirm landing gear safety pins and covers were removed during the walkaround.',
        },
        {
          id: 'bs-signs',
          challenge: 'Signs',
          response: 'ON / AUTO',
          note: 'Verify SEAT BELTS ON and NO SMOKING AUTO on the overhead SIGNS panel and confirm on ECAM.',
        },
        {
          id: 'bs-adirs',
          challenge: 'ADIRS',
          response: 'NAV',
          note: 'Verify ADIRS is set to NAV mode on the MCDU.',
        },
        {
          id: 'bs-fuel-qty',
          challenge: 'Fuel Quantity',
          response: '___ kg',
          note: 'Check FOB and fuel distribution on the SD FUEL page (including abnormal or residual trim tank fuel) against the flight plan.',
        },
        {
          id: 'bs-to-data',
          challenge: 'T.O Weight / Data',
          response: 'Confirmed / Set',
          note: 'Cross-check ECAM gross weight against the flight plan and verify takeoff data on the FMS PERF page.',
        },
        {
          id: 'bs-baro-ref',
          challenge: 'Baro Ref',
          response: '___ Set',
          note: 'Check PFD and standby instrument barometric references and verify QNH (or QFE) is set.',
        },
        {
          id: 'bs-ped',
          challenge: 'Portable Electronic Devices',
          response: 'Flight Mode',
          section: 'below-line',
          dividerLabel: 'Below the Line · Pushback or start clearance received',
          note: 'Confirm all portable electronic devices are switched to flight mode or powered off.',
        },
        {
          id: 'bs-transponder',
          challenge: 'Transponder',
          response: 'AUTO',
          note: 'Verify transponder is set to AUTO, ALT RPTG is ON, and squawk code matches ATC clearance (2000 if unassigned).',
        },
        {
          id: 'bs-windows-doors',
          challenge: 'Windows / Doors',
          response: 'Closed',
          note: 'Push cockpit side window handles forward to confirm locked closed and verify cabin doors are closed and armed as required on ECAM.',
        },
        {
          id: 'bs-beacon',
          challenge: 'Beacon',
          response: 'ON',
          note: 'Verify BEACON light switch is ON on the overhead EXT LT panel.',
        },
        {
          id: 'bs-thrust-levers',
          challenge: 'Thrust Levers',
          response: 'IDLE',
          note: 'Pull both thrust levers fully aft to confirm the IDLE detent.',
        },
        {
          id: 'bs-parking-brake',
          challenge: 'Parking Brake',
          response: 'As Required',
          note: 'Set parking brake ON (brake pressure normal) or OFF (brake pressure zero) as required for pushback or start.',
        },
      ],
    },
    {
      id: 'after-start',
      title: 'After Start',
      trigger: 'After Start procedure completed',
      reminder: 'Complete flight controls check',
      items: [
        {
          id: 'as-anti-ice',
          challenge: 'Anti-Ice',
          response: 'As Required',
          note: 'Set ENG 1(2) and WING ANTI ICE pushbuttons ON as required for takeoff and confirm on ECAM, otherwise confirm OFF.',
        },
        {
          id: 'as-ecam-status',
          challenge: 'ECAM Status',
          response: 'Checked',
          note: 'Verify no STS reminder is displayed on the E/WD.',
        },
        {
          id: 'as-pitch-trim',
          challenge: 'Pitch Trim',
          response: '___ Checked',
          note: 'Verify pitch trim on SD F/CTL matches FMS PERF and confirm the trim wheel CG matches takeoff CG.',
        },
        {
          id: 'as-rudder-trim',
          challenge: 'Rudder Trim',
          response: 'Neutral',
          note: 'Check rudder trim indication is neutral within ±0.6° tolerance.',
        },
      ],
    },
    {
      id: 'before-takeoff',
      title: 'Before Takeoff',
      trigger: 'After T.O CONFIG pushbutton pressed',
      belowLineTrigger: 'Line-up clearance received & Before Takeoff procedure completed',
      items: [
        {
          id: 'bto-flt-ctrls',
          challenge: 'Flight Controls',
          response: 'Checked',
          note: 'Confirm full and free flight controls check has been completed.',
        },
        {
          id: 'bto-flt-inst',
          challenge: 'Flight Instruments',
          response: 'Checked',
          note: 'Verify PFD (FD on, speed, initial altitude, heading, FMA modes) and ND (SID) match the departure clearance.',
        },
        {
          id: 'bto-briefing',
          challenge: 'Briefing',
          response: 'Confirmed',
          note: 'Review any changes since the gate takeoff briefing and confirm associated threats and mitigations.',
        },
        {
          id: 'bto-flaps',
          challenge: 'Flap Setting',
          response: 'Conf ___',
          note: 'Compare flap configuration on ECAM against FMS PERF and verify takeoff flap setting.',
        },
        {
          id: 'bto-vspeeds',
          challenge: 'V1, VR, V2 / FLEX Temp',
          response: '___',
          note: 'Cross-check V1, VR, V2 and thrust setting on FMS PERF against V1 and V2 bugs on PFD.',
        },
        {
          id: 'bto-transponder',
          challenge: 'Transponder',
          response: 'Set',
          note: 'Verify the transponder squawk code on the ATC panel matches ATC clearance.',
        },
        {
          id: 'bto-radar-pws',
          challenge: 'Radar / Predictive Windshear',
          response: 'ON / AUTO',
          note: 'Verify weather radar is ON and predictive windshear (PWS) is AUTO on the pedestal, confirmed on ND.',
        },
        {
          id: 'bto-ecam-memo',
          challenge: 'ECAM Memo',
          response: 'T.O NO BLUE',
          subItems: ['Signs On', 'T.O Flaps', 'Cabin Ready', 'Autobrake Max', 'Spoilers Arm', 'T.O Config Normal'],
          note: 'Verify the ECAM T.O memo shows no remaining blue items.',
        },
        {
          id: 'bto-rwy-sid',
          challenge: 'Takeoff Runway / SID',
          response: 'Confirmed',
          section: 'below-line',
          dividerLabel: 'Below the Line · Line-up clearance received & Before Takeoff procedure completed',
          note: 'Confirm takeoff runway (visual markings vs ATC vs FMS) and SID (ATC vs FMS) match.',
        },
        {
          id: 'bto-cabin',
          challenge: 'Cabin Crew',
          response: 'Advised',
          note: 'Confirm cabin crew has been advised and cabin ready report received.',
        },
        {
          id: 'bto-tcas',
          challenge: 'TCAS',
          response: 'TA or TA/RA',
          note: 'Verify TCAS mode selector is set to TA/RA or TA as appropriate.',
        },
        {
          id: 'bto-eng-mode',
          challenge: 'Engine Mode Selector',
          response: 'As Required',
          note: 'Check engine mode selector is in NORM or IGN as required and confirm on ECAM.',
        },
        {
          id: 'bto-packs',
          challenge: 'Packs',
          response: 'As Required',
          note: 'Verify overhead AIR panel PACK 1, PACK 2, and APU BLEED pushbuttons are configured for takeoff.',
        },
        {
          id: 'bto-brake-fans',
          challenge: 'Brake Fans',
          response: 'OFF',
          note: 'Verify the BRK FAN pushbutton light on the center instrument panel is extinguished.',
        },
      ],
    },
    {
      id: 'departure-change',
      title: 'Departure Change',
      badge: 'If Required',
      trigger: 'Takeoff runway or SID changed',
      items: [
        {
          id: 'dc-rwy-sid',
          challenge: 'Takeoff Runway / SID',
          response: 'Confirmed',
          note: 'Verify updated takeoff runway, T.O SHIFT (if applicable), and SID in the FMS.',
        },
        {
          id: 'dc-flaps',
          challenge: 'Flap Setting',
          response: 'Conf ___',
          note: 'Compare updated flap configuration on ECAM against FMS PERF.',
        },
        {
          id: 'dc-vspeeds',
          challenge: 'V1, VR, V2 / FLEX Temp',
          response: '___',
          note: 'Cross-check updated V1, VR, V2 and thrust setting on FMS PERF against V1 and V2 on PFD.',
        },
        {
          id: 'dc-fcu-alt',
          challenge: 'FCU Altitude',
          response: 'Set',
          note: 'Check selected initial climb altitude on the glareshield FCU and confirm on flight displays.',
        },
      ],
    },
    {
      id: 'after-takeoff-climb',
      title: 'After Takeoff / Climb',
      trigger: 'After Takeoff procedure completed',
      belowLineTrigger: 'Baro reference switched to STD',
      items: [
        {
          id: 'atc-gear',
          challenge: 'Landing Gear',
          response: 'UP',
          note: 'Verify the landing gear lever on the center instrument panel is in the UP position.',
        },
        {
          id: 'atc-flaps',
          challenge: 'Flaps',
          response: 'Retracted',
          note: 'Verify on ECAM that flaps and slats are fully retracted (green).',
        },
        {
          id: 'atc-packs',
          challenge: 'Packs',
          response: 'ON',
          note: 'Verify overhead AIR panel PACK 1 and PACK 2 white OFF lights are extinguished.',
        },
        {
          id: 'atc-emerg-freq',
          challenge: 'Emergency Frequency',
          response: 'Set / Monitored',
          note: 'Check VHF 2 active frequency is tuned to 121.5 MHz at an audible volume.',
        },
        {
          id: 'atc-baro-ref',
          challenge: 'Baro Ref',
          response: 'STD Set',
          section: 'below-line',
          dividerLabel: 'Below the Line · Baro reference switched to STD',
          note: 'Verify PFD and standby instrument barometric references are set to STD.',
        },
      ],
    },
    {
      id: 'approach',
      title: 'Approach',
      trigger: 'Baro reference switched to QNH / QFE',
      items: [
        {
          id: 'app-briefing',
          challenge: 'Briefing',
          response: 'Confirmed',
          note: 'Review any changes since the descent preparation approach briefing and confirm threats and mitigations.',
        },
        {
          id: 'app-ecam-status',
          challenge: 'ECAM Status',
          response: 'Checked',
          note: 'Check E/WD for any STS reminder; if present, verify required ECAM actions are complete and assess inoperative systems impact.',
        },
        {
          id: 'app-rwy-star',
          challenge: 'Landing Runway / STAR',
          response: 'Confirmed',
          note: 'Confirm landing runway and STAR match between ATC clearance and FMS.',
        },
        {
          id: 'app-seat-belts',
          challenge: 'Seat Belts',
          response: 'ON',
          note: 'Verify overhead SIGNS panel SEAT BELTS switch is ON and confirm on ECAM.',
        },
        {
          id: 'app-baro-ref',
          challenge: 'Baro Ref',
          response: '___ Set',
          note: 'Check PFD and standby instrument barometric references and verify QNH (or QFE) is set.',
        },
        {
          id: 'app-minimums',
          challenge: 'Minimums',
          response: '___ Set',
          note: 'Verify approach minimums (BARO or RADIO) displayed on the FMA.',
        },
        {
          id: 'app-eng-mode',
          challenge: 'Engine Mode Selector',
          response: 'As Required',
          note: 'Verify engine mode selector is in NORM or IGN as required and confirm on ECAM.',
        },
      ],
    },
    {
      id: 'landing',
      title: 'Landing',
      trigger: 'Landing configuration established',
      items: [
        {
          id: 'ldg-cabin',
          challenge: 'Cabin Crew',
          response: 'Advised',
          note: 'Confirm cabin crew has been advised for landing.',
        },
        {
          id: 'ldg-athr',
          challenge: 'A/THR',
          response: 'Speed / OFF',
          note: 'Check FMA column 1 and verify A/THR is in SPEED mode or OFF.',
        },
        {
          id: 'ldg-autobrake',
          challenge: 'Autobrake',
          response: 'As Required',
          note: 'Verify AUTO/BRK selection (LOW, MED, or OFF) on the center panel and confirm on the SD WHEEL page.',
        },
        {
          id: 'ldg-ga-alt',
          challenge: 'Go-Around Altitude',
          response: 'Set',
          note: 'Verify go-around altitude is set on the glareshield FCU and confirmed on PFD.',
        },
        {
          id: 'ldg-ecam-memo',
          challenge: 'ECAM Memo',
          response: 'LDG NO BLUE',
          subItems: ['Signs On', 'LDG Flaps', 'Cabin Ready', 'Spoilers Arm', 'LDG Gear Down'],
          note: 'Verify all five landing memo items are green with no blue items remaining (check items directly if memo is not yet displayed).',
        },
      ],
    },
    {
      id: 'after-landing',
      title: 'After Landing',
      trigger: 'After Landing procedure completed',
      items: [
        {
          id: 'al-spoilers',
          challenge: 'Spoilers',
          response: 'Disarmed',
          note: 'Verify ground spoilers are disarmed on the pedestal and confirm on the SD WHEEL page.',
        },
        {
          id: 'al-flaps',
          challenge: 'Flaps',
          response: 'Retracted',
          note: 'Verify on ECAM that flaps and slats are fully retracted (green).',
        },
        {
          id: 'al-apu',
          challenge: 'APU',
          response: 'Start',
          note: 'Verify overhead APU START pushbutton is ON or AVAIL and confirm on ECAM.',
        },
        {
          id: 'al-radar-pws',
          challenge: 'Radar / Predictive Windshear',
          response: 'OFF',
          note: 'Verify weather radar and predictive windshear (PWS) are OFF on the pedestal and confirm on ECAM.',
        },
      ],
    },
    {
      id: 'parking',
      title: 'Parking',
      trigger: 'Parking procedure completed',
      items: [
        {
          id: 'pk-apu-bleed',
          challenge: 'APU Bleed',
          response: 'ON',
          note: 'Verify overhead AIR panel APU BLEED pushbutton is ON.',
        },
        {
          id: 'pk-engines',
          challenge: 'Engines',
          response: 'OFF',
          note: 'Verify both engine master switches are OFF and monitor E/WD parameters.',
        },
        {
          id: 'pk-seat-belts',
          challenge: 'Seat Belts',
          response: 'OFF',
          note: 'Verify overhead SIGNS panel SEAT BELTS switch is OFF and confirm on ECAM.',
        },
        {
          id: 'pk-ext-lights',
          challenge: 'Exterior Lights',
          response: 'As Required',
          note: 'Verify EXT LT panel: STROBE AUTO, NAV & LOGO 1 or 2, and all other exterior lights OFF.',
        },
        {
          id: 'pk-fuel-pumps',
          challenge: 'Fuel Pumps',
          response: 'OFF',
          note: 'Verify all fuel pump pushbuttons on the overhead FUEL panel are OFF.',
        },
        {
          id: 'pk-transponder',
          challenge: 'Transponder',
          response: 'STBY',
          note: 'Verify the transponder on the ATC panel is set to STBY.',
        },
        {
          id: 'pk-park-brk-chocks',
          challenge: 'Parking Brake and Chocks',
          response: 'As Required',
          note: 'Verify parking brake ON (normal pressure) or OFF (zero pressure) as required and confirm wheel chocks status.',
        },
      ],
    },
    {
      id: 'securing',
      title: 'Securing the Aircraft',
      trigger: 'Last passenger disembarked, aircraft left unattended',
      reminder: 'Consider cold weather soak — confirm OUTR TK XFR in AUTO (FCOM Cold Soak)',
      items: [
        {
          id: 'sec-adirs',
          challenge: 'ADIRS',
          response: 'OFF',
          note: 'Verify all three overhead ADIRS rotary selectors are OFF.',
        },
        {
          id: 'sec-oxygen',
          challenge: 'Oxygen',
          response: 'OFF',
          note: 'Verify overhead OXYGEN panel CREW SUPPLY pushbutton is OFF and confirm on ECAM.',
        },
        {
          id: 'sec-apu-bleed',
          challenge: 'APU Bleed',
          response: 'OFF',
          note: 'Verify overhead AIR panel APU BLEED pushbutton is OFF and confirm on ECAM.',
        },
        {
          id: 'sec-emer-exit',
          challenge: 'Emergency Exit Lights',
          response: 'OFF',
          note: 'Verify overhead SIGNS panel EMER EXIT LT switch is OFF and confirm on ECAM.',
        },
        {
          id: 'sec-signs',
          challenge: 'Signs',
          response: 'OFF',
          note: 'Verify overhead SIGNS panel SEAT BELTS and NO SMOKING switches are OFF and confirm on ECAM.',
        },
        {
          id: 'sec-apu-bat',
          challenge: 'APU and Batteries',
          response: 'OFF',
          note: 'Verify APU MASTER is OFF and overhead ELEC panel BAT 1, BAT 2, and APU BAT are OFF (confirm APU FLAP fully closed before turning off APU BAT).',
        },
      ],
    },
  ]),
});

// Extracted from CES A350 FCOM (PRO-NOR-C-L, pages 6380-6386): Classic A350 ECL (B-304D..B-324W).
const A350_CHECKLIST = Object.freeze({
  id: 'A350',
  familyGroup: 'A350',
  family: 'Airbus A350',
  label: 'A350 Family',
  source: 'A350 FCOM · PRO-NOR-C-L',
  variants: Object.freeze([
    'A350', 'A359', 'A35K', 'A35F',
    'A350-900', 'A350-1000', 'A350-941', 'A350-1041', 'A350F',
  ]),
  phases: Object.freeze([
    {
      id: 'before-start',
      title: 'Before Start',
      trigger: 'Cockpit preparation completed',
      belowLineTrigger: 'Pushback or start clearance received',
      items: [
        {
          id: 'a350-bs-cockpit-prep',
          challenge: 'Cockpit Prep',
          response: 'Completed',
          note: 'Confirm cockpit preparation is completed and overhead lights are normal.',
        },
        {
          id: 'a350-bs-gear-pins',
          challenge: 'Gear Pins and Covers',
          response: 'Removed',
          note: 'Confirm landing gear safety pins and covers have been removed.',
        },
        {
          id: 'a350-bs-fuel-qty',
          challenge: 'Fuel Quantity',
          response: 'Checked',
          note: 'Verify fuel quantity and distribution against the operational flight plan.',
        },
        {
          id: 'a350-bs-to-data',
          challenge: 'T.O Data',
          response: 'Set',
          note: 'Confirm takeoff weights, speeds, and performance data are set in the FMS.',
        },
        {
          id: 'a350-bs-baro-ref',
          challenge: 'Baro Ref',
          response: '___ Set',
          note: 'Cross-check PFD and standby instrument barometric references against current QNH.',
        },
        {
          id: 'a350-bs-seat-belts',
          challenge: 'Seat Belts',
          response: 'ON',
          note: 'Verify overhead SEAT BELTS switch is ON.',
        },
        {
          id: 'a350-bs-adirs',
          challenge: 'ADIRS',
          response: 'NAV',
          note: 'Verify all three ADIRS selectors are in NAV mode.',
        },
        {
          id: 'a350-bs-doors',
          challenge: 'Doors',
          response: 'Closed',
          section: 'below-line',
          dividerLabel: 'Below the Line · Pushback or start clearance received',
          note: 'Confirm all cabin and cargo doors are closed on the SD DOOR page.',
        },
        {
          id: 'a350-bs-parking-brake',
          challenge: 'Parking Brake',
          response: 'As Required',
          note: 'Set parking brake ON or OFF as required for pushback or engine start.',
        },
        {
          id: 'a350-bs-beacon',
          challenge: 'Beacon',
          response: 'ON',
          note: 'Verify BEACON exterior light switch is ON.',
        },
      ],
    },
    {
      id: 'after-start',
      title: 'After Start',
      trigger: 'After Start procedure completed',
      items: [
        {
          id: 'a350-as-anti-ice',
          challenge: 'Anti-Ice',
          response: 'As Required',
          note: 'Set engine and wing anti-ice pushbuttons ON as required, otherwise confirm OFF.',
        },
        {
          id: 'a350-as-ecam-status',
          challenge: 'ECAM Status',
          response: 'Normal / Checked',
          note: 'Verify ECAM status is normal, or review any status messages if displayed.',
        },
        {
          id: 'a350-as-pitch-trim',
          challenge: 'Pitch Trim',
          response: 'T.O',
          note: 'Confirm takeoff pitch trim is set within the takeoff range.',
        },
        {
          id: 'a350-as-rudder-trim',
          challenge: 'Rudder Trim',
          response: 'Neutral',
          note: 'Verify rudder trim is neutral (within ±0.35° green indication).',
        },
      ],
    },
    {
      id: 'before-takeoff',
      title: 'Before Takeoff',
      trigger: 'Before Takeoff procedure completed',
      belowLineTrigger: 'Line-up clearance received',
      items: [
        {
          id: 'a350-bto-fctl',
          challenge: 'F/CTL',
          response: 'Checked',
          note: 'Confirm full and free flight controls check has been completed.',
        },
        {
          id: 'a350-bto-flt-inst',
          challenge: 'Flight Instruments',
          response: 'Checked',
          note: 'Cross-check PFD and ND flight instruments against the departure clearance.',
        },
        {
          id: 'a350-bto-briefing',
          challenge: 'Briefing',
          response: 'Confirmed',
          note: 'Confirm departure briefing and any changes since the gate briefing.',
        },
        {
          id: 'a350-bto-flaps',
          challenge: 'Flaps Setting',
          response: 'Conf ___',
          note: 'Verify flap configuration matches takeoff performance data.',
        },
        {
          id: 'a350-bto-vspeeds',
          challenge: 'V1 / VR / V2 / Thrust Rating',
          response: 'Checked',
          note: 'Cross-check V1, VR, V2, and takeoff thrust rating on FMS and PFD.',
        },
        {
          id: 'a350-bto-transponder',
          challenge: 'Transponder',
          response: '___ Set',
          note: 'Verify ATC transponder mode and assigned squawk code are set.',
        },
        {
          id: 'a350-bto-ecam-memo',
          challenge: 'T.O Memo',
          response: 'T.O NO BLUE',
          subItems: ['Seat Belts On', 'Cabin Ready', 'Ground Spoilers Arm', 'Flaps T.O', 'Auto Brk RTO', 'T.O Config Normal'],
          note: 'Verify all six takeoff memo items are green with no blue items remaining.',
        },
        {
          id: 'a350-bto-rwy',
          challenge: 'Takeoff Runway',
          response: '___ Confirmed',
          section: 'below-line',
          dividerLabel: 'Below the Line · Line-up clearance received',
          note: 'Confirm aligned runway matches ATC clearance and FMS departure runway.',
        },
        {
          id: 'a350-bto-cabin',
          challenge: 'Cabin Crew',
          response: 'Advised',
          note: 'Confirm cabin crew has been advised for takeoff.',
        },
        {
          id: 'a350-bto-packs',
          challenge: 'Packs 1+2',
          response: 'As Required',
          note: 'Verify PACK 1 and PACK 2 are configured as required for takeoff performance.',
        },
      ],
    },
    {
      id: 'after-takeoff-climb',
      title: 'After Takeoff / Climb',
      trigger: 'After Takeoff procedure completed',
      belowLineTrigger: 'Baro reference switched to STD',
      items: [
        {
          id: 'a350-atc-gear',
          challenge: 'Landing Gear',
          response: 'UP',
          note: 'Confirm landing gear lever is UP and gear is retracted.',
        },
        {
          id: 'a350-atc-flaps',
          challenge: 'Flaps',
          response: '0',
          note: 'Confirm flaps and slats are retracted to 0.',
        },
        {
          id: 'a350-atc-packs',
          challenge: 'Packs 1+2',
          response: 'ON',
          note: 'Verify PACK 1 and PACK 2 are ON.',
        },
        {
          id: 'a350-atc-baro-ref',
          challenge: 'Baro Ref',
          response: '___ Set',
          section: 'below-line',
          dividerLabel: 'Below the Line · Baro reference switched to STD',
          note: 'Confirm PFD and standby barometric references are set to STD above transition altitude.',
        },
      ],
    },
    {
      id: 'approach',
      title: 'Approach',
      trigger: 'Approach preparation completed',
      items: [
        {
          id: 'a350-app-briefing',
          challenge: 'Briefing',
          response: 'Confirmed',
          note: 'Confirm approach briefing and any updates prior to approach.',
        },
        {
          id: 'a350-app-ecam-status',
          challenge: 'ECAM Status',
          response: 'Normal / Checked',
          note: 'Verify ECAM status is normal, or review active status items.',
        },
        {
          id: 'a350-app-baro-ref',
          challenge: 'Baro Ref',
          response: '___ Set',
          note: 'Cross-check PFD and standby barometric references against destination QNH.',
        },
        {
          id: 'a350-app-minimum',
          challenge: 'Minimum',
          response: '___ Set',
          note: 'Verify BARO or RADIO approach minimums are set and displayed on PFD.',
        },
        {
          id: 'a350-app-seat-belts',
          challenge: 'Seat Belts',
          response: 'ON',
          note: 'Verify overhead SEAT BELTS switch is ON.',
        },
      ],
    },
    {
      id: 'landing',
      title: 'Landing',
      trigger: 'Landing configuration established',
      items: [
        {
          id: 'a350-ldg-cabin',
          challenge: 'Cabin Crew',
          response: 'Advised',
          note: 'Confirm cabin crew has been advised for landing.',
        },
        {
          id: 'a350-ldg-athr',
          challenge: 'A/THR',
          response: 'As Required',
          note: 'Verify autothrust is in SPEED mode or OFF as required.',
        },
        {
          id: 'a350-ldg-autobrake',
          challenge: 'Auto Brake',
          response: 'As Required',
          note: 'Confirm BTV or autobrake selection as required for landing.',
        },
        {
          id: 'a350-ldg-rwy-cond',
          challenge: 'Runway Condition',
          response: '___ Set',
          note: 'Confirm runway surface condition is verified and set as required.',
        },
        {
          id: 'a350-ldg-ecam-memo',
          challenge: 'LDG Memo',
          response: 'LDG NO BLUE',
          subItems: ['Seat Belts On', 'Cabin Ready', 'Landing Gear Down', 'Ground Spoilers Arm', 'Flaps LDG'],
          note: 'Verify all five landing memo items are green with no blue items remaining.',
        },
      ],
    },
    {
      id: 'after-landing',
      title: 'After Landing',
      trigger: 'After Landing procedure completed',
      items: [
        {
          id: 'a350-al-spoilers',
          challenge: 'Ground Spoilers',
          response: 'Disarmed',
          note: 'Confirm ground spoilers are disarmed and retracted.',
        },
        {
          id: 'a350-al-flaps',
          challenge: 'Flaps',
          response: '0',
          note: 'Confirm flaps are retracted to 0.',
        },
        {
          id: 'a350-al-apu',
          challenge: 'APU',
          response: 'Start',
          note: 'Start the APU as required for gate arrival.',
        },
      ],
    },
    {
      id: 'parking',
      title: 'Parking',
      trigger: 'Parking procedure completed',
      items: [
        {
          id: 'a350-pk-ext-lt',
          challenge: 'Ext Lt',
          response: 'As Required',
          note: 'Configure exterior lights as required for gate parking.',
        },
        {
          id: 'a350-pk-brake-chocks',
          challenge: 'Park Brake / Chocks',
          response: 'As Required',
          note: 'Verify parking brake and wheel chocks status as required.',
        },
        {
          id: 'a350-pk-apu-bleed',
          challenge: 'APU Bleed',
          response: 'ON',
          note: 'Verify APU BLEED pushbutton is ON.',
        },
        {
          id: 'a350-pk-engines',
          challenge: 'All Engines',
          response: 'OFF',
          note: 'Confirm both engine master switches are OFF.',
        },
        {
          id: 'a350-pk-fuel-pumps',
          challenge: 'Fuel Pumps',
          response: 'OFF',
          note: 'Verify all fuel pump pushbuttons are OFF.',
        },
        {
          id: 'a350-pk-seat-belts',
          challenge: 'Seat Belts',
          response: 'OFF',
          note: 'Verify overhead SEAT BELTS switch is OFF.',
        },
      ],
    },
    {
      id: 'securing',
      title: 'Securing the Aircraft',
      trigger: 'Last passenger disembarked, aircraft left unattended',
      items: [
        {
          id: 'a350-sec-adirs',
          challenge: 'ADIRS',
          response: 'OFF',
          note: 'Verify all three ADIRS selectors are OFF.',
        },
        {
          id: 'a350-sec-oxygen',
          challenge: 'Crew Oxygen',
          response: 'OFF',
          note: 'Verify CREW SUPPLY oxygen pushbutton is OFF.',
        },
        {
          id: 'a350-sec-apu-bleed',
          challenge: 'APU Bleed',
          response: 'OFF',
          note: 'Verify APU BLEED pushbutton is OFF.',
        },
        {
          id: 'a350-sec-emer-exit',
          challenge: 'Emer Exit Lt',
          response: 'OFF',
          note: 'Verify EMER EXIT LT switch is OFF.',
        },
        {
          id: 'a350-sec-signs',
          challenge: 'Signs',
          response: 'OFF',
          note: 'Verify SEAT BELTS and NO SMOKING switches are OFF.',
        },
        {
          id: 'a350-sec-laptops',
          challenge: 'All Laptops',
          response: 'OFF',
          note: 'Verify all cockpit EFB laptops are powered OFF.',
        },
        {
          id: 'a350-sec-apu',
          challenge: 'APU',
          response: 'OFF',
          note: 'Verify APU MASTER switch is OFF.',
        },
        {
          id: 'a350-sec-batteries',
          challenge: 'All 4 Batteries',
          response: 'OFF',
          note: 'Verify all four aircraft batteries (BAT 1, BAT 2, EMER 1, EMER 2) are OFF.',
        },
      ],
    },
  ]),
});

// Extracted from CES A350 FCOM (PRO-NOR-C-L, pages 6380-6386): 2021 Enhanced ECL (B-324X, B-329E, B-32A8, B-32CZ, B-32D0, F-WZGM).
const A350_ENHANCED_CHECKLIST = Object.freeze({
  id: 'A350-ENH',
  familyGroup: 'A350',
  family: 'Airbus A350 (Enhanced 2021)',
  label: 'A350 Enhanced (2021)',
  source: 'A350 FCOM · PRO-NOR-C-L (B-324X+)',
  variants: A350_CHECKLIST.variants,
  oooiPrerequisites: Object.freeze({
    out: Object.freeze(['cockpit-prep', 'before-start']),
    off: Object.freeze(['taxi', 'line-up']),
    on: Object.freeze(['approach', 'landing']),
    in: Object.freeze([]),
  }),
  phases: Object.freeze([
    {
      id: 'cockpit-prep',
      title: 'Cockpit Preparation',
      trigger: 'Cockpit preparation completed',
      items: [
        {
          id: 'a350e-cp-gear-pins',
          challenge: 'Gear Pins and Covers',
          response: 'Removed',
          note: 'Confirm landing gear safety pins and covers have been removed.',
        },
        {
          id: 'a350e-cp-fuel-qty',
          challenge: 'Fuel Quantity',
          response: '___ kg',
          note: 'Check FOB in kg (or lbs for US weight units) against the flight plan.',
        },
        {
          id: 'a350e-cp-seat-belts',
          challenge: 'Seat Belts',
          response: 'ON',
          note: 'Verify overhead SEAT BELTS switch is ON.',
        },
        {
          id: 'a350e-cp-baro-ref',
          challenge: 'Baro Ref',
          response: '___',
          note: 'Cross-check PFD and standby barometric references against current QNH.',
        },
      ],
    },
    {
      id: 'before-start',
      title: 'Before Start',
      trigger: 'Pushback or start clearance received',
      items: [
        {
          id: 'a350e-bs-parking-brake',
          challenge: 'Parking Brake',
          response: '___',
          note: 'Set parking brake ON or OFF as required for pushback or start.',
        },
        {
          id: 'a350e-bs-to-speeds',
          challenge: 'T.O Speeds and Thrust',
          response: '___',
          note: 'Cross-check takeoff speeds and thrust setting on FMS PERF and PFD.',
        },
        {
          id: 'a350e-bs-beacon',
          challenge: 'Beacon',
          response: 'ON',
          note: 'Verify BEACON exterior light switch is ON.',
        },
      ],
    },
    {
      id: 'after-start',
      title: 'After Start',
      trigger: 'After Start procedure completed',
      items: [
        {
          id: 'a350e-as-anti-ice',
          challenge: 'Anti-Ice',
          response: '___',
          note: 'Set engine and wing anti-ice pushbuttons as required.',
        },
        {
          id: 'a350e-as-pitch-trim',
          challenge: 'Pitch Trim',
          response: 'T.O',
          note: 'Confirm pitch trim is within the takeoff range.',
        },
        {
          id: 'a350e-as-rudder-trim',
          challenge: 'Rudder Trim',
          response: 'Neutral',
          note: 'Verify rudder trim is neutral (within ±0.35° green indication).',
        },
      ],
    },
    {
      id: 'taxi',
      title: 'Taxi',
      trigger: 'Before Takeoff procedure completed during taxi',
      items: [
        {
          id: 'a350e-tx-fctl',
          challenge: 'Flight Controls',
          response: 'Checked',
          note: 'Confirm full and free flight controls check has been completed.',
        },
        {
          id: 'a350e-tx-flaps',
          challenge: 'Flaps Setting',
          response: 'Conf ___',
          note: 'Verify flap configuration matches takeoff performance data.',
        },
        {
          id: 'a350e-tx-radar',
          challenge: 'Radar',
          response: 'ON',
          note: 'Verify weather radar is ON as required.',
        },
        {
          id: 'a350e-tx-to-memo',
          challenge: 'T.O Memo',
          response: 'T.O NO BLUE',
          subItems: ['Seat Belts On', 'Cabin Ready', 'Ground Spoilers Arm', 'Flaps T.O', 'Auto Brk RTO', 'T.O Config Normal'],
          note: 'Verify all six takeoff memo items are green with no blue items remaining.',
        },
      ],
    },
    {
      id: 'line-up',
      title: 'Line-Up',
      trigger: 'Line-up clearance received',
      items: [
        {
          id: 'a350e-lu-rwy',
          challenge: 'Takeoff Runway',
          response: '___',
          note: 'Confirm takeoff runway matches ATC clearance and FMS departure runway.',
        },
        {
          id: 'a350e-lu-packs',
          challenge: 'Packs 1 & 2',
          response: '___',
          note: 'Verify PACK 1 and PACK 2 configuration for takeoff.',
        },
      ],
    },
    {
      id: 'departure-change',
      title: 'Departure Change',
      badge: 'If Required',
      trigger: 'Takeoff runway or SID changed',
      items: [
        {
          id: 'a350e-dc-rwy-sid',
          challenge: 'RWY & SID',
          response: '___',
          note: 'Verify updated takeoff runway and SID in the FMS.',
        },
        {
          id: 'a350e-dc-flaps',
          challenge: 'Flaps Setting',
          response: 'Conf ___',
          note: 'Verify updated flap configuration matches revised takeoff performance.',
        },
        {
          id: 'a350e-dc-to-speeds',
          challenge: 'T.O Speeds and Thrust',
          response: '___',
          note: 'Cross-check revised takeoff speeds and thrust setting.',
        },
        {
          id: 'a350e-dc-fcu-alt',
          challenge: 'FCU ALT',
          response: '___',
          note: 'Verify selected initial climb altitude on the FCU.',
        },
      ],
    },
    {
      id: 'approach',
      title: 'Approach',
      trigger: 'Approach preparation completed',
      items: [
        {
          id: 'a350e-app-baro-ref',
          challenge: 'Baro Ref',
          response: '___',
          note: 'Cross-check PFD and standby barometric references against destination QNH.',
        },
        {
          id: 'a350e-app-seat-belts',
          challenge: 'Seat Belts',
          response: 'ON',
          note: 'Verify overhead SEAT BELTS switch is ON.',
        },
        {
          id: 'a350e-app-minimum',
          challenge: 'Minimum',
          response: '___',
          note: 'Verify BARO or RADIO approach minimums on PFD.',
        },
        {
          id: 'a350e-app-rwy-cond',
          challenge: 'Runway Condition',
          response: '___',
          note: 'Confirm runway surface condition is verified and set.',
        },
        {
          id: 'a350e-app-autobrake',
          challenge: 'Auto Brake',
          response: '___',
          note: 'Confirm BTV or autobrake selection as required.',
        },
      ],
    },
    {
      id: 'landing',
      title: 'Landing',
      trigger: 'Landing configuration established',
      items: [
        {
          id: 'a350e-ldg-memo',
          challenge: 'LDG Memo',
          response: 'LDG NO BLUE',
          subItems: ['Seat Belts On', 'Cabin Ready', 'Landing Gear Down', 'Ground Spoilers Arm', 'Flaps LDG'],
          note: 'Verify all five landing memo items are green with no blue items remaining.',
        },
      ],
    },
    {
      id: 'parking',
      title: 'Parking',
      trigger: 'Parking procedure completed',
      items: [
        {
          id: 'a350e-pk-brake-chocks',
          challenge: 'Park Brake or Chocks',
          response: 'Set',
          note: 'Confirm parking brake is set or wheel chocks are in place.',
        },
        {
          id: 'a350e-pk-engines',
          challenge: 'Engines',
          response: 'OFF',
          note: 'Confirm both engine master switches are OFF.',
        },
        {
          id: 'a350e-pk-wing-lt',
          challenge: 'Wing Lights',
          response: 'OFF',
          note: 'Verify WING exterior light switch is OFF.',
        },
        {
          id: 'a350e-pk-fuel-pumps',
          challenge: 'Fuel Pumps',
          response: 'OFF',
          note: 'Verify all fuel pump pushbuttons are OFF.',
        },
      ],
    },
    {
      id: 'securing',
      title: 'Securing the Aircraft',
      trigger: 'Last passenger disembarked, aircraft left unattended',
      items: [
        {
          id: 'a350e-sec-oxygen',
          challenge: 'Oxygen',
          response: 'OFF',
          note: 'Verify CREW SUPPLY oxygen pushbutton is OFF.',
        },
        {
          id: 'a350e-sec-emer-exit',
          challenge: 'Emer Exit Light',
          response: 'OFF',
          note: 'Verify EMER EXIT LT switch is OFF.',
        },
        {
          id: 'a350e-sec-efbs',
          challenge: 'EFBs',
          response: 'OFF',
          note: 'Verify cockpit EFBs are powered OFF.',
        },
        {
          id: 'a350e-sec-batteries',
          challenge: 'Batteries',
          response: 'OFF',
          note: 'Verify all aircraft batteries are OFF.',
        },
      ],
    },
  ]),
});

// Extracted from China Eastern B777 FCOM Chapter NC (Normal Checklists).
const B777_CHECKLIST = Object.freeze({
  id: 'B777',
  familyGroup: 'B777',
  family: 'Boeing 777',
  label: 'B777 Family',
  source: 'B777 FCOM · Chapter NC',
  variants: Object.freeze([
    'B777', 'B772', 'B773', 'B77L', 'B77W', 'B77F', 'B778', 'B779', 'B77X',
    'B777-200', 'B777-200ER', 'B777-200LR', 'B777-300', 'B777-300ER', 'B777F',
  ]),
  oooiPrerequisites: Object.freeze({
    out: Object.freeze(['preflight', 'before-start']),
    off: Object.freeze(['before-taxi', 'before-takeoff']),
    on: Object.freeze(['approach', 'landing']),
    in: Object.freeze(['shutdown']),
  }),
  phases: Object.freeze([
    {
      id: 'preflight',
      title: 'Preflight',
      trigger: 'Preflight procedure completed',
      items: [
        {
          id: 'b777-pf-gear-pins',
          challenge: 'Gear pins, documents',
          response: 'Checked',
          note: 'Confirm landing gear safety pins are stowed and required aircraft documents are on board.',
        },
        {
          id: 'b777-pf-crew-oxy',
          challenge: 'Crew oxygen',
          response: 'Tested, 100%',
          note: 'Test crew oxygen masks and verify cylinder pressure is sufficient with regulators set to 100%.',
        },
        {
          id: 'b777-pf-flt-inst',
          challenge: 'Flight instruments',
          response: 'Heading ____, Altimeter ____',
          note: 'Cross-check PFD and standby headings and altimeter barometric settings.',
        },
        {
          id: 'b777-pf-park-brk',
          challenge: 'Parking brake',
          response: 'Set',
          note: 'Verify parking brake lever is set and brake pressure is normal.',
        },
        {
          id: 'b777-pf-fuel-ctrl',
          challenge: 'Fuel control switches',
          response: 'CUTOFF',
          note: 'Verify both engine fuel control switches are in CUTOFF.',
        },
      ],
    },
    {
      id: 'before-start',
      title: 'Before Start',
      trigger: 'Before Start procedure completed',
      items: [
        {
          id: 'b777-bs-flt-deck-door',
          challenge: 'Flight deck door',
          response: 'Closed and locked',
          note: 'Confirm the flight deck door is closed and locked.',
        },
        {
          id: 'b777-bs-pax-signs',
          challenge: 'Passenger signs',
          response: '____',
          note: 'Verify overhead passenger signs are set as required.',
        },
        {
          id: 'b777-bs-mcp',
          challenge: 'MCP',
          response: 'V2 ____, HDG/TRK ____, Altitude ____',
          note: 'Verify V2 speed, initial heading or track, and cleared altitude are set on the MCP.',
        },
        {
          id: 'b777-bs-to-speeds',
          challenge: 'Takeoff speeds',
          response: 'V1 ____, VR ____, V2 ____',
          note: 'Cross-check V1, VR, and V2 takeoff speeds on the CDU and PFD.',
        },
        {
          id: 'b777-bs-efb',
          challenge: 'EFB',
          response: 'Set',
          note: 'Confirm EFB takeoff performance and charts are configured.',
        },
        {
          id: 'b777-bs-cdu',
          challenge: 'CDU preflight',
          response: 'Completed',
          note: 'Confirm CDU route, weights, and takeoff performance preflight entries are complete.',
        },
        {
          id: 'b777-bs-trim',
          challenge: 'Trim',
          response: '____ units, 0, 0',
          note: 'Verify stabilizer trim matches takeoff CG and aileron and rudder trim are 0.',
        },
        {
          id: 'b777-bs-briefing',
          challenge: 'Taxi and takeoff briefing',
          response: 'Completed',
          note: 'Confirm taxi routing, departure procedure, and emergency briefing are completed.',
        },
        {
          id: 'b777-bs-beacon',
          challenge: 'Beacon',
          response: 'ON',
          note: 'Verify overhead BEACON light switch is ON.',
        },
      ],
    },
    {
      id: 'before-taxi',
      title: 'Before Taxi',
      trigger: 'Engines started and Before Taxi procedure completed',
      items: [
        {
          id: 'b777-btx-anti-ice',
          challenge: 'Anti-ice',
          response: '____',
          note: 'Verify engine and wing anti-ice selectors are set as required.',
        },
        {
          id: 'b777-btx-recall',
          challenge: 'Recall',
          response: 'Checked',
          note: 'Press EICAS recall and check all displayed status or alert messages.',
        },
        {
          id: 'b777-btx-autobrake',
          challenge: 'Autobrake',
          response: 'RTO',
          note: 'Verify autobrake selector is set to RTO.',
        },
        {
          id: 'b777-btx-flaps',
          challenge: 'Flaps',
          response: '____',
          note: 'Verify takeoff flap setting on the lever and EICAS flap indicator.',
        },
        {
          id: 'b777-btx-flt-ctrls',
          challenge: 'Flight controls',
          response: 'Checked',
          note: 'Confirm full and free flight controls check has been completed on the FCTL synoptic.',
        },
        {
          id: 'b777-btx-xpdr',
          challenge: 'Transponder',
          response: 'XPDNR',
          note: 'Verify transponder mode selector is set to XPNDR with assigned squawk code.',
        },
        {
          id: 'b777-btx-gnd-equip',
          challenge: 'Ground equipment',
          response: 'Clear',
          note: 'Confirm pushback tug, bypass pin, and ground equipment are clear.',
        },
      ],
    },
    {
      id: 'before-takeoff',
      title: 'Before Takeoff',
      trigger: 'Before entering runway for takeoff',
      items: [
        {
          id: 'b777-bto-flaps',
          challenge: 'Flaps',
          response: '____',
          note: 'Confirm final takeoff flap position matches takeoff performance data.',
        },
        {
          id: 'b777-bto-xpdr',
          challenge: 'Transponder',
          response: 'TA/RA',
          note: 'Verify transponder mode selector is set to TA/RA.',
        },
      ],
    },
    {
      id: 'after-takeoff',
      title: 'After Takeoff',
      trigger: 'After takeoff climb established',
      items: [
        {
          id: 'b777-ato-gear',
          challenge: 'Landing gear',
          response: 'UP',
          note: 'Confirm landing gear lever is UP and gear is retracted.',
        },
        {
          id: 'b777-ato-flaps',
          challenge: 'Flaps',
          response: 'UP',
          note: 'Confirm flaps are UP with no lights illuminated.',
        },
      ],
    },
    {
      id: 'descent',
      title: 'Descent',
      trigger: 'Prior to descent or arrival preparation',
      items: [
        {
          id: 'b777-des-recall',
          challenge: 'Recall',
          response: 'Checked',
          note: 'Press EICAS recall and review any status or caution messages.',
        },
        {
          id: 'b777-des-notes',
          challenge: 'Notes',
          response: 'Checked',
          note: 'Review EICAS notes and operational reminders for approach and landing.',
        },
        {
          id: 'b777-des-autobrake',
          challenge: 'Autobrake',
          response: '____',
          note: 'Set autobrake selector as required for landing runway length and condition.',
        },
        {
          id: 'b777-des-ldg-data',
          challenge: 'Landing data',
          response: 'VREF ____, Minimums ____',
          note: 'Cross-check VREF speed and approach minimums on the CDU and PFD.',
        },
        {
          id: 'b777-des-briefing',
          challenge: 'Approach briefing',
          response: 'Completed',
          note: 'Confirm arrival, approach, missed approach, and runway exit briefing are complete.',
        },
      ],
    },
    {
      id: 'approach',
      title: 'Approach',
      trigger: 'Transitioning to local altimeter setting',
      items: [
        {
          id: 'b777-app-altimeters',
          challenge: 'Altimeters',
          response: '____',
          note: 'Set and cross-check PFD and standby altimeters against destination QNH.',
        },
      ],
    },
    {
      id: 'landing',
      title: 'Landing',
      trigger: 'Final landing configuration established',
      items: [
        {
          id: 'b777-ldg-speedbrake',
          challenge: 'Speedbrake',
          response: 'ARMED',
          note: 'Verify speedbrake lever is in the ARMED detent.',
        },
        {
          id: 'b777-ldg-gear',
          challenge: 'Landing gear',
          response: 'DOWN',
          note: 'Confirm landing gear lever is DOWN and EICAS indicates gear down and locked.',
        },
        {
          id: 'b777-ldg-flaps',
          challenge: 'Flaps',
          response: '____',
          note: 'Confirm landing flap setting matches planned landing configuration.',
        },
        {
          id: 'b777-ldg-ga-alt',
          challenge: 'Go-around altitude',
          response: '____',
          note: 'Confirm missed approach altitude is set on the MCP.',
        },
      ],
    },
    {
      id: 'shutdown',
      title: 'Shutdown',
      trigger: 'Parked at gate and Shutdown procedure completed',
      items: [
        {
          id: 'b777-sd-hyd',
          challenge: 'Hydraulic panel',
          response: 'Set',
          note: 'Set hydraulic demand and primary pump switches for gate shutdown.',
        },
        {
          id: 'b777-sd-fuel-pumps',
          challenge: 'Fuel pumps',
          response: 'OFF',
          note: 'Verify fuel pump switches are OFF as required.',
        },
        {
          id: 'b777-sd-flaps',
          challenge: 'Flaps',
          response: 'UP',
          note: 'Confirm flaps are fully retracted to UP.',
        },
        {
          id: 'b777-sd-park-brk',
          challenge: 'Parking brake',
          response: '____',
          note: 'Verify parking brake is set or released with wheel chocks in place as required.',
        },
        {
          id: 'b777-sd-fuel-ctrl',
          challenge: 'Fuel control switches',
          response: 'CUTOFF',
          note: 'Verify both engine fuel control switches are in CUTOFF.',
        },
        {
          id: 'b777-sd-wx-radar',
          challenge: 'Weather radar',
          response: 'OFF',
          note: 'Verify weather radar is switched OFF.',
        },
      ],
    },
    {
      id: 'secure',
      title: 'Secure',
      trigger: 'Flight deck unattended after passenger disembarkation',
      items: [
        {
          id: 'b777-sec-adiru',
          challenge: 'ADIRU',
          response: 'OFF',
          note: 'Verify overhead ADIRU switch is OFF.',
        },
        {
          id: 'b777-sec-emer-lt',
          challenge: 'Emergency lights',
          response: 'OFF',
          note: 'Verify emergency exit lights switch is OFF.',
        },
        {
          id: 'b777-sec-packs',
          challenge: 'Packs',
          response: 'OFF',
          note: 'Verify left and right air conditioning packs are OFF.',
        },
        {
          id: 'b777-sec-efb',
          challenge: 'EFB',
          response: 'OFF',
          note: 'Verify flight deck EFB units are powered OFF.',
        },
      ],
    },
  ]),
});

// Standard Embraer E-Jets (E170 / E175 / E190 / E195 / E2) Normal Checklist.
const EJETS_CHECKLIST = Object.freeze({
  id: 'EJETS',
  familyGroup: 'EJETS',
  family: 'Embraer E-Jets',
  label: 'E170/175/190/195',
  source: 'E170/175/190/195 Normal Checklist',
  variants: Object.freeze([
    'E170', 'E175', 'E75L', 'E75S', 'E190', 'E195', 'E290', 'E295',
    'ERJ170', 'ERJ175', 'ERJ190', 'ERJ195',
    'E170-100', 'E170-200', 'E190-100', 'E190-200', 'E190-E2', 'E195-E2',
  ]),
  oooiPrerequisites: Object.freeze({
    out: Object.freeze(['before-start']),
    off: Object.freeze(['before-takeoff']),
    on: Object.freeze(['before-landing']),
    in: Object.freeze(['parking-securing']),
  }),
  phases: Object.freeze([
    {
      id: 'safety-power-on',
      title: 'Safety & Power On',
      trigger: 'Flight deck safety inspection and electrical power-up',
      items: [
        {
          id: 'ej-sp-batt',
          challenge: 'Battery 1 & 2',
          response: 'AUTO / ON',
          note: 'Set Battery 1 to ON and Battery 2 to AUTO on the overhead electrical panel.',
        },
        {
          id: 'ej-sp-gpu-apu',
          challenge: 'GPU / APU',
          response: 'CONNECTED / AVAIL',
          note: 'Establish external GPU power or start the APU and verify normal electrical indications on EICAS.',
        },
        {
          id: 'ej-sp-emer-lt',
          challenge: 'Emergency Lights',
          response: 'ARMED',
          note: 'Position the overhead emergency lighting switch to ARMED.',
        },
        {
          id: 'ej-sp-pax-signs',
          challenge: 'Passenger Signs',
          response: 'ON / AUTO',
          note: 'Verify No Smoking and Fasten Belts passenger signs are ON or AUTO as required.',
        },
        {
          id: 'ej-sp-gear',
          challenge: 'Landing Gear Lever',
          response: 'DOWN (3 GREEN)',
          note: 'Confirm the landing gear lever is DOWN with three green indications on EICAS.',
        },
        {
          id: 'ej-sp-flaps',
          challenge: 'Flap Lever',
          response: 'MATCH POSITION (0)',
          note: 'Verify the flap selector agrees with the indicated flap position (0).',
        },
        {
          id: 'ej-sp-spdbrk',
          challenge: 'Speedbrake Lever',
          response: 'CLOSED',
          note: 'Confirm the speedbrake lever is fully forward in the CLOSED detent.',
        },
        {
          id: 'ej-sp-thrust',
          challenge: 'Thrust Levers',
          response: 'IDLE',
          note: 'Confirm both thrust levers are fully aft at IDLE.',
        },
        {
          id: 'ej-sp-park-brk',
          challenge: 'Parking Brake',
          response: 'ON',
          note: 'Verify the parking brake is set ON with normal brake pressure.',
        },
      ],
    },
    {
      id: 'before-start',
      title: 'Before Start',
      trigger: 'Cockpit preparation completed, prior to pushback or engine start',
      items: [
        {
          id: 'ej-bs-cockpit-prep',
          challenge: 'Cockpit Preparation',
          response: 'COMPLETED',
          note: 'Confirm overhead, glareshield, and pedestal flow checks are complete with no abnormal EICAS messages.',
        },
        {
          id: 'ej-bs-irs-displays',
          challenge: 'IRS / EICAS / PFD / MFD',
          response: 'ALIGNED & CHECKED',
          note: 'Verify IRS alignment is complete and PFD, MFD, and EICAS displays are normal.',
        },
        {
          id: 'ej-bs-fms-mcdu',
          challenge: 'FMS / MCDU (RTE, PERF, V-Speeds)',
          response: 'SET & CROSSCHECKED',
          note: 'Verify active route, weights, takeoff performance, and V-speeds are set and crosschecked.',
        },
        {
          id: 'ej-bs-to-brief',
          challenge: 'Takeoff Briefing',
          response: 'COMPLETED',
          note: 'Complete departure, runway, SID, and engine-out contingency briefing.',
        },
        {
          id: 'ej-bs-altimeters',
          challenge: 'Altimeters & STBY',
          response: 'SET & CROSSCHECKED',
          note: 'Set local QNH on primary and standby altimeters and crosscheck field elevation.',
        },
        {
          id: 'ej-bs-fuel',
          challenge: 'Fuel Quantity & Balance',
          response: 'CHECKED',
          note: 'Confirm total fuel on board and left/right wing balance match the flight plan.',
        },
        {
          id: 'ej-bs-trim',
          challenge: 'Trim (Pitch / Roll / Yaw)',
          response: 'GREEN BAND / SET',
          note: 'Set takeoff pitch trim in the green band and confirm roll and yaw trims are centered.',
        },
        {
          id: 'ej-bs-doors',
          challenge: 'Doors & Windows',
          response: 'CLOSED & LOCKED',
          note: 'Confirm all cabin, cargo, and flight deck doors and windows are closed and locked.',
        },
        {
          id: 'ej-bs-beacon',
          challenge: 'Beacon Light',
          response: 'ON',
          note: 'Verify the red anti-collision beacon light is ON prior to pushback or start.',
        },
      ],
    },
    {
      id: 'after-start-before-taxi',
      title: 'After Start & Before Taxi',
      trigger: 'Engines stabilized, prior to taxi',
      items: [
        {
          id: 'ej-as-bleeds',
          challenge: 'APU Bleed / Engine Bleed',
          response: 'SET',
          note: 'Verify engine bleeds are ON and APU bleed is configured as required for takeoff.',
        },
        {
          id: 'ej-as-ice',
          challenge: 'Ice Protection (ENG / WING)',
          response: 'AUTO / AS REQUIRED',
          note: 'Set engine and wing ice protection to AUTO or ON as required by icing conditions.',
        },
        {
          id: 'ej-as-flaps',
          challenge: 'Flaps',
          response: 'SET FOR TAKEOFF (FLAPS 1 / 2 / 4)',
          note: 'Select planned takeoff flap setting (Flaps 1, 2, or 4) and verify EICAS indication.',
        },
        {
          id: 'ej-as-flt-ctrls',
          challenge: 'Flight Controls',
          response: 'FREE & CORRECT',
          note: 'Check full and free movement of ailerons, elevators, and rudder on the flight controls synoptic.',
        },
        {
          id: 'ej-as-autobrake',
          challenge: 'Autobrake',
          response: 'RTO',
          note: 'Select RTO on the autobrake selector.',
        },
        {
          id: 'ej-as-xpdr',
          challenge: 'Transponder / TCAS',
          response: 'TA/RA / SET',
          note: 'Verify assigned squawk code and set transponder / TCAS mode as required.',
        },
        {
          id: 'ej-as-taxi-lt',
          challenge: 'Taxi Clearance & Lights',
          response: 'OBTAINED / ON',
          note: 'Confirm ATC taxi clearance and switch taxi lights ON.',
        },
      ],
    },
    {
      id: 'before-takeoff',
      title: 'Before Takeoff',
      trigger: 'Approaching departure runway / line-up',
      items: [
        {
          id: 'ej-bto-config',
          challenge: 'Takeoff Config Button',
          response: 'PRESSED (NO RED/AMBER)',
          note: 'Press the T/O CONFIG test button and confirm "Takeoff OK" with no red or amber EICAS alerts.',
        },
        {
          id: 'ej-bto-cabin',
          challenge: 'Cabin / Crew',
          response: 'ADVISED / READY',
          note: 'Confirm cabin crew has been notified and cabin is ready for takeoff.',
        },
        {
          id: 'ej-bto-packs',
          challenge: 'Packs / Bleeds',
          response: 'CHECKED',
          note: 'Confirm air conditioning packs and bleed configuration match takeoff performance.',
        },
        {
          id: 'ej-bto-lights',
          challenge: 'Strobe & Landing Lights',
          response: 'ON',
          note: 'Switch strobe and landing lights ON when cleared to line up and take off.',
        },
        {
          id: 'ej-bto-wx-terr',
          challenge: 'WX Radar / Terrain',
          response: 'ON / AS REQUIRED',
          note: 'Select weather radar and terrain display on the MFD as required.',
        },
        {
          id: 'ej-bto-clearance',
          challenge: 'Takeoff Clearance',
          response: 'OBTAINED',
          note: 'Confirm runway identification and ATC takeoff clearance.',
        },
      ],
    },
    {
      id: 'after-takeoff-climb',
      title: 'After Takeoff / Climb',
      trigger: 'Clean configuration established in climb',
      items: [
        {
          id: 'ej-ato-gear',
          challenge: 'Landing Gear',
          response: 'UP & OFF',
          note: 'Verify landing gear is retracted and all gear indications are extinguished.',
        },
        {
          id: 'ej-ato-flaps',
          challenge: 'Flaps',
          response: 'UP (0)',
          note: 'Confirm flaps are fully retracted to 0.',
        },
        {
          id: 'ej-ato-thrust',
          challenge: 'Thrust / Climb Mode',
          response: 'CLB / AUTO',
          note: 'Confirm climb thrust rating (CLB) and autothrottle mode on FMA and EICAS.',
        },
        {
          id: 'ej-ato-altimeters',
          challenge: 'Altimeters (Transition Alt)',
          response: 'STD (1013 / 29.92)',
          note: 'Set STD (1013 hPa / 29.92 inHg) on all altimeters passing transition altitude.',
        },
        {
          id: 'ej-ato-apu',
          challenge: 'APU',
          response: 'OFF (AS REQUIRED)',
          note: 'Verify the APU is shut down if no longer required after departure.',
        },
      ],
    },
    {
      id: 'descent-approach',
      title: 'Descent & Approach',
      trigger: 'Prior to descent / approaching destination',
      items: [
        {
          id: 'ej-da-atis-brief',
          challenge: 'ATIS & Approach Briefing',
          response: 'OBTAINED & COMPLETED',
          note: 'Obtain destination ATIS and complete arrival, runway, and missed-approach briefing.',
        },
        {
          id: 'ej-da-fms-minima',
          challenge: 'FMS / Navaids / Minima',
          response: 'SET & CROSSCHECKED',
          note: 'Verify arrival procedure, approach frequencies/courses, VREF, and decision/minimum descent altitude.',
        },
        {
          id: 'ej-da-autobrake',
          challenge: 'Autobrake',
          response: 'SET (LOW / MED)',
          note: 'Select LOW, MED, or HI autobrake for landing runway conditions.',
        },
        {
          id: 'ej-da-seat-belts',
          challenge: 'Seat Belts',
          response: 'ON',
          note: 'Verify Fasten Belts sign is switched ON for descent and approach.',
        },
        {
          id: 'ej-da-altimeters',
          challenge: 'Altimeters (Transition Lvl)',
          response: 'LOCAL QNH SET',
          note: 'Set local QNH on primary and standby altimeters descending through transition level.',
        },
      ],
    },
    {
      id: 'before-landing',
      title: 'Before Landing',
      trigger: 'Established on final approach',
      items: [
        {
          id: 'ej-bl-cabin',
          challenge: 'Cabin',
          response: 'READY FOR LANDING',
          note: 'Confirm cabin ready notification has been received.',
        },
        {
          id: 'ej-bl-gear',
          challenge: 'Landing Gear',
          response: 'DOWN (3 GREEN)',
          note: 'Verify landing gear is down with three green indications on EICAS.',
        },
        {
          id: 'ej-bl-flaps',
          challenge: 'Flaps',
          response: 'SET FOR LANDING (FLAPS 5 / FULL)',
          note: 'Confirm landing flap configuration (Flaps 5 or FULL) matches FMS landing performance.',
        },
        {
          id: 'ej-bl-spdbrk',
          challenge: 'Speedbrake',
          response: 'ARMED',
          note: 'Verify speedbrakes / ground spoilers are armed for touchdown.',
        },
        {
          id: 'ej-bl-lights',
          challenge: 'Landing Lights',
          response: 'ON',
          note: 'Confirm landing lights are ON for approach and landing.',
        },
        {
          id: 'ej-bl-ga-alt',
          challenge: 'Go-Around Altitude',
          response: 'SET',
          note: 'Verify missed-approach altitude is set in the flight guidance altitude selector.',
        },
      ],
    },
    {
      id: 'after-landing',
      title: 'After Landing',
      trigger: 'Vacated landing runway',
      items: [
        {
          id: 'ej-al-lights',
          challenge: 'Landing & Strobe Lights',
          response: 'OFF',
          note: 'Switch landing and strobe lights OFF after vacating the runway.',
        },
        {
          id: 'ej-al-spdbrk',
          challenge: 'Speedbrake',
          response: 'RETRACTED',
          note: 'Confirm speedbrake lever is CLOSED and spoilers are retracted.',
        },
        {
          id: 'ej-al-flaps',
          challenge: 'Flaps',
          response: 'UP (0)',
          note: 'Retract flaps to 0 (or leave as required for slush/icing inspection).',
        },
        {
          id: 'ej-al-xpdr',
          challenge: 'Transponder / TCAS',
          response: 'STBY / AS REQUIRED',
          note: 'Set transponder / TCAS to STBY or ground mode as required by airport procedures.',
        },
        {
          id: 'ej-al-apu',
          challenge: 'APU',
          response: 'START / RUNNING',
          note: 'Start the APU as required prior to gate arrival.',
        },
        {
          id: 'ej-al-ice',
          challenge: 'Ice Protection',
          response: 'OFF / AS REQUIRED',
          note: 'Switch engine and wing ice protection OFF or as required for taxi-in.',
        },
      ],
    },
    {
      id: 'parking-securing',
      title: 'Parking & Securing',
      trigger: 'Parked at gate / stand',
      items: [
        {
          id: 'ej-ps-park-brk',
          challenge: 'Parking Brake',
          response: 'SET (ON)',
          note: 'Confirm parking brake is set ON before shutting down engines.',
        },
        {
          id: 'ej-ps-power',
          challenge: 'APU / GPU Power',
          response: 'CONNECTED',
          note: 'Verify APU generator or external GPU is supplying electrical power.',
        },
        {
          id: 'ej-ps-engines',
          challenge: 'Engine Start / Stop Selectors',
          response: 'STOP',
          note: 'Rotate Engine 1 and Engine 2 start/stop selectors to STOP.',
        },
        {
          id: 'ej-ps-belts-beacon',
          challenge: 'Seat Belts & Beacon Light',
          response: 'OFF',
          note: 'Switch Fasten Belts sign and anti-collision beacon light OFF once engines spool down.',
        },
        {
          id: 'ej-ps-fuel-pumps',
          challenge: 'Fuel Pumps',
          response: 'OFF',
          note: 'Verify electric fuel pumps are set OFF or AUTO as required.',
        },
        {
          id: 'ej-ps-hyd-pumps',
          challenge: 'Hydraulic Pumps',
          response: 'OFF / AUTO',
          note: 'Verify electric hydraulic pumps are OFF / AUTO as required for parking.',
        },
        {
          id: 'ej-ps-chocks',
          challenge: 'Chocks',
          response: 'IN PLACE',
          note: 'Confirm wheel chocks are positioned before releasing parking brake if required.',
        },
        {
          id: 'ej-ps-ext-lt',
          challenge: 'External Lights',
          response: 'OFF',
          note: 'Switch remaining exterior lights OFF as required.',
        },
      ],
    },
  ]),
});

export const AIRCRAFT_CHECKLISTS = Object.freeze([
  A330_CHECKLIST,
  A220,
  A320_CEO,
  A320_NEO,
  A350_CHECKLIST,
  A350_ENHANCED_CHECKLIST,
  A380,
  B737_NG,
  B737_MAX,
  B744,
  B744F,
  B748,
  B748F,
  B767,
  B777_CHECKLIST,
  EJETS_CHECKLIST,
]);

/**
 * Prerequisite checklist phases expected to be completed when each OOOI event is detected.
 * - OUT (off-blocks / pushback): Before Start
 * - OFF (takeoff liftoff): Before Takeoff
 * - ON (touchdown): Approach & Landing
 * - IN (on-blocks / gate arrival): After Landing
 */
export const OOOI_PREREQUISITE_PHASES = Object.freeze({
  out: Object.freeze(['before-start']),
  off: Object.freeze(['before-takeoff']),
  on: Object.freeze(['approach', 'landing']),
  in: Object.freeze(['after-landing']),
});

const A330_VARIANT_RE = /(?:^|[^A-Z0-9])(?:A?33(?:0|2|3|8|9|F))(?:[-/A-Z0-9]*)?(?:$|[^A-Z0-9])/u;
const A350_VARIANT_RE = /(?:^|[^A-Z0-9])(?:A?35(?:0|9|K|F))(?:[-/A-Z0-9]*)?(?:$|[^A-Z0-9])/u;
const B777_VARIANT_RE = /(?:^|[^A-Z0-9])(?:B?77(?:7|2|3|L|W|F|X|8|9))(?:[-/A-Z0-9]*)?(?:$|[^A-Z0-9])/u;
const EJETS_VARIANT_RE = /(?:^|[^A-Z0-9])(?:(?:ERJ|EMB|EMBRAER)[-\s]?(?:170|175|190|195)|E-?(?:170|175|190|195|290|295|75[LS]))(?:[-/A-Z0-9]*)?(?:$|[^A-Z0-9])/u;

// The ICAO codes B744 and B748 do not distinguish passenger aircraft from freighters.
// Require an explicit designation. A zero passenger count or a cargo weight alone is ambiguous.
const FREIGHTER = /\b(?:CARGO|FREIGHTER|BCF|BDSF|ERF|F)\b|\bB?(?:744|748|747[- ]?(?:4[A-Z0-9]{2}|8))[- ]?(?:ER|BC|BDS)?F\b/u;
const A320_NEO_RE = /\b(?:A(?:19|20|21)N|A32NX|A?3(?:19|20|21)(?:-?\d{3})?[- ]?(?:NEO|N[XY]?|X?LR)|NEO|LEAP[- ]?1A\w*|PW11\d\dG\w*)\b/u;
const B737_MAX_RE = /\b(?:B?3[789X]M|B?737[- ]?(?:MAX\s*\d*|[789]|10|8[- ]?200)|MAX(?:[- ]?\d+)?)\b/u;

/** Accept a type string or a SimBrief flight, using its model name to disambiguate shared codes. */
export function resolveChecklistFamily(aircraft) {
  const clean = value => typeof value === 'string' ? value.trim().toUpperCase() : '';
  const name = clean(aircraft?.aircraftName);
  const normalized = clean(typeof aircraft === 'string' ? aircraft : aircraft?.aircraft) || name;
  if (!normalized) return null;
  const model = normalized + ' ' + name;
  if (/\b(?:BCS[13]|CS[- ]?[13]00|A?22[013](?:-?[13]00)?|BD-?500-?1A1[01])\b/u.test(normalized)) return A220;
  if (/\bA(?:19|20|21)N\b|\bA32NX\b/u.test(normalized)) return A320_NEO;
  if (/\bA?3(?:18|19|20|21)(?:-?\d{3})?(?:CEO|NEO|N[XY]?|X?LR)?\b/u.test(normalized)) {
    return A320_NEO_RE.test(model) ? A320_NEO : A320_CEO;
  }
  if (/\bA?38(?:0|8)(?:-8\d{2})?\b/u.test(normalized)) return A380;
  if (/\bB?3[789X]M\b/u.test(normalized)) return B737_MAX;
  if (/\bB?737(?:[- ]?(?:MAX\d*|NG|[789]|10|8[- ]?200|[6-9][A-Z0-9]{2}(?:ER|F|BCF|BDSF)?))?\b(?![- ](?:\d|CLASSIC))/u.test(normalized)) {
    return B737_MAX_RE.test(model) ? B737_MAX : B737_NG;
  }
  if (/\bB?73[689](?:ER|BCF|F)?\b/u.test(normalized)) return B737_NG;
  if (/\bB?(?:744|747[- ]?4[A-Z0-9]{2})(?:ERF?|BCF|BDSF|F|M|D)?\b/u.test(normalized)) {
    return FREIGHTER.test(model) ? B744F : B744;
  }
  if (/\bB?(?:748|747[- ]?8)(?:F|I)?\b/u.test(normalized)) return FREIGHTER.test(model) ? B748F : B748;
  if (/\bB?76(?:[234]|7(?:[- ]?[234][A-Z0-9]{2})?)(?:ERF?|F|BCF|BDSF)?\b/u.test(normalized)) return B767;
  if (A330_VARIANT_RE.test(normalized)) return A330_CHECKLIST;
  if (A350_VARIANT_RE.test(normalized)) return A350_CHECKLIST;
  if (B777_VARIANT_RE.test(normalized)) return B777_CHECKLIST;
  if (EJETS_VARIANT_RE.test(normalized)) return EJETS_CHECKLIST;
  return null;
}

export function getChecklistPack(packId) {
  return AIRCRAFT_CHECKLISTS.find(p => p.id === packId) ?? AIRCRAFT_CHECKLISTS[0];
}

export function listChecklistPacks() {
  return AIRCRAFT_CHECKLISTS;
}

export const DEFAULT_CHECKLIST_REMINDERS_ENABLED = false;
export const CHECKLIST_REMINDERS_STORAGE_KEY = 'akiefb-checklist-reminders';

/**
 * Determine whether the active checklist session legitimately applies to the current flight.
 * Applies ONLY when:
 *   1. The pilot explicitly selected a checklist pack manually (`manualPackOverride === true`), OR
 *   2. The OFP aircraft type Auto-Matches the active checklist family (`A330`, `A350`, `B777`, `EJETS`, etc.).
 * Unmatched/unsupported OFP aircraft types never fall back to an unrelated default checklist.
 */
export function isChecklistApplicableForFlight(aircraft, session) {
  if (!session?.pack) return false;
  if (session.manualPackOverride === true) return true;
  const matched = resolveChecklistFamily(aircraft);
  if (!matched) return false;
  return matched.id === session.pack.id || session.pack.familyGroup === matched.id;
}

/**
 * Evaluate OOOI prerequisite checklist warnings with both required gates enforced:
 *   1. "Enable Checklist Reminders" setting is explicitly ON (`remindersEnabled === true`), AND
 *   2. A valid checklist applies to the current flight (Auto-Matched or manually selected).
 */
export function evaluateGatedOooiChecklistWarning(event, session, { aircraft = null, remindersEnabled = DEFAULT_CHECKLIST_REMINDERS_ENABLED } = {}) {
  if (remindersEnabled !== true || !isChecklistApplicableForFlight(aircraft, session)) {
    return { incomplete: false, missingPhases: [], messages: [], primaryMessage: null };
  }
  return evaluateOooiChecklistWarning(event, session);
}

/**
 * Determine whether opening the CHECKLIST page should show the "Checklist Reminders Off" modal notice.
 */
export function shouldShowChecklistReminderNotice({ remindersEnabled = DEFAULT_CHECKLIST_REMINDERS_ENABLED, noticeDismissed = false } = {}) {
  return remindersEnabled !== true && noticeDismissed !== true;
}

/**
 * Evaluate whether prerequisite checklist phases for an OOOI event ('out'|'off'|'on'|'in') are complete.
 * Returns structured warning info with messages formatted as "<Phase Name> Checklist not complete".
 */
export function evaluateOooiChecklistWarning(event, session) {
  const key = String(event ?? '').trim().toLowerCase();
  const phaseIds = session?.pack?.oooiPrerequisites?.[key] ?? OOOI_PREREQUISITE_PHASES[key];
  if (!phaseIds?.length || !session) {
    return { incomplete: false, missingPhases: [], messages: [], primaryMessage: null };
  }
  const missingPhases = [];
  for (const phaseId of phaseIds) {
    const phase = session.pack.phases.find(p => p.id === phaseId);
    if (!phase) continue;
    if (!session.phaseProgress(phase.id).complete) {
      missingPhases.push({
        id: phase.id,
        title: phase.title,
        message: `${phase.title} Checklist not complete`,
      });
    }
  }
  const messages = missingPhases.map(p => p.message);
  return {
    incomplete: missingPhases.length > 0,
    missingPhases,
    messages,
    primaryMessage: messages[0] ?? null,
  };
}

/**
 * Pure interactive checklist progression state machine:
 * tracks active phase, manual per-item completion, phase completion detection, and serialization.
 */
export class ChecklistSessionState {
  constructor(pack = A330_CHECKLIST) {
    this.pack = pack || A330_CHECKLIST;
    this.activePhaseId = this.pack.phases[0]?.id ?? null;
    this.completedIds = new Set();
    this.manualPackOverride = false;
  }

  setPack(pack) {
    if (!pack || pack.id === this.pack.id) return false;
    this.pack = pack;
    this.activePhaseId = pack.phases[0]?.id ?? null;
    this.completedIds.clear();
    return true;
  }

  /** Explicitly select a checklist pack as a manual user override. */
  selectManualPack(pack) {
    if (!pack) return false;
    const changed = this.setPack(pack);
    this.manualPackOverride = true;
    return changed;
  }

  /**
   * Synchronize checklist pack with an active flight plan / simulator aircraft type.
   * Honors manual user overrides during same-flight refreshes; resets override on a new flight.
   */
  syncPlanAircraft(aircraft, { isNewFlight = false } = {}) {
    const matched = resolveChecklistFamily(aircraft);
    if (isNewFlight) {
      this.manualPackOverride = false;
      if (matched) this.setPack(matched);
      // A new flight of the same type still starts with an empty checklist.
      this.completedIds.clear();
      this.activePhaseId = this.pack.phases[0]?.id ?? null;
      return { matched, overridden: false };
    }
    if (this.manualPackOverride) {
      return { matched, overridden: true };
    }
    if (matched) this.setPack(matched);
    return { matched, overridden: false };
  }

  /** Clear manual override and re-follow the active flight plan aircraft type. */
  resetToAutoMatch(aircraft) {
    this.manualPackOverride = false;
    const matched = resolveChecklistFamily(aircraft);
    const changed = matched ? this.setPack(matched) : false;
    return { matched, changed };
  }

  getPhase(phaseId = this.activePhaseId) {
    return this.pack.phases.find(p => p.id === phaseId) ?? this.pack.phases[0] ?? null;
  }

  setActivePhase(phaseId) {
    const found = this.pack.phases.find(p => p.id === phaseId);
    if (!found) return false;
    this.activePhaseId = found.id;
    return true;
  }

  isCompleted(itemId) {
    return this.completedIds.has(itemId);
  }

  /** First uncompleted item in the phase, or null when the entire phase is complete. */
  nextActiveItemId(phaseId = this.activePhaseId) {
    const phase = this.getPhase(phaseId);
    if (!phase) return null;
    const next = phase.items.find(item => !this.completedIds.has(item.id));
    return next ? next.id : null;
  }

  phaseProgress(phaseId = this.activePhaseId) {
    const phase = this.getPhase(phaseId);
    if (!phase) return { done: 0, total: 0, status: 'pending', complete: false };
    const total = phase.items.length;
    let done = 0;
    for (const item of phase.items) {
      if (this.completedIds.has(item.id)) done += 1;
    }
    const complete = total > 0 && done === total;
    const status = complete ? 'completed' : done > 0 ? 'in-progress' : 'pending';
    return { done, total, status, complete };
  }

  overallProgress() {
    let phasesDone = 0;
    let itemsDone = 0;
    let itemsTotal = 0;
    for (const phase of this.pack.phases) {
      const p = this.phaseProgress(phase.id);
      if (p.complete) phasesDone += 1;
      itemsDone += p.done;
      itemsTotal += p.total;
    }
    return { phasesDone, phasesTotal: this.pack.phases.length, itemsDone, itemsTotal };
  }

  nextPhaseId(phaseId = this.activePhaseId) {
    const idx = this.pack.phases.findIndex(p => p.id === phaseId);
    if (idx < 0) return null;
    return this.pack.phases[idx].next ?? this.pack.phases[idx + 1]?.id ?? null;
  }

  toggleItem(itemId) {
    const phase = this.pack.phases.find(p => p.items.some(i => i.id === itemId));
    if (!phase) return null;
    let completed;
    if (this.completedIds.has(itemId)) {
      this.completedIds.delete(itemId);
      completed = false;
    } else {
      this.completedIds.add(itemId);
      completed = true;
    }
    const progress = this.phaseProgress(phase.id);
    return {
      phaseId: phase.id,
      itemId,
      completed,
      nextItemId: this.nextActiveItemId(phase.id),
      phaseComplete: progress.complete,
      progress,
    };
  }

  resetPhase(phaseId = this.activePhaseId) {
    const phase = this.getPhase(phaseId);
    if (!phase) return false;
    for (const item of phase.items) {
      this.completedIds.delete(item.id);
    }
    return true;
  }

  resetAll() {
    this.completedIds.clear();
  }

  serialize() {
    return {
      packId: this.pack.id,
      activePhaseId: this.activePhaseId,
      completedIds: [...this.completedIds],
      manualPackOverride: this.manualPackOverride,
    };
  }

  restore(saved) {
    if (!saved || typeof saved !== 'object') return false;
    if (saved.manualPackOverride === true && saved.packId) {
      const manualPack = AIRCRAFT_CHECKLISTS.find(p => p.id === saved.packId);
      if (manualPack) {
        this.pack = manualPack;
        this.manualPackOverride = true;
      }
    } else if (saved.packId && saved.packId !== this.pack.id) {
      return false;
    }
    const validIds = new Set(this.pack.phases.flatMap(p => p.items.map(i => i.id)));
    this.completedIds = new Set(
      (Array.isArray(saved.completedIds) ? saved.completedIds : []).filter(id => validIds.has(id)),
    );
    if (saved.activePhaseId && this.pack.phases.some(p => p.id === saved.activePhaseId)) {
      this.activePhaseId = saved.activePhaseId;
    } else {
      this.activePhaseId = this.pack.phases[0]?.id ?? null;
    }
    return true;
  }
}
