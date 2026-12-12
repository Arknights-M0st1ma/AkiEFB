# AkiEFB for Windows

1. Extract the entire `AkiEFB-X.Y.Z-win64.zip` to a folder you can write to, then double-click `AkiEFBBridge.exe`.
2. In the launcher, open **Settings** and load your Little Navmap AIRAC package under **NAVDATA**. Pick the `.tar.xz` file you downloaded or its `.sqlite` database. The card turns green when the cycle is current.
3. Choose **X-Plane** or **MSFS 2024** in the launcher. Enter the cockpit to start receiving telemetry.
4. Connect the iPad and the PC to the same network. Open the iPad address displayed in the launcher.
5. Save your SimBrief Pilot ID in the launcher under **Settings**, **Accounts**. The first entry without an active flight fetches the latest plan and shows a flight card. Review it and select **Confirm flight**. Reopening the EFB resumes the flight while the bridge is running.

The archive includes the Windows runtime and the launcher. Keep the extracted directory together. Navigation data is not included, because the AIRAC cycle changes every 28 days.

Open **DASH → DOCS** in the browser on the Windows host. Select **Sign in for cloud manuals** to open the authorization window in AkiEFB Bridge. **Voice packs** in the launcher uses the same GitHub session. Enter the device code on GitHub using an account with read access to `JapanCoastGuard114514/AkiEFB-manuals`. Check **Remember me on this PC** to restore the session on demand next time. **Sign out** clears access to the private resources and the saved sign-in.

DOCS reads private GitHub Release PDFs as needed and caches opened manuals in `.local/manuals-cache/`
once the complete download is verified. For local manuals, place PDFs named
`ICAO AIRCRAFT TYPE.pdf` in `.local/manuals/` or save the absolute path of your
manual folder in `.local/manuals-path.txt`. Restart the launcher after changing
the folder. Personal bookmarks are saved in the browser.

## Back up or move your data

On the Bridge PC, open the EFB using **localhost**. In **Settings → Backup**, select what to keep and choose **Export backup**. Store the unencrypted `.akiefb` file privately on a separate drive. Sign-in credentials, navigation databases, manuals and voice packs stay out of backups.

On an iPad, export the browser's preferences and manual bookmarks separately. To include display preferences in future PC exports, enable **Include this display in PC backups** on a trusted home network.

On the new device, choose **Open backup…**, review the categories and select **Restore selected**. Flights and bookmarks merge. Selected preferences replace the local values. Reload the EFB after restoring, and restart Bridge if you restored launcher settings or pilot identifiers.

### Optional cloud backup

If your operator has configured a cloud service, use **Settings → Backup → Cloud** on the Bridge PC. Check the displayed host. Save your recovery key offline before entering your invitation code. Keep the key private. Losing it can make your backups unrecoverable.

New connections start in **Manual** mode. Select **Back up now**, or save **Automatic** and your preferred categories. Changes to eligible tablet display copies are included when enabled. **Off** stops cloud transfers. **Disconnect** forgets the account on this PC and preserves existing cloud copies.

When moving computers, connect using your recovery key, open **Versions** and preview a backup before restoring it. Enable automatic backup only after checking the restored data.

- [Updates and repair](docs/updates.md)
- [Cabin announcements](docs/aircraft-cabin.md)
- [ARR arrival briefing](docs/arrival.md)
- [ENROUTE diversion screening](docs/enroute.md)
- [MAP airport ground map](docs/ground-map.md)

For flight simulation only. Navigation packages, voice packs and flight manuals are not part of this archive. AkiEFB's original source code is licensed under the [MIT License](docs/LICENSE); third-party components and assets retain their own terms. See [third-party notices](docs/THIRD_PARTY_NOTICES.md) and [external API terms](docs/third-party-apis.md).
