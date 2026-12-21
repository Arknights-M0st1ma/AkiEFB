// Navdata package handling for the launcher: status, validation and import.
//
// The status rules live in scripts/navdata-status.mjs so the launcher and the
// service share one implementation; this file only runs that script and moves
// files around. Import extracts a Little Navmap package (.tar.xz, .zip or a
// ready .sqlite) into navdata/little_navmap_db and swaps it in place, keeping
// the previous database as a single backup.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace AkiEFB.Bridge
{
    internal sealed class NavdataInfo
    {
        public string State = "unknown";
        public string Path;
        public string Cycle;
        public string Revision;
        public string Source;
        public string ValidFrom;
        public string ValidTo;
        public string Latest;
        public string LatestValidFrom;
        public string LatestValidTo;
        public string Next;
        public string NextValidFrom;
        public string Error;
        public long Bytes;

        // missing/invalid/unknown: nothing verified is loaded.
        public bool Failed { get { return State == "missing" || State == "invalid" || State == "unknown"; } }
        // expired: loaded cycle is older than the effective cycle.
        // "expiring" is still valid until rollover and must not warn as out of date.
        public bool Stale { get { return State == "expired"; } }
        public bool Ready { get { return State == "ok" || State == "expiring"; } }

        public NavdataNoticeContent Notice()
        {
            if (State == "ok" || State == "expiring") return null;
            if (State == "expired")
            {
                if (String.IsNullOrEmpty(Cycle) || String.IsNullOrEmpty(Latest) || Cycle == Latest)
                {
                    return new NavdataNoticeContent(
                        "NAVDATA METADATA INCONSISTENT",
                        "Could not confirm the active AIRAC cycle. Check the navdata package on the settings page.",
                        "Tap to open Settings.",
                        true);
                }
                return new NavdataNoticeContent(
                    "NAVDATA OUT OF DATE",
                    "Loaded cycle " + Cycle + ", latest is " + Latest + ". Update it on the settings page.",
                    "Tap to open Settings.",
                    false);
            }
            if (State == "missing")
            {
                return new NavdataNoticeContent(
                    "NAVDATA MISSING",
                    "Please update and load the navdata package on the settings page.",
                    "Navigation data is required for departure and arrival pages.",
                    true);
            }
            if (State == "invalid")
            {
                return new NavdataNoticeContent(
                    "NAVDATA INVALID",
                    String.IsNullOrEmpty(Error)
                        ? "The navdata package metadata is missing or invalid. Check it on the settings page."
                        : Error,
                    "Tap to open Settings.",
                    true);
            }
            return new NavdataNoticeContent(
                "NAVDATA STATUS UNAVAILABLE",
                String.IsNullOrEmpty(Error)
                    ? "Could not verify the installed AIRAC cycle. Check it on the settings page."
                    : Error,
                "Tap to open Settings.",
                false);
        }
    }

    internal sealed class NavdataNoticeContent
    {
        public NavdataNoticeContent(string title, string body, string footer, bool isError)
        {
            Title = title;
            Body = body;
            Footer = footer;
            IsError = isError;
        }

        public readonly string Title;
        public readonly string Body;
        public readonly string Footer;
        public readonly bool IsError;
    }

    internal sealed class NavdataProgress
    {
        public NavdataProgress(string phase, int percent)
        {
            Phase = phase;
            Percent = percent;
        }

        public readonly string Phase;
        public readonly int Percent;
    }

    internal sealed class NavdataService
    {
        const int CopyBuffer = 256 * 1024;
        static readonly string[] Sidecars = { "cycle.json", "cycle_info.txt" };

        readonly string _root;
        readonly string _nodeExe;

        public NavdataService(string root, string nodeExe)
        {
            _root = root;
            _nodeExe = nodeExe;
        }

        public string DatabaseFolder
        {
            get { return Path.Combine(_root, "navdata", "little_navmap_db"); }
        }

        public string DatabaseFile
        {
            get { return Path.Combine(DatabaseFolder, "little_navmap_navigraph.sqlite"); }
        }

        public string LocalFolder
        {
            get { return Path.Combine(_root, ".local"); }
        }

        string Script
        {
            get { return Path.Combine(_root, "scripts", "navdata-status.mjs"); }
        }

        // ------------------------------------------------------------ status

        public NavdataInfo Query()
        {
            if (_nodeExe == null || !File.Exists(Script)) return OfflineStatus();
            string json = Run(_nodeExe, "\"" + Script + "\" status");
            NavdataInfo info = ParseStatus(json);
            if (info == null) return OfflineStatus();
            return info;
        }

        // Without Node the launcher can still read cycle.json next to the database,
        // which is enough to show the loaded cycle even though the latest cycle
        // and the validation rules are unavailable.
        NavdataInfo OfflineStatus()
        {
            NavdataInfo info = new NavdataInfo();
            string file = DatabaseFile;
            if (!File.Exists(file))
            {
                info.State = "missing";
                return info;
            }
            info.Path = file;
            info.Bytes = new FileInfo(file).Length;
            Dictionary<string, string> cycle = ReadCycleFile(Path.Combine(DatabaseFolder, "cycle.json"));
            string loaded = Field(cycle, "cycle");
            if (loaded == null)
            {
                info.State = "unknown";
                info.Error = "Navdata status needs the Node runtime.";
                return info;
            }
            info.State = "unknown";
            info.Cycle = loaded;
            info.Revision = Field(cycle, "revision");
            string period = Field(cycle, "validityPeriod");
            if (period != null)
            {
                string[] parts = period.Split('/');
                if (parts.Length == 2)
                {
                    info.ValidFrom = parts[0].Trim();
                    info.ValidTo = parts[1].Trim();
                }
            }
            info.Error = "Navdata status needs the Node runtime.";
            return info;
        }

        static NavdataInfo ParseStatus(string json)
        {
            if (json == null) return null;
            json = json.Trim();
            if (json.Length == 0 || json[0] != '{') return null;
            Dictionary<string, string> map = JsonFields(json);
            if (map == null || !map.ContainsKey("state")) return null;
            NavdataInfo info = new NavdataInfo();
            info.State = Field(map, "state");
            info.Path = Field(map, "path");
            info.Cycle = Field(map, "cycle");
            info.Revision = Field(map, "revision");
            info.Source = Field(map, "source");
            info.ValidFrom = Field(map, "validFrom");
            info.ValidTo = Field(map, "validTo");
            info.Latest = Field(map, "latest");
            info.LatestValidFrom = Field(map, "latestValidFrom");
            info.LatestValidTo = Field(map, "latestValidTo");
            info.Next = Field(map, "next");
            info.NextValidFrom = Field(map, "nextValidFrom");
            info.Error = Field(map, "error");
            info.Bytes = LongField(map, "bytes");
            if (info.State == null) return null;
            return info;
        }

        // ------------------------------------------------------------ import

        public NavdataInfo Import(string package, Action<NavdataProgress> progress)
        {
            if (String.IsNullOrEmpty(package) || !File.Exists(package)) throw new IOException("The selected file no longer exists.");
            if (String.Equals(Path.GetFullPath(package), Path.GetFullPath(DatabaseFile), StringComparison.OrdinalIgnoreCase))
                throw new IOException("This database is already installed. Choose a different file.");
            // Keep the candidate on the destination volume for the final atomic replacement.
            string stage = Path.Combine(DatabaseFolder, ".import-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(stage);
            try
            {
                Report(progress, "Reading package", 2);
                string extension = Path.GetExtension(package).ToLowerInvariant();
                string database;
                if (extension == ".sqlite" || extension == ".db")
                {
                    database = Path.Combine(stage, Path.GetFileName(DatabaseFile));
                    File.Copy(package, database);
                    foreach (string name in Sidecars)
                    {
                        string source = Path.Combine(Path.GetDirectoryName(package), name);
                        if (File.Exists(source)) File.Copy(source, Path.Combine(stage, name));
                    }
                }
                else if (extension == ".zip") database = Unzip(package, stage, progress);
                else if (extension == ".xz" || extension == ".txz" || package.EndsWith(".tar.xz", StringComparison.OrdinalIgnoreCase))
                    database = Untar(UnpackXz(package, stage, progress), stage, progress);
                else throw new IOException("Pick the Little Navmap package (.tar.xz or .zip) or its little_navmap_navigraph.sqlite file.");

                Report(progress, "Checking the database", 88);
                if (!LooksLikeDatabase(database)) throw new IOException("That file is not a Little Navmap navigation database.");
                NavdataInfo installed = ValidateDatabase(database);

                Report(progress, "Installing", 94);
                Install(database, installed.Cycle);
                installed.Path = DatabaseFile;
                Report(progress, "Done", 100);
                return installed;
            }
            finally
            {
                TryDelete(stage);
            }
        }

        // Decompresses .tar.xz with the bundled xz.exe straight into a .tar so the
        // progress bar can follow the byte count.
        string UnpackXz(string package, string stage, Action<NavdataProgress> progress)
        {
            string xz = FindXz();
            if (xz == null) throw new IOException("xz.exe is missing from this installation. Reinstall AkiEFB or extract the package and pick the .sqlite file.");
            string tar = Path.Combine(stage, "payload.tar");
            long total = XzSize(xz, package);
            Report(progress, "Decompressing", 4);
            RunTool(xz, "-dc \"" + package + "\"", 600000, delegate(Stream source)
            {
                using (FileStream target = new FileStream(tar, FileMode.Create, FileAccess.Write, FileShare.None, CopyBuffer))
                {
                    byte[] buffer = new byte[CopyBuffer];
                    long written = 0;
                    int read;
                    while ((read = source.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        target.Write(buffer, 0, read);
                        written += read;
                        if (total > 0)
                        {
                            int percent = (int)Math.Min(84, 4 + written * 80 / total);
                            if (percent > _lastPercent) Report(progress, "Decompressing", percent);
                        }
                    }
                }
            });
            if (!File.Exists(tar) || new FileInfo(tar).Length == 0) throw new IOException("The package decompressed to nothing.");
            return tar;
        }

        string Untar(string tar, string stage, Action<NavdataProgress> progress)
        {
            string folder = Path.Combine(stage, "payload");
            Directory.CreateDirectory(folder);
            Report(progress, "Extracting", 86);
            string exe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "tar.exe");
            if (!File.Exists(exe)) throw new IOException("tar.exe is missing from Windows. Extract the package yourself and pick the .sqlite file.");
            RunTool(exe, "-xf \"" + tar + "\" -C \"" + folder + "\"", 600000);
            File.Delete(tar);
            return FindDatabase(folder);
        }

        string Unzip(string package, string stage, Action<NavdataProgress> progress)
        {
            string folder = Path.Combine(stage, "payload");
            Directory.CreateDirectory(folder);
            string root = Path.GetFullPath(folder) + Path.DirectorySeparatorChar;
            using (ZipArchive archive = ZipFile.OpenRead(package))
            {
                for (int i = 0; i < archive.Entries.Count; i++)
                {
                    ZipArchiveEntry entry = archive.Entries[i];
                    string target = Path.GetFullPath(Path.Combine(folder, entry.FullName));
                    if (!target.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new IOException("The package contains an unsafe path.");
                    if (String.IsNullOrEmpty(entry.Name))
                    {
                        Directory.CreateDirectory(target);
                        continue;
                    }
                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    entry.ExtractToFile(target, true);
                    if (archive.Entries.Count > 0)
                    {
                        int percent = (int)Math.Min(84, 4 + (i + 1) * 80 / archive.Entries.Count);
                        if (percent > _lastPercent) Report(progress, "Extracting", percent);
                    }
                }
            }
            return FindDatabase(folder);
        }

        static string FindDatabase(string folder)
        {
            string direct = Path.Combine(folder, "little_navmap_db", "little_navmap_navigraph.sqlite");
            if (File.Exists(direct)) return direct;
            string[] matches = Directory.GetFiles(folder, "*.sqlite", SearchOption.AllDirectories);
            if (matches.Length == 0) matches = Directory.GetFiles(folder, "*.db", SearchOption.AllDirectories);
            if (matches.Length == 0) throw new IOException("The package has no little_navmap_navigraph.sqlite inside.");
            Array.Sort(matches, delegate(string a, string b) { return new FileInfo(b).Length.CompareTo(new FileInfo(a).Length); });
            return matches[0];
        }

        NavdataInfo ValidateDatabase(string file)
        {
            if (_nodeExe == null || !File.Exists(Script))
                throw new IOException("The package could not be verified. Check the bundled Node runtime and try again.");
            string json = RunTool(_nodeExe, "\"" + Script + "\" verify --file \"" + file + "\"", 60000);
            Dictionary<string, string> map = JsonFields(json);
            if (Field(map, "ok") != "true")
                throw new IOException(Field(map, "error") ?? "The database is not a Little Navmap Navigraph database.");
            NavdataInfo info = ParseStatus(RunTool(_nodeExe, "\"" + Script + "\" status --path \"" + file + "\"", 60000));
            if (info == null || info.Failed || info.Cycle == null || info.Cycle != Field(map, "cycle"))
                throw new IOException("Could not confirm the AIRAC cycle of the staged database.");
            return info;
        }

        // Commit the database last. Until that point readers see the old SQLite file,
        // and the status reader ignores sidecars belonging to a different cycle.
        void Install(string database, string cycle)
        {
            string beside = Path.GetDirectoryName(database);
            string sidecarCycle = Field(ReadCycleFile(Path.Combine(beside, "cycle.json")), "cycle");
            bool matching = sidecarCycle != null && sidecarCycle.Trim() == cycle;
            string folder = Path.Combine(LocalFolder, "navdata-backup");
            string backup = Path.Combine(folder, Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(backup);
            var changed = new Stack<string>();
            try
            {
                foreach (string name in Sidecars)
                {
                    string source = Path.Combine(beside, name);
                    string target = Path.Combine(DatabaseFolder, name);
                    bool replace = matching && File.Exists(source);
                    if (!replace && !File.Exists(target)) continue;
                    Swap(replace ? source : null, target, Path.Combine(backup, name));
                    changed.Push(name);
                }
                Swap(database, DatabaseFile, Path.Combine(backup, Path.GetFileName(DatabaseFile)));
            }
            catch
            {
                foreach (string name in changed)
                {
                    string saved = Path.Combine(backup, name);
                    string target = Path.Combine(DatabaseFolder, name);
                    if (File.Exists(saved)) Swap(saved, target, null);
                    else File.Delete(target);
                }
                // Remove only an empty attempt directory. Never discard a recovery file.
                try { Directory.Delete(backup); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
                throw;
            }
            // Backup maintenance must never turn a successful commit into a failed import.
            try
            {
                if (!File.Exists(Path.Combine(backup, Path.GetFileName(DatabaseFile)))) { TryDelete(backup); return; }
                foreach (string old in Directory.GetDirectories(folder))
                    if (old != backup && Regex.IsMatch(Path.GetFileName(old), @"^(\d{8}-\d{6}|[a-f0-9]{32})$")) TryDelete(old);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        static void Swap(string source, string target, string backup)
        {
            for (int attempt = 0; ; attempt++)
            {
                try
                {
                    if (source == null) File.Move(target, backup);
                    else if (File.Exists(target)) File.Replace(source, target, backup);
                    else File.Move(source, target);
                    return;
                }
                catch (IOException error)
                {
                    // ReplaceFile can leave the original under the backup name on failure.
                    if (File.Exists(backup) && !File.Exists(target)) File.Move(backup, target);
                    int code = error.HResult & 0xffff;
                    if (attempt >= 20 || (code != 32 && code != 33)) throw;
                    System.Threading.Thread.Sleep(150);
                }
            }
        }

        // ------------------------------------------------------------ helpers

        int _lastPercent = -1;

        void Report(Action<NavdataProgress> progress, string phase, int percent)
        {
            _lastPercent = percent;
            if (progress != null) progress(new NavdataProgress(phase, percent));
        }

        public string FindXz()
        {
            string[] candidates = new string[]
            {
                Path.Combine(_root, "runtime", "xz", "xz.exe"),
                Path.Combine(_root, "tools", "xz", "xz.exe"),
            };
            foreach (string candidate in candidates)
            {
                if (File.Exists(candidate)) return candidate;
            }
            string path = Environment.GetEnvironmentVariable("PATH");
            if (path != null)
            {
                foreach (string folder in path.Split(';'))
                {
                    if (folder.Trim().Length == 0) continue;
                    string candidate = Path.Combine(folder.Trim(), "xz.exe");
                    if (File.Exists(candidate)) return candidate;
                }
            }
            return null;
        }

        // xz --robot lists the uncompressed size, which drives the progress bar.
        static long XzSize(string xz, string package)
        {
            string output = Run(xz, "-l --robot \"" + package + "\"");
            if (output == null) return 0;
            foreach (string line in output.Split('\n'))
            {
                string[] parts = line.Trim().Split('\t');
                if (parts.Length >= 5 && parts[0] == "file")
                {
                    long size;
                    if (long.TryParse(parts[4], NumberStyles.Integer, CultureInfo.InvariantCulture, out size)) return size;
                }
            }
            return 0;
        }

        static bool LooksLikeDatabase(string file)
        {
            byte[] header = new byte[16];
            try
            {
                using (FileStream stream = File.OpenRead(file))
                {
                    if (stream.Length < 512) return false;
                    if (stream.Read(header, 0, 16) != 16) return false;
                }
            }
            catch (IOException) { return false; }
            string magic = Encoding.ASCII.GetString(header, 0, 15);
            return magic == "SQLite format 3";
        }

        static Dictionary<string, string> ReadCycleFile(string path)
        {
            try
            {
                if (!File.Exists(path)) return null;
                return JsonFields(File.ReadAllText(path));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            return null;
        }

        static string Short(string text)
        {
            if (String.IsNullOrEmpty(text)) return "unknown error";
            text = text.Trim();
            if (text.Length > 200) text = text.Substring(0, 200) + "…";
            return text.Replace("\r", " ").Replace("\n", " ");
        }

        static string Run(string exe, string arguments)
        {
            try { return RunTool(exe, arguments, 60000); }
            catch (Exception) { return null; }
        }

        // One deadline covers both redirected pipes and process exit, including a child
        // that stops writing but never closes its handles. Stream xz output directly to disk.
        internal static string RunTool(string exe, string arguments, int timeoutMs, Action<Stream> consume = null)
        {
            var start = new ProcessStartInfo(exe, arguments)
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true,
                RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8,
            };
            using (Process process = Process.Start(start))
            {
                var timer = Stopwatch.StartNew();
                Func<int> remaining = () => (int)Math.Max(0, timeoutMs - timer.ElapsedMilliseconds);
                Task<string> error = process.StandardError.ReadToEndAsync();
                Task<string> output = Task.Run(() =>
                {
                    if (consume == null) return process.StandardOutput.ReadToEnd();
                    consume(process.StandardOutput.BaseStream);
                    return "";
                });
                try
                {
                    if (!output.Wait(remaining()) || !error.Wait(remaining()) || !process.WaitForExit(remaining()))
                        throw new IOException(Path.GetFileName(exe) + " timed out.");
                    if (process.ExitCode != 0) throw new IOException(Path.GetFileName(exe) + ": " + Short(error.Result));
                    return output.Result;
                }
                catch (AggregateException ex) { throw ex.GetBaseException(); }
                finally
                {
                    if (!process.HasExited)
                    {
                        try { process.Kill(); } catch (InvalidOperationException) { }
                        process.WaitForExit(2000);
                    }
                    // Let the stream reader release its staging file even on cancellation.
                    try { Task.WaitAll(new Task[] { output, error }, 2000); }
                    catch (AggregateException) { }
                }
            }
        }

        static void TryDelete(string path)
        {
            try
            {
                if (Directory.Exists(path)) Directory.Delete(path, true);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        // Flat JSON only: the status script emits a single object of scalars.
        static Dictionary<string, string> JsonFields(string json)
        {
            if (json == null) return null;
            Dictionary<string, string> map = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (Match match in Regex.Matches(json, "\"(?<key>[A-Za-z][A-Za-z0-9_]*)\"\\s*:\\s*(?<value>\"(?:[^\"\\\\]|\\\\.)*\"|null|true|false|-?\\d+(?:\\.\\d+)?)"))
            {
                string value = match.Groups["value"].Value;
                if (value.Length >= 2 && value[0] == '"') value = Unescape(value.Substring(1, value.Length - 2));
                else if (value == "null") value = null;
                map[match.Groups["key"].Value] = value;
            }
            return map;
        }

        static string Field(Dictionary<string, string> map, string key)
        {
            if (map == null) return null;
            string value;
            if (!map.TryGetValue(key, out value)) return null;
            return value;
        }

        static long LongField(Dictionary<string, string> map, string key)
        {
            string value = Field(map, key);
            long parsed;
            if (value != null && long.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed)) return parsed;
            return 0;
        }

        static string Unescape(string text)
        {
            StringBuilder builder = new StringBuilder(text.Length);
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c != '\\' || i + 1 >= text.Length)
                {
                    builder.Append(c);
                    continue;
                }
                char next = text[++i];
                switch (next)
                {
                    case 'n': builder.Append('\n'); break;
                    case 'r': builder.Append('\r'); break;
                    case 't': builder.Append('\t'); break;
                    case 'b': builder.Append('\b'); break;
                    case 'f': builder.Append('\f'); break;
                    case 'u':
                        if (i + 4 < text.Length)
                        {
                            int code;
                            if (Int32.TryParse(text.Substring(i + 1, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out code))
                            {
                                builder.Append((char)code);
                                i += 4;
                            }
                        }
                        break;
                    default: builder.Append(next); break;
                }
            }
            return builder.ToString();
        }
    }
}
