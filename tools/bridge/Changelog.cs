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
            new ReleaseNote("0.7.3", "2 Dec 2026", new string[]
            {
                "Lufthansa voice pack with boarding and de-boarding music",
                "JAL Domestic is now JAL Domestic · Inbound HND",
            }),
            new ReleaseNote("0.7.2", "2 Dec 2026", new string[]
            {
                "Cabin PA follows the EFB theme and groups announcement keys",
                "Landing lights cue takeoff calls after the safety demo",
                "JAL Domestic adds a Haneda departure voice pack",
                "OPS charts and WX text use readable theme colors",
                "Voice packs shows airline marks and OFP loading stays visible",
            }),
        };
    }
}
