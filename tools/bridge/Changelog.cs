using System;

namespace AkiEFB
{
    // One released version and the notes the About tab prints for it.
    internal sealed class ReleaseNote
    {
        public readonly string Version;
        public readonly string Date;
        public readonly string[] Lines;

        public ReleaseNote(string version, string date, string[] lines)
        {
            Version = version;
            Date = date;
            Lines = lines;
        }
    }

    internal static class Changelog
    {
        // Newest first, five entries; the About tab shows exactly this list.
        // When a release ships, add its entry at the top and drop the oldest one.
        public static readonly ReleaseNote[] Releases =
        {
            new ReleaseNote("0.15.1", "14 Dec 2026", new string[]
            {
                "Auto-start minimized with MSFS 2020 & 2024 via Settings",
                "Color-code DEP, ARR and OTHER traffic with an Airport Map legend",
                "Auto-supplement uncovered AIRAC stand aprons and update EDDM",
                "Preserve OOOI detection across mid-flight telemetry gaps",
                "Resolve IATA callsign logos like CX584 and retry failed loads",
            }),
            new ReleaseNote("0.15.0", "12 Dec 2026", new string[]
            {
                "Replay the What's new tour from Settings > System",
                "Open the original SimBrief OFP from the preview or header",
                "Choose DEP and ARR procedures by runway with OFP suggestions",
                "Load airport detail on demand and find VATSIM under Layers",
                "Read international NOTAM headlines alongside the original text",
                "Improve OPS recovery, AIRAC imports and MSFS radio tuning",
            }),
            new ReleaseNote("0.14.0", "11 Dec 2026", new string[]
            {
                "Enlarged bottom-center ENROUTE | AIRPORT MAP pill switcher",
                "Auto-switch from Airport Map to Enroute on takeoff liftoff",
                "Altitude & ground-speed dynamic auto-zoom while following",
                "Navigraph-style Route -> Modify editor with live navdata parse",
                "Seamless DEP/ARR procedure linkage & revert-to-OFP support",
            }),
            new ReleaseNote("0.13.1", "11 Dec 2026", new string[]
            {
                "Keep departure METAR pop-ups active until passing Transition Altitude",
                "Resolve departure TA from SimBrief OFP, navdata, or 10,000 ft fallback",
                "Stop arrival METAR pop-ups immediately after landing (#11)",
                "Automatically re-enable arrival METAR alerts on go-around",
            }),
            new ReleaseNote("0.13.0", "9 Dec 2026", new string[]
            {
                "Manual OOOI UTC editing on OTP with AUTO/MAN provenance badges",
                "Native in-process Bridge cabin audio engine (zero PowerShell)",
                "Embraer E-Jets (E170/175/190/195) 9-phase Normal Checklist",
                "Default-OFF Checklist Reminders toggle & unmatched-aircraft gate",
                "Persist GitHub auth in LocalAppData across Bridge upgrades",
                "Frontend version mismatch banner with cache-bypass reload",
            }),
        };
    }
}
