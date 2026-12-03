# Windows portable updates

In the launcher, choose **Check for updates**. The updater reads the latest published release from GitHub Releases (`Arknights-M0st1ma/AkiEFB`). It compares version numbers and, for a matching version, checks the installed application files against the manifest bundled with the installation.

## Checking and updating

1. Select **Check for updates** in the launcher. No GitHub token is required for public releases.
2. If the launcher offers an update or repair, select **Download and update**. Allow the launcher to finish and reopen before refreshing the iPad.

## Optional GitHub token

Leave the token field blank for normal public updates. Enter a read-only GitHub token only when accessing a pre-release private repository or to avoid unauthenticated GitHub API rate limits:

1. In GitHub **Settings → Developer settings → Personal access tokens → Fine-grained tokens**, create a token for the account with access to `Arknights-M0st1ma/AkiEFB` (`Contents: Read-only`).
2. Enter the token in the launcher's update dialog and optionally check **Save token on this PC**.

Saved tokens are encrypted by Windows DPAPI for the current Windows user in `.local/updater/credential.bin`. Clear the token field (or uncheck save) and check again to remove a saved token. Enter it again after switching Windows users or moving the installation to another PC. Application updates are independent of the GitHub sign-in used for private manuals and cabin voice packs. The updater needs access to the GitHub API and GitHub's release asset download hosts. [GitHub release asset permissions](https://docs.github.com/en/rest/releases/assets#get-a-release-asset)

## Upgrade from a launcher that expects incremental files

If an older launcher reports that the latest release has no update manifest, download the new Windows portable ZIP directly from [GitHub Releases](https://github.com/Arknights-M0st1ma/AkiEFB/releases). Close the old launcher, extract the package to a new folder, and move or copy your `.local` directory into it. Open the launcher from the new folder. Browser data remains at its original browser origin, so use the same address on the iPad.

## Download and installation

- The updater downloads the Windows portable ZIP and verifies its published size and available SHA-256 checksum. It checks changed files against the manifest inside the ZIP before staging them for installation.
- Local settings, locked plans, flight records and credentials under `.local/` are preserved. The updater removes an obsolete file only if the previous manifest identifies it as part of the application.
- The EFB remains available during download and verification. Installing the staged files briefly interrupts the connection. A failed download leaves the installation intact. If replacing files fails, the installer tries to restore its backup from `.local/updater/backups/`.
- If the service shows **External**, close the terminal or launcher that started it before applying an update. Use an extracted portable installation for update testing. A development checkout cannot apply an update.
- The updater skips downgrades. If a disk or power failure prevents recovery, extract a fresh package and restore your `.local/` directory.

## Publish a release

The automatic release workflow runs when a change to `package.json` reaches `main` or a maintainer starts it manually. It tests the code, rebuilds the launcher, and creates the Windows portable ZIP. The workflow uploads that ZIP to a draft, checks the draft's attachment list, and then publishes it. A failed upload leaves the draft available for inspection. Every pull request runs the same build as a trial (a dry run that publishes nothing), and maintainers can also select `dry_run` for a manual trial.

For a manual build, install Node.js 22.13 or newer and run:

```powershell
.\tools\bridge\build.ps1
.\tools\release\build-release.ps1
```

Upload only `dist/AkiEFB-X.Y.Z-win64.zip` to the GitHub release tagged `vX.Y.Z`. Match the tag to `package.json`. The ZIP contains its file verification manifest. Keep the attachments of older incremental releases available for old installers that still use them. Update the committed MSFS collector on a machine with the MSFS 2024 SDK when its source changes.
