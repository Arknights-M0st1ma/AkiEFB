# Windows portable updates

In the launcher, choose **Check for updates**. The updater automatically checks the latest public release on GitHub Releases (`Arknights-M0st1ma/AkiEFB`) — no GitHub account or token is required.

## Checking and updating

When an update changes the user agreement, open `AkiEFBBridge.exe` manually to review it. Simulator auto-start resumes after you accept the new terms. Your existing auto-start switches stay enabled.

On startup Bridge checks the latest published version in the background. When a newer portable release exists, the update card shows its notes and the full package size if available. Choose **Update now** to start the verified update, **Check again** for a file comparison, or **Not now** to dismiss it.

1. Select **Check for updates** in the launcher to compare the installed files and calculate the incremental size where supported. You can close the card while it checks.
2. Select **Download update** or **Repair installation**. Allow the launcher to finish staging, restart, and apply the update before refreshing the iPad.

## What’s new in the EFB

After you confirm or restore a flight, the EFB highlights new controls once per browser and version. Tap a highlighted control to use it, or choose **Next**, **Back** or **Skip tour**. You can replay the tour from **Settings → System → What’s new** with an active flight. Automatic tours stay out of the way when the aircraft is moving or airborne.

Every release with interaction changes must include a tour. Update `highlights` in [public/update-tour.js](../public/update-tour.js) with a short instruction for each changed workflow. Use controls visible from DASH and verify the highlight, tap action, dismissal and replay in Original, airline day and airline night. Leave the list empty for releases with no interaction changes. The version comes from the running client.

## Incremental updates & full-package fallback

- **Incremental by default**: Releases distribute a single Windows portable ZIP (`AkiEFB-X.Y.Z-win64.zip`) containing an internal `update-manifest.json`. The updater uses HTTP `Range` (`206 Partial Content`) requests to inspect the ZIP central directory, read `update-manifest.json`, compare SHA-256 digests against local files, and download **only new or modified files** (skipping unchanged large files such as `runtime/node.exe`).
- **Multi-version updates**: Because the manifest lists the exact SHA-256 of every application file in the target release, updating across multiple skipped versions works automatically without intermediate steps.
- **Automatic full-ZIP fallback**: If a network proxy or mirror does not support HTTP `Range` requests, the updater automatically falls back to downloading and verifying the full portable ZIP.
- **Fresh install or recovery**: The full `AkiEFB-X.Y.Z-win64.zip` on [GitHub Releases](https://github.com/Arknights-M0st1ma/AkiEFB/releases) always works for fresh installations or manual recovery.

## Mainland China & mirror connectivity

- If `api.github.com` or `github.com` is unreachable, slow, or rate-limited, the updater automatically falls back through public GitHub release mirrors (`gh-proxy.org`, `edgeone.gh-proxy.org`, `gh-proxy.com`, `hk.gh-proxy.org`) and the jsDelivr package version index (`data.jsdelivr.com`) for both version checks and downloads.
- Every file extracted from GitHub or any mirror is verified against its exact byte size and SHA-256 hash in `update-manifest.json` before staging.
- Advanced users can set the `AKIEFB_UPDATE_MIRROR` environment variable to an `https://` mirror prefix to prioritize a preferred mirror.

## Safety & data preservation

- Local settings, flight plans, flight records, navigation databases, cabin voice packs, and other local files under `.local/` and `navdata/` (outside managed `navdata/little_navmap_db/`) are preserved. The updater removes an obsolete file only if the previous installed manifest owned it.
- The EFB remains available during download and verification. Installing staged files briefly restarts the launcher. A failed download or verification leaves the installation intact; if replacing files fails, the installer restores its backup from `.local/updater/backups/`.
- If the service shows **External**, close the terminal or launcher that started it before applying an update. A development checkout (`.git` present) cannot apply an update, and downgrades are skipped.

## Publish a release

The automatic release workflow runs when a change to `package.json` reaches `main` or a maintainer starts it manually. It tests the code, rebuilds the launcher, and creates the Windows portable ZIP. The workflow uploads that ZIP to a draft, checks the draft's attachment list, and then publishes it.

For a manual build, install Node.js 22.13 or newer, PowerShell 7 and Visual Studio Build Tools with **Desktop development with C++** (x64) and a Windows SDK. The Bridge build embeds the X-Plane startup plug-in. Run the following in PowerShell 7.

```powershell
.\tools\bridge\build.ps1
.\tools\release\build-release.ps1
```

Upload only `dist/AkiEFB-X.Y.Z-win64.zip` to the GitHub release tagged `vX.Y.Z`. Match the tag to `package.json`. The ZIP contains its file verification manifest. Update the committed MSFS collector on a machine with the MSFS 2024 SDK when its source changes.
