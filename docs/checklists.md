# Aircraft checklists

**For desktop flight simulation only.** AkiEFB uses condensed, manually checked adaptations of normal procedures. They are unsuitable for real flight, training or operational decisions. Operators, revisions and installed equipment differ. The app does not reproduce an approved checklist, sense switch positions or cover abnormal and emergency procedures.

## Using the checklist

Open **DASH → CHECKLIST**. Confirm the aircraft in the menu before checking off a row. A blank such as `___` means to read the value for the simulated flight. A memo with several subitems is one check. Review every applicable subitem before tapping it.

The aircraft menu overrides the match for the current flight. **Auto-Match** returns to the flight plan. Switching packs clears the current marks. A refresh keeps the flight's saved selection and checks. A different flight starts with its own progress, even if the aircraft type is the same.

**Settings → Simulator → Enable Checklist Reminders** is optional. The reminders compare completed phases with block departure, liftoff, touchdown and block arrival. They never complete items. Conditional checks such as a departure change or missed approach are outside those prerequisites.

## Choosing the variant

AkiEFB uses the SimBrief type and model name for matching. The rules account for [FAA aircraft type designators](https://www.faa.gov/documentLibrary/media/Order/2024-04-29_FAA_Order_JO_7360.1J_Aircraft_Type_Designators--post.pdf#page=25) and common simulator names. See the [fleet table](../README.md#1-flight-planning--checklist-system) for examples.

- **A220** uses a common A220-300 reference for the -100 and -300.
- **A320** defaults to ceo for a generic A320. A neo code or an explicit neo model or engine name selects the neo pack. Model suffixes such as `N`, `NX` and `NY` follow the [EASA A.064 type certificate](https://www.easa.europa.eu/en/downloads/16507/en#page=93).
- **737** distinguishes the NG designator `B737` and the model 737-800 from the MAX designator `B38M` and the model 737-8.
- **747** defaults to passenger when the only information is `B744` or `B748`. A freighter name such as 747-400ERF, 747-400BCF or 747-8F selects the cargo pack. A cargo weight or an empty cabin alone cannot identify a freighter. Select the freighter manually if the plan omits that information.
- **767** uses a single 767-300 baseline across the supported family. Check the installed gear lever in the simulator.

## Procedure references

These are examples used to build the simulator packs. Some manuals are historical or hosted by third parties. Dates and applicability belong to the cited editions. The app works offline without downloading any manuals.

### Airbus

- **A220** follows the normal phases in [A220-300 FCOM volume 2, chapter 3](https://www.scribd.com/document/1036054391/A220-300-FCOM-Vol-2), with [an earlier volume 2 edition](https://randomflightdatabase.fr/docs/Manuel%20Aviation/Airbus/A220/a220-300-cs300-bd500-1a11-flight-crew-operating-manual-volume-2-2-13nbsped.pdf#page=165) and [a pilot's overview of the electronic checklist](https://www.fzt.haw-hamburg.de/pers/Scholz/dglr/hh/text_2024_06_06_A220.pdf#page=67) for context. Power On applies to an unpowered aircraft. The high-altitude phase is conditional. The usual path leads from Before Landing to After Landing. Select After Go-Around from the phase list after a missed approach, then reset the approach and landing phases to repeat them.
- **A320ceo and A320neo** follow the same phase sequence in the [Airbus enhanced checklist briefing](https://www.scribd.com/document/752953217/Enhanced-Checklists-and-SOPs-Familiarization-Briefing-Last-updated-10-11-2023). The ceo pack uses the [Qatar Airways A320-214 normal checklist, revision 40](https://studylib.net/doc/29172633/qtr-a320-qrh) for the nose steering memo, flight control check after start and extended securing sequence. The neo pack follows the [A320 CPA21 QRH, C3](https://www.scribd.com/document/875079287/CX-A320Neo-CPA21-QRH-221116) for final loadsheet confirmation and the control check during taxi. These differences come from the example operators. The After Start cue identifies the engine family using [Airbus A320 aircraft characteristics](https://www.aircraft.airbus.com/sites/g/files/jlcbta126/files/2024-06/AC_A320_0624.pdf#page=298).
- **A380** uses the A380 sections of the [enhanced checklist briefing](https://www.scribd.com/document/752953217/Enhanced-Checklists-and-SOPs-Familiarization-Briefing-Last-updated-10-11-2023) and [A380 normal procedures](https://www.scribd.com/document/745888527/a380-Sop-for-New-Checklists). The simulated ECAM memos and parking checks reflect that layout. There is no separate After Landing checklist in this sequence, so no checklist reminder fires at block arrival.

### Boeing

- **737 NG** uses the normal checklist chapter in the [737 QRH](https://public.kuperkorner.net/airplane_stockpile/B737/B737%20QRH.pdf#page=26) and the [737-800 QRH](https://allafricanairways.com/wp-content/uploads/2023/07/737-800-Quick-Reference-Handbook-QRH-1.pdf#page=20). The pack assumes a normal two-engine taxi and allows for different probe heat panels.
- **737 MAX** uses the common 737 checklist structure, [737 MAX 8 FCOM normal procedures, NP.21](https://studylib.net/doc/28534894/b737-max-8-fcom) and the [737 MAX differences handout, landing gear](https://studylib.net/doc/27426156/737-max-differences-handout-rev-01). The MAX lever has two positions. Only the NG pack calls for the OFF detent after gear retraction.
- **747-400 passenger and freighter** use [747-400 QRH, chapter NC](https://studylib.net/doc/28248990/747-400-om-tbc-c-091001-qrh-b2p-unlocked). The cargo pack draws on [Martinair 747-400 FCOM volume 1, Before Start](https://studylib.net/doc/27121591/747-400-fcom-mph-vol-1) for the main deck, nose door where installed and extra crew area. Some of these checks come from the associated procedures.
- **747-8 passenger and freighter** follow [Korean Air 747-8 POM, sections 5.3 and 5.11](https://www.scribd.com/document/1077249338/B747-8-POM-Rev-33). The passenger pack includes lower recirculation fan selections. The freighter pack checks cargo doors and uses the supernumerary area in place of passenger cabin prompts. The [Boeing 747-8 aircraft characteristics](https://www.boeing.com/content/dam/boeing/v2/airports/acaps/747-8_Rev_D.pdf#page=11) illustrate the configurations.
- **767** uses [767 QRH, chapter NC](https://manualzz.com/doc/24262683/boeing-767-airplane-quick-reference-handbook) and the [767-300 standard operating procedures](https://vorholdings.com/wp-content/uploads/B767-300-SOP-English.pdf#page=12). The checks include duct isolation, destination pressurization and window heating.
