using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;

namespace AkiEFB.Bridge
{
    internal enum XPlaneEntryState { Disabled, Enabled, Repair, Conflict }

    internal sealed class XPlaneInstallation
    {
        public readonly string Root;
        public XPlaneEntryState State;
        public string Error;
        public string Folder { get { return Path.Combine(Root, "Resources", "plugins", "AkiEFBBridge", "win_x64"); } }
        public string Plugin { get { return Path.Combine(Folder, "AkiEFBBridge.xpl"); } }
        public string Config { get { return Path.Combine(Folder, "Bridge.ini"); } }

        public XPlaneInstallation(string root) { Root = root; }
    }

    // Install only on explicit opt-in. The XPL is a resource in the portable Bridge,
    // so the user's simulator never needs a compiler, script host or login task.
    internal static class XPlaneAutoStart
    {
        const string ManualList = "xplane-folders.txt";

        static string InstallationRoot(string path)
        {
            string root = (path ?? "").Trim().Trim('"').Replace('/', '\\');
            if (root.Length < 3 || root[1] != ':' || root[2] != '\\') return null;
            root = Path.GetFullPath(root);
            if (root.Length > 3) root = root.TrimEnd('\\');
            if (!File.Exists(Path.Combine(root, "X-Plane.exe")) ||
                !Directory.Exists(Path.Combine(root, "Resources", "plugins"))) return null;
            return root;
        }

        // Laminar's per-user list may contain multiple copies and obsolete locations.
        // Never edit it. Keep manually chosen folders with other local Bridge state.
        internal static List<XPlaneInstallation> Detect(string bridge, string appRoot, string localAppData = null)
        {
            var installs = new List<XPlaneInstallation>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            string local = localAppData ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            foreach (string list in new[] { Path.Combine(local, "x-plane_install_12.txt"), Path.Combine(appRoot, ".local", ManualList) })
            {
                if (!File.Exists(list)) continue;
                try
                {
                    foreach (string line in File.ReadLines(list))
                    {
                        string root;
                        try { root = InstallationRoot(line); }
                        catch (ArgumentException) { continue; }
                        catch (NotSupportedException) { continue; }
                        catch (IOException) { continue; }
                        if (root == null || !seen.Add(root)) continue;
                        var install = new XPlaneInstallation(root);
                        Inspect(install, bridge);
                        installs.Add(install);
                    }
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
            return installs;
        }

        internal static void Remember(string appRoot, string executable)
        {
            string root = InstallationRoot(Path.GetDirectoryName(executable));
            if (root == null || !String.Equals(Path.GetFileName(executable), "X-Plane.exe", StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("Choose X-Plane.exe in an X-Plane installation.");
            string file = Path.Combine(appRoot, ".local", ManualList);
            Directory.CreateDirectory(Path.GetDirectoryName(file));
            if (File.Exists(file))
                foreach (string line in File.ReadLines(file))
                    if (String.Equals(line, root, StringComparison.OrdinalIgnoreCase)) return;
            File.AppendAllText(file, root + Environment.NewLine, new UTF8Encoding(false));
        }

        static byte[] Launcher()
        {
            using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("AkiEFBBridge.xpl"))
            {
                if (stream == null) throw new InvalidDataException("This Bridge build has no X-Plane plug-in.");
                using (var buffer = new MemoryStream())
                {
                    stream.CopyTo(buffer);
                    return buffer.ToArray();
                }
            }
        }

        static string Digest(byte[] bytes)
        {
            using (var hash = SHA256.Create()) return Convert.ToBase64String(hash.ComputeHash(bytes));
        }

        static void ValidateFolder(XPlaneInstallation install)
        {
            if (InstallationRoot(install.Root) == null)
                throw new DirectoryNotFoundException("X-Plane folder missing. Choose X-Plane.exe again.");
            foreach (string path in new[] { Path.GetDirectoryName(install.Folder), install.Folder, install.Config, install.Plugin })
                if ((Directory.Exists(path) || File.Exists(path)) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("The AkiEFB plug-in uses a link. Check it first.");
        }

        internal static void Inspect(XPlaneInstallation install, string bridge)
        {
            install.State = XPlaneEntryState.Disabled;
            install.Error = null;
            try
            {
                ValidateFolder(install);
                bool present = File.Exists(install.Plugin);
                if (!File.Exists(install.Config) && !present) return;
                // The digest belongs to the installed version, which may predate this
                // Bridge. Never replace or delete an unknown or modified plug-in.
                const string conflict = "Check existing files in plugins\\AkiEFBBridge.";
                if (!File.Exists(install.Config) || new FileInfo(install.Config).Length > 8192)
                    throw new InvalidDataException(conflict);
                string[] lines = File.ReadAllLines(install.Config);
                if (lines.Length != 3 || lines[0] != "[AkiEFB]" || !lines[1].StartsWith("Bridge=", StringComparison.Ordinal) ||
                    !lines[2].StartsWith("SHA256=", StringComparison.Ordinal))
                    throw new InvalidDataException(conflict);
                if (present && (new FileInfo(install.Plugin).Length > 1024 * 1024 ||
                    lines[2] != "SHA256=" + Digest(File.ReadAllBytes(install.Plugin))))
                    throw new InvalidDataException(conflict);
                install.State = present && String.Equals(lines[1], "Bridge=" + bridge, StringComparison.OrdinalIgnoreCase)
                    ? XPlaneEntryState.Enabled : XPlaneEntryState.Repair;
            }
            catch (Exception ex)
            {
                install.State = XPlaneEntryState.Conflict;
                install.Error = ex.Message;
            }
        }

        static void WriteFile(string path, byte[] bytes)
        {
            string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllBytes(temp, bytes);
                if (File.Exists(path)) File.Replace(temp, path, null);
                else File.Move(temp, path);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }

        internal static void SetEnabled(XPlaneInstallation install, string bridge, bool enable)
        {
            Inspect(install, bridge);
            if (install.State == XPlaneEntryState.Conflict) throw new IOException(install.Error);
            if (install.State == (enable ? XPlaneEntryState.Enabled : XPlaneEntryState.Disabled)) return;
            try
            {
                if (enable)
                {
                    if (!File.Exists(bridge) || !String.Equals(Path.GetFileName(bridge), "AkiEFBBridge.exe", StringComparison.OrdinalIgnoreCase)
                        || bridge.Length < 3 || bridge[1] != ':' || bridge[2] != '\\')
                        throw new InvalidDataException("Run AkiEFBBridge.exe from a local drive.");
                    Directory.CreateDirectory(install.Folder);
                    // The configuration is a UTF-16LE INI with a BOM for the Windows profile API.
                    byte[] plugin = File.Exists(install.Plugin) ? File.ReadAllBytes(install.Plugin) : Launcher();
                    string text = "\uFEFF[AkiEFB]\r\nBridge=" + bridge + "\r\nSHA256=" + Digest(plugin) + "\r\n";
                    WriteFile(install.Config, Encoding.Unicode.GetBytes(text));
                    if (!File.Exists(install.Plugin)) WriteFile(install.Plugin, plugin);
                }
                else
                {
                    // A loaded XPL can be locked. Keep the registration intact on failure.
                    try { File.Delete(install.Plugin); }
                    catch (UnauthorizedAccessException) { throw new IOException("Close X-Plane and check plug-in folder permissions."); }
                    catch (IOException) { throw new IOException("Close X-Plane before removing the plug-in."); }
                    File.Delete(install.Config);
                    foreach (string dir in new[] { install.Folder, Path.GetDirectoryName(install.Folder) })
                        if (Directory.Exists(dir) && Directory.GetFileSystemEntries(dir).Length == 0) Directory.Delete(dir);
                }
            }
            finally { Inspect(install, bridge); }
        }
    }
}
