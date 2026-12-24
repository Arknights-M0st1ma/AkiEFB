# Aircraft and cabin announcements

Select **Aircraft** on DASH to open **Cabin PA**. Confirming an OFP selects an installed pack for that airline. **Voice pack · OFP** indicates this selection. Choose a different pack to override it for the current flight. Reloading the tablet or recovering the flight keeps your choice. If no matching pack is installed, select one manually or install the matching pack.

JAL and ANA prefer domestic packs between Japanese airports and international packs otherwise. JAL domestic flights departing Haneda use **Outbound HND** and flights arriving there use **Inbound HND**. For other domestic routes and equally suitable packs, the app picks one at random per flight. If the preferred pack is missing, the app only considers alternatives from the same airline.

China Eastern prefers the original pack when both airports are in mainland China. International flights and services to or from Hong Kong, Macao and Taiwan use **International** or **Intl Classic**. Both versions use Chinese and English. When both are installed, the app picks one per flight. With incomplete airport information it prefers the original pack.

**AUTO** is on by default and starts the cabin session when an EFB page is connected, a flight plan is active and the simulator is sending live cockpit data. **MAN** leaves starting the flight and triggering announcements to you. The PC remembers the playback mode independently of the OFP choice. **Start flight** remains available for a manual start. Audio plays through the current output device on the Windows PC running AkiEFB.

**Volume** controls current and future announcements and the background music. **Music** sets the music level inside that volume, so a pack's music can be balanced or silenced without touching the announcements. Both start at their defaults and the Windows host remembers the last settings. **MUSIC** starts or stops the current track by hand; it is disabled for packs without music.

## Install voice packs

In the Windows launcher's **Voice packs** tab, select **Download** next to a published pack. If prompted, sign in to GitHub with an account that can read the private resources repository. DOCS uses the same session. AkiEFB downloads and verifies the ZIP, then installs it. Select **Update** when a newer package is available. After installation, select the pack on the Aircraft page.

For manual installation, use **Open voice pack folder** and copy the unpacked files into the corresponding folder below, keeping the `audio/` subdirectory and MP3 filenames. The JAL packs are also available in [AkiCabin](https://github.com/Arknights-M0st1ma/AkiCabin).

| Pack | AkiEFB |
|---|---|
| JAL Domestic · Inbound HND | `.local/cabin-packs/jal-domestic/` |
| JAL Domestic · Outbound HND | `.local/cabin-packs/jal-domestic-haneda-departure/` |
| JAL International | `.local/cabin-packs/jal-international/` |
| ANA Domestic | `.local/cabin-packs/ana-domestic/` |
| ANA International | `.local/cabin-packs/ana-international/` |
| HK Express | `.local/cabin-packs/hk-express/` |
| China Eastern | `.local/cabin-packs/china-eastern/` |
| China Eastern · International | `.local/cabin-packs/china-eastern-international/` |
| China Eastern · Intl Classic | `.local/cabin-packs/china-eastern-classic/` |
| Air China | `.local/cabin-packs/air-china/` |
| China Southern | `.local/cabin-packs/china-southern/` |
| Aeroflot | `.local/cabin-packs/aeroflot/` |
| Cathay Pacific | `.local/cabin-packs/cathay-pacific/` |
| Lufthansa | `.local/cabin-packs/lufthansa/` |

Voice packs stay on the PC under `.local/`. AkiEFB recognizes AkiCabin event identifiers and uses the playback rules in `src/cabin-rules.mjs`. The AkiCabin YAML can serve as a reference.

### Arrival music

Put optional MP3s you have permission to use in the pack's `audio/` folder as `music_arrival.mp3`, `music_arrival_2.mp3` through `music_arrival_8.mp3`. Numbers can be skipped. Keep a separate copy of local additions before installing a pack update.

Aeroflot, Air China, China Southern and the two international China Eastern packs support up to 16 tracks per phase. Use the boarding name below for the first track, then `music_boarding_2.mp3` through `music_boarding_16.mp3`. Arrival numbering extends to `music_arrival_16.mp3`. Each playlist shuffles through the available tracks before repeating and avoids consecutive repeats. A single track loops.

- China Eastern uses `music_yulanfu.mp3` for boarding and falls back to it on arrival when no dedicated track is installed.
- Aeroflot, Air China and China Southern use `music_boarding.mp3` for boarding. Aeroflot can also play it on arrival when no dedicated track is installed.
- ANA Domestic and International rotate dedicated tracks including `music_deboarding_pokemon.mp3`. With fewer than two arrival tracks, `music_boarding_another_sky.mp3` can serve as an alternative.
- The original China Eastern and ANA packs loop one track per arrival and avoid the last selection when alternatives exist. AUTO waits for the landing announcement if installed. Further announcements and telemetry interruptions pause the track, then resume it. **Stop** keeps it muted for that phase.

### Publish a voice pack

1. Collect the pack's MP3 files in an `audio` folder. Use the exact event IDs for the pack in [cabin-rules.mjs](../src/cabin-rules.mjs) as filenames, such as `boarding_started.mp3`.
2. Compress the `audio` folder itself. Opening the ZIP should show `audio/boarding_started.mp3` without a pack-name folder above it. Match optional music filenames to the preset in `src/cabin.mjs`. Include only supported MP3s and at least one announcement. The ZIP and its extracted contents each have a 512 MiB limit.
3. Open [Releases in the private resources repository](https://github.com/JapanCoastGuard114514/AkiEFB-manuals/releases). For the first upload, create and publish a Release with the tag `cabin-packs`. Upload the ZIP under **Assets**, using the pack ID as the filename, such as `ana-international.zip`. For later uploads, edit the same Release and keep the exact asset filename. A changed SHA-256 digest makes the launcher offer **Update**.
4. Using an account with read access, start AkiEFB, open **Voice packs**, and install the package. On **DASH → Aircraft**, select the pack and play an announcement. Restart AkiEFB and confirm the pack still shows as installed.

To publish another preset, first add its ID, display name and music files in `src/cabin.mjs`, define the event rules in `src/cabin-rules.mjs`, add it to the launcher's Voice packs page, and ship the client update. Then upload `<pack-id>.zip`.

## Playback and triggers

- `src/cabin.mjs` queues announcements, and `scripts/play-cabin.ps1` plays them through Windows. Clips play in sequence. **Stop** stops the current clip and clears the queue.
- **Start flight** starts a cabin session for the loaded flight. If telemetry is temporarily unavailable, playback waits for a fresh sample. Changing the flight leg or simulator, or resetting the simulator clock, returns the cabin to **Start flight**.
- Auto waits for two fresh samples with advancing simulator time, a valid position and positive aircraft mass. A paused simulator, replay, unloaded flight, pending recovery or the Bridge alone cannot start a session. Boarding starts on the ground below 2 kt before OUT. Joining after OUT skips earlier announcements. The OOOI OUT event ends boarding and starts the departure welcome or JAL pushback announcement. Each pack continues with its automatic safety sequence. Confirmed liftoff skips expired boarding and pushback cues even when OUT is missing. Entering OUT later does not replay them.
- After OOOI OUT, the first observed switch from landing lights off to on while on the ground arms the pre-takeoff announcement on packs that include one. It plays after the safety demo finishes, while the aircraft is still on the ground. Liftoff ends the opportunity to start playback. If the aircraft does not report its landing lights to the simulator, use the announcement key in Cabin PA.
- JAL Domestic · Outbound HND opens with the cabin check. Its descent announcement plays when descending through 20,000 ft above sea level.
- Packs with a seat-belt-off recording use one randomly selected climb altitude between 15,000 and 20,000 ft for the flight. Landing preparation plays when descending through 8,000 ft AGL. The landing seat-belt reminder plays when descending through 10,000 ft AGL.
- The landing announcement requires observed airborne flight and 10 seconds below 40 kt on the ground. After it triggers, the gate announcement queues as soon as ground speed is below 1.5 kt and all engines report shutdown. The rule uses N1 below 3% when engine-running data is unavailable. JAL International uses this cue for its deboarding announcement.
- ANA International provides manual controls for turbulence, taxi holds, and occupied gates.
- HK Express provides manual controls for the seat upgrade and retail promotion announcements.
- Cathay Pacific plays `music_boarding_song_of_cathay.mp3` if installed. Its refuelling announcement is manual.
- Lufthansa carries the land safety briefing, because a pack holds one file per event and cannot follow the aircraft type. Its refuelling welcome, cabin secured calls and cabin lights announcement are manual controls. Boarding plays `music_boarding_lufthansa.mp3`, and the arrival pool holds `music_deboarding_lufthansa.mp3`.
- Changing packs keeps the selected mode. Once started, Auto continues in the background when you change pages or reconnect the tablet. Turning Auto off removes queued automatic clips. The event buttons play manually with or without simulator telemetry.
- Boarding music starts during the cabin session when the simulator reports the aircraft on the ground before OUT, and keeps playing through the doors-closed announcement. It fades out when the aircraft starts moving on the ground or when OUT is detected, which is pushback. After confirmed touchdown, arrival music plays until IN. If IN is unavailable, parking with the engines shut down for 60 seconds ends the music. **Stop** fades out the current track. Announcements reduce music volume while active.
- A looping track that stops by itself is started again while its phase is still active, so a missed loop does not leave the cabin quiet. After three restarts the readout reports that Windows could not play the background music.
- OOOI IN is the first engine shutdown at the destination: as soon as the aircraft is on the ground within 5 nm of the destination and every engine is below 3% N1, IN records that instant. Ground speed is not consulted, because a parked aircraft keeps reporting a fraction of a knot.
