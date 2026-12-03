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

        // missing/invalid: nothing usable is loaded.
        public bool Failed { get { return State == "missing" || State == "invalid" || State == "unknown"; } }
        // expired/expiring: usable but out of date.
        public bool Stale { get { return State == "expired" || State == "expiring"; } }
        public bool Ready { get { return State == "ok" || State == "expiring"; } }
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
            string stage = Path.Combine(LocalFolder, "navdata-import-" + DateTime.Now.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture) + "-" + Environment.TickCount);
            Directory.CreateDirectory(stage);
            try
            {
                Report(progress, "Reading package", 2);
                string extension = Path.GetExtension(package).ToLowerInvariant();
                string database;
                if (extension == ".sqlite" || extension == ".db") database = package;
                else if (extension == ".zip") database = Unzip(package, stage, progress);
                else if (extension == ".xz" || extension == ".txz" || package.EndsWith(".tar.xz", StringComparison.OrdinalIgnoreCase))
                    database = Untar(UnpackXz(package, stage, progress), stage, progress);
                else throw new IOException("Pick the Little Navmap package (.tar.xz or .zip) or its little_navmap_navigraph.sqlite file.");

                Report(progress, "Checking the database", 88);
                if (!LooksLikeDatabase(database)) throw new IOException("That file is not a Little Navmap navigation database.");
                ValidateDatabase(database);

                Report(progress, "Installing", 94);
                NavdataInfo installed = Install(database, stage);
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
            ProcessStartInfo start = new ProcessStartInfo(xz, "-dc \"" + package + "\"");
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.RedirectStandardOutput = true;
            start.RedirectStandardError = true;
            Report(progress, "Decompressing", 4);
            using (Process process = Process.Start(start))
            {
                using (Stream source = process.StandardOutput.BaseStream)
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
                string error = process.StandardError.ReadToEnd();
                if (!process.WaitForExit(600000)) throw new IOException("Decompressing the package timed out.");
                if (process.ExitCode != 0) throw new IOException("xz could not decompress the package: " + Short(error));
            }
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
            ProcessStartInfo start = new ProcessStartInfo(exe, "-xf \"" + tar + "\" -C \"" + folder + "\"");
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.RedirectStandardError = true;
            using (Process process = Process.Start(start))
            {
                string error = process.StandardError.ReadToEnd();
                if (!process.WaitForExit(600000)) throw new IOException("Extracting the package timed out.");
                if (process.ExitCode != 0) throw new IOException("tar could not extract the package: " + Short(error));
            }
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

        void ValidateDatabase(string file)
        {
            if (_nodeExe == null || !File.Exists(Script)) return;
            string json = Run(_nodeExe, "\"" + Script + "\" verify --file \"" + file + "\"");
            if (json == null) throw new IOException("The package could not be verified. Check the bundled Node runtime and try again.");
            Dictionary<string, string> map = JsonFields(json.Trim());
            if (map == null) return;
            if (Field(map, "ok") == "true") return;
            string error = Field(map, "error");
            if (String.IsNullOrEmpty(error)) error = "The database is not a Little Navmap Navigraph database.";
            throw new IOException(error);
        }

        // Swaps the new database in, keeping one backup of the previous file.
        NavdataInfo Install(string database, string stage)
        {
            Directory.CreateDirectory(DatabaseFolder);
            Backup();
            CopyWithRetry(database, DatabaseFile);
            string beside = Path.GetDirectoryName(database);
            foreach (string name in new string[] { "cycle.json", "cycle_info.txt" })
            {
                string source = Path.Combine(beside, name);
                if (File.Exists(source)) CopyWithRetry(source, Path.Combine(DatabaseFolder, name));
            }
            return Query();
        }

        void Backup()
        {
            if (!File.Exists(DatabaseFile)) return;
            string folder = Path.Combine(LocalFolder, "navdata-backup");
            Directory.CreateDirectory(folder);
            foreach (string old in Directory.GetDirectories(folder)) TryDelete(old);
            string stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture);
            Directory.CreateDirectory(Path.Combine(folder, stamp));
            try
            {
                File.Move(DatabaseFile, Path.Combine(folder, stamp, Path.GetFileName(DatabaseFile)));
            }
            catch (IOException) { }
        }

        // The service opens the database per query, so it can be replaced between
        // two requests; Windows still refuses while a query is in flight.
        static void CopyWithRetry(string source, string target)
        {
            for (int attempt = 0; ; attempt++)
            {
                try
                {
                    File.Copy(source, target, true);
                    return;
                }
                catch (IOException)
                {
                    if (attempt >= 20) throw;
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
            try
            {
                ProcessStartInfo start = new ProcessStartInfo(exe, arguments);
                start.UseShellExecute = false;
                start.CreateNoWindow = true;
                start.RedirectStandardOutput = true;
                start.RedirectStandardError = true;
                start.StandardOutputEncoding = Encoding.UTF8;
                using (Process process = Process.Start(start))
                {
                    string output = process.StandardOutput.ReadToEnd();
                    process.StandardError.ReadToEnd();
                    if (!process.WaitForExit(60000))
                    {
                        try { process.Kill(); } catch (Exception) { }
                        return null;
                    }
                    if (process.ExitCode != 0) return null;
                    return output;
                }
            }
            catch (Exception)
            {
                return null;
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
