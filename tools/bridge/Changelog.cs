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
            new ReleaseNote("0.10.0", "5 Dec 2026", new string[]
            {
                "Live VATSIM traffic on MAP & Airport Map with CID self-filtering",
                "Curved RNP AR (RF/AF) procedure arcs & auto-ground Airport Map",
                "Aeroflot (AFL) Day/Night theme, logos, and UUEE ground layout",
                "Automatic startup update check & anchored Bridge modal dialogs",
                "Cabin PA Previous / Now Playing / Up Next queue with triggers",
                "SimBrief ESTIMATED Conclusion times & ICAO displaced thresholds",
            }),
            new ReleaseNote("0.9.0", "4 Dec 2026", new string[]
            {
                "Aero Chart Pro MAP with ICAO symbology, palettes, and presets",
                "Grid MORA, SUA, airway arrows/MEA, holdings, and inspect card",
                "Heavy aircraft runway filter and 5-category EFB Settings",
                "Dedicated Manuals tab in Bridge with logos and offline cache",
                "Strict GitHub Sign-In Only access for manuals and voice packs",
                "Redesigned Light and Night Flight Recovery dialog in Bridge",
            }),
            new ReleaseNote("0.8.0", "4 Dec 2026", new string[]
            {
                "Incremental Range updates, China mirrors, and themed update dialog",
                "Manual doors_closed announcement trigger across all 9 cabin packs",
                "Opt-in Minimize to tray on close with single-instance restore",
                "Flight session auto-save and 1-hour recovery in launcher and EFB",
                "Historical flight track on MAP with Track toggle and Clear Track",
                "WCAG AA text contrast and dialog theming across all 15 airlines",
            }),
        };
    }
}
