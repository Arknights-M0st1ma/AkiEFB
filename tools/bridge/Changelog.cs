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
            new ReleaseNote("0.12.0", "8 Dec 2026", new string[]
            {
                "Interactive Normal Checklists for A330, A350, and B777 fleets",
                "Auto-match flight plan aircraft with manual override & reset",
                "OOOI prerequisite checklist warnings on OUT, OFF, ON, and IN",
                "VATSIM CTR overlay, pale-blue entry popup, and COM1 STBY tune",
                "Ground taxi APPROACHING RWY runway incursion warning banner",
                "MAP weather radar, MORA zoom threshold, and boarding music boost",
            }),
            new ReleaseNote("0.11.0", "7 Dec 2026", new string[]
            {
                "Finnair (FIN) Nordic Day/Night theme, logos, and Bridge icons",
                "Detailed EFHK (Helsinki) and LFPG (Paris CDG) airport ground maps",
                "Cathay Pacific (Regional) and Finnair cabin PA voice packs",
                "Environmental Icing Conditions topbar advisory pill and modal",
                "Local AppData OPS Flight History, SVG track map, and recent OFPs",
                "ICAO SIGWX overlays, clean MAP defaults, and Airport Map switcher",
            }),
        };
    }
}
