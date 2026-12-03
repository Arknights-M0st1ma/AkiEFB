// Minimal QR encoder for the launcher's "open the EFB on this device" code.
//
// Why own it rather than take a dependency: the launcher is compiled with csc and references
// nothing outside the .NET Framework, and a QR generator is small enough to own — bounded, frozen
// by a 1994 standard, and never needing to change.
//
// CONTRACT: byte mode, EC level L, versions 1-4 only. That is 78 characters against the ~30 a
// lan address takes, and versions 1-4 at level L are all SINGLE-BLOCK, so the codeword
// interleaving that dominates a general encoder is absent. Anything longer raises rather than
// silently truncating.
//
// Ported from the MIT-licensed reference in github.com/ksleungac/pids-jre-simulator (qr.py);
// Copyright (c) 2026 ksleungac. See licenses/QR-encoder-MIT.txt for the full upstream notice.
// tests/code/qr-parity.mjs compares this matrix against that implementation.

using System;
using System.Collections.Generic;
using System.Text;

namespace AkiEFB
{
    internal static class QrCode
    {
        // ---------------------------------------------------------------- GF(256)
        // Tables rather than repeated multiplication: 512 entries, built once.
        static readonly int[] Exp = new int[512];
        static readonly int[] Log = new int[256];

        static QrCode()
        {
            int x = 1;
            for (int i = 0; i < 255; i++)
            {
                Exp[i] = x;
                Log[x] = i;
                x <<= 1;
                if ((x & 0x100) != 0) x ^= 0x11D;
            }
            for (int i = 255; i < 512; i++) Exp[i] = Exp[i - 255];
        }

        static int Mul(int a, int b)
        {
            return a == 0 || b == 0 ? 0 : Exp[Log[a] + Log[b]];
        }

        static int[] RsGenerator(int n)
        {
            int[] g = { 1 };
            for (int i = 0; i < n; i++)
            {
                int[] next = new int[g.Length + 1];
                for (int j = 0; j < next.Length; j++)
                {
                    int a = j < g.Length ? g[j] : 0;
                    int b = j > 0 ? Mul(g[j - 1], Exp[i]) : 0;
                    next[j] = a ^ b;
                }
                g = next;
            }
            return g;
        }

        static int[] RsEncode(int[] data, int nEc)
        {
            int[] gen = RsGenerator(nEc);
            int[] rem = new int[nEc];
            foreach (int value in data)
            {
                int factor = value ^ rem[0];
                Array.Copy(rem, 1, rem, 0, nEc - 1);
                rem[nEc - 1] = 0;
                for (int i = 0; i < nEc; i++) rem[i] ^= Mul(gen[i + 1], factor);
            }
            return rem;
        }

        // ------------------------------------------------------------- versions
        // data codewords, EC codewords, module size, alignment centre (-1 = none)
        static readonly int[][] Versions =
        {
            null,
            new[] { 19, 7, 21, -1 },
            new[] { 34, 10, 25, 18 },
            new[] { 55, 15, 29, 22 },
            new[] { 80, 20, 33, 26 },
        };

        const int HeaderBits = 12;   // 4 mode + 8 length (byte mode, versions 1-9)
        static readonly int[] Pad = { 0xEC, 0x11 };

        public static int Capacity(int version)
        {
            return (Versions[version][0] * 8 - HeaderBits) / 8;
        }

        public static int MaxLength
        {
            get { return Capacity(Versions.Length - 1); }
        }

        static int PickVersion(int length)
        {
            for (int v = 1; v < Versions.Length; v++)
                if (length <= Capacity(v)) return v;
            throw new ArgumentException(length + " bytes exceeds the " + MaxLength + "-byte ceiling of this encoder");
        }

        static int[] Codewords(byte[] data, int version)
        {
            int nData = Versions[version][0];
            List<bool> bits = new List<bool>();
            // 0100 = byte mode
            bits.Add(false); bits.Add(true); bits.Add(false); bits.Add(false);
            for (int i = 7; i >= 0; i--) bits.Add(((data.Length >> i) & 1) != 0);
            foreach (byte b in data) for (int i = 7; i >= 0; i--) bits.Add(((b >> i) & 1) != 0);
            int terminator = Math.Min(4, nData * 8 - bits.Count);
            for (int i = 0; i < terminator; i++) bits.Add(false);
            while (bits.Count % 8 != 0) bits.Add(false);

            int[] words = new int[nData];
            int filled = bits.Count / 8;
            for (int i = 0; i < filled; i++)
            {
                int value = 0;
                for (int j = 0; j < 8; j++) if (bits[i * 8 + j]) value |= 1 << (7 - j);
                words[i] = value;
            }
            for (int i = filled; i < nData; i++) words[i] = Pad[(i - filled) % 2];
            return words;
        }

        // --------------------------------------------------------------- matrix
        // Cells are null until written, so "is this reserved?" needs no second map.
        static void Finder(bool?[,] m, int r, int c)
        {
            int n = m.GetLength(0);
            for (int dr = -1; dr <= 7; dr++)
            {
                for (int dc = -1; dc <= 7; dc++)
                {
                    int rr = r + dr, cc = c + dc;
                    if (rr < 0 || rr >= n || cc < 0 || cc >= n) continue;
                    bool ring = dr == 0 || dr == 6 || dc == 0 || dc == 6;
                    bool core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
                    m[rr, cc] = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (ring || core);
                }
            }
        }

        static void ReserveFormat(bool?[,] m)
        {
            int n = m.GetLength(0);
            for (int i = 0; i < 9; i++)
            {
                if (m[8, i] == null) m[8, i] = false;
                if (m[i, 8] == null) m[i, 8] = false;
            }
            for (int i = 0; i < 8; i++) m[8, n - 1 - i] = false;
            for (int i = 0; i < 7; i++) m[n - 1 - i, 8] = false;
            // The eighth cell up that column, (n-8, 8), is the always-dark module, not format space.
        }

        static bool?[,] Skeleton(int version)
        {
            int n = Versions[version][2];
            bool?[,] m = new bool?[n, n];
            Finder(m, 0, 0);
            Finder(m, 0, n - 7);
            Finder(m, n - 7, 0);
            for (int i = 0; i < n; i++)
            {
                if (m[6, i] == null) m[6, i] = i % 2 == 0;
                if (m[i, 6] == null) m[i, 6] = i % 2 == 0;
            }
            int centre = Versions[version][3];
            if (centre >= 0)
            {
                for (int dr = -2; dr <= 2; dr++)
                    for (int dc = -2; dc <= 2; dc++)
                        m[centre + dr, centre + dc] = Math.Max(Math.Abs(dr), Math.Abs(dc)) != 1;
            }
            m[n - 8, 8] = true;
            ReserveFormat(m);
            return m;
        }

        static IEnumerable<int[]> Walk(int n)
        {
            int col = n - 1;
            bool upward = true;
            while (col > 0)
            {
                if (col == 6) col -= 1;
                if (upward) for (int row = n - 1; row >= 0; row--) { yield return new[] { row, col }; yield return new[] { row, col - 1 }; }
                else for (int row = 0; row < n; row++) { yield return new[] { row, col }; yield return new[] { row, col - 1 }; }
                col -= 2;
                upward = !upward;
            }
        }

        static readonly Func<int, int, bool>[] Masks =
        {
            (r, c) => (r + c) % 2 == 0,
            (r, c) => r % 2 == 0,
            (r, c) => c % 3 == 0,
            (r, c) => (r + c) % 3 == 0,
            (r, c) => (r / 2 + c / 3) % 2 == 0,
            (r, c) => (r * c) % 2 + (r * c) % 3 == 0,
            (r, c) => ((r * c) % 2 + (r * c) % 3) % 2 == 0,
            (r, c) => ((r + c) % 2 + (r * c) % 3) % 2 == 0,
        };

        // The standard's four penalty rules. Only used to CHOOSE a mask; every mask decodes.
        static int Penalty(bool[,] m)
        {
            int n = m.GetLength(0), score = 0;
            List<bool[]> lines = new List<bool[]>();
            for (int r = 0; r < n; r++)
            {
                bool[] row = new bool[n], col = new bool[n];
                for (int c = 0; c < n; c++) { row[c] = m[r, c]; col[c] = m[c, r]; }
                lines.Add(row);
                lines.Add(col);
            }
            foreach (bool[] line in lines)
            {
                int run = 1;
                for (int i = 1; i < n; i++)
                {
                    if (line[i] == line[i - 1]) run += 1;
                    else { if (run >= 5) score += 3 + run - 5; run = 1; }
                }
                if (run >= 5) score += 3 + run - 5;
            }
            for (int r = 0; r < n - 1; r++)
                for (int c = 0; c < n - 1; c++)
                    if (m[r, c] == m[r, c + 1] && m[r, c] == m[r + 1, c] && m[r, c] == m[r + 1, c + 1]) score += 3;

            bool[] patternA = { true, false, true, true, true, false, true, false, false, false, false };
            bool[] patternB = { false, false, false, false, true, false, true, true, true, false, true };
            foreach (bool[] line in lines)
            {
                for (int i = 0; i + 11 <= n; i++)
                {
                    bool a = true, b = true;
                    for (int j = 0; j < 11; j++)
                    {
                        if (line[i + j] != patternA[j]) a = false;
                        if (line[i + j] != patternB[j]) b = false;
                    }
                    if (a || b) score += 40;
                }
            }

            int dark = 0;
            foreach (bool cell in m) if (cell) dark += 1;
            score += 10 * (Math.Abs(dark * 100 / (n * n) - 50) / 5);
            return score;
        }

        const int FormatMask = 0x5412;   // the standard's format-info XOR mask

        static int FormatBits(int mask)
        {
            int v = (1 << 3) | mask;   // 01 = level L
            int d = v << 10;
            for (int i = 4; i >= 0; i--)
                if ((d & (1 << (i + 10))) != 0) d ^= 0x537 << i;
            return ((v << 10) | d) ^ FormatMask;
        }

        // The two copies are indexed in OPPOSITE directions; derived from a known-good matrix.
        static void PlaceFormat(bool[,] m, int mask)
        {
            int n = m.GetLength(0);
            int bits = FormatBits(mask);
            for (int i = 0; i < 15; i++)
            {
                bool hi = ((bits >> (14 - i)) & 1) == 1;
                if (i < 6) m[8, i] = hi;
                else if (i == 6) m[8, 7] = hi;
                else if (i == 7) m[8, 8] = hi;
                else if (i == 8) m[7, 8] = hi;
                else m[14 - i, 8] = hi;

                bool lo = ((bits >> i) & 1) == 1;
                if (i < 8) m[8, n - 1 - i] = lo;
                else m[n - 15 + i, 8] = lo;
            }
        }

        /// <summary>Encodes <paramref name="text"/> as a QR matrix, true = dark. No quiet zone.</summary>
        public static bool[,] Matrix(string text)
        {
            byte[] data = Encoding.UTF8.GetBytes(text);
            int version = PickVersion(data.Length);
            int nData = Versions[version][0], nEc = Versions[version][1], size = Versions[version][2];

            int[] words = Codewords(data, version);
            int[] ec = RsEncode(words, nEc);
            int[] all = new int[nData + nEc];
            Array.Copy(words, all, nData);
            Array.Copy(ec, 0, all, nData, nEc);

            bool?[,] baseMatrix = Skeleton(version);
            List<bool> bits = new List<bool>();
            foreach (int word in all) for (int i = 7; i >= 0; i--) bits.Add(((word >> i) & 1) != 0);
            int index = 0;
            foreach (int[] cell in Walk(size))
            {
                if (baseMatrix[cell[0], cell[1]] != null) continue;
                baseMatrix[cell[0], cell[1]] = index < bits.Count && bits[index];
                index += 1;
            }

            bool?[,] skeleton = Skeleton(version);
            int best = 0, bestScore = int.MaxValue;
            for (int k = 0; k < Masks.Length; k++)
            {
                bool[,] candidate = Render(baseMatrix, skeleton, k);
                PlaceFormat(candidate, k);
                int score = Penalty(candidate);
                if (score < bestScore) { best = k; bestScore = score; }
            }
            bool[,] output = Render(baseMatrix, skeleton, best);
            PlaceFormat(output, best);
            return output;
        }

        static bool[,] Render(bool?[,] source, bool?[,] skeleton, int mask)
        {
            int n = source.GetLength(0);
            bool[,] result = new bool[n, n];
            for (int r = 0; r < n; r++)
            {
                for (int c = 0; c < n; c++)
                {
                    bool value = source[r, c] == true;
                    result[r, c] = skeleton[r, c] == null ? value != Masks[mask](r, c) : value;
                }
            }
            return result;
        }
    }
}
