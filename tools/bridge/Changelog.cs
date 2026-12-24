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
            new ReleaseNote("0.19.0", "24 Dec 2026", new string[]
            {
                "Tap a fix on MAP for EFB Direct To and track it in LOG",
                "Check skipped fixes, distance, ETA and fuel or cancel the shortcut",
                "Switch ENROUTE between north up and heading up",
                "Review DEP and ARR transitions and compare OFP route matches",
                "Find AIRAC in Layers and keep map credits steady while zooming",
                "Detect OUT even when parking brake readings are unreliable",
            }),
            new ReleaseNote("0.18.0", "22 Dec 2026", new string[]
            {
                "Add 11 Airbus and Boeing checklists (16 fleet packs total)",
                "Redesign DEP/ARR picker with stepper, Legs Inspector & Undo footer",
                "Sync top DEP/ARR dropdowns bidirectionally and auto-fit map previews",
                "Choose Real-world, VATSIM or pasted ATIS on DEP and ARR",
                "Sync DEP and ARR procedure selections automatically into LOG",
            }),
            new ReleaseNote("0.17.0", "21 Dec 2026", new string[]
            {
                "Compare SID, STAR and approach paths on an interactive map",
                "Preview ATIS runways and transitions on desktop or iPad",
                "Match APP speed tags to STAR style across MAP, DEP and ARR",
                "Keep Cabin PA music ready across active and completed flights",
                "Stop expiring AIRAC cycles from warning as out of date",
                "Align OOOI planned times and OTP deltas to OFP estimates",
            }),
            new ReleaseNote("0.16.0", "17 Dec 2026", new string[]
            {
                "Start Cabin PA in AUTO and match installed packs to your OFP",
                "Try five new voice packs with boarding and arrival playlists",
                "Back up your OPS flights and settings from Settings > Backup",
                "Review de-icing options and track holdover time on DEP",
                "Use heading up on Airport Map and open it on touchdown",
                "Check OOOI diagnostics, Japanese QNH and OPS landing grades",
            }),
            new ReleaseNote("0.15.1", "14 Dec 2026", new string[]
            {
                "Auto-start minimized with MSFS 2020 & 2024 via Settings",
                "Color-code DEP, ARR and OTHER traffic with an Airport Map legend",
                "Auto-supplement uncovered AIRAC stand aprons and update EDDM",
                "Preserve OOOI detection across mid-flight telemetry gaps",
                "Resolve IATA callsign logos like CX584 and retry failed loads",
            }),
        };
    }
}
