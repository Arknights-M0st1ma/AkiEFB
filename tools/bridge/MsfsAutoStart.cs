// MSFS 2020 & MSFS 2024 exe.xml auto-launch detection and safe XML management.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Xml;

namespace AkiEFB.Bridge
{
    internal enum MsfsEdition
    {
        Msfs2024Store,
        Msfs2024Steam,
        Msfs2020Store,
        Msfs2020Steam,
    }

    internal enum MsfsEntryState
    {
        Disabled,
        Enabled,
        StalePath,
        NeedsRepair,
        Malformed,
    }

    internal sealed class MsfsInstallation
    {
        public MsfsEdition Edition { get; set; }
        public string Id { get; set; }
        public string DisplayName { get; set; }
        public string ShortLabel { get; set; }
        public string Distribution { get; set; }
        public string ConfigDir { get; set; }
        public string ExeXmlPath { get; set; }
        public MsfsEntryState State { get; set; }
        public string RegisteredPath { get; set; }
        public string ErrorMessage { get; set; }
        public string LaunchBlock { get; set; }
    }

    internal sealed class BridgeLaunchOptions
    {
        public bool AutoStart { get; set; }
        public bool Minimized { get; set; }
        bool xplane;
        public string DefaultSimulator { get { return AutoStart ? (xplane ? "xplane" : "msfs2024") : null; } }

        public static BridgeLaunchOptions Parse(string[] args)
        {
            var opts = new BridgeLaunchOptions();
            if (args == null) return opts;
            foreach (string raw in args)
            {
                if (String.IsNullOrEmpty(raw)) continue;
                string arg = raw.Trim();
                if (arg.Equals("--autostart", StringComparison.OrdinalIgnoreCase)
                    || arg.Equals("-autostart", StringComparison.OrdinalIgnoreCase))
                {
                    opts.AutoStart = true;
                }
                else if (arg.Equals("--minimized", StringComparison.OrdinalIgnoreCase)
                    || arg.Equals("-minimized", StringComparison.OrdinalIgnoreCase))
                {
                    opts.Minimized = true;
                }
                else if (arg.Equals("--xplane", StringComparison.OrdinalIgnoreCase))
                {
                    opts.xplane = true;
                }
            }
            return opts;
        }
    }

    internal static class MsfsAutoStart
    {
        internal const string AddonName = "AkiEFB Bridge";
        internal const string DefaultCommandLine = "--autostart --minimized";
        internal const string BackupSuffix = ".akiefb.bak";
        const string LaunchDescription = "Auto launch external applications on MSFS start";

        static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);

        struct EditionSpec
        {
            public MsfsEdition Edition;
            public string Id;
            public string DisplayName;
            public string ShortLabel;
            public string Distribution;
            public bool UseLocalAppData;
            public string[] RelativeParts;
        }

        static readonly EditionSpec[] Specs =
        {
            new EditionSpec
            {
                Edition = MsfsEdition.Msfs2024Store,
                Id = "msfs2024-store",
                DisplayName = "MSFS 2024 (MS Store)",
                ShortLabel = "MSFS 2024",
                Distribution = "MS Store",
                UseLocalAppData = true,
                RelativeParts = new[] { "Packages", "Microsoft.Limitless_8wekyb3d8bbwe", "LocalCache" },
            },
            new EditionSpec
            {
                Edition = MsfsEdition.Msfs2024Steam,
                Id = "msfs2024-steam",
                DisplayName = "MSFS 2024 (Steam)",
                ShortLabel = "MSFS 2024",
                Distribution = "Steam",
                UseLocalAppData = false,
                RelativeParts = new[] { "Microsoft Flight Simulator 2024" },
            },
            new EditionSpec
            {
                Edition = MsfsEdition.Msfs2020Store,
                Id = "msfs2020-store",
                DisplayName = "MSFS 2020 (MS Store)",
                ShortLabel = "MSFS 2020",
                Distribution = "MS Store",
                UseLocalAppData = true,
                RelativeParts = new[] { "Packages", "Microsoft.FlightSimulator_8wekyb3d8bbwe", "LocalCache" },
            },
            new EditionSpec
            {
                Edition = MsfsEdition.Msfs2020Steam,
                Id = "msfs2020-steam",
                DisplayName = "MSFS 2020 (Steam)",
                ShortLabel = "MSFS 2020",
                Distribution = "Steam",
                UseLocalAppData = false,
                RelativeParts = new[] { "Microsoft Flight Simulator" },
            },
        };

        internal static List<MsfsInstallation> Detect(string currentExePath, string localAppData = null, string roamingAppData = null)
        {
            string local = localAppData ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string roaming = roamingAppData ?? Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            var list = new List<MsfsInstallation>();

            foreach (EditionSpec spec in Specs)
            {
                string rootBase = spec.UseLocalAppData ? local : roaming;
                if (String.IsNullOrEmpty(rootBase)) continue;
                string configDir = rootBase;
                foreach (string part in spec.RelativeParts) configDir = Path.Combine(configDir, part);
                if (!IsInstalledConfigDir(configDir)) continue;

                string exeXmlPath = Path.Combine(configDir, "exe.xml");
                var install = new MsfsInstallation
                {
                    Edition = spec.Edition,
                    Id = spec.Id,
                    DisplayName = spec.DisplayName,
                    ShortLabel = spec.ShortLabel,
                    Distribution = spec.Distribution,
                    ConfigDir = configDir,
                    ExeXmlPath = exeXmlPath,
                };
                InspectInto(install, currentExePath);
                list.Add(install);
            }
            return list;
        }

        static bool IsInstalledConfigDir(string configDir)
        {
            if (String.IsNullOrEmpty(configDir) || !Directory.Exists(configDir)) return false;
            return File.Exists(Path.Combine(configDir, "UserCfg.opt"))
                || File.Exists(Path.Combine(configDir, "exe.xml"));
        }

        static bool IsTrue(XmlElement element, string name)
        {
            string value = ChildText(element, name);
            return value == "1" || String.Equals(value, "true", StringComparison.OrdinalIgnoreCase);
        }

        static string LaunchBlock(XmlElement root)
        {
            if (IsTrue(root, "Disabled")) return "exe.xml disables all add-ons.";
            if (IsTrue(root, "Launch.ManualLoad")) return "exe.xml sets all add-ons to manual launch.";
            return null;
        }

        // Only correct the old document header generated by this launcher.
        static bool LegacyHeader(XmlElement root)
        {
            return root.GetAttribute("Type") == "SimConnect" && ChildText(root, "Descr") == LaunchDescription
                && ChildText(root, "Filename") == "exe.xml";
        }

        internal static void InspectInto(MsfsInstallation install, string currentExePath)
        {
            install.State = MsfsEntryState.Disabled;
            install.RegisteredPath = null;
            install.ErrorMessage = null;
            install.LaunchBlock = null;

            if (!File.Exists(install.ExeXmlPath)) return;

            XmlDocument doc;
            try
            {
                doc = LoadSafeXml(install.ExeXmlPath);
            }
            catch (Exception ex)
            {
                install.State = MsfsEntryState.Malformed;
                install.ErrorMessage = "Invalid XML in " + install.ExeXmlPath + ": " + ex.Message;
                return;
            }

            if (doc.DocumentElement == null || !String.Equals(doc.DocumentElement.Name, "SimBase.Document", StringComparison.OrdinalIgnoreCase))
            {
                install.State = MsfsEntryState.Malformed;
                install.ErrorMessage = "Unexpected root element in " + install.ExeXmlPath;
                return;
            }

            install.LaunchBlock = LaunchBlock(doc.DocumentElement);
            List<XmlElement> matches = FindAkiAddons(doc.DocumentElement);
            if (matches.Count == 0) return;

            XmlElement primary = matches[0];
            string registeredPath = ChildText(primary, "Path");
            install.RegisteredPath = registeredPath;

            if (IsTrue(primary, "Disabled"))
            {
                install.State = MsfsEntryState.Disabled;
                return;
            }

            if (!String.IsNullOrEmpty(registeredPath) && PathsEqual(registeredPath, currentExePath))
            {
                bool repair = LegacyHeader(doc.DocumentElement) || matches.Count > 1 || IsTrue(primary, "ManualLoad")
                    || !String.Equals(ChildText(primary, "CommandLine"), DefaultCommandLine, StringComparison.OrdinalIgnoreCase);
                install.State = repair ? MsfsEntryState.NeedsRepair : MsfsEntryState.Enabled;
            }
            else
            {
                install.State = MsfsEntryState.StalePath;
            }
        }

        internal static MsfsInstallation Enable(MsfsInstallation target, string currentExePath)
        {
            if (target == null) throw new ArgumentNullException("target");
            if (String.IsNullOrEmpty(currentExePath)) throw new ArgumentException("Executable path is required.", "currentExePath");

            string normalizedExe = NormalizePath(currentExePath);
            string path = target.ExeXmlPath;
            XmlDocument doc;

            if (File.Exists(path))
            {
                try
                {
                    doc = LoadSafeXml(path);
                }
                catch (Exception ex)
                {
                    throw new InvalidDataException("Cannot modify malformed exe.xml (" + ex.Message + "). Check " + path, ex);
                }

                if (doc.DocumentElement == null || !String.Equals(doc.DocumentElement.Name, "SimBase.Document", StringComparison.OrdinalIgnoreCase))
                {
                    throw new InvalidDataException("Cannot modify exe.xml with unexpected root element. Check " + path);
                }

                XmlElement root = doc.DocumentElement;
                string block = LaunchBlock(root);
                if (block != null) throw new InvalidDataException(block);
                BackupFile(path);
                if (LegacyHeader(root)) root.SetAttribute("Type", "Launch");
                List<XmlElement> matches = FindAkiAddons(root);
                if (matches.Count > 0)
                {
                    UpdateAddonElement(doc, matches[0], normalizedExe);
                    for (int i = 1; i < matches.Count; i++) RemoveAddonElement(matches[i]);
                }
                else
                {
                    AppendAddonElement(doc, root, normalizedExe);
                }
            }
            else
            {
                Directory.CreateDirectory(target.ConfigDir);
                doc = CreateFreshDocument(normalizedExe);
            }

            WriteAtomicUtf8NoBom(path, doc);
            InspectInto(target, normalizedExe);
            return target;
        }

        internal static MsfsInstallation Disable(MsfsInstallation target, string currentExePath)
        {
            if (target == null) throw new ArgumentNullException("target");
            string path = target.ExeXmlPath;
            if (!File.Exists(path))
            {
                InspectInto(target, currentExePath);
                return target;
            }

            XmlDocument doc;
            try
            {
                doc = LoadSafeXml(path);
            }
            catch (Exception ex)
            {
                throw new InvalidDataException("Cannot modify malformed exe.xml (" + ex.Message + "). Check " + path, ex);
            }

            if (doc.DocumentElement == null || !String.Equals(doc.DocumentElement.Name, "SimBase.Document", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException("Cannot modify exe.xml with unexpected root element. Check " + path);
            }

            List<XmlElement> matches = FindAkiAddons(doc.DocumentElement);
            if (matches.Count > 0)
            {
                BackupFile(path);
                foreach (XmlElement match in matches) RemoveAddonElement(match);
                WriteAtomicUtf8NoBom(path, doc);
            }

            InspectInto(target, currentExePath);
            return target;
        }

        internal static int AutoHealMissingPaths(string currentExePath, string localAppData = null, string roamingAppData = null)
        {
            if (String.IsNullOrEmpty(currentExePath) || !File.Exists(currentExePath)) return 0;
            int healed = 0;
            List<MsfsInstallation> installs = Detect(currentExePath, localAppData, roamingAppData);
            foreach (MsfsInstallation install in installs)
            {
                if (install.State != MsfsEntryState.StalePath) continue;
                // Only auto-heal when the old registered executable no longer exists on disk,
                // so a side-by-side dev checkout never silently hijacks a live install's entry.
                if (!String.IsNullOrEmpty(install.RegisteredPath) && File.Exists(install.RegisteredPath)) continue;
                try
                {
                    Enable(install, currentExePath);
                    healed++;
                }
                catch { /* Non-fatal; Settings tab will surface stale state. */ }
            }
            return healed;
        }

        static XmlDocument LoadSafeXml(string path)
        {
            var settings = new XmlReaderSettings
            {
                DtdProcessing = DtdProcessing.Prohibit,
                XmlResolver = null,
            };
            var doc = new XmlDocument
            {
                PreserveWhitespace = true,
                XmlResolver = null,
            };
            using (var stream = File.OpenRead(path))
            using (var reader = XmlReader.Create(stream, settings))
            {
                doc.Load(reader);
            }
            return doc;
        }

        static XmlDocument CreateFreshDocument(string normalizedExe)
        {
            var doc = new XmlDocument
            {
                PreserveWhitespace = true,
                XmlResolver = null,
            };
            doc.AppendChild(doc.CreateXmlDeclaration("1.0", "UTF-8", null));
            doc.AppendChild(doc.CreateWhitespace("\r\n"));

            XmlElement root = doc.CreateElement("SimBase.Document");
            root.SetAttribute("Type", "Launch");
            root.SetAttribute("version", "1,0");
            doc.AppendChild(root);

            AppendSimpleChild(doc, root, "  ", "Descr", LaunchDescription);
            AppendSimpleChild(doc, root, "  ", "Filename", "exe.xml");
            AppendSimpleChild(doc, root, "  ", "Disabled", "False");
            AppendSimpleChild(doc, root, "  ", "Launch.ManualLoad", "False");

            XmlElement addon = BuildAddonElement(doc, normalizedExe, "  ");
            root.AppendChild(doc.CreateWhitespace("\r\n  "));
            root.AppendChild(addon);
            root.AppendChild(doc.CreateWhitespace("\r\n"));
            return doc;
        }

        static void AppendSimpleChild(XmlDocument doc, XmlElement parent, string indent, string name, string value)
        {
            parent.AppendChild(doc.CreateWhitespace("\r\n" + indent));
            XmlElement el = doc.CreateElement(name);
            el.InnerText = value;
            parent.AppendChild(el);
        }

        static XmlElement BuildAddonElement(XmlDocument doc, string normalizedExe, string indent)
        {
            string childIndent = indent + "  ";
            XmlElement addon = doc.CreateElement("Launch.Addon");
            AppendSimpleChild(doc, addon, childIndent, "Name", AddonName);
            AppendSimpleChild(doc, addon, childIndent, "Disabled", "False");
            AppendSimpleChild(doc, addon, childIndent, "ManualLoad", "False");
            AppendSimpleChild(doc, addon, childIndent, "Path", normalizedExe);
            AppendSimpleChild(doc, addon, childIndent, "CommandLine", DefaultCommandLine);
            AppendSimpleChild(doc, addon, childIndent, "NewConsole", "False");
            addon.AppendChild(doc.CreateWhitespace("\r\n" + indent));
            return addon;
        }

        static void AppendAddonElement(XmlDocument doc, XmlElement root, string normalizedExe)
        {
            string indent = DetectChildIndent(root);
            XmlElement addon = BuildAddonElement(doc, normalizedExe, indent);

            XmlNode trailing = root.LastChild;
            if (trailing != null && trailing.NodeType == XmlNodeType.Whitespace)
            {
                root.InsertBefore(doc.CreateWhitespace("\r\n" + indent), trailing);
                root.InsertBefore(addon, trailing);
            }
            else
            {
                root.AppendChild(doc.CreateWhitespace("\r\n" + indent));
                root.AppendChild(addon);
                root.AppendChild(doc.CreateWhitespace("\r\n"));
            }
        }

        static void UpdateAddonElement(XmlDocument doc, XmlElement addon, string normalizedExe)
        {
            SetOrAddChild(doc, addon, "Name", AddonName);
            SetOrAddChild(doc, addon, "Disabled", "False");
            SetOrAddChild(doc, addon, "ManualLoad", "False");
            SetOrAddChild(doc, addon, "Path", normalizedExe);
            SetOrAddChild(doc, addon, "CommandLine", DefaultCommandLine);
            SetOrAddChild(doc, addon, "NewConsole", "False");
        }

        static void SetOrAddChild(XmlDocument doc, XmlElement parent, string name, string value)
        {
            XmlElement existing = FindChild(parent, name);
            if (existing != null)
            {
                existing.InnerText = value;
                return;
            }
            string childIndent = DetectChildIndent(parent);
            XmlNode trailing = parent.LastChild;
            XmlElement el = doc.CreateElement(name);
            el.InnerText = value;
            if (trailing != null && trailing.NodeType == XmlNodeType.Whitespace)
            {
                parent.InsertBefore(doc.CreateWhitespace("\r\n" + childIndent), trailing);
                parent.InsertBefore(el, trailing);
            }
            else
            {
                parent.AppendChild(doc.CreateWhitespace("\r\n" + childIndent));
                parent.AppendChild(el);
            }
        }

        static void RemoveAddonElement(XmlElement addon)
        {
            XmlNode parent = addon.ParentNode;
            if (parent == null) return;
            XmlNode prev = addon.PreviousSibling;
            if (prev != null && (prev.NodeType == XmlNodeType.Whitespace || prev.NodeType == XmlNodeType.SignificantWhitespace))
            {
                parent.RemoveChild(prev);
            }
            parent.RemoveChild(addon);
        }

        static string DetectChildIndent(XmlElement parent)
        {
            foreach (XmlNode child in parent.ChildNodes)
            {
                if (child.NodeType == XmlNodeType.Whitespace)
                {
                    string ws = child.Value ?? "";
                    int nl = ws.LastIndexOf('\n');
                    string after = nl >= 0 ? ws.Substring(nl + 1) : ws;
                    if (after.Length > 0) return after;
                }
            }
            return "  ";
        }

        static List<XmlElement> FindAkiAddons(XmlElement root)
        {
            var result = new List<XmlElement>();
            foreach (XmlNode node in root.ChildNodes)
            {
                XmlElement el = node as XmlElement;
                if (el == null || !String.Equals(el.Name, "Launch.Addon", StringComparison.OrdinalIgnoreCase)) continue;
                string name = ChildText(el, "Name");
                string path = ChildText(el, "Path");
                if (String.Equals(name, AddonName, StringComparison.OrdinalIgnoreCase)
                    || IsAkiExePath(path))
                {
                    result.Add(el);
                }
            }
            return result;
        }

        static bool IsAkiExePath(string path)
        {
            if (String.IsNullOrEmpty(path)) return false;
            try
            {
                string fileName = Path.GetFileName(path.Trim().Trim('"'));
                return String.Equals(fileName, "AkiEFBBridge.exe", StringComparison.OrdinalIgnoreCase);
            }
            catch { return false; }
        }

        static XmlElement FindChild(XmlElement parent, string name)
        {
            foreach (XmlNode node in parent.ChildNodes)
            {
                XmlElement el = node as XmlElement;
                if (el != null && String.Equals(el.Name, name, StringComparison.OrdinalIgnoreCase)) return el;
            }
            return null;
        }

        static string ChildText(XmlElement parent, string name)
        {
            XmlElement child = FindChild(parent, name);
            return child == null ? null : (child.InnerText ?? "").Trim();
        }

        static string NormalizePath(string path)
        {
            string trimmed = (path ?? "").Trim().Trim('"');
            try { return Path.GetFullPath(trimmed); }
            catch { return trimmed; }
        }

        static bool PathsEqual(string a, string b)
        {
            if (String.IsNullOrEmpty(a) || String.IsNullOrEmpty(b)) return false;
            return String.Equals(NormalizePath(a), NormalizePath(b), StringComparison.OrdinalIgnoreCase);
        }

        static void BackupFile(string path)
        {
            string backup = path + BackupSuffix;
            File.Copy(path, backup, true);
        }

        static void WriteAtomicUtf8NoBom(string path, XmlDocument doc)
        {
            string dir = Path.GetDirectoryName(path);
            if (!String.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            string temp = path + ".akiefb." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                // Always keep XML declaration aligned with UTF-8 without BOM output.
                XmlDeclaration decl = doc.FirstChild as XmlDeclaration;
                if (decl != null)
                {
                    decl.Encoding = "UTF-8";
                }
                else
                {
                    doc.InsertBefore(doc.CreateXmlDeclaration("1.0", "UTF-8", null), doc.FirstChild);
                }
                using (var writer = new StreamWriter(temp, false, Utf8NoBom))
                {
                    doc.Save(writer);
                }
                if (File.Exists(path))
                {
                    File.Replace(temp, path, null, true);
                }
                else
                {
                    File.Move(temp, path);
                }
            }
            finally
            {
                if (File.Exists(temp))
                {
                    try { File.Delete(temp); } catch { }
                }
            }
        }
    }
}
