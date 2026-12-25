# AkiEFB for Windows

1. Extract the entire `AkiEFB-X.Y.Z-win64.zip` to a folder you can write to, then double-click `AkiEFBBridge.exe`.
2. In the launcher, open **Settings** and load your Little Navmap AIRAC package under **NAVDATA**. Pick the `.tar.xz` file you downloaded or its `.sqlite` database. The card turns green when the cycle is current.
3. Choose **X-Plane** or **MSFS 2024** in the launcher. Enter the cockpit to start receiving telemetry.
4. Connect the iPad and the PC to the same network. Open the iPad address displayed in the launcher.
5. Save your SimBrief Pilot ID in the launcher under **Settings**, **Accounts**. The first entry without an active flight fetches the latest plan and shows a flight card. Review it and select **Confirm flight**. Reopening the EFB resumes the flight while the bridge is running.

The archive includes the Windows runtime and the launcher. Keep the extracted directory together. Navigation data is not included, because the AIRAC cycle changes every 28 days.

**Start Bridge with a simulator (optional).** After installing or updating to a new agreement, open `AkiEFBBridge.exe` manually and review the terms. Auto-start waits until you accept them. In **Settings → Bridge Auto-Start**, turn on the installations you use. Next time you launch one, look for Bridge in the Windows tray. It starts the service without opening a browser. Your saved simulator selection still applies.

- **MSFS 2020 or 2024** — If your installation is missing, run MSFS once and reopen Bridge Settings. Bridge backs up `exe.xml` before editing the AkiEFB entry and leaves global launch restrictions intact.
- **X-Plane 12** — Use **Find X-Plane…** to select `X-Plane.exe` if needed. The switch installs the AkiEFB Bridge plug-in for that copy. Allow the plug-in in X-Plane's Plugin Manager.

After moving Bridge, use **Repair** if prompted. To remove an integration, close the simulator and turn its switch off. To stop the current Bridge session, choose **Exit** from its tray menu.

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

## Ground de-icing

For flight simulation only. Open **DEP → De-icing** or select **De-icing** in the ground icing alert before takeoff. A wet runway alone does not establish wing contamination.

1. Check the wing surface. Auto combines the departure METAR with simulator conditions (or offers a preflight preview from the departure METAR before simulator telemetry connects). Snow intensity uses prevailing visibility, OAT and estimated daylight. Select the observed simulator weather manually for custom weather, twilight, missing reports or conflicting data. Choose **Active frost** only for frost that is forming now.
2. Enter minutes until takeoff, including any queue. The initial value is the OFP taxi time. For removal, the advisor indicates heated Type I and leaves dilution to the specific product chart. It does not calculate a Type I holdover time.
3. For ongoing icing, choose **FAA Generic Type IV** or a supported named Type IV product and confirm aircraft eligibility and wing configuration. The simulator suggests the least concentrated listed mix whose lower time limit exceeds the expected wait plus time already elapsed. Ratios are fluid / water by volume. The suggestion does not select what the ground crew actually used.
4. Select the actual mix, enter **the start of the final spray** in the selected flight clock's UTC and tap **Record & start HOT** (live ground telemetry within 10 NM of the departure airport is required to record and track an active HOT timer). Open the header timer to review the record, start a new treatment, or clear an erroneous record. Worse conditions can shorten or invalidate the estimate. Improvements never add time. Check for contamination regardless of the timer. No indication authorizes takeoff.

The active record is local to this browser and flight. A manual weather observation needs confirmation after reload or a significant weather change. The timer clears at recorded departure. AkiEFB does not operate ground equipment or read fluid use from GSX.

Coverage includes conservative **FAA Generic Type IV**, **Clariant Safewing MP IV LAUNCH**, and **Chongqing Joba Chemical FW-IV** on eligible high-speed aircraft with retracted flaps and slats and no cold-soaked wing. There is no extrapolation for missing combinations, heavy snow or mixed precipitation. The application stops offering estimates on 1 August 2027 UTC pending seasonal review.

Sources include [FAA Winter 2026–27 HOT Guidelines, Tables 1, 20, 32, 33, 57, 61 and 64](https://www.faa.gov/other_visit/aviation_industry/airline_operators/airline_safety/deicing/FAA-2026-27_Holdover_Tables.pdf), the [FAA General Information Document](https://www.faa.gov/other_visit/aviation_industry/airline_operators/airline_safety/deicing/26-27_FAA_General_Information_Document.pdf) and [Transport Canada TP 14052](https://tc.canada.ca/en/aviation/publications/guidelines-aircraft-ground-icing-operations-tp-14052).

- [Updates and repair](docs/updates.md)
- [Cabin announcements](docs/aircraft-cabin.md)
- [ARR arrival briefing](docs/arrival.md)
- [ENROUTE diversion screening](docs/enroute.md)
- [MAP airport ground map](docs/ground-map.md)

For flight simulation only. Navigation packages, voice packs and flight manuals are not part of this archive. AkiEFB's original source code is covered by the [MIT + NO CLAUDE License (MITNC-1.0)](docs/LICENSE). Third-party components and assets retain their own terms. See [third-party notices](docs/THIRD_PARTY_NOTICES.md) and [external API terms](docs/third-party-apis.md).
