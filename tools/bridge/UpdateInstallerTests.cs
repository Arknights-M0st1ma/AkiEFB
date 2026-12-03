// Standalone integration tests; compile with Updates.cs and /main:AkiEFB.Bridge.UpdateInstallerTests.
using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;

namespace AkiEFB.Bridge
{
    internal static class UpdateInstallerTests
    {
        static void Assert(bool ok, string message) { if (!ok) throw new Exception(message); }
        static string NewJob(string temp)
        {
            string root = Path.Combine(temp, "Installation caf\u00e9 " + Guid.NewGuid().ToString("N"));
            string stage = Path.Combine(temp, "stage " + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root); Directory.CreateDirectory(stage);
            Directory.CreateDirectory(Path.Combine(root, ".local"));
            File.WriteAllText(Path.Combine(root, ".local", "settings.json"), "personal");
            var entries = new List<UpdateEntry>();
            foreach (string name in new[] { "package.json", "AkiEFBBridge.exe", "scripts/update.mjs", "scripts/server.mjs", "runtime/node.exe" })
            {
                string destination = UpdateInstaller.FilePath(root, name);
                Directory.CreateDirectory(Path.GetDirectoryName(destination));
                File.WriteAllText(destination, "old", new UTF8Encoding(false));
                string source = Path.Combine(stage, "source"); File.WriteAllText(source, "new", new UTF8Encoding(false));
                string sha = UpdateInstaller.Hash(source);
                if (!File.Exists(Path.Combine(stage, sha))) File.Move(source, Path.Combine(stage, sha)); else File.Delete(source);
                entries.Add(new UpdateEntry { path = name, size = 3, sha256 = sha });
            }
            var old = new UpdateManifest { schema = 1, repository = "Arknights-M0st1ma/AkiEFB", version = "0.1.1", files = entries.ToArray() };
            var obsolete = new UpdateEntry { path = "public/obsolete.txt", size = 3, sha256 = entries[0].sha256 };
            var oldFiles = new List<UpdateEntry>(entries); oldFiles.Add(obsolete); old.files = oldFiles.ToArray();
            Directory.CreateDirectory(Path.Combine(root, "public")); File.WriteAllText(Path.Combine(root, "public", "obsolete.txt"), "old");
            File.WriteAllText(Path.Combine(root, "update-manifest.json"), UpdateInstaller.Json.Serialize(old));
            var next = new UpdateManifest { schema = 1, repository = old.repository, version = "0.2.0", files = entries.ToArray() };
            string job = Path.Combine(stage, "job.json");
            File.WriteAllText(job, UpdateInstaller.Json.Serialize(new UpdateJob { root = root, manifest = next, changed = entries.ToArray(), removed = new[] { obsolete.path } }));
            return job;
        }
        static int Main(string[] args)
        {
            string temp = Path.Combine(Path.GetTempPath(), "akiefb-native-tests-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(temp);
            try
            {
                string file = NewJob(temp); var job = UpdateInstaller.Validate(file);
                UpdateInstaller.Apply(file, job, null);
                Assert(File.ReadAllText(Path.Combine(job.root, "scripts", "server.mjs")) == "new", "New files not installed");
                Assert(!File.Exists(Path.Combine(job.root, "public", "obsolete.txt")), "Obsolete file not removed");
                Assert(File.ReadAllText(Path.Combine(job.root, ".local", "settings.json")) == "personal", "Personal data changed");
                Console.WriteLine("PASS: install, obsolete removal, personal data preserved, Unicode path");
                // Inject failure after every possible replacement, including exe and final manifest.
                for (int fail = 1; fail <= 7; fail++)
                {
                    file = NewJob(temp); job = UpdateInstaller.Validate(file); int at = fail;
                    bool threw = false;
                    try { UpdateInstaller.Apply(file, job, delegate(int n) { if (n == at) throw new IOException("Injected disk failure"); }); } catch (IOException) { threw = true; }
                    Assert(threw, "Expected injected failure");
                    foreach (var e in job.changed) Assert(File.ReadAllText(UpdateInstaller.FilePath(job.root, e.path)) == "old", "Rollback did not restore " + e.path);
                    Assert(File.ReadAllText(Path.Combine(job.root, "public", "obsolete.txt")) == "old", "Rollback did not restore deletion");
                    Assert(File.ReadAllText(Path.Combine(job.root, "update-manifest.json")).Contains("0.1.1"), "Rollback did not restore manifest");
                }
                Console.WriteLine("PASS: rollback after all 7 replacement steps");
                file = NewJob(temp); job = UpdateInstaller.Validate(file);
                File.WriteAllText(Path.Combine(Path.GetDirectoryName(file), job.changed[0].sha256), "bad");
                bool rejected = false; try { UpdateInstaller.Validate(file); } catch (IOException) { rejected = true; }
                Assert(rejected, "Corrupt staged file accepted");
                foreach (string bad in new[] { "../outside", ".local/settings.json", "public/../x", "public/NUL.txt", "public/a:b", "public/a\\b" })
                {
                    rejected = false; try { UpdateInstaller.FilePath(job.root, bad); } catch (IOException) { rejected = true; }
                    Assert(rejected, "Unsafe path accepted: " + bad);
                }
                Console.WriteLine("PASS: checksum and path rejection");
                if (args.Length == 2)
                {
                    file = NewJob(temp); job = UpdateInstaller.Validate(file);
                    string payload = Path.Combine(Path.GetDirectoryName(file), UpdateInstaller.Hash(args[1]));
                    File.Copy(args[1], payload);
                    var exe = Array.Find(job.changed, e => e.path == "AkiEFBBridge.exe");
                    exe.sha256 = UpdateInstaller.Hash(payload); exe.size = new FileInfo(payload).Length;
                    // Deserialization creates distinct entry instances in manifest and changed.
                    var manifestExe = Array.Find(job.manifest.files, e => e.path == exe.path);
                    manifestExe.sha256 = exe.sha256; manifestExe.size = exe.size;
                    File.WriteAllText(file, UpdateInstaller.Json.Serialize(job));
                    using (var worker = Process.Start(new ProcessStartInfo(args[0], "--apply-update \"" + file + "\" 2147483647 0") { UseShellExecute = false, CreateNoWindow = true }))
                    {
                        Assert(worker.WaitForExit(30000), "Worker timed out");
                        Assert(worker.ExitCode == 0, "Worker failed");
                    }
                    string marker = Path.Combine(job.root, "restarted.txt");
                    for (int i = 0; i < 50 && !File.Exists(marker); i++) Thread.Sleep(100);
                    Assert(File.Exists(marker), "Installed launcher was not restarted");
                    Assert(File.Exists(Path.Combine(Path.GetDirectoryName(file), "ready")), "Worker did not signal readiness");
                    Assert(!File.Exists(payload), "Worker did not remove large staging payload");
                    Assert(File.ReadAllText(Path.Combine(job.root, ".local", "settings.json")) == "personal", "Worker changed personal data");
                    Console.WriteLine("PASS: actual worker process, readiness, replacement, restart, staging cleanup");
                }
                return 0;
            }
            finally
            {
                // temp is a unique literal child of GetTempPath created by this test.
                if (Path.GetFullPath(temp).StartsWith(Path.GetFullPath(Path.GetTempPath()), StringComparison.OrdinalIgnoreCase)) Directory.Delete(temp, true);
            }
        }
    }
}
