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
            new ReleaseNote("0.8.0", "4 Dec 2026", new string[]
            {
                "Incremental Range updates, China mirrors, and themed update dialog",
                "Manual doors_closed announcement trigger across all 9 cabin packs",
                "Opt-in Minimize to tray on close with single-instance restore",
                "Flight session auto-save and 1-hour recovery in launcher and EFB",
                "Historical flight track on MAP with Track toggle and Clear Track",
                "WCAG AA text contrast and dialog theming across all 15 airlines",
            }),
            new ReleaseNote("0.7.7", "3 Dec 2026", new string[]
            {
                "Replace DASH placeholders with a live Flight Status card",
                "Add Munich Airport (EDDM) offline OpenStreetMap ground layout",
                "Add first-launch User Agreement dialog to the Windows launcher",
                "Adopt MIT License for AkiEFB source code and portable builds",
            }),
            new ReleaseNote("0.7.6", "3 Dec 2026", new string[]
            {
                "Public update checks work without a GitHub token",
                "Optional token remains supported for private or rate-limited use",
                "Private manuals and voice packs keep independent GitHub sign-in",
            }),
            new ReleaseNote("0.7.5", "3 Dec 2026", new string[]
            {
                "Portable builds include third-party licenses and API notices",
                "Update xz to the official Windows release",
                "VATSIM ATIS is the default; real feeds require authorization",
            }),
            new ReleaseNote("0.7.4", "3 Dec 2026", new string[]
            {
                "Boarding music keeps playing until pushback",
                "Cabin PA gains a Music volume slider and a MUSIC key",
                "A background track that stops by itself is restarted",
                "OOOI IN records the first engine shutdown at the gate",
                "Efficiency on DASH is a readout without a detail sheet",
            }),
        };
    }
}
