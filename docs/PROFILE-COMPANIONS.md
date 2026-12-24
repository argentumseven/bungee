# One phone, multiple Android profiles

Bungee keeps one physical phone in the dashboard. Its first paired installation (the **main profile**) supplies battery, network history and shared controls such as sound and flashlight. Optional companions provide recovery messages and locally armed camera protection inside their own Android user. Android gives GPS only to the Android user in the foreground, so from **1.1.26** the active profile's installation collects the phone's GPS and every profile adds to **one** GPS history (see [GPS while a profile is active](#gps-while-a-profile-is-active)). There is no second stream of battery or network telemetry.

A normal phone needs no profile setup. Unpaired companions do not appear in its navigation, phone count or connection status. Screenshots below come from the actual dashboard with fabricated example data; they do not show a live household or private pairing invitation.

## Pair the phone

Open Bungee on the phone. In the dashboard, choose **Add a device**, enter a device name and paste the **WireGuard public key** shown by the app. **Copy public key** copies the complete key. If entering it by hand, preserve case, every `+` and `/`, and the final `=`. The counter shows the length. Only the phone can confirm the key matches its own.

![Pair a phone with its name and public key](screenshots/profile-workflow-choose-main.png)

Choose **Create invitation**. In the same Android installation, tap **Scan invitation**, review the sharing details and approve. If the QR is hard to scan, choose **Redraw QR code** or paste the private invitation text directly into Bungee. Redrawing keeps the same invitation and expiry. Keep invitations off shared clipboards, screenshots and chat.

Phones with a single installation need no further setup.

![Normal phone with a green Connected badge and no companion navigation](screenshots/profile-workflow-normal-phone.png)

## Enable additional Android profiles

For a multi-user OS such as GrapheneOS, pair the installation that should handle phone-wide controls first. In **Pairing & history** or **Devices**, choose **Add Android profile** on that saved phone. The first time, choose **Enable Android profiles** and open the paired app so it can confirm its identity. The dashboard waits for that confirmation before issuing a companion invitation.

The paired installation remains in charge of shared controls. Newly enabled phones label it **Main**. Existing profile names are preserved. The dashboard does not need to identify the Android user by name.

Use Bungee **1.1.18 or newer** in every installation participating in this workflow. Upgrading an existing normal pairing does not require enabling profiles or resetting its saved history. Bungee 1.1.19 also handles upgrading the app before the server: it retries legacy compatibility after one minute, and selecting profile mode immediately requires the runtime protocol. Once runtime support is confirmed, that binding never falls back to the legacy protocol. Active-profile detection, targeted commands and diagnostics need **1.1.24 or newer** in each installation that should be targeted.

## Add a companion deliberately

1. Install the same official APK inside the secondary Android user. Open Bungee there and tap **Copy public key**.
2. In **Pairing & history**, choose **Add Android profile** for the phone (once profile mode is on, **Manage Android profiles** opens the same list). Under **Pair another Android profile**, give the new profile a name and enter its WireGuard public key. Choose **Create profile invitation**.
3. Scan or paste the invitation into Bungee in that user. Each invitation expires after ten minutes and is usable only with the approved public key.
4. Start its connection and allow **precise location** when Android asks (choose **Allow all the time** in Android's permission settings so GPS continues after a restart). Approve profile recovery commands (messages, diagnostics and fresh GPS requests) locally. For theft photos, grant camera/notification permissions and removable device administration, arm protection there, and wait for Ready.

Before step 3 finishes, the invitation appears only in setup, explicitly marked pending. It does not create a connected profile or a sidebar entry. Canceling the invitation releases its slot.

![Pending invitation is labelled as setup and remains outside phone navigation](screenshots/profile-workflow-pending-invitation.png)

Each phone supports **eight enabled companions plus its main installation**. Pending invitations reserve slots; disconnected profiles do not. Reconnecting an enabled profile keeps its slot. Reconnecting a disconnected profile needs a free slot.

### Resolve a pairing conflict

Each Android user has its own Bungee public key, even on one physical phone. The profile name is a label. The key determines which installation can use the QR code.

| What you see | What to do |
| --- | --- |
| The key matches the main profile or another paired phone | Switch to the Android user you want to add. Copy the key from Bungee there. Leave the main pairing connected. |
| An unused invitation reserves the key under the wrong phone or as a separate phone | Check the record named in the error. **Replace unused invitation** asks for confirmation, cancels that unused invitation and creates one under the selected phone. The original record keeps its history. If someone has already used the invitation, Bungee refuses to replace it. |
| The right profile already has a pending or expired invitation | Choose **Reissue profile invitation** on that profile. Confirm the public key and create a fresh invitation. Only the newest QR code works. |
| The same profile was paired before a local reset or reinstall | In **Pairing & history**, choose the phone, then **Manage Android profiles → Reconnect profile** on the saved profile. Use its current public key. Confirming replaces that profile’s connection and keeps its history. If you already created an extra invitation for this key, cancel the extra invitation first. |
| Android reports a different public key | Keep the current key. Check the indicated character and confirm the invitation belongs to the Android installation that supplied the key. Copy its public key into the dashboard, create an invitation and scan the latest QR in that installation. |

![An unused invitation conflict and the option to replace it on a narrow dashboard](screenshots/profile-workflow-key-conflict.png)

## Read the phone at a glance

After pairing, **Devices → phone name** shows one phone overview. Its **Android profiles** list names the main profile and each paired companion with a connection badge and, on a multi-profile phone, whether that profile is **Active** or in the **Background**. **Active Android profile** names the profile the server currently judges to be in the foreground, or says **Switching profiles**. While no profile is confirmed in front, for example while the phone is out of contact, it names the profile that was **last active** and how long ago (from 1.1.28; earlier versions said **Focus unconfirmed**). **Check-ins** shows how often the phone checks in and when it last did, and each profile in the list shows its own last check-in. The phone count remains one.

![One phone with its main installation and paired Sandbox and Work profiles](screenshots/profile-workflow-phone-overview.png)

| Header state | Meaning |
| --- | --- |
| Green **Connected** | The main installation has authenticated contact within 90 seconds. Check the separate received timestamps for the age of its telemetry. |
| Amber **Profile connected** | A companion has recent authenticated contact, but the main installation does not. Battery and network status still come from the main and may be old. GPS is current only if the active companion is collecting it; check the fix's observed time. |
| Grey **Offline** | No paired installation has recent contact. Saved information remains available. |
| **Awaiting pairing** | The phone invitation has not been redeemed. It has no connected status yet. |

Connected means reachable; it does not mean an Android user is currently foreground or that camera capture has succeeded. Foreground is judged separately (see [active profile](#active-profile-and-targeted-actions)). Each profile's camera status and dated reports are independent.

![Companion-only reachability uses amber while the main profile's status remains dated](screenshots/profile-workflow-limited-connection.png)

## Active profile and targeted actions

**Target for profile commands**, on the phone page, chooses which Android profile receives pictures, recovery messages and diagnostics. **Automatic · active profile** (the default) follows the profile the server judges to be in the foreground. Choosing a profile such as **Sandbox** addresses it explicitly. Android runs a profile's camera, notifications and checks only while that profile is in front, so from 1.1.28 a request for a profile that is not in front waits until it is (see [Requests that wait for a profile](#requests-that-wait-for-a-profile)). Below the selector, the page says before you send whether the request runs now or waits, and for what. Nothing is broadcast to every profile or silently moved to the main user.

![Choosing Sandbox as the target sends pictures, messages and diagnostics to it; shared controls stay with the main installation](screenshots/profile-workflow-sandbox-actions.png)

### How the active profile is decided

From **1.1.24** each installation reports, in its signed status, whether its Android user is in the foreground and the time its profile last became foreground. It reports a switch promptly when Android's user-switch broadcast reaches it, and otherwise on its next connection cycle. The server then applies these rules:

- The **newest foreground transition** wins, provided its owner's report is still current and still says foreground. A report is current for two of that installation's command-check intervals, and at least 90 seconds (from 1.1.28; before, always 90 seconds), so a phone on **Battery saver** or **Low power** keeps its focus between check-ins. An older profile's positive report is never promoted: Android can freeze a background user before it reports leaving, so that claim may be stale.
- Two profiles claiming the same transition time show **Switching profiles**, and requests wait until a later report settles it.
- If the newest transition's owner reports background or goes stale, or nothing has reported recently, no profile is confirmed in front. The overview shows the **last active** profile as a guess, and requests wait for the next profile the phone reports in front.
- A background report without a transition time (for example after a service restart) keeps that profile's last known claim and cannot make an older claim current.
- Apps older than 1.1.24 report foreground without a time. One recent claim is accepted for a picture request, but messages and diagnostics ask you to choose a profile manually until that installation updates. Two such claims are treated as a switch in progress.
- A profile command sent to a profile in front carries a **foreground requirement**. The phone checks again when it runs and rejects with "Android switched profiles before this command ran. Check the active profile and retry." instead of acting in the wrong user. From 1.1.28 the server then queues the request again for the same choice, within its original 24 hours, so you do not have to retry.

Detection is limited to what the installations report. A profile whose app is not running cannot announce that it became active, so a switch to it can look as if no profile is in front, and the previous profile can still look active for up to two check-in intervals. These are signed software reports, not hardware attestation.

### Requests that wait for a profile

From **1.1.28** a picture, recovery message, diagnostics or location request is never refused because of which profile is in front. When it cannot run now, the server holds it:

- **Automatic · active profile** while no profile is confirmed in front: the request runs in whichever profile the phone next reports in front. The page names the last active profile as the likely one. A lost phone that reconnects runs it in the profile that is on screen then.
- **A chosen profile that is in the background**: the request waits until that profile is active. Buttons say **Run when Sandbox is active** (diagnostics rows say **Run when active**) instead of running at once.
- A waiting request shows as **queued** in **Recent commands**, with what it waits for and when it expires, and has **Cancel**. It expires after 24 hours. **Stop all Bungee actions** cancels it too. At most ten requests can wait per phone, and one diagnostics request per choice.
- When the profile it waits for is reported in front, the request goes to that installation with a foreground requirement. From 1.1.29 the server tells that installation in the same exchange, and the app checks again at once instead of at its next check-in. A profile that cannot run it (for example, theft photos are off there) leaves it waiting for another profile.
- If that profile goes quiet before collecting the request, the request returns to waiting within its 24 hours (from 1.1.29). A request the phone has collected is never returned, because it may already have run.

The phone's reply then appears in **Recent commands** as usual. A request that reaches the phone after Android has switched again, or whose diagnostics Android interrupts with a switch, is queued once more rather than run in the wrong profile. In **Phone diagnostics** a waiting request's row says what it waits for and has **Cancel request** (or **Stop retries** once the phone has it).

Shared sound, flash and lock requests stay on **Phone overview**, addressed to the main installation. Companions cannot claim those capabilities, upload battery or check-in telemetry, or create a separate GPS/battery/network history. The phone's combined photo album labels each image's source profile; a companion view shows only that profile's images.

The main installation and several companions may legitimately remain connected together, and during an Android user switch two recent reports may both say foreground. Bungee resolves that only by the rules above. Foreground reports never replace main telemetry, and shared sound, flash and lock requests stay with the main installation. A stale main report does not become current merely because a companion checked in.

### GPS while a profile is active

Android delivers location only to the Android user in the foreground. While you use a sandbox profile, the main installation in the background receives no GPS fixes at all, so before 1.1.26 the dashboard kept showing the last fix the main profile took before the switch. From **1.1.26**:

- Each installation collects GPS only while its own Android user is in the foreground. The main installation pauses sampling while another profile is active instead of recording that silence as missed satellites or as the GPS provider being switched off.
- A companion queues its fixes encrypted on the phone and sends them to the server, which adds them to **the phone's one GPS history**. The newest fix from any profile becomes the phone's last-known location; a delayed older fix fills history without moving the position backwards. Companions never report battery, capabilities or check-ins for the phone.
- A companion queues GPS under the phone's erase generation, so erasing the phone's GPS also discards fixes still waiting in every profile.
- **Refresh location** and **Best guess** go to the active companion when the server judges it [active](#how-the-active-profile-is-decided) and it reports GPS support; the request carries a foreground requirement. Otherwise they go to the main installation, which rejects them with an explanation if its user is in the background. The button names the profile it will use. From 1.1.28, while no profile is confirmed in front, the request [waits](#requests-that-wait-for-a-profile) and goes to whichever profile is reported in front next.
- Each companion needs its own Android location permission, **Share GPS history** switch and, for GPS after a restart, **Allow all the time**. Android's Location switch is also per user, so turn it on inside each profile.
- An older server does not accept companion GPS; a 1.1.26 companion detects that and does not collect. Update the server first. Diagnostics from each profile now include its location checks and whether it is the profile collecting GPS.

A profile whose Bungee app is not running cannot collect, and Android may stop background users entirely (GrapheneOS **End session**). Fixes are software reports, not hardware attestation.

### Diagnostics, theft photos and connection profiles in each profile

From **1.1.27** the phone page always shows **Phone diagnostics** with one row per installation. Each row says whether that installation can run diagnostics now, or why not (not connected, recovery commands not approved, out of date). **Run diagnostics** in a row runs the checks in that profile; from 1.1.28 a profile in the background offers **Run when active** instead, and the request [waits](#requests-that-wait-for-a-profile) until that profile is in front. **Show report** switches between the profiles' last reports, which stay available and are marked when they are [likely out of date](MANAGEMENT.md#phone-diagnostics). The server's **App version** check is made for the profile whose report is shown.

![Phone diagnostics on a phone with three profiles: each row shows readiness and runs that profile's checks, and the server flags Work's out-of-date app](screenshots/profile-workflow-diagnostics.png)

**Device care → Theft-photo protection** lists every profile, because theft photos are enabled separately in each one.

A linked profile has no connection profile of its own on the server: it follows the main installation's **Connection & battery** setting, unless a profile is chosen in Bungee inside that Android profile. It also applies the phone's lost mode and haste for its own GPS and check-ins when its recovery commands are approved. Before 1.1.27 a companion ignored them, so haste had no effect while a sandbox profile was active.

## Duplicate and restart safeguards

Bungee checks both profile identity and runtime ownership:

- A paired WireGuard key cannot be enrolled into a second record. Replacing an installation is an explicit **Reconnect** operation that preserves its saved history.
- In profile mode, a home-and-phone-scoped hash of Android's per-user application ID detects accidentally pairing the same Android sandbox twice under one phone. The raw Android ID is never sent. A conflicting attempt does not consume its invitation.
- Each installation holds an OS file lock and a signed, two-minute server lease for its current process. A second instance without the valid handoff secret is refused while that lease is live. Rejected attempts do not refresh the phone's connection dot. The dashboard shows a dated duplicate notice for 24 hours.
- Process restart can prove ownership using encrypted saved lease state. A staged candidate makes a lost registration response retryable; after a valid handoff, the old lease cannot mutate telemetry, photos, status, command offers or receipts. If ownership cannot be proved, the old lease must expire or the installation must be explicitly reconnected.
- Management reports carry an increasing sequence within the accepted runtime generation. A late or repeated report cannot replace a newer foreground/camera snapshot or its accepted timestamp.
- A runtime-protected command gets one server execution claim, in addition to the phone's durable receipt journal. A duplicate check or process handoff cannot authorize that same physical action again. If a process dies after claiming an action, its outcome may remain unknown; Bungee does not repeat it automatically.

![A duplicate attempt is shown separately from the accepted phone and profile connections](screenshots/profile-workflow-duplicate-blocked.png)

These are safeguards for cooperating installations and accidental duplicates, not hardware attestation. A fully compromised device that can copy every private key, lease secret and OS identity is outside that guarantee. Existing older normal clients retain their earlier protocol until upgraded; sandbox pairing requires the updated protocol.

## Stop, disconnect and erase

**Stop all Bungee actions** on the phone overview cancels pending recovery work and queues a stop for locally approved, capable companions. Delivery still requires each installation's connection. Local Stop and camera/message consent remain independent in each Android user.

**Disconnect profile · keep captures** removes a companion from the live list and keeps its saved captures. It leaves the main and other companions connected. Use **Reconnect profile** to replace its credentials deliberately, **Remove inactive keys** to release its connection keys, or **Remove saved profile** to delete its disconnected archive. **Revoke profile & erase data** disables it and erases its captures. Disconnecting/reconnecting the overall phone disables its companion bindings too; re-enable those explicitly. Revoking the whole phone disables every linked credential and erases its saved recovery data.

The combined phone album obeys the same erasure generations as individual profile albums. Erasing it prevents an old queued upload from restoring an erased image. Unsent photos live only in the sending profile's memory and can be lost when Android stops that process.

## Multi-sandbox Android limits

A companion has a small independent, app-contained connection for its own commands, photos, acknowledgements, updates and readiness. Android user isolation prevents another user from sharing the main process's in-memory transport. This connection leaves Android's system VPN slot available and sends no duplicate battery or network telemetry; its GPS fixes extend the phone's single history. Do not copy a main invitation or private keys into another Android user.

The companion asks for its own location permission and has its own **Share GPS history** switch, because Android gives GPS only to the foreground user. Its camera protection must be enabled locally in that sandbox. It cannot bypass Android's user boundaries, unlock another user, switch users, or guarantee that a notification or camera capture is permitted by the OS.

Protection starts after the named user's first unlock and depends on its running session. GrapheneOS **End session**, background-user limits, notification restrictions and camera policy can make it unavailable. Main-profile flashlight success does not establish that a secondary user's failed-PIN callbacks or front camera work.

![Mobile phone view keeps the overall connection and profile choices together](screenshots/profile-workflow-mobile.png)

The maintainer reports successful functional device testing. Automated checks also exercise live server routing, duplicate handling, report ordering, command claims, pairing/revocation and desktop/mobile UI. A device/build-specific validation record has not yet been published for three failed credentials in the named user, labelled capture/upload, message delivery, user switching, End session and independent disconnection. The screenshots demonstrate the workflow; they are not themselves evidence of physical lock-screen capture.
