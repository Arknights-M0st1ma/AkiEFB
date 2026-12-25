// Load the real plug-in from a disposable X-Plane tree. The child copy of this
// test executable stands in for Bridge and records only arguments and cwd.
using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace AkiEFB.Bridge
{
    internal static class XPlaneAutoStartTests
    {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr LoadLibrary(string path);
        [DllImport("kernel32.dll", ExactSpelling = true)]
        static extern IntPtr GetProcAddress(IntPtr library, string name);
        [DllImport("kernel32.dll")]
        static extern bool FreeLibrary(IntPtr library);

        delegate int Start(StringBuilder name, StringBuilder signature, StringBuilder description);
        delegate int Enable();
        delegate void Stop();

        static void Check(bool success, string message)
        {
            if (!success) throw new Exception(message);
        }

        static void TestPlugin(string file, string bridge)
        {
            IntPtr library = LoadLibrary(file);
            Check(library != IntPtr.Zero, "Could not load x64 XPL: " + Marshal.GetLastWin32Error());
            try
            {
                var start = (Start)Marshal.GetDelegateForFunctionPointer(GetProcAddress(library, "XPluginStart"), typeof(Start));
                var enable = (Enable)Marshal.GetDelegateForFunctionPointer(GetProcAddress(library, "XPluginEnable"), typeof(Enable));
                var disable = (Stop)Marshal.GetDelegateForFunctionPointer(GetProcAddress(library, "XPluginDisable"), typeof(Stop));
                var stop = (Stop)Marshal.GetDelegateForFunctionPointer(GetProcAddress(library, "XPluginStop"), typeof(Stop));
                Check(GetProcAddress(library, "XPluginReceiveMessage") != IntPtr.Zero, "Missing message callback");
                var name = new StringBuilder(256);
                var signature = new StringBuilder(256);
                Check(start(name, signature, new StringBuilder(256)) == 1, "XPluginStart failed");
                Check(name.ToString() == "AkiEFB Bridge" && signature.ToString() == "akiefb.bridge.autostart", "Wrong plug-in ID");
                string working = Path.GetDirectoryName(bridge);
                string report = Path.Combine(working, "started.txt");
                Check(!File.Exists(report), "Loading a disabled plug-in must not start Bridge");
                Check(enable() == 1, "X-Plane could not start Bridge");
                disable();
                Check(enable() == 1, "X-Plane could not re-enable the plug-in");
                disable();
                stop();
                Check(SpinWait.SpinUntil(() => File.Exists(report), 6000), "No Bridge process");
                string[] launches = File.ReadAllLines(report);
                Check(launches.Length == 1, "Duplicate launch");
                Check(launches[0] == working + "|--autostart --minimized --xplane", "Incorrect directory or launch flags: " + launches[0]);
            }
            finally { FreeLibrary(library); }
        }

        static int Main(string[] args)
        {
            string self = Assembly.GetExecutingAssembly().Location;
            if (args.Length != 0)
            {
                string report = Path.Combine(Path.GetDirectoryName(self), "started.txt");
                File.WriteAllText(report + ".tmp", Environment.CurrentDirectory + "|" + String.Join(" ", args));
                File.Move(report + ".tmp", report);
                return 0;
            }

            string root = Path.GetDirectoryName(self);
            string xp = Path.Combine(root, "X-Plane 12 測試");
            string sim = Path.Combine(xp, "X-Plane.exe");
            Directory.CreateDirectory(Path.Combine(xp, "Resources", "plugins"));
            File.WriteAllText(sim, "");
            string list = Path.Combine(root, "x-plane_install_12.txt");
            string paths = "missing\n" + root + "\n" + xp.Replace('\\', '/') + "/\n\"" + xp + "\"\n";
            File.WriteAllText(list, paths);
            var detected = XPlaneAutoStart.Detect(self, root, root);
            Check(detected.Count == 1 && detected[0].Root == xp, "Deduplicate XP copies and skip stale paths");
            var install = detected[0];
            Check(!Directory.Exists(install.Folder) && install.State == XPlaneEntryState.Disabled, "Detection must not install");
            XPlaneAutoStart.Remember(root, sim);
            XPlaneAutoStart.Remember(root, sim);
            Check(File.ReadAllText(list) == paths, "Never edit Laminar's list");
            File.Delete(list);
            Check(XPlaneAutoStart.Detect(self, root, root).Count == 1, "Manually chosen copy should persist");
            bool rejected = false;
            try { XPlaneAutoStart.Remember(root, self); }
            catch (InvalidDataException) { rejected = true; }
            Check(rejected, "Only accept X-Plane installations");
            Console.WriteLine("PASS: safe discovery and manual selection");

            XPlaneAutoStart.SetEnabled(install, self, true);
            Check(install.State == XPlaneEntryState.Enabled, "Plug-in not installed");
            string original = File.ReadAllText(install.Config);
            XPlaneAutoStart.SetEnabled(install, self, true);
            Check(File.ReadAllText(install.Config) == original, "Repeated enable must be idempotent");
            TestPlugin(install.Plugin, self);
            Console.WriteLine("PASS: native X-Plane lifecycle and tray launch");

            string moved = Path.Combine(root, "New folder", "AkiEFBBridge.exe");
            Directory.CreateDirectory(Path.GetDirectoryName(moved));
            File.Copy(self, moved);
            XPlaneAutoStart.Inspect(install, moved);
            Check(install.State == XPlaneEntryState.Repair, "Detect moved Bridge");
            XPlaneAutoStart.SetEnabled(install, moved, true);
            Check(install.State == XPlaneEntryState.Enabled && File.ReadAllText(install.Config).Contains(moved), "Repair Bridge location");
            File.Delete(install.Plugin);
            XPlaneAutoStart.Inspect(install, moved);
            Check(install.State == XPlaneEntryState.Repair, "Detect missing plug-in");
            XPlaneAutoStart.SetEnabled(install, moved, true);
            Check(File.Exists(install.Plugin), "Repair missing plug-in");
            string unrelated = Path.Combine(install.Folder, "keep.txt");
            File.WriteAllText(unrelated, "unrelated");
            XPlaneAutoStart.SetEnabled(install, moved, false);
            XPlaneAutoStart.SetEnabled(install, moved, false);
            Check(!File.Exists(install.Config) && !File.Exists(install.Plugin) && File.Exists(unrelated), "Remove only owned files");
            File.WriteAllText(install.Plugin, "third-party");
            foreach (bool on in new[] { true, false })
            {
                rejected = false;
                try { XPlaneAutoStart.SetEnabled(install, self, on); }
                catch (IOException) { rejected = true; }
                Check(rejected && File.ReadAllText(install.Plugin) == "third-party", "Refuse to replace an unknown file");
            }
            Console.WriteLine("PASS: repair, removal and third-party file protection");
            return 0;
        }
    }
}
