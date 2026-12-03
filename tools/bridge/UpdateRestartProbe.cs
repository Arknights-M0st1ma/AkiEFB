// Test-only launcher replacement used by UpdateInstallerTests.
using System;
using System.IO;
internal static class UpdateRestartProbe
{
    static void Main() { File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "restarted.txt"), "ok"); }
}
