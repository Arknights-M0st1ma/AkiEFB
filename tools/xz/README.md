# Bundled xz

The launcher uses `xz.exe` to decompress user-supplied Little Navmap packages. The portable build copies it to `runtime/xz/xz.exe`.

The binary comes from `bin_x86-64/xz.exe` in the [official XZ Utils 5.8.4 Windows ZIP](https://github.com/tukaani-project/xz/releases/tag/v5.8.4). Upstream statically links liblzma and MinGW-w64. The executable uses the Windows Universal CRT.

| File | SHA-256 |
| --- | --- |
| `xz-5.8.4-windows.zip` | `f31af7638391ecf286d48bc8555ce6e131691a1c52a9e44303bce57069e9de56` |
| `bin_x86-64/xz.exe` | `855aadc2fe3ebc1ecb3b1e38e99dc517dbd12af948ce515cb3749f1b4d5604cf` |

Retain [the upstream 0BSD license](../../licenses/XZ-Utils.txt) and [MinGW-w64 runtime notices](../../licenses/COPYING.MinGW-w64-runtime.txt) with the binary.
