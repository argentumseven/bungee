# Changelog

Versions come from [`release.json`](release.json). Published APK assets include `build.json` with the exact source commit, version code, SHA-256 and signing certificate. Update the server before the matching phone app.

## Unreleased

**Rebuild the server.** The phone app is unchanged.

- **GPS history left out movement inside the chosen time range.** The map drew only the 200 newest records of a lookup, the rows listed in the table. At one fix a minute that is about three hours, so a trip was missing once the phone had been still for longer than that, while the page said it showed every saved record. The records were never lost. A lookup now loads its whole range, up to 10,000 records at a time, and the map no longer depends on how many rows the table lists. A larger range says how far back it is loaded and offers **Load earlier records**.
- **The history map opens on the whole trail** instead of zooming in on the newest point. Choosing a record still zooms in on it.
- **History lookups show their progress**: a loading wheel and a count such as **3,000 of 10,000 records**. If the server stops answering, the page says so after 30 seconds, keeps the records it already has and lets you continue, instead of appearing to load forever.
- **Phone diagnostics keeps the last full report.** The panel hid a report after 24 hours, and a newer request that was waiting, failed or expired replaced it. The last report from each installation now stays until a new run replaces it. It is marked **Likely out of date**, with the reasons, when it is more than a day old, when Bungee or Android on the phone has been updated since, or when the phone has reported a change to Location, its permissions, GPS sharing or Battery Saver. See [phone diagnostics](docs/MANAGEMENT.md#phone-diagnostics).
- **Reports are stored longer than before.** The server keeps the newest report per installation instead of deleting it after a day. **Erase saved history**, disconnecting and revoking delete it. The upgrade keeps reports from the last 24 hours; older ones were already deleted.

## 1.1.33 — Android code 49

- **Pair a phone** asks for the device name and its standard 44-character WireGuard public key. To pair another Android user, choose **Add Android profile** on the saved phone. Its existing installation stays main. Existing pairings and profile names are preserved.
- Android displays the public key derived from the stored private key. It flags mismatched invitations on scan or paste and identifies the first differing character. Dismissing the dialog clears old invitation text.
- The dashboard checks the returned key and discards late responses to closed dialogs. QR codes use whole pixels and a wider white border. **Redraw QR code** changes the image locally and keeps the same invitation.

## 1.1.32 — Android code 48

- **Profile pairing** identifies which phone, profile or unused invitation already holds a public key. You can explicitly replace an unused invitation or reconnect a saved profile. Existing pairings stay protected and saved history stays on its original record.
- Pairing errors come into view beside the public key. The invitation buttons have equal dimensions and stack on narrow screens. Editing the form hides any previous invitation.
- Android keeps errors visible above the invitation text and explains how to correct a mismatched key or a duplicate profile. See [pairing help](docs/PROFILE-COMPANIONS.md#resolve-a-pairing-conflict).

## 1.1.31 — Android code 47

Update the server first and then each phone profile. Open Bungee and start sharing if recovery after an update was off.

- **Sharing health** shows whether each installation is checking in on schedule, recovering, partially operational or offline. Expand **Check-ins and recovery details** to see progress and recent interruptions.
- A watchdog checks the existing connection and GPS loops independently. It respects deliberate waits, permission changes and local stops. A stalled worker can be replaced without changing the connection profile.
- Recovery reasons wait in the local sharing history for an approved sync to the paired server. New fields require server support. No Google services, external probes or new Android permissions are needed.
- Idle checks for emergency actions run every 30 seconds of awake time. An action signals the existing loop to switch to the two-second stop checks. See the [battery and endurance procedure](docs/RECOVERY_CONTROLS.md#seven-day-endurance-and-battery-check).

## 1.1.29 — Android code 45

**Update the server, then the APK in every Android profile.** A 1.1.28 phone works with this server; it collects a released request one check-in later and its secondary profiles show no **Last check-in**.

- **Waiting diagnostics could not be withdrawn.** While a diagnostics request was outstanding, its row in **Phone diagnostics** showed only a disabled button ("Request waiting for this installation") until the request expired. The row now says what the request is waiting for (queued until the profile is in front, sent, or received and waiting for the report) and offers **Cancel request** or **Stop retries**.
- **A released request ran one check-in late.** After you switched to a profile, the phone checked for commands before reporting that the profile was in front, so a waiting request was collected only at the following check-in. The server now tells the phone when a request is ready for it, and the 1.1.29 app checks again at once.
- **A released request could expire unseen.** A request handed to a profile that went quiet before collecting it expired after a few minutes. It now returns to waiting within its 24 hours. A request the phone has already collected is never returned, because it may have run.
- **Diagnostics that Android interrupted wait again.** If Android switched profiles while the checks were running, the request failed with "Android switched profiles before the checks finished". It now waits for its profile again, like a request rejected before it started.
- **Which profile is in front now.** A profile's diagnostics report says whether that profile was in the foreground when the checks ran, which can read as current long afterwards. On a phone with profiles the server adds **Active profile now**: the profile in front, or the last active one while none is confirmed.
- **Last check-in for every profile.** The phone overview lists each profile's last check-in. In the phone app, **Last check-in** now updates at every check-in, including in secondary profiles, where it was previously never shown because they do not send GPS.

## 1.1.28 — Android code 44

**Update the server.** The phone app is unchanged apart from its version, so a 1.1.27 phone works with a 1.1.28 server; the server's **App version** check asks for 1.1.28 until it is installed in each profile.

- **Requests wait for a profile instead of being refused.** On a phone with Android profiles, a picture, recovery message, diagnostics or location request was refused while no profile was confirmed in front, and a request for a profile in the background was sent to it anyway, where Android would not run it. Now such a request waits on the server. **Automatic · active profile** runs in whichever profile the phone next reports in front, so a lost phone that reconnects runs it in the profile on screen. A chosen profile in the background runs it once that profile is active. Before you send, the page says whether a request runs now or waits, and for what (**Run when Sandbox is active**, **Run when the phone reconnects**). A waiting request is listed as **queued** in **Recent commands** with **Cancel**, expires after 24 hours, and is canceled by **Stop all Bungee actions**. If Android switches profiles before a request runs, the server queues it again instead of reporting a failure. See [Requests that wait for a profile](docs/PROFILE-COMPANIONS.md#requests-that-wait-for-a-profile).
- **Last active profile.** While no profile is confirmed in front, **Active Android profile** names the profile that was last active and how long ago, instead of **Focus unconfirmed**. The phone overview also shows **Check-ins**: how often the phone checks in and when it last did.
- **Freshness follows each phone's check-in interval.** The dashboard and server treated a phone as out of contact, its focus as unconfirmed and its camera report as old after 90 to 180 seconds, whatever its connection profile. With **Battery saver** or **Low power** a phone looked lost between normal check-ins. Each installation is now judged by its own interval: current for two command-check intervals, and at least 90 seconds.
- **Commands no longer expire before a slow phone collects them.** Commands expired five minutes after they were sent, even on a phone that checks in every 30 minutes. A command now waits for two of the phone's command-check intervals plus a minute, and at least five minutes.
- **Connection table with four columns.** **Device care → Connection & battery** shows **Normally**, **Lost mode**, **Lost mode + haste** and what the phone reports, and highlights the column the phone reports using.
- **Why a profile shows Not reported.** The connection-profile list now says why an installation has not reported its connection profile: the server refused its last report (with the reason, which the server now records), its last report came from an app older than 1.1.27 (a profile that has not run since the update), it never reported, or it stopped reporting.
- **Build only.** An oversized phone upload is refused from its declared length before any of it is read, which also removes an intermittent test failure (EPIPE) in the photo upload tests.

## 1.1.27 — Android code 43

**Update the server first, then the APK in every Android profile.** A 1.1.27 app sends its theft-photo setting and connection profile only when the server says it accepts them; with an older server it keeps its built-in intervals.

- **Phone diagnostics on phones with Android profiles.** The **Phone diagnostics** panel was missing from phones with profiles until a request was sent, and a request could only go to the active profile. The panel is now always on the phone page. It lists every installation with its readiness, and **Run diagnostics** runs the checks in a chosen profile whether or not it is the active one. **Show report** switches between profiles' reports.
- **Out-of-date apps are flagged.** Diagnostics said **No issues flagged** even when the phone ran an older app than the server. The server now adds its own **App version** check, marked **Checked by the server now**, comparing what the installation last reported with the server's release, and an **App signing** check when the installed app cannot be updated from the server. Each counts towards the attention total.
- **Theft-photo state follows the phone's setting.** Device care could show a camera as armed after theft photos were turned off on the phone, because the phone reported the camera service's in-memory state. The phone now reports its saved theft-photo setting, and never reports a disabled camera as armed (the server rejects that combination). Device care lists **Theft-photo protection** for every Android profile: **Off on the phone**, **Armed**, **Enabled, not armed** or **Not reported**. A report older than three minutes says **at last report**, because the phone may have changed it since.
- **Connection & battery profiles.** **Device care → Connection & battery** sets how often the phone checks for commands, samples GPS, sends new fixes and reports battery: **Responsive**, **Standard** (the previous behavior), **Battery saver**, **Low power** or **Custom**. A table shows the values used normally, while lost mode is on, and what each installation reports it uses. The phone app has the same choice under **Connection & battery**; a profile chosen on the phone replaces the household setting there, and the dashboard says so instead of showing the household setting as applied. Lost mode and haste only shorten intervals, and only while active; the two-second emergency stop check is not adjustable. Linked profiles follow the main installation's setting and now apply lost mode and haste with their own recovery consent. See [Connection & battery profiles](docs/MANAGEMENT.md#connection--battery-profiles).
- **Slower retries with slower profiles.** After a failed connection, a phone with a longer command-check interval also waits longer before retrying (up to that interval). **Standard** keeps the previous 15 to 300 second steps.

## 1.1.26 — Android code 42

**Update the server first, then the APK in every Android profile.** A 1.1.26 companion collects GPS only after the server says it accepts profile GPS; with an older server it behaves like 1.1.25.

- **GPS while a sandbox profile is active.** Android delivers location only to the Android user in the foreground, and companions were built never to collect GPS. While a sandbox or other secondary profile was in use, no installation could take a fix, and the dashboard kept showing the main profile's last position from before the switch. Now the installation in the active profile collects the phone's GPS: a companion queues its fixes encrypted on the phone and sends them into the phone's **one** GPS history, under the phone's erase generation. Companions still never report battery, capabilities or check-ins. Each companion asks for its own location permission and has its own **Share GPS history** switch. See [GPS while a profile is active](docs/PROFILE-COMPANIONS.md#gps-while-a-profile-is-active).
- **Location requests follow the active profile.** **Refresh location** and **Best guess** go to the active companion when it reports GPS support, with a foreground recheck on the phone, and the button names the profile it will use. A main installation whose user is in the background now rejects a location request with an explanation instead of the misleading "No timely, authorized location fix available".
- **No false GPS events on a profile switch.** A main installation in the background no longer listens for satellites it cannot receive, so it stops recording GPS gaps or "GPS provider off" device events whenever you switch profiles.
- **Diagnostics.** Every profile reports its location services, location access, GPS sharing and saved-fix checks, and whether it is the profile collecting GPS.

## 1.1.25 — Android code 41

**Phone app only.** The server is unchanged, so a 1.1.24 server works with a 1.1.25 phone and the reverse.

- **Slow links.** A hidden ten-second limit in the phone's network layer cut off any request whose response took longer, however much time the request was meant to have. Recovery-photo uploads (up to 60 seconds) and app-update chunks (now up to 30 seconds) could therefore fail on a weak connection with **home server unreachable**. Each request now keeps only its own deadline: 10 seconds for ordinary requests, 30 for an update chunk and 60 for a photo. Ordinary requests are unchanged.
- **Build only: nightly image refresh.** The scheduled "Refresh tested stable container images" run no longer fails every night when the newest release is an Android APK release. It checks the newest stable `vX.Y.Z` release, and does nothing, successfully, when there is none. It has no effect on the app, the server or signing.

## 1.1.24 — Android code 40

**Update the server first, then the APK.** A 1.1.24 app sends its focus and diagnostics fields only when the server says it supports them, but the 1.1.23 device-state reports still need a 1.1.23 or newer server.

- **Active Android profile.** Each installation reports whether its Android user is in the foreground and when its profile last became foreground, promptly on Android's user-switch broadcasts. The dashboard shows the active profile (or **Switching profiles** / **Focus unconfirmed**) and sends pictures, recovery messages and diagnostics to it by default through **Target for profile commands**, which can also name a specific profile. An automatically targeted command makes the phone recheck that its user is still foreground and reject the request rather than act in the wrong profile. An older app is accepted for picture requests only. See the [rules](docs/PROFILE-COMPANIONS.md#active-profile-and-targeted-actions).
- **Phone diagnostics.** **Check phone diagnostics** asks a profile to run local readiness checks (location services, location access, saved GPS queue, server connection, battery and power, battery-optimization exemption, storage, notifications, device administration, theft-photo protection, versions) and returns up to 16 ok / attention / info results to a **Phone diagnostics** panel. It reports settings only: no position, photo or network name. See [Phone diagnostics](docs/MANAGEMENT.md#phone-diagnostics).
- **Phone app updates.** The phone resumes an interrupted APK download from its last saved chunk, retries transient tunnel and server failures up to three times (after 1, 3 and 8 seconds; the last wait is 60 seconds if the server answered 429) and says when the server replaced the APK. The server's preparation messages, including **APK download returned HTTP 404**, are explained in [update downloads](docs/MANAGEMENT.md#how-a-phone-gets-its-update-and-what-the-messages-mean).
- **Date filters.** Activity and Sharing history filter by event time (**From (local time)**, **To (local time)**, **Apply filter**, **Clear filter**).
- **GPS purge for all phones.** **Activity → Log storage and cleanup** can purge saved GPS for every phone at once, or only points older than a chosen age (each phone's newest point is kept).
- **Layout.** Recovery photos are **Recovery captures**, a sidebar page that can be scoped to one phone or profile. **Sharing history** is a **Tracking** tab (Device care links to it). Android profile setup is under **Pairing & history → Add Android profile / Manage Android profiles**. Device care lists when airplane mode was last turned on and off. The phone app's settings use a switch for automatic recovery after reboot and full-width camera buttons, and its profile commands are named **Profile recovery commands**.
- **Host helper.** `bungee-host.py status` is read-only and works while an update, rebuild or APK preparation is running. Other host commands report that another Bungee host operation is in progress instead of failing on the lock.

## 1.1.23 — Android code 39

**Update the server first, then the APK.** The new phone reports fields an older server rejects; its queue is kept until the server is updated.

- **Backfill after an outage.** Saved GPS is sent in several bounded batches per connection cycle, sized from the upload request itself, instead of one small batch every fifteen seconds. A failed tunnel connection no longer shrinks the batch to one point, and a long backlog starts the next cycle after two seconds while the link stays healthy. A quick series of catch-up batches records one check-in.
- **Sampling in radio silence.** GPS sampling no longer depends on timers that stall while the CPU sleeps with no network traffic: each pause ends at an elapsed-realtime deadline with an idle-capable alarm, each listening window holds a short wake lock, a missed window is followed by a longer one and persistent misses back off. Physical-device behavior of Doze, alarms and GNSS without assistance data remains unverified.
- **Airplane mode, Location and permissions are recorded.** The phone observes (never changes) airplane mode, Android's Location switch, the GPS provider, location and background-location permission, and GPS gaps. Each event keeps the circumstances Android shows (locked, screen on, network gone, sharing running); Android does not say who or why. Changes found after the app was not running have an unknown time. Events are queued on the phone (bounded) and sent after reconnection.
- **Location off.** The phone shows a notification and button that open Android's location settings, reports the state, and Device care shows it with a button that sends a recovery message asking whoever holds the phone to turn Location on. No app or server can switch Location on remotely.
- **Activity.** The dashboard feed is chronological, filterable and paginated through every stored entry instead of the latest 100, and shows phone events with their circumstances at the time they happened.
- **Purge and self-trimming.** Purge saved GPS or activity entirely or by age, per phone and per kind, after a confirmation; set an optional automatic age; the server always trims the oldest rows beyond per-phone ceilings (administrator entries 20,000, phone events 10,000, and 2,000,000 each of GPS points, check-ins and IP observations) and never removes a phone's newest GPS point by age. Purges are recorded.

## 1.1.22 — Android code 38

- Photo uploads can use their intended 60-second request budget; ordinary control requests retain the shorter budget.
- A transient runtime-lease conflict pauses the armed camera instead of silently withdrawing the saved local camera consent. Readiness reports explain the pause.
- Main-profile command capabilities refresh on the next sync after a profile/camera change.
- Picture buttons use server time and consistent camera readiness checks across the phone overview and profile views. Duplicate-instance notices expire consistently with their displayed lifetime.
- Shared hardware command receipts identify a background main Android user; the dashboard warns when its recent report shows that state.

## 1.1.21 — Android code 37

- Phone-level manual pictures target the recently reported active, locally approved Android profile and name it on the button.
- Missing readiness and conflicting foreground reports have explanations; Android rejects capture for an inactive profile with a clear receipt.

## 1.1.20 — Android code 36

- Manual front-camera pictures through web recovery commands, using the existing locally armed theft-photo service and upload flow.
- Sharing start/stop history on phone and web, distinguishing manual actions, Android-reported crashes, errors and uncertain exit times.
- Temporary Locate requests can work with passive GPS sharing off under existing recovery/location consent.
- GPS history remains visible through outages, with a latest-fix-based initial range, refresh/backfill and an explicit saved-history view.

## Source builds and regular releases

The first checked APK for a new app version is a regular release. Additional main-branch builds of that same version are labelled **build snapshots** and published as prereleases, so source-built servers can fetch their exact matching APK without replacing the regular download. A newer workflow number cannot promote a lower app version. Existing historical releases retain their original labels unless separately corrected.

The stable/preview **container channel** is separate from main-branch APK publication. For an updated source checkout use:

```sh
cd /usr/local/src/bungee &&
git pull --ff-only origin main &&
sudo python3 scripts/bungee-host.py rebuild &&
sudo python3 /opt/bungee/bungee-host.py status
```

See [release publication and maintenance](docs/RELEASES.md), [installation](docs/INSTALL.md), [full release history](https://github.com/argentumseven/bungee/releases), and [validation limits](docs/VALIDATION.md).
