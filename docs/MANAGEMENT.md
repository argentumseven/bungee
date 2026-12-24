# Personal-device recovery and legacy management

Bungee uses removable device administration. Device-owner enrollment and persistent policies are disabled because their removal can require a reset. See [local recovery requirements](SAFETY.md).

## Current features

GPS/check-in history, recurring history lookup/export, bounded encrypted GPS backlog, sound/stop sound, recovery notifications, lost-mode contact intent and optional ordinary device-admin locking remain. Failed-credential reports depend on Android eligibility and do not count every biometric failure. App lock uses the phone's existing credential. Bungee changes no credentials or lock complexity.

The alarm uses a 30-second siren at Android's alarm volume. Recovery messages are Android notifications. Optional theft photos need one-time local approval and a visible camera service; three new eligible failed PIN/password entries trigger one attempt while ready. Optional boot recovery needs a separate opt-in and Android's Display over other apps access. After first unlock a brief startup screen restores protection and closes automatically. Physical GrapheneOS camera/restart testing is pending. See [setup and limits](RECOVERY_CONTROLS.md).

Open **Pairing & recovery** in the normal Bungee app, or use the independent **Bungee recovery** launcher if app state is damaged. Stop preserves pairing and server history. Reset pairing keeps phone keys by default; select new keys explicitly if they are damaged. Android management repair is a separate confirmed action and preserves pairing data. A saved local stop prevents automatic reconnect; a manual restart does not restore earlier camera/restart approvals. See [the exact recovery boundaries](SAFETY.md#local-recovery).

Managed system DNS/always-on, selected-app suspension, uninstall prevention, forced lock requirements, settings restrictions and remote reboot are unavailable. Their API policy fields are rejected by server and phone. There is no root, wipe, credential reset, kiosk mode, USB/ADB block, bootloader modification or silent OS enrollment.

## Airplane-mode authority

Scheduled airplane-mode cycling requires protected system networking authority that official app/MDM grants do not provide. A foreground service has the same limit. Bungee uses no shell bridge or root. See [the API analysis](AIRPLANE_MODE.md).

## Connection

The app-contained WireGuard/gVisor transport carries only Bungee's home API and leaves Android's VPN slot free. Bungee changes no system routes or DNS. Other VPNs can route or filter its outer socket. Ordinary networking remains under Android and the user's network/VPN configuration.

[Android profile companions](PROFILE-COMPANIONS.md) link secondary-user installations under one phone. Battery, network status and shared actions stay with the main installation; companions handle their profile's messages, locally armed photos and readiness, and collect the phone's GPS while their profile is active.

## Legacy device-owner enrollment

Do not create an owner with ADB or OS provisioning. If you independently tested an older version as owner, preserve its original signer and data. Uninstall/clearing data/different-signature replacement can strand the management path. Explicit management repair removes known restrictions and asks Android to release Bungee's own device-owner role only after successful cleanup. It verifies the result, cannot guarantee OS acceptance, and never resets the phone or deletes profiles. See [legacy boundaries](SAFETY.md#earlier-preview-device-owner-state).

## Stable signing and updates

Install the official APK from GitHub Releases or **manager Settings → Phone app updates**. Both serve the exact same APK, with the same checksum and persistent release certificate. CI builds an unsigned release input, tests it, then signs it once in a protected main/tag release job. Pull-request jobs never receive production signing credentials. An unconfigured signer fails publication; there is no disposable-key fallback or installable workflow test APK.

The host downloads the APK for the exact running server commit, verifies its checksum, package, version, alignment and real signing certificate, then serves it unchanged. A server browser-origin alias change does not change the Android package name, app version code, publisher certificate, or phone enrollment; do not re-sign an APK for hostname aliases. Source rebuilds still require the matching commit-addressed, signed APK to be published before the host update service can stage it. It stores the first official certificate at encrypted `volumes/tls-data/android-signing/publisher.sha256` and refuses an unexpected change. The publisher private key never reaches a household server or app container. The phone checks and downloads through its paired connection and verifies the checksum, package, newer version and installed certificate before opening Android’s confirmation screen. Local Stop, pause/resume and data-preserving routine updates remain supported.

Existing household-signed phones keep a compatibility APK made with their original encrypted `bungee.p12`/`password` key. These keys are neither replaced nor created on fresh official installations. The signed check/sync includes the installed certificate so the server selects the compatible APK. Older clients without this field continue receiving their household variant until updated. The manager’s normal download is always the unchanged official GitHub APK. Missing established household keys require restoring their encrypted backup.

Historical GitHub builds used disposable CI keys. Their private keys cannot be recovered from an APK, and the new common identity cannot retroactively match them. For those installations only, let unsent data upload, keep the existing manager device, install the official APK and use **Reconnect · keep history** on that same record. Server history is retained. Ordinary official updates do not require reinstalling or re-pairing.

### How a phone gets its update, and what the messages mean

Two separate transfers are involved. First the **server** downloads the signed APK from the GitHub release for the exact commit it was built from (`android-` plus the first twelve characters of the commit), verifies it and caches it. **Settings → Phone app updates** shows this preparation with its progress and any error. Then the **phone** downloads the cached APK from your server through its private tunnel, in 128 KiB chunks (the **App updates** section of the phone app), and verifies size, checksum, version and signing key before Android asks you to install it.

A phone download resumes from its last saved chunk. Each chunk request may take up to 30 seconds on a slow link; before 1.1.25 any chunk slower than 10 seconds failed with `home server unreachable`. Transient failures (a dropped tunnel, or an HTTP 408, 429 or 5xx answer) are retried up to three times, after 1, 3 and 8 seconds; if the server answered 429 the last wait is 60 seconds instead. After that the download pauses with its saved chunks ready to resume. If the server has replaced the APK meanwhile, the phone says so and asks you to check for updates again.

| Message | Meaning and fix |
| --- | --- |
| **APK download returned HTTP 404; automatic retry in one minute** (Phone app updates) | GitHub has no release for the commit the server is running. The release is published by the build of a commit on `main` after its checks pass, so the build is still running, failed, or the commit never reached `main`. A 404 is not a rate limit, which GitHub reports as 403 or 429. Wait for or fix the build (re-running failed jobs clears a transient failure such as a package repository answering 429 to GitHub's runner), then rebuild the server at a commit that has a release. The server itself is unaffected and retries every minute. |
| **…signing certificate changed; the publisher must restore the established release key**, **APK signing identity changed; restore the original key** or **…signing identity is missing; restore its encrypted backup** | An established signing key must be restored; Bungee never substitutes a new one silently. See [Stable signing and updates](#stable-signing-and-updates). |
| **home server unreachable** (on the phone) | The phone's request through its WireGuard tunnel got no answer: the server is closed for maintenance or still starting, the network blocks the UDP port, or the endpoint IP changed. It is not specific to updates. Check `bungee-host.py status`. On a phone older than 1.1.25 it also appeared when a single update chunk or photo upload took longer than 10 seconds on a weak link; updating the app fixes that case. |

### Maintainer setup for the shared release key

On a trusted administrator machine with Java `keytool`, Python 3.11+ and GitHub CLI authenticated for repository administration, run once:

```sh
python3 scripts/setup-release-signing.py
```

The helper creates a persistent PKCS12 identity outside the checkout, saves a local public certificate pin, and uploads the keystore/password directly to GitHub Actions secrets over stdin. It configures `BUNGEE_RELEASE_KEYSTORE_BASE64`, `BUNGEE_RELEASE_STORE_PASSWORD`, and the public repository variables `BUNGEE_RELEASE_SIGNER_SHA256` / `BUNGEE_RELEASE_KEY_ALIAS`. No secret is printed or committed. The default local backup directory is `~/.local/share/bungee-release-signing`; keep an encrypted offline backup of it. Re-running reuses the same identity and refuses to replace a different established certificate. `--directory` can select an existing PKCS12 key/password directory; the default alias is `bungee`.

The connected GitHub app cannot manage repository secrets. This one-time setup must run with the repository administrator’s GitHub CLI credentials. Once configured, future releases sign automatically. Never paste the private key or password into chat, issues or source. Keep GitHub administration and the release branch/tag permissions restricted to trusted maintainers.

For your own stable release signer, create/back up a private keystore on a trusted development machine outside the checkout. Example with interactive passwords:

```sh
keytool -genkeypair -keystore /secure/offline/bungee-owner.jks \
  -alias bungee -keyalg EC -groupname secp256r1 -validity 3650
export BUNGEE_OWNER_KEYSTORE=/secure/offline/bungee-owner.jks
bash scripts/build-transport.sh
bash scripts/build-owner-apk.sh
```

The historical helper name `build-owner-apk.sh` refers to an operator-owned signing key; it does not enable device ownership. It signs/lints an optimized release, verifies the public certificate and prints SHA-256. Keep its key/password private; do not put them in source, issues or chat. Optional BUNGEE_OWNER_KEY_ALIAS/KEY_PASSWORD select an existing key. Increase versionCode on updates and verify the public signer fingerprint. An independently signed APK can only update APKs using that same independent certificate; it cannot switch signing identities in place.

## Phone diagnostics

**Devices → Recovery commands → Check phone diagnostics** asks the targeted profile (see [Target for profile commands](PROFILE-COMPANIONS.md#active-profile-and-targeted-actions)) to run local checks and return up to 16 labelled results, each **ok**, **attention** or **info**, with a short detail. They appear in **Phone diagnostics** on the phone page, naming the profile that ran them and when.

The panel always shows the last full report from each installation, however old it is. A new request is described above that report and does not hide it, whether it is waiting, failed or expired. The next completed run replaces it. The report is marked **Likely out of date**, with the reasons, when any of these is true:

- It ran more than 24 hours ago. Battery, network and storage readings change within hours.
- The Bungee version, Android version or security patch the phone reports has changed since.
- The phone has since reported a change to something the report covers: Location, the GPS provider, precise or background location permission, automatic GPS sharing or Battery Saver. A setting that was changed and then changed back does not count.

These are signs, not proof: a report without the mark can still miss a change the phone has not sent yet, and changes to other settings, such as notifications or theft photos, are not detected. While a report is marked, each of its checks shows its age and the panel does not say **No issues flagged**.

The server keeps only the newest report per installation. **Erase saved history**, disconnecting the phone and revoking it delete the report. The request itself is still deleted after 24 hours like other commands.

From 1.1.27 the panel is always on the phone page, including on phones with Android profiles. It lists each installation with its readiness: ready, waiting for it to connect, recovery commands not approved, or **Out of date** when its app is older than the server's release. **Show report** shows that installation's last report. From 1.1.28 a row's button says when the checks will run: **Run diagnostics** for the profile in front, or **Run when active** for a profile in the background. Android runs a profile's checks only while it is in front, so that request waits on the server until the profile is active (see [Requests that wait for a profile](PROFILE-COMPANIONS.md#requests-that-wait-for-a-profile)). The panel shows it as **Queued** until then, and the row offers **Cancel request** (or **Stop retries** once the phone has received it). On a phone with profiles the server also adds **Active profile now**, because the phone's own **Android profile** line describes the moment the checks ran.

The server adds its own checks above the phone's, marked **Checked by the server now**: **App version** compares the version code the installation last reported with the server's release, and **App signing** appears when the installed app's signing certificate differs from the server's APK, so the server cannot update it. An installation that has not reported a version is treated as out of date. These checks count towards the attention total, so a phone running an old app no longer shows **No issues flagged**.

The checks cover Android location services, Bungee's precise and background location access, automatic GPS sharing and the saved-GPS queue, the signed server connection (transport, round trip and signal strength when Android provides them), battery and power, battery-optimization exemption, free storage, recovery notifications, removable device administration, theft-photo protection (and, when that is enabled, automatic recovery after reboot), and the Bungee and Android versions. On a phone with Android profiles each installation also reports whether its profile is in the foreground and therefore the one collecting GPS.

Diagnostics report settings. The app composes them from fixed checks and they carry no position, photo or network name. The command needs the profile's local approval of recovery commands. Like other commands it expires if the phone does not collect it: after five minutes, or two of the phone's command-check intervals plus a minute when that is longer (an hour and a minute with a 30-minute check). A request waiting for a profile expires after 24 hours. An identical outstanding request is reused instead of duplicated. Results are phone-reported and not hardware-attested; an app older than 1.1.24 leaves the button disabled.

## Connection & battery profiles

**Device care → Connection & battery** sets, for each phone, how often Bungee:

| Setting | What it controls |
| --- | --- |
| **Command check & status sync** | How often the phone connects to collect commands, lost mode and settings. Commands wait for the next check. |
| **GPS sampling** | How often the phone listens for a GPS fix. Each attempt keeps the receiver on for up to 25 seconds, or a minute after a missed fix; after five misses in a row it waits at least three minutes between attempts, except with haste. |
| **Send new GPS fixes** | The longest wait before newly saved fixes are sent. A backlog after an outage still goes in back-to-back batches. |
| **Battery & status report** | Battery level and readiness when nothing else is being sent. |

| Profile | Command check | GPS sampling | Send new fixes | Status report |
| --- | --- | --- | --- | --- |
| **Responsive** | 15 s | 30 s | 15 s | 30 s |
| **Standard** (default; the behavior before 1.1.27) | 15 s | 1 min | 15 s | 1 min |
| **Battery saver** | 1 min | 5 min | 5 min | 5 min |
| **Low power** | 5 min | 15 min | 15 min | 15 min |
| **Custom** | 15 s to 30 min | 30 s to 1 h | 15 s to 1 h | 30 s to 1 h |

One set of rules decides every interval, on the phone and in the dashboard's preview, so no hidden setting competes with it:

- **Lost mode** and **haste** only shorten intervals, and only while active: lost mode caps the command check and new-fix upload at 15 seconds and the status report at 30 seconds; haste also samples GPS every 10 seconds. A faster profile is never slowed down.
- Nothing is sent more often than the phone connects, so a new-fix or status interval shorter than the command check is raised to it (**limited by command check**).
- The two-second emergency stop check, used while an alarm, message, lost mode or remote action is active, is not adjustable.
- A profile chosen in Bungee on the phone (**Connection & battery**, with **Follow household setting** to undo it) replaces the household setting on that phone. Lost mode and haste still apply.

Each installation reports the profile it uses and the effective values. From 1.1.28 the table has four columns: **Normally**, **Lost mode**, **Lost mode + haste**, and what the main installation reports. The column the main installation reports using is highlighted and marked **In effect** (until it reports, the column this server requests is marked **Requested**). The list below the table shows every installation: **Applied as shown**, **Waiting for the phone to apply revision N**, **chosen on the phone** (the household setting is not in use there) or a difference that no rule explains, which points to an out-of-date app. A phone collects a new setting at its next command check, so with **Low power** a change, a command or lost mode can take up to five minutes to arrive. After a failed connection, the retry wait also grows to the command-check interval (see [DDIL](DDIL.md)). Linked Android profiles follow the main installation's setting.

An app older than 1.1.27 keeps its built-in **Standard** intervals and shows **Not reported**. From 1.1.28 that entry says why, from what the server knows: the server refused the profile's last report (with the reason), the last report came from an app older than 1.1.27 (common right after an update, because a profile that is not running has not started the new app yet: open Bungee in it once), it has never reported, or it has not reported for longer than its check-in interval explains.

The dashboard judges each installation by its own check-in interval. An installation counts as connected, and its foreground and camera reports as current, for two of its command-check intervals (at least 90 seconds), so a **Low power** phone is not shown as lost between check-ins. The phone overview shows **Check-ins**: the interval and how long ago the last one was.

## Primary sources

- [AOSP DevicePolicyManager](https://github.com/aosp-mirror/platform_frameworks_base/blob/master/core/java/android/app/admin/DevicePolicyManager.java): owner lifecycle, policy release, force-lock and permission contracts.
- [AOSP DeviceAdminReceiver](https://github.com/aosp-mirror/platform_frameworks_base/blob/master/core/java/android/app/admin/DeviceAdminReceiver.java): ordinary administration and credential events.
- [AOSP VpnService](https://github.com/aosp-mirror/platform_frameworks_base/blob/master/core/java/android/net/VpnService.java): system VPN authority and routing.
- [Official WireGuard netstack](https://github.com/WireGuard/wireguard-go/blob/2631ce99a06f27120d581611cf125d68bc6aa565/tun/netstack/tun.go): pinned app-contained transport.
- [GrapheneOS auto reboot](https://grapheneos.org/features#auto-reboot) and [USB protection](https://grapheneos.org/features#usb-c-port-and-pogo-pins-control): native OS settings, not Bungee-managed policies.

For device/profile ownership, pending administration removal and partial-pairing recovery, see [the removal audit](REMOVAL_AUDIT.md). **Check administration status** in local recovery distinguishes ownership from ordinary administration.
