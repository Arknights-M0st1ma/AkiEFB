// Parity harness for tools/bridge/QrCode.cs. Prints the matrix for each sample address in the
// same shape as test/fixtures/qr-matrix.txt, which was produced by the MIT-licensed Python
// reference this port came from. Compiled and run by test/qr-code.test.mjs.
using System;
using System.Text;
using AkiEFB;

internal static class QrParity
{
    static int Main()
    {
        string[] samples =
        {
            "http://192.168.0.104:4173",
            "http://192.168.1.23:4173",
            "http://10.0.0.7:4173",
            "http://172.16.31.200:4173",
            "http://192.168.100.250:4173/",
            "http://192.168.0.104:4173/?tab=log",
            "http://192.168.0.104:4173/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        };
        StringBuilder output = new StringBuilder();
        foreach (string sample in samples)
        {
            bool[,] matrix = QrCode.Matrix(sample);
            int n = matrix.GetLength(0);
            output.Append(sample).Append('\t').Append(n).Append('\n');
            for (int r = 0; r < n; r++)
            {
                for (int c = 0; c < n; c++) output.Append(matrix[r, c] ? '1' : '0');
                output.Append('\n');
            }
        }
        try { QrCode.Matrix(new string('x', QrCode.MaxLength + 1)); output.Append("TOO-LONG:no-error\n"); }
        catch (ArgumentException) { output.Append("TOO-LONG:error\n"); }
        Console.Out.Write(output.ToString());
        return 0;
    }
}
