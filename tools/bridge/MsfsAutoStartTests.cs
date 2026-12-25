// Standalone unit tests for MSFS 2020 & 2024 exe.xml auto-start management.
// Compile with MsfsAutoStart.cs and /main:AkiEFB.Bridge.MsfsAutoStartTests /r:System.Xml.dll.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Xml;

namespace AkiEFB.Bridge
{
    internal static class MsfsAutoStartTests
    {
        static void Assert(bool ok, string message)
        {
            if (!ok) throw new Exception("ASSERT FAILED: " + message);
        }

        static void AssertNoUtf8Bom(string path)
        {
            byte[] bytes = File.ReadAllBytes(path);
            Assert(bytes.Length >= 3, "exe.xml is unexpectedly empty");
            bool hasBom = bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF;
            Assert(!hasBom, "exe.xml must be UTF-8 without BOM");
        }

        static int Main(string[] args)
        {
            string temp = Path.Combine(Path.GetTempPath(), "akiefb-msfs-autostart-tests-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(temp);
            try
            {
                string localAppData = Path.Combine(temp, "Local");
                string roamingAppData = Path.Combine(temp, "Roaming");
                string appDir = Path.Combine(temp, "Install caf\u00e9");
                string currentExe = Path.Combine(appDir, "AkiEFBBridge.exe");
                Directory.CreateDirectory(appDir);
                File.WriteAllText(currentExe, "stub-exe", new UTF8Encoding(false));

                // 1. CLI launch option parsing
                BridgeLaunchOptions plain = BridgeLaunchOptions.Parse(new string[0]);
                Assert(!plain.AutoStart && !plain.Minimized, "Default launch options should be false");
                BridgeLaunchOptions autoMin = BridgeLaunchOptions.Parse(new[] { "--autostart", "--minimized" });
                Assert(autoMin.AutoStart && autoMin.Minimized, "Expected --autostart --minimized to parse true");
                Assert(autoMin.DefaultSimulator == "msfs2024", "Existing exe.xml entries must keep the MSFS default");
                Assert(BridgeLaunchOptions.Parse(new[] { "--xplane" }).DefaultSimulator == null, "Manual launch should keep its usual default");
                BridgeLaunchOptions xp = BridgeLaunchOptions.Parse(new[] { "--autostart", "--minimized", "--xplane" });
                Assert(xp.Minimized && xp.AutoStart && xp.DefaultSimulator == "xplane", "X-Plane must not default to MSFS");
                BridgeLaunchOptions altCase = BridgeLaunchOptions.Parse(new[] { "-AUTOSTART", "-Minimized" });
                Assert(altCase.AutoStart && altCase.Minimized, "Expected case-insensitive single-dash flags to parse true");
                Console.WriteLine("PASS: CLI launch option parsing");

                // 2. Detection across all 4 MSFS editions + ignoring empty/uninstalled dirs
                string msfs2024Store = Path.Combine(localAppData, "Packages", "Microsoft.Limitless_8wekyb3d8bbwe", "LocalCache");
                string msfs2024Steam = Path.Combine(roamingAppData, "Microsoft Flight Simulator 2024");
                string msfs2020Store = Path.Combine(localAppData, "Packages", "Microsoft.FlightSimulator_8wekyb3d8bbwe", "LocalCache");
                string msfs2020Steam = Path.Combine(roamingAppData, "Microsoft Flight Simulator");
                Directory.CreateDirectory(msfs2024Store);
                Directory.CreateDirectory(msfs2024Steam);
                Directory.CreateDirectory(msfs2020Store);
                Directory.CreateDirectory(msfs2020Steam);
                // Empty directories without UserCfg.opt or exe.xml must NOT be detected.
                Assert(MsfsAutoStart.Detect(currentExe, localAppData, roamingAppData).Count == 0,
                    "Empty MSFS config directories should not be detected");

                File.WriteAllText(Path.Combine(msfs2024Store, "UserCfg.opt"), "Version 66\n");
                File.WriteAllText(Path.Combine(msfs2024Steam, "UserCfg.opt"), "Version 66\n");
                File.WriteAllText(Path.Combine(msfs2020Store, "UserCfg.opt"), "Version 66\n");
                File.WriteAllText(Path.Combine(msfs2020Steam, "UserCfg.opt"), "Version 66\n");

                List<MsfsInstallation> detected = MsfsAutoStart.Detect(currentExe, localAppData, roamingAppData);
                Assert(detected.Count == 4, "Expected all 4 MSFS editions detected, got " + detected.Count);
                Assert(detected[0].Id == "msfs2024-store" && detected[0].DisplayName == "MSFS 2024 (MS Store)", "Unexpected edition 0");
                Assert(detected[1].Id == "msfs2024-steam" && detected[1].DisplayName == "MSFS 2024 (Steam)", "Unexpected edition 1");
                Assert(detected[2].Id == "msfs2020-store" && detected[2].DisplayName == "MSFS 2020 (MS Store)", "Unexpected edition 2");
                Assert(detected[3].Id == "msfs2020-steam" && detected[3].DisplayName == "MSFS 2020 (Steam)", "Unexpected edition 3");
                foreach (var inst in detected) Assert(inst.State == MsfsEntryState.Disabled, "Initial state should be Disabled");
                Console.WriteLine("PASS: edition detection across MSFS 2020 & 2024 (MS Store + Steam)");

                // 3. Fresh exe.xml creation (UTF-8 no BOM, exact Launch.Addon fields, Unicode path)
                MsfsInstallation sim24 = detected[0];
                MsfsAutoStart.Enable(sim24, currentExe);
                Assert(sim24.State == MsfsEntryState.Enabled, "Expected Enabled after fresh Enable()");
                Assert(File.Exists(sim24.ExeXmlPath), "Fresh exe.xml not created");
                AssertNoUtf8Bom(sim24.ExeXmlPath);
                var freshDoc = new XmlDocument();
                freshDoc.Load(sim24.ExeXmlPath);
                Assert(freshDoc.DocumentElement.Name == "SimBase.Document", "Root must be SimBase.Document");
                Assert(freshDoc.DocumentElement.GetAttribute("Type") == "Launch", "MSFS launch document type");
                XmlNodeList addons = freshDoc.SelectNodes("//Launch.Addon");
                Assert(addons.Count == 1, "Expected 1 Launch.Addon in fresh exe.xml");
                Assert(addons[0]["Name"].InnerText == "AkiEFB Bridge", "Unexpected Name");
                Assert(addons[0]["Disabled"].InnerText == "False", "Unexpected Disabled");
                Assert(addons[0]["ManualLoad"].InnerText == "False", "Unexpected ManualLoad");
                Assert(addons[0]["Path"].InnerText == Path.GetFullPath(currentExe), "Unexpected Path");
                Assert(addons[0]["CommandLine"].InnerText == "--autostart --minimized", "Unexpected CommandLine");
                Assert(addons[0]["NewConsole"].InnerText == "False", "Unexpected NewConsole");
                Console.WriteLine("PASS: fresh exe.xml creation (UTF-8 no BOM, Unicode path)");

                // Older Bridge builds created SimConnect documents. A correct path alone
                // does not mean that MSFS will launch that entry automatically.
                freshDoc.DocumentElement.SetAttribute("Type", "SimConnect");
                freshDoc.Save(sim24.ExeXmlPath);
                MsfsAutoStart.InspectInto(sim24, currentExe);
                Assert(sim24.State == MsfsEntryState.NeedsRepair, "Legacy header needs repair");
                MsfsAutoStart.Enable(sim24, currentExe);
                freshDoc.Load(sim24.ExeXmlPath);
                Assert(freshDoc.DocumentElement.GetAttribute("Type") == "Launch", "Repair the old header");
                freshDoc.SelectSingleNode("//Launch.Addon/ManualLoad").InnerText = "True";
                freshDoc.SelectSingleNode("//Launch.Addon/CommandLine").InnerText = "";
                freshDoc.Save(sim24.ExeXmlPath);
                MsfsAutoStart.InspectInto(sim24, currentExe);
                Assert(sim24.State == MsfsEntryState.NeedsRepair, "Manual or incomplete entry needs repair");
                MsfsAutoStart.Enable(sim24, currentExe);
                Assert(sim24.State == MsfsEntryState.Enabled, "Repair should produce an enabled entry");
                foreach (string flag in new[] { "Disabled", "Launch.ManualLoad" })
                {
                    freshDoc.Load(sim24.ExeXmlPath);
                    freshDoc.DocumentElement[flag].InnerText = "True";
                    freshDoc.Save(sim24.ExeXmlPath);
                    string blocked = File.ReadAllText(sim24.ExeXmlPath);
                    MsfsAutoStart.InspectInto(sim24, currentExe);
                    Assert(sim24.LaunchBlock != null, "Must surface global launch restrictions");
                    bool refused = false;
                    try { MsfsAutoStart.Enable(sim24, currentExe); }
                    catch (InvalidDataException) { refused = true; }
                    Assert(refused && File.ReadAllText(sim24.ExeXmlPath) == blocked, "Do not change global launch restrictions");
                    freshDoc.DocumentElement[flag].InnerText = "False";
                    freshDoc.Save(sim24.ExeXmlPath);
                }
                Console.WriteLine("PASS: launch repair and global settings protection");

                // 4. Preserve existing third-party add-ons, comments, root Type="Launch", create .bak, idempotent enable/disable
                MsfsInstallation sim20 = detected[3];
                string existingXml =
                    "<?xml version=\"1.0\" encoding=\"Windows-1252\"?>\r\n" +
                    "<SimBase.Document Type=\"Launch\" version=\"1,0\">\r\n" +
                    "  <Descr>Launch</Descr>\r\n" +
                    "  <Filename>exe.xml</Filename>\r\n" +
                    "  <Disabled>False</Disabled>\r\n" +
                    "  <!-- Keep third-party addons untouched -->\r\n" +
                    "  <Launch.Addon>\r\n" +
                    "    <Name>FSUIPC7</Name>\r\n" +
                    "    <Disabled>False</Disabled>\r\n" +
                    "    <Path>C:\\FSUIPC7\\FSUIPC7.exe</Path>\r\n" +
                    "    <CommandLine>-auto</CommandLine>\r\n" +
                    "  </Launch.Addon>\r\n" +
                    "  <Launch.Addon>\r\n" +
                    "    <Name>Couatl</Name>\r\n" +
                    "    <Disabled>False</Disabled>\r\n" +
                    "    <Path>C:\\Addon Manager\\couatl64\\couatl64_MSFS.exe</Path>\r\n" +
                    "  </Launch.Addon>\r\n" +
                    "</SimBase.Document>\r\n";
                File.WriteAllText(sim20.ExeXmlPath, existingXml, new UTF8Encoding(false));

                MsfsAutoStart.Enable(sim20, currentExe);
                Assert(sim20.State == MsfsEntryState.Enabled, "Expected Enabled on existing exe.xml");
                AssertNoUtf8Bom(sim20.ExeXmlPath);
                string bakPath = sim20.ExeXmlPath + MsfsAutoStart.BackupSuffix;
                Assert(File.Exists(bakPath), "Backup .akiefb.bak was not created");
                Assert(File.ReadAllText(bakPath, Encoding.UTF8) == existingXml, "Backup contents did not match pre-edit exe.xml");

                // Calling Enable() a second time must be idempotent (no duplicate Launch.Addon).
                MsfsAutoStart.Enable(sim20, currentExe);
                string afterEnableText = File.ReadAllText(sim20.ExeXmlPath, Encoding.UTF8);
                Assert(afterEnableText.Contains("<!-- Keep third-party addons untouched -->"), "Comment was lost");
                var docAfterEnable = new XmlDocument();
                docAfterEnable.LoadXml(afterEnableText);
                Assert(docAfterEnable.DocumentElement.GetAttribute("Type") == "Launch", "Existing root Type=\"Launch\" was not preserved");
                XmlNodeList addonsAfterEnable = docAfterEnable.SelectNodes("//Launch.Addon");
                Assert(addonsAfterEnable.Count == 3, "Expected exactly 3 Launch.Addon nodes (FSUIPC7 + Couatl + AkiEFB), got " + addonsAfterEnable.Count);
                Assert(addonsAfterEnable[0]["Name"].InnerText == "FSUIPC7", "FSUIPC7 missing");
                Assert(addonsAfterEnable[1]["Name"].InnerText == "Couatl", "Couatl missing");
                Assert(addonsAfterEnable[2]["Name"].InnerText == "AkiEFB Bridge", "AkiEFB Bridge missing");

                // Disable must remove ONLY AkiEFB Bridge and preserve FSUIPC7 + Couatl + comments.
                MsfsAutoStart.Disable(sim20, currentExe);
                Assert(sim20.State == MsfsEntryState.Disabled, "Expected Disabled after Disable()");
                AssertNoUtf8Bom(sim20.ExeXmlPath);
                string afterDisableText = File.ReadAllText(sim20.ExeXmlPath, Encoding.UTF8);
                Assert(afterDisableText.Contains("<!-- Keep third-party addons untouched -->"), "Comment lost after Disable");
                var docAfterDisable = new XmlDocument();
                docAfterDisable.LoadXml(afterDisableText);
                XmlNodeList addonsAfterDisable = docAfterDisable.SelectNodes("//Launch.Addon");
                Assert(addonsAfterDisable.Count == 2, "Expected 2 third-party addons preserved after Disable");
                Assert(addonsAfterDisable[0]["Name"].InnerText == "FSUIPC7", "FSUIPC7 missing after Disable");
                Assert(addonsAfterDisable[1]["Name"].InnerText == "Couatl", "Couatl missing after Disable");

                // Second Disable() must be a safe no-op.
                MsfsAutoStart.Disable(sim20, currentExe);
                Assert(sim20.State == MsfsEntryState.Disabled, "Repeated Disable failed");
                Console.WriteLine("PASS: third-party preservation, backup creation, and idempotent enable/disable");

                // 5. Stale path detection, non-hijack when old exe exists, auto-heal when old exe is missing
                string oldDir = Path.Combine(temp, "OldVersion");
                string oldExe = Path.Combine(oldDir, "AkiEFBBridge.exe");
                Directory.CreateDirectory(oldDir);
                File.WriteAllText(oldExe, "old-stub", new UTF8Encoding(false));
                MsfsAutoStart.Enable(sim24, oldExe);

                List<MsfsInstallation> checkStale = MsfsAutoStart.Detect(currentExe, localAppData, roamingAppData);
                Assert(checkStale[0].State == MsfsEntryState.StalePath, "Expected StalePath when registered to another existing folder");
                Assert(String.Equals(checkStale[0].RegisteredPath, Path.GetFullPath(oldExe), StringComparison.OrdinalIgnoreCase), "RegisteredPath mismatch");

                // When oldExe still exists on disk, AutoHealMissingPaths must NOT silently hijack it.
                int healedWhilePresent = MsfsAutoStart.AutoHealMissingPaths(currentExe, localAppData, roamingAppData);
                Assert(healedWhilePresent == 0, "AutoHealMissingPaths should not overwrite an existing alternate install");

                // Once oldExe is deleted (moved/removed folder), AutoHealMissingPaths heals automatically.
                File.Delete(oldExe);
                int healedAfterDelete = MsfsAutoStart.AutoHealMissingPaths(currentExe, localAppData, roamingAppData);
                Assert(healedAfterDelete == 1, "Expected 1 healed installation after old exe removed, got " + healedAfterDelete);
                List<MsfsInstallation> checkHealed = MsfsAutoStart.Detect(currentExe, localAppData, roamingAppData);
                Assert(checkHealed[0].State == MsfsEntryState.Enabled, "Expected Enabled after auto-heal");
                Console.WriteLine("PASS: stale-path detection and safe auto-heal");

                // 6. Malformed XML protection (never overwrite broken exe.xml)
                MsfsInstallation simBroken = detected[1];
                string brokenRaw = "<SimBase.Document Type=\"SimConnect\"><Launch.Addon><Name>Bad & Broken";
                File.WriteAllText(simBroken.ExeXmlPath, brokenRaw, new UTF8Encoding(false));
                MsfsAutoStart.InspectInto(simBroken, currentExe);
                Assert(simBroken.State == MsfsEntryState.Malformed, "Expected Malformed state");
                Assert(!String.IsNullOrEmpty(simBroken.ErrorMessage) && simBroken.ErrorMessage.Contains(simBroken.ExeXmlPath),
                    "Malformed ErrorMessage should include file path");

                bool threwEnable = false;
                try { MsfsAutoStart.Enable(simBroken, currentExe); }
                catch (InvalidDataException ex) { threwEnable = ex.Message.Contains(simBroken.ExeXmlPath); }
                Assert(threwEnable, "Enable() must reject malformed exe.xml with file path");
                Assert(File.ReadAllText(simBroken.ExeXmlPath, Encoding.UTF8) == brokenRaw, "Malformed exe.xml was altered by Enable()");

                bool threwDisable = false;
                try { MsfsAutoStart.Disable(simBroken, currentExe); }
                catch (InvalidDataException ex) { threwDisable = ex.Message.Contains(simBroken.ExeXmlPath); }
                Assert(threwDisable, "Disable() must reject malformed exe.xml with file path");
                Assert(File.ReadAllText(simBroken.ExeXmlPath, Encoding.UTF8) == brokenRaw, "Malformed exe.xml was altered by Disable()");
                Console.WriteLine("PASS: malformed XML non-destructive protection");

                return 0;
            }
            finally
            {
                if (Path.GetFullPath(temp).StartsWith(Path.GetFullPath(Path.GetTempPath()), StringComparison.OrdinalIgnoreCase))
                {
                    try { Directory.Delete(temp, true); } catch { }
                }
            }
        }
    }
}
