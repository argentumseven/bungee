# Validation record

The maintainer reports successful real-device operation. This record primarily covers automated checks and their limits; device/build-specific physical test results have not yet been recorded here, and an independent security audit is not documented. The [device procedure](RECOVERY_CONTROLS.md#physical-device-checks) covers camera/boot acceptance; [SAFETY.md](SAFETY.md) covers local recovery and removal.

## 1.1.33 WireGuard pairing and QR rendering

The automated tests did not reproduce the reported Android key mismatch. No physical phone was available. A local test generated 4,096 pairs with the app’s WireGuard library. Every public key matched after private key serialization and reload, and agreed with JDK X25519. This exercises the library on a JVM. It does not exercise Android Keystore or a phone camera.

The browser replay typed 82 generated keys covering every possible position of `/` and `+` through the profile form. The submitted and returned keys matched in every case. With 1.1.32, ZXing could not decode five of the 82 original PNGs. Re-rendering those payloads with whole pixels and a four-module margin made all 82 readable. In the updated dashboard all 82 fresh PNGs decoded normally. One of 82 initial screen captures and three of 82 redrawn captures required ZXing’s pure-barcode mode. Every decoded invitation matched the original text exactly. An unreadable QR image and an invitation for a different key are separate failures.

| Local check | Result |
| --- | --- |
| Android | 196 JVM tests passed. Debug and unsigned release builds passed for 1.1.33, code 49. Permissions matched 1.1.32. Lint reported zero errors, 54 warnings and one hint. |
| Server and dashboard | Production dashboard build, locked server build, formatting, Clippy, 26 Rust tests, 43 helper tests, 159 API tests and dashboard TLS checks passed. |
| Browser and host | 48 Chromium checks and 139 host tests passed. Two Firefox sign-in checks skipped because Firefox was unavailable. Four host checks skipped for local tool or mount requirements. |

For a physical check, use a spare unpaired Android installation. Copy its WireGuard public key into the form and compare all 44 characters. Test **Redraw QR code** and pasted text with a disposable invitation. Check that a different Android installation flags the mismatch before saving or connecting. Scan the correct invitation and confirm pairing. Leave working pairings in place.

## 1.1.32 profile pairing

The dashboard tests use a temporary server and signed simulated phones. Chromium checked visibility and focus inside the short pairing dialog and at a 390 × 380 mobile viewport. The tests measure both invitation buttons, check that editing hides the old QR code and verify that the user can cancel a correction, replace an unused invitation or reconnect an existing profile. Server tests exercise stale confirmations, redemption before confirmation, rollback after a storage failure and separation of saved history.

| Local check | Result |
| --- | --- |
| Android | 193 unit tests passed. Debug and unsigned release builds passed for 1.1.32, code 48. Permissions match 1.1.31. Lint reported zero errors, 55 warnings and one hint. |
| Server and dashboard | The production dashboard build, locked server build, formatting, Clippy, 26 Rust tests, 39 helper tests, 159 API tests and dashboard TLS checks passed. |
| Browser and host | 47 Chromium checks passed. Two Firefox sign-in checks skipped because Firefox could not be downloaded. 139 host tests passed and four skipped. |

Physical Android verification remains open. In two Android users on the same phone, check that a QR code for the other installation shows the key mismatch without scrolling and that the intended installation can still redeem it.

## 1.1.31 sharing watchdog and diagnostics

The simulated seven-day check exercises the scheduling logic at 15, 60, 300 and 1,800 second command intervals. It observed zero watchdog interventions during healthy operation. It also checks that steady-state progress checkpoints are spaced at least 15 minutes apart. Separate tests cover suspended clocks, an overdue wait, stalled work, cancellation during a local stop, replacement ordering, the authentication cooldown, restricted GPS, journal upgrades and reloading saved diagnostic state.

The simulation advances clocks on the host. It does not measure power or run Android's scheduler on a phone. Follow the [seven-day device procedure](RECOVERY_CONTROLS.md#seven-day-endurance-and-battery-check) to test sleep, radio changes, profile switching, process loss and energy use. A phone may remain offline while Android denies execution. The cause of an individual outage still requires evidence from that phone.

| Local check | Result |
| --- | --- |
| Android | 192 JVM tests passed. The debug and minified unsigned release builds use version 1.1.31, code 47. Android lint reported zero errors, 55 warnings and one hint. The native transport race tests passed. The local signing check used a disposable test key. |
| Privacy and permissions | The release APK's permission list matches the 1.1.30 release. The release runtime dependency report contains no Google Play services or Firebase SDK. Browser tests detected no third-party requests. |
| Server | Locked build, formatting, Clippy, 26 Rust tests and the dashboard TLS check passed. |
| Dashboard and API | The production web build, 39 helper tests and 158 API tests passed. The API suite covers signed reports, the health vocabulary, profile isolation, receipt ordering and erasure. All 46 Chromium checks passed. Two Firefox checks skipped because Firefox was unavailable. |
| Host | 139 tests passed. Four checks skipped because of host tool or mount requirements. |

## 1.1.30 sharing recovery

An approved foreground session can recover from process loss within the same boot and app version. Tests cover saved stops, no prior start, Android exit reasons, retry limits, stale polling with slow connection profiles, task cancellation, unreadable GPS queues, profile selection and location permissions. Server and browser tests use simulated phones to check command approval, expiry, cancellation, receipt display and desktop and mobile layouts.

| Local check | Result |
| --- | --- |
| Android and transport | 180 JVM tests passed. Debug and minified unsigned release builds passed for version 1.1.30, code 46. Debug lint found zero errors, 55 warnings and one hint. Native race tests and the transport build passed. |
| Server | Formatting, locked build, Clippy, 26 Rust tests and the dashboard TLS check passed. |
| Dashboard and API | Production build, 36 helper tests and 154 API tests passed. All 46 Chromium checks passed across the initial run and a rerun after restoring the location-services label. Two Firefox checks skipped because Firefox was unavailable. |
| Host | 139 tests passed. Four checks skipped because of unavailable age or systemd tools or read-only system mounts. |

The cause of an individual phone dropping offline needs device evidence. [Physical checks](RECOVERY_CONTROLS.md#physical-device-checks) remain open for process restoration, background start restrictions, sleep, network changes, permission withdrawal, saved stops and reboot.

## 1.1.29: waiting requests on a real phone with two profiles

**Defects found on a GrapheneOS phone running 1.1.28.** (1) A diagnostics request for a secondary profile stayed "Request waiting for this installation" with a disabled button until it expired; the panel offered no way to withdraw it. (2) On switching to a profile, the phone polls before it syncs, so a request released by that sync was collected only at the next check-in. (3) A released request that its profile never collected expired after the normal command lifetime instead of waiting out its 24 hours. (4) Diagnostics interrupted by a switch fail with "Android switched profiles before the checks finished…", which the server did not recognize as a profile switch. (5) The phone's **Last check-in** was set only by GPS uploads, so a companion never showed one. (6) A report's "This linked profile is in the foreground" line read as current long after the checks ran.

**Fixes.** The diagnostics row shows the waiting request's state and **Cancel request** / **Stop retries**. `/v1/sync` returns `commands_waiting` after releasing held requests, and the 1.1.29 app schedules its next cycle two seconds later when it is set. Pending (never offered) rows with `hold_for` whose lifetime passed return to `held` under the main installation, without the foreground flag, until `created + 24 h`; the sweep runs before releases and before the dashboard lists commands. The interrupted-diagnostics string joins the profile-switch strings, matched for `rejected` or `failed` receipts. Diagnostics on a profile phone add an **Active profile now** server check (info). The phone overview lists each profile's last check-in, and the app updates **Last check-in** after every successful cycle.

| Check | Result |
| --- | --- |
| Rust | `cargo fmt --check`, all-target clippy with warnings denied, locked build and 26 unit tests pass |
| API (`npm test`) | 36 TypeScript-helper tests pass; 152 of 153 API tests pass. New: a released request its profile never collected waits again (and is not returned once offered), `commands_waiting` after a release, an interrupted diagnostics run waits again, and **Active profile now** while a profile is in front and while none is. The one failure is the existing root-only "unreadable regional metadata" case |
| Browser | 44 of 47 Chromium checks pass, 2 Firefox checks skipped (not installed); the failure is the root-only map-metadata case. New: a waiting diagnostics row shows its state and **Cancel request**, and diagnostics show **Active profile now** |
| Android | The two app changes (a flag from the sync response and the check-in timestamp) are built and unit-tested by CI; they were not compiled here |
| Documentation | 143 Python tests and the image check pass |
| Not run | Firefox; physical-device behavior, in particular the immediate recheck after a profile switch on GrapheneOS |

## 1.1.28: requests that wait for a profile, freshness by check-in interval

**Defects.** (1) On a phone with Android profiles the server refused profile commands (409) while no profile was confirmed in front, and sent a request for a chosen background profile to it immediately, where Android would not run it. (2) Contact, focus and camera freshness used fixed 90 to 180 second windows, so a phone on **Battery saver** or **Low power** looked out of contact, unfocused or stale between normal check-ins. (3) Commands expired 300 seconds after creation regardless of the phone's command-check interval (up to 30 minutes). (4) An installation's connection profile showed **Not reported** with no reason, and a refused status report left no trace. (5) The oversized-upload test intermittently failed with EPIPE: the server answered 413 and closed while `fetch` was still writing the body.

**Fixes.** A new `held` command status with `hold_for` (`active` or an installation id). `command_target` returns run-now or hold; held rows are filed under the main installation, expire after 24 hours, count against a limit of ten per phone, can be canceled, and are canceled by stop-all. Every accepted sync records the confirmed focus (`foreground_seen_at`, ties broken by the newer `foreground_since_ms`) and releases held rows whose choice is now in front, with a foreground requirement and a TTL from that installation's interval. A receipt rejecting a foreground-required command with the phone's profile-switch strings is stored unchanged and the request is queued again under a new id, within its original 24 hours. Freshness is `max(90, 2 × command_check_s)` per installation, from its reported effective interval or the household setting (15 s while lost mode applies); command TTL is `max(300, 2 × command_check_s + 60)`. The device list returns `check_interval_s`, `contact_window_s`, `last_active`, `report_error` and `report_error_at`. Device-listener requests whose `Content-Length` exceeds the route limit get 413 before the body is read, and the test sends those bodies after `100 Continue`.

| Check | Result |
| --- | --- |
| Rust | `cargo fmt --check`, all-target clippy with warnings denied, locked build and 26 unit tests pass |
| API (`npm test`) | 36 TypeScript-helper tests pass (new: contact windows, run-now versus waiting text and the last-active guess, held labels, not-reported reasons); 150 of 151 API tests pass. New or changed: a request for the active profile waits while focus is unknown and is released to the next profile reported in front; a background profile's request waits for that profile; a profile-switch rejection is queued again; cancel and expiry of waiting requests; a waiting location request; freshness and command TTL from the check-in interval with `last_active`; a refused report's reason. The one failure is the existing root-only "unreadable regional metadata" case |
| Browser | 44 of 47 Chromium checks pass, 2 Firefox checks skipped (not installed); the failure is the root-only map-metadata case above. Changed: during a profile switch a picture request is queued and canceled from **Recent commands**; a background profile's picture is offered as **Run when Sandbox is active** and disabled when theft photos are off there; with no profile in front the overview shows the last active profile; diagnostics and a message for a background profile wait and are delivered with a foreground requirement once it is in front |
| Oversized uploads | The photo route's oversized-body test passed five consecutive runs |
| Documentation | 143 Python tests and the image check pass |
| Not run | Android builds and tests (no app source changed; the version code is the only difference); Firefox; physical-device behavior, in particular a held request released when a lost phone reconnects in a secondary user |

## 1.1.27: diagnostics in every profile, theft-photo state and connection profiles

**Defects.** (1) The phone page rendered **Phone diagnostics** only after a request had been sent, and on a phone with Android profiles a request could only go to the active profile, so the panel was effectively absent there. (2) Diagnostics showed **No issues flagged** when the phone ran an older app than the server: the phone cannot know the server's release, and nothing compared them. (3) The phone reported theft-photo `armed` from the camera service's process-local state, which could lag a disarm or survive in another profile's process; the dashboard showed only the main installation, so a camera disabled on the phone could still appear armed. (4) Command checks, GPS sampling, uploads and status reports used fixed 15 s / 60 s / 15 s / 60 s timings, with lost mode and haste applied ad hoc in two places.

**Fixes.** The panel is always rendered and lists every installation with its readiness; **Run diagnostics** sends an explicitly targeted command that does not require foreground. The diagnostics endpoint takes `?device=` (a member of that phone only) and returns `server_checks` built from the installation's last reported `app_version_code` and signer. The phone reports `camera.enabled` from its saved opt-in and clamps `armed` to it; the server rejects `armed` with `enabled:false`. Device care lists theft-photo state per profile and labels reports older than three minutes. A new `connection_profiles` table holds a revisioned household setting per main installation; every sync returns it with the household lost-mode/haste request, and the phone resolves the household setting or a phone-local choice, lost mode, haste and the command-check limit in one function (mirrored in the dashboard preview) and reports the result as `connection_policy`. New report fields are sent only after the server advertises `camera_opt_in_supported` / `connection_policy_supported`. A report naming a revision the server never issued is not stored, rather than failing the sync. Retry backoff scales with the command-check interval; **Standard** keeps the previous timings.

| Check | Result |
| --- | --- |
| Rust | `cargo fmt --check`, all-target clippy with warnings denied, locked build and 26 unit tests pass (new: app version and signer checks, preset normalization and custom limits) |
| API (`npm test`) | 32 TypeScript-helper tests pass (new: interval resolution and limits, agreement between a report and the household setting, diagnostics readiness, theft-photo labels); 145 of 146 API tests pass. New: connection profile revisions, conflicts, normalization, linked profiles following the main installation, the sync payload with lost mode and haste, accepted and rejected `connection_policy` reports, a revision ahead of the server being dropped, `armed` with `enabled:false` rejected, and server checks for a chosen installation. The one failure is the existing root-only "unreadable regional metadata" case, which also fails on the unchanged 1.1.26 tree here |
| Browser | 44 of 47 Chromium checks pass, 2 Firefox checks skipped (not installed); the failure is the root-only map-metadata case above. New: the diagnostics panel on a three-profile phone, running a background profile's checks, the server's out-of-date check, theft photos **Off on the phone** then **Armed**, and saving **Battery saver** until the phone reports it applied with lost mode |
| Android JVM tests | All 166 pass (new: presets, custom limits, overrides and parsing; theft-photo state; retry pacing for slower profiles). Every non-UI app source compiled with a standalone Kotlin 2.1.21 compiler against Robolectric's Android 16 framework jar (one hidden `android.os.Service` class removed so star imports resolve), with stubs for AndroidX core, lifecycle and fragment, the Go transport, `R`, `BuildConfig` and the three excluded Activities. The household/local storage logic was also exercised with an in-memory `SharedPreferences`. `MainActivity` (Compose, including the new **Connection & battery** card) was only parsed, not type-checked |
| Documentation | 143 Python tests and the image check pass |
| Not run | The Gradle/AGP build, Android lint, R8 and a Compose compile of `MainActivity` (Google's SDK and Maven hosts were unreachable here; CI runs them); Firefox; every physical-device behavior, in particular battery use under each profile, theft-photo reports after a disarm in a secondary user, and diagnostics in a background Android user |

## 1.1.26: GPS while a sandbox profile is active

**Defect.** Android delivers location only to the Android user in the foreground, and companion installations were written never to collect GPS (the sampler was not started, `allowLocate` was forced off and `/v1/telemetry` was refused for companions on both the phone and the server). While a sandbox profile was in use no installation could take a fix, so the dashboard kept showing the main profile's last position from before the switch. The main installation in the background also kept trying: its Android user is told the GPS provider is disabled, which produced "GPS provider off" device events on every profile switch, and a location request sent to it failed with a misleading "No timely, authorized location fix available".

**Fix.** The installation whose Android user is in the foreground collects. A companion queues fixes under its phone's GPS erase generation (the server now hands every profile the main row's `gps_epoch`) and the server stores them in the main row's `location_history`, moving `last_location` only forward; companion battery, capabilities and check-ins are ignored. A companion collects only after the server advertises `profile_gps_supported`, so an older server never sees companion telemetry or a companion `locate` capability. Phone-level **Refresh location** / **Best guess** go to the active companion (with a foreground requirement) when it advertises GPS support, otherwise to the main installation. A background main installation pauses sampling, reports its GPS provider as unknown, and rejects a location request with an explanation.

| Check | Result |
| --- | --- |
| Rust | `cargo fmt --check`, all-target clippy with warnings denied, locked build and 23 unit tests pass |
| API (`npm test`) | 27 TypeScript-helper tests pass; 141 of 142 API tests pass. New: companion fixes join the phone history without touching battery, capabilities or check-ins; an older delayed fix does not move the position back; a companion photo cannot ride on telemetry; erasing the phone's GPS rejects fixes still queued under the old generation; location requests follow an active GPS-capable companion and otherwise stay with the main installation; another profile cannot answer a request; shared hardware is still refused. The one failure is the existing root-only "unreadable regional metadata" case |
| Browser | `profile-companions-browser.mjs`, `browser.mjs` and `device-records-browser.mjs`: 22 of 22 Chromium checks pass, including a new one that **Refresh location** names and reaches the active Sandbox profile |
| Android JVM tests | All 160 pass (new: which installation collects on a profile phone; an unknown GPS provider during a switch is not an event). Compiled with a standalone Kotlin 2.1.21 compiler against Robolectric's Android 16 framework jar, with stubs for AndroidX core, the Go transport, `R` and `BuildConfig`. Every non-UI app source compiled. `MainActivity` (Compose) was only syntax-checked, and `BungeeTheme` and the two AndroidX Activities were not compiled |
| Documentation | 143 Python tests and the image check pass |
| Not run | The Gradle/AGP build, Android lint, R8 and a Compose compile of `MainActivity` (Google's SDK and Maven hosts were unreachable here; CI runs them); Firefox; every physical-device behavior, in particular GPS delivery to a GrapheneOS secondary user, `ACTION_USER_FOREGROUND` timing and a location-type foreground service started in a secondary user |

## 1.1.25: slow-link request deadlines

**Defect.** The phone's native HTTP client had a fixed ten-second `Timeout`, which covers the whole request including reading the response. It silently overrode every per-request deadline, so a recovery-photo upload (meant to have 60 seconds) or an app-update chunk on a weak connection was cut off at ten seconds and reported as `home server unreachable`. The 1.1.22 change raised the photo ceilings in the Kotlin code and in the transport's request validation, but this client-wide limit remained. The client no longer has one: every request already runs under a validated per-request deadline (10 seconds for control requests, 60 for a photo), and an app-update chunk now gets 30. The Kotlin side previously capped chunk requests at ten seconds in two places and now requests and permits the larger budget.

Checks run for this release:

| Check | Result |
| --- | --- |
| Go transport (Go 1.26.9, real in-process WireGuard) | All tests pass. New: photo and APK-chunk responses that take 10.5 seconds succeed, the chunk ceiling (30 s), photo ceiling (60 s) and control ceiling (10 s) stay enforced, and the test fails with `home server unreachable` when the old client timeout is put back |
| Android JVM tests | All 158 pass (new: per-path request maximums). Compiled with a standalone Kotlin 2.1.21 compiler against Android 16 framework classes with stubs; the Compose `MainActivity`/theme were not compiled and two Activities that need AndroidX libraries were replaced by stubs |
| Rust and API | `cargo build --locked` succeeds with the bumped version. `npm test`: 27 of 27 TypeScript-helper tests and 138 of 139 API tests pass. The one failure is the file-permission case that cannot fail for root; that file passes 4 of 4 when run as a non-root user |
| Browser | Full Chromium suite run as a non-root user: all pass, with 2 Firefox checks skipped (no Firefox installed) |
| Workflow | The nightly-refresh fix has regression tests that run the workflow's real shell step against a fake `gh`: an Android-only release list succeeds with nothing promoted, the newest stable `vX.Y.Z` release is chosen behind APK, draft and pre-release entries, and an API error still fails. The previous script exits 1 on an Android-only list |
| Documentation | 143 Python tests and the image check pass |
| Not run | The Gradle/AGP build, Android lint, R8, the Compose `MainActivity`, the Android build of the Go transport (CI builds it), Firefox, and any transfer over a real weak cellular link |

## 1.1.24 documentation and screenshot refresh

This pass changed documentation, browser-fixture screenshot captures and one style rule. No release metadata, version, workflow, signing file, Rust source or Android source changed, so the 1.1.24 / code 40 release, its signing and the phone app are unaffected.

**What was documented.** The 1.1.24 behavior: active-profile focus and its limits, targeted profile commands, phone diagnostics, resumable and retried phone update downloads and what their messages (including `HTTP 404`) mean, date filters, GPS purge for all phones, read-only host `status`, and the renamed pages. Every dashboard label and number written into the documents was checked against the web, server and Android source, and several first drafts were corrected by that check.

**Screenshots.** All captures were regenerated from the browser fixtures in a dark appearance, and six were added (device events, log storage and cleanup, the location-services notice, mobile Activity, phone diagnostics, phone app updates). They show synthetic fixture data. The container's fonts differ from the earlier captures, so every image changed. The lead overview and street-map captures come from `tests/vector-browser.mjs`, whose map-permission fixture only works for an unprivileged user, so that file and `tests/browser.mjs` were run as a non-root user to take them. The capture helpers now reset scrolled navigation lists first, because a list scrolled by an earlier click had clipped the first sidebar row in six images.

| Check | Result |
| --- | --- |
| Documentation | `scripts/check-doc-images.py` passes (51 embedded images exist); 138 Python tests pass |
| API (`npm test`) | 27 TypeScript-helper tests pass; 138 of 139 API tests pass. The one failure is "unreadable regional metadata cannot suppress the bundled overview…", which depends on file permissions and fails identically on unmodified code when run as root |
| Browser | 44 of 47 Chromium checks pass and 2 Firefox checks were skipped (no Firefox installed). The one failure is the same "unreadable regional metadata" case, which passes when the file is run as a non-root user (`vector-browser.mjs` 6 of 6, `browser.mjs` 20 of 20) |
| Not run | Rust and Kotlin checks (no source changed in this pass), Android builds, Firefox, and every physical-device behavior. The documented 1.1.24 behaviors were reviewed against the source here, not exercised on a phone |

## 1.1.23: DDIL backfill, device-state events, and activity maintenance

**Backfill.** Saved GPS was sent as one small batch per fifteen-second cycle, and any failed connection halved the batch toward one point, so a week of fixes could take hours to appear after an outage. Batches are now sized from the upload request itself, a connection cycle sends several batches while the link is healthy, and a remaining backlog schedules the next cycle after two seconds. **Sampling.** GPS sampling waited with Handler timers that stop counting while the CPU sleeps; with no radio traffic (airplane mode, no signal) and the screen off nothing wakes the CPU, so the trail could stall until connectivity returned. Pauses now end at an elapsed-realtime deadline with an idle-capable alarm and each listening window holds a short wake lock. This is a source-level diagnosis supported by the code and unit tests; it has not been reproduced or confirmed on a physical phone, and Doze may still delay an inexact alarm.

**Device-state events and activity.** The phone records airplane mode, Android's Location switch, the GPS provider, location/background-location permission and GPS gaps with fixed circumstance flags (no coordinates, network names or free text). The server stores them as phone events, serves one cursor-paginated feed with administrator entries, purges by age or entirely, and trims itself to fixed per-phone ceilings. Android cannot report who or what changed a setting, and no app or server can switch Location or airplane mode on remotely.

Checks run for this release:

| Check | Result |
| --- | --- |
| Rust | Format check, all-target clippy with warnings denied, locked build and 23 unit tests pass (6 new: cursor ordering, bounded trimming, newest-GPS retention, audit cap, age validation) |
| API (`npm test`) | 27 TypeScript-helper tests and 132 of 133 API tests pass, including 8 new tests for strict event validation, exact retries and conflicts, pagination across 200+ entries with equal timestamps, scoped purges and generation fences, age-based GPS purge preserving the newest point and the phone's offline backlog, retention settings and maintenance, per-phone ceilings, delivery fields, and check-in collapsing. The one failure, "unreadable regional metadata…", fails identically on the 1.1.22 source: this container runs as root, so a file made unreadable stays readable |
| Browser | 43 of 46 Chromium checks pass, 2 Firefox checks skipped (no Firefox), and the same environment-dependent "unreadable regional metadata" case fails on both versions. Two new browser tests cover paging through every entry, circumstance text, backfill labels, filters, mobile width, both purges with confirmation, automatic cleanup, and the location-off prompt that queues a recovery message |
| Upgrade | A database created by the 1.1.22 server was opened by the new server: columns were added, existing events and GPS survived, a second start was a no-op, and the 1.1.22 binary still opened the upgraded database |
| Android JVM tests | All 157 unit tests pass (new: state-change detection, flapping limiter, GPS-gap tracking, drain policy, event journal bounds and detail round trips). They were compiled with a standalone Kotlin 2.1.21 compiler against Android 16 framework classes with stubs for AndroidX, WireGuard and the Go transport, **not** by Gradle. All non-UI app sources, including the changed service, compiled with zero errors this way |
| Not run | The Gradle/AGP build, Android lint, R8 minification and the Compose `MainActivity` compile (its edits are a text block and a button using existing patterns, reviewed but not compiled here); the Go transport; Firefox; every physical-device behavior (Doze and alarm timing, wake locks, GNSS without assistance data, airplane-mode and Location broadcasts, the notification); the container, network and signing checks. The CI workflow runs the Android build, lint, unit tests and the real signing pipeline on this commit |

Release signing is unchanged: this release touches only the version metadata the project's release procedure coordinates (`release.json`, the server crate, the dashboard package and their lockfiles), raising the version code to 39 so Android treats the APK as an update. The documentation screenshots were not regenerated, because this container renders different fonts and every image would change; `docs/SCREENSHOTS.md` still describes the 1.1.22 captures.

## 1.1.22: photo upload budget, camera resilience and picture gating

Recovery-photo uploads were clamped to ten seconds by the shared send orchestrator even though the photo route, native transport and server allow sixty. The orchestrator now takes a per-send maximum and only the photo upload raises it; a unit test covers the ordinary ten-second cap, the photo budget and the caller's shorter deadline. The armed camera service pauses and resumes on a transient runtime-lease conflict instead of stopping itself. The main installation sends its capabilities as soon as they change, and shared hardware receipts (sound, locate, lock) say when the Android user was in the background. In the dashboard, a duplicate-instance notice blocks a picture target for 24 hours, freshness uses the server's clock, and the per-profile picture button uses the same readiness rules as the phone-level button.

The release author's local checks covered resolver tests (12), the real-server Chromium picture regression, TypeScript/Vite, the API suite and photo-budget JVM tests. A full local Android toolchain was unavailable at that point. Subsequently, the [exact 1.1.22 main-source CI build](https://github.com/argentumseven/bungee/actions/runs/43519252337) completed successfully: server/web, Android build/lint/tests, container boundaries, APK signing and the signed release artifact all passed. That build produced the published 1.1.22 APK. Physical camera capture while locked, profile switching and shared hardware actions in a background Android user remain unverified.

## 1.1.22 documentation and public-release preparation

The home-server guide now includes prerequisites, disk/boot implications, router/host port rules, private management routing, certificate trust and the exact source rebuild command. The security guide distinguishes fixed phone destinations and namespace egress denial from the trusted host's network-capable maintenance workers. The HTTPS guide documents actual PEM loading/reload support and the guided helper's lack of an external-certificate lifecycle mode. Retired DNS variables and the obsolete bootstrap-password description are removed.

The web Settings card exposes the source-update command and copy control; Chromium verifies the copied command and mobile layout. All documentation screenshots are recaptured by the browser fixtures, with a separate gallery explaining synthetic data and mobile-web/notification provenance. Release publisher tests cover same-version snapshots, latest-version protection and normal signing/checksum admission. The release-cleanup workflow defaults to preview and verifies complete backups before an explicitly enabled deletion; it does not make release deletion implicit in this documentation change.

Local checks: TypeScript/Vite build; 42 Chromium browser passes with two Firefox checks skipped because Firefox is absent; real trusted hybrid HTTPS with protocol/trust/source rejection checks; 133 Python tests (four environment-dependent skips), including eight publisher and ten cleanup cases; workflow actionlint; 45 embedded-image checks and 202 local-link checks. Physical Android capture/profile-switch behavior and a new home-router/LUKS deployment are not established by these checks. No Android or Rust runtime behavior is changed by this preparation.

## 1.1.21: manual pictures in the active Android profile

The phone-level picture action resolves a unique, recently reporting foreground installation with local camera approval. The button names that profile, and sends directly to its existing command endpoint. It explains missing readiness and conflicting foreground reports instead of falling back to the inactive main user. Android rejects inactive-user requests before capture and rechecks foreground state before queuing the image. Shared hardware commands keep their existing destination.

Eight resolver tests cover main/companion selection, missing consent/readiness, stale and conflicting reports, disconnected/revoked/duplicate installations and missing selection. The real-server Chromium picture regression covers routing from the phone overview without main-camera capability, profile-labelled receipts, unarmed and ambiguous profiles, explicit profile actions, photo attribution, unchanged alarm routing and mobile layout. These use simulated phones; physical camera access and profile switching on GrapheneOS remain unverified.

Local verification: TypeScript/Vite production build, 18 TypeScript helper tests, 125 API tests, 42 browser passes (two Firefox checks skipped because Firefox is absent), Rust formatting/Clippy and 15 unit tests, Android debug assembly, 137 JVM tests and lint with zero errors. The APK reports 1.1.21 / version code 37.

## Phone C2 and internal management isolation (unreleased)

Server `wg0` permits phone C2 only. Administration uses the explicitly configured internal management address/prefixes and a Rust TLS socket bound to namespace `eth0`. The policy is documented in [the topology reference](NETWORK-TOPOLOGY.md#management-isolation).

| Check | Result |
| --- | --- |
| Rust and API | Format check, all-target clippy with warnings denied, locked build, 14 unit tests and 97 API tests pass. Regression cases reject phone-subnet binds and overlapping administrator prefixes, and deny phone sources even with a permissive in-memory ACL. |
| Firewall isolation | An isolated two-interface Docker fixture establishes a management connection on synthetic `wg0` before applying policy, verifies it is cut off, and rejects new admin connections including those addressed to the namespace's `eth0` IP. Internal management and phone C2 remain reachable; removed DNS services stay blocked. |
| Independent listener isolation | With fixture INPUT deliberately relaxed, the actual Rust image still rejects admin connections arriving on `wg0`, including an `eth0` destination. Internal HTTPS and phone C2 remain reachable. UID 10001, zero capabilities and a read-only root are retained. |
| DNS and TLS | Outbound UDP/TCP denial checks, Docker-DNS blocking, forwarding denial, direct trusted hybrid TLS, source ACL and forged-header checks pass. Both runtime images build and the non-root server-image HTTPS check passes. |
| Host setup | 33 tests run: 31 pass; two unchanged age archive checks skip because age binaries are absent in the resumed executor. Prior real archive validation is recorded below. New cases reject wildcard/phone-overlay management publication and overlapping management CIDRs. |

The isolation fixture uses a second veth renamed `wg0` to exercise real ingress/conntrack and socket interface binding. It does not validate WireGuard cryptography or a real kernel WireGuard tunnel. Target-host tunnel, provider firewall, internal routing and reboot acceptance remain required. This update does not configure host SSH or provider rules, and does not merge/deploy the runtime PR.

## Server deployment changes after 1.1.4 (unreleased)

The host/storage contract is now 2. Android and the phone protocol are unchanged. These checks cover direct Rust TLS, runtime egress denial, LUKS2 provisioning/boot configuration and age-encrypted cold archives.

| Check | Result |
| --- | --- |
| Rust | Formatting, all-target Clippy with warnings denied, locked build and 12 unit tests pass; obsolete proxy-trust unit coverage was replaced by direct-source integration checks |
| API | 97 tests pass, no failures/skips; forged forwarding headers no longer create administrator identities |
| Host/storage | 32 tests pass, including real tar/age encryption/restore, corruption/wrong-key refusal before mutation, certificate renewal retaining its CA, key/mount rejection and helper termination when an updater dies |
| TLS | Trusted direct Rust TLS 1.3 X25519MLKEM768 succeeds; classical-only, TLS 1.2, untrusted CA and unlisted/forged source tests pass |
| Web | TypeScript/Vite production build and all 18 browser tests pass |
| Containers | Both images build; built Rust image serves direct trusted hybrid HTTPS with UID 10001, zero capabilities, no-new-privileges and a read-only root. Gateway checks retain outbound deny, Docker-DNS blocking and outbound UDP/TCP denial |
| Documentation | Nine embedded image assets exist, including HTML and the three drawn PNG security pictures. Security image links point to the exact commit containing the PNGs; pinned contents are checked locally and remote assets verified. The transport and backend drawings are checked against the namespace, listener, transport and peer-publication implementation; all security pictures are visually checked at document width. All 18 tracked PNG files decode. Workflow actionlint and whitespace checks pass |

This cloud host cannot perform a real LUKS mount, systemd reboot/power-loss test or kernel WireGuard deployment. Storage mount/type rejection is tested with injected observations; archive encryption/restoration uses real processes. The updater check now reports this distinction explicitly rather than claiming a full container/boot acceptance test. Complete the console reboot and migration/recovery procedure on the target host. Android/native checks were not repeated for server-only changes. No release tag or production deployment is created by these source changes.

## Version 1.1.4

This version closes the ownership/removal and pairing-stop gaps in [REMOVAL_AUDIT.md](REMOVAL_AUDIT.md). Android permission declarations, native transport code and server protocols are unchanged. The app checks device/profile ownership and failed role queries, confirms asynchronous administration removal, cancels control requests during local stop, closes pairing-only peers and expires stale camera-start approvals.

| Check | Result |
| --- | --- |
| Rust | Formatting, all-target Clippy with warnings denied, locked build and 13 unit tests pass |
| API | 99 reported tests pass, no failures/skips |
| Web | TypeScript/Vite build and 18 reported browser tests pass, no failures/skips. Thirteen dark browser screenshots regenerated |
| Android | Debug and R8-minified unsigned release build; both lint checks pass with nonfatal warnings and no errors. 76 JVM tests pass without failures/errors/skips |
| New regression coverage | Fourteen cases: owner roles/query failure, asynchronous/silent-refusal deactivation, interrupted cleanup, pairing-only peer stop, stop/re-enable during connection creation, close/publication failures and camera approval expiry/replacement/replay |
| Native | Real loopback request/peer cancellation and protocol tests rerun under Go race detection |
| Host helpers | 24 tests pass |
| APK | Version 1.1.4/code 20; debug signature continuity, 16-KiB ZIP alignment and unchanged manifest permissions/components checked |
| Containers | All three images build using a verified offline Cargo cache after the cloud proxy denied a crate download. Isolated UID-10001/read-only/zero-capability/no-new-privileges/no-network Rust smoke checks health/version, session, photo authorization and matching dashboard/assets |

Version 1.1.3 rewrote interface copy and documentation, corrected stale camera/enrollment descriptions and fixed sign-in text wrapping. Its API/browser/host/Rust checks also passed; Android had 62 JVM tests. The 1.1.4 suite retains those checks.

The debug APK is installable with its development signer. The optimized release artifact is unsigned; no production key is configured. CI debug signers can differ from the persistent local development signer.

## Android policy coverage

The 76 JVM tests exercise production policy/coordinator code, including:

- GPS backlog bounds, future-point filtering, transactional journal insert/acknowledgement/deduplication and migration failure handling. Journal tests use real host SQLite through JDBC; they do not exercise Android flash or Keystore hardware.
- Consent write/read failures, process vetoes, app-lock persistence, forbidden-policy rejection and independent cleanup after exceptions.
- Local stop/restart choices, stale opt-in invalidation, camera consent and separate boot-recovery consent.
- Retry ceilings/jitter, authentication cooldown, network-event rate floor, adaptive batches and conservative elapsed-time command deadlines.
- Persistent receipt reservations, capacity, restart and settlement without repeated actuation.
- Privacy-fence cancellation before/during sends, off/on invalidation and stale preparation rejection.
- Three-new-failure camera threshold, success/reset behavior, rolling attempt limits, local-test budget, bounded photo queue and exact acknowledgements.
- Encrypted same-boot camera checkpoint restoration, absent/corrupt/future/cross-boot rejection, preserved failure streak and attempt budget.
- Boot requests deferred until eligible, claim persistence before launch, failed-write veto, duplicate/failed-launch suppression, revocation, offer expiry/consumption and cancellation.

Manifest inspection originally checked the independent recovery launcher (replaced by in-app buttons and one launcher icon in 1.1.8), disabled owner-provisioning activities, absent VpnService, force-lock/watch-login administration, non-exported camera service/type and optional SYSTEM_ALERT_WINDOW. The startup activity is non-exported, no-history and excluded from recents, with no lock-screen/show-screen flags or launcher filter.

These tests do not establish camera availability while locked, actual Android service restoration, notification authentication or physical recovery timing. Lint warnings include intentional synchronous preference writes and translation/KTX suggestions; a successful lint run is not a runtime test.

## Earlier network and update checks

Except for the native race tests rerun above, the following evidence is from earlier network/update runs. Those implementations are unchanged in 1.1.4.

| Area | Earlier evidence |
| --- | --- |
| Native WireGuard | Two real loopback peer/protocol tests plus three cancellation/deadline cases pass under Go race detection: wrong PSK, fixed target/header/size bounds, cancel before/during send, short deadline, single-use reservation and peer stop. ARM64/x86_64 ELF PT_LOAD alignment checked at 16 KiB |
| Runtime egress | Isolated Docker network verifies new outbound connections and Docker DNS are blocked including retired resolver settings |
| Caddy TLS | Trusted local-CA TLS 1.3 X25519MLKEM768 succeeds; classical-only exchange and TLS 1.2 are rejected |
| Administrator prefixes | Real IPv4 Docker clients: allowed source reaches the upstream route; denied source gets 403 on dashboard/API/health despite forged headers. Empty/malformed configuration prevents startup. IPv6 normalization/rules are checked; real IPv6/NAT behavior is untested |
| Proxy identity | Real Caddy overwrites the dedicated source header; Rust tests cover trusted/untrusted loopback identity and login budgets |
| Update transaction | Three services/five volumes: maintenance firewall blocks TCP, unhealthy candidate rolls back, SQLite fixture/WireGuard identity/CA survive, trial-only file disappears and a healthy candidate commits. A fixture replaces kernel WireGuard interface creation; real firewall, admission, snapshot and restore code runs |
| Installer/systemd | Generated Compose and systemd unit syntax checked. Production installer/timers were not enabled here; kernel preflight fails with “Unknown device type” |
| CI publication | Actions lint and Compose schema checked. Publication is configured to wait for tests and exact-image checks. Hosted execution, package visibility, stable-channel promotion and ARM64 runtime remain unverified here |

The updater verifies registry TLS, fixed repositories, immutable digests and release compatibility. Client-side publisher-signature enforcement is absent. Snapshot archives are root-only plaintext tar files with checksums and require encrypted storage; exported copies need separate encryption.

## API, storage and review regressions

| Area | Evidence |
| --- | --- |
| Enrollment | Expiry/housekeeping, same-key reissue with token/PSK rotation, old-token/paired-key rejection, 253-address pool reclamation, SQL/audit failures and peer-file staging/publication failures |
| Availability | 4,096 fabricated device IDs do not exhaust another peer's signed access or administrator budgets; full-map expiry/counter cases tested |
| Commands | Offered/confirmed/expired-unconfirmed states, saved reservations, immutable terminal results, unknown/conflicting receipts and late reconciliation. A snapshot restored before polling leaves receipts unresolved until valid delivery state exists |
| Locate | Unoffered, null-fix and expired uploads rejected. Exact stored-point acknowledgement required. An SQL trigger forces expiry during insertion to check final commit-admission rollback |
| GPS erasure | Future-skewed fix, signed slow body completed after erase, concurrent upload/erase, repeated erase, restart and generation reconciliation. Authentication before erase cannot authorize an old-generation write afterward |
| Photos | Device-bound authenticated reads; format/metadata/EXIF/dimension/body bounds; exact-ID retries; conflicting content; hourly quota; pagination; delayed/concurrent erased-generation uploads; restart and revocation |
| Geography | Local raster TMS-to-XYZ tiles require authentication/no-store. Missing coverage never redirects. Artificial MMDB supports test city/radius; private/unknown addresses retain IP without invented coordinates. Unknown peers, stale snapshots and forwarding headers cannot supply IP evidence |
| Dataset imports | Restricted local validator, read-only generation mounts, rejection before downtime and failed-trial rollback |
| CSV | A 500,000-row synthetic export stayed below the test's 64-MiB additional-memory ceiling. Two stalled exports enforce admission; cancellation releases a slot; logout and erasure interrupt snapshots. Interval/daily JSON and CSV agree |
| History readers | Two recurring scans over 500,000 rows permit a telemetry write within the two-second regression ceiling (about 30 ms in the measured run). Range/bucket limits enforced; revoked routes return 404 |
| Persistent controls | Server/client reject persistent fields even with claimed owner consent; old policies project to permitted recovery fields; reboot commands and queued legacy reboots are rejected |

These fixture/load results apply to their test inputs and host. They do not establish all network/disk/browser capacity, phone battery use, production dataset accuracy or complete roaming history. DNS tests explicitly seed an old-policy fixture; new managed-DNS enrollment remains disabled.

The first 1.1.2 API run exposed a test-clock race: a precomputed future timestamp at now+121 could fall within the unchanged 120-second allowance before handling. A signed diagnostic reproduced it after a 1.25-second delay. The invalid fixture now uses now+300 and the full suite passes; server validation was unchanged.

Earlier review details remain in repository history; the current verification record is maintained here.

## Uncompleted device and deployment checks

A dedicated AOSP Android 16 software emulator installed an intermediate APK and listed an app task. System-service failures and UI/command timeouts prevented interactive recovery assertions. The emulator was stopped. The final APK has not passed interactive runtime checks.

Physical GrapheneOS work includes locked/background camera capture, real credential callbacks, privacy controls, Doze/battery endurance, reboot/first unlock, same-signer updates, automatic startup with both grants, permission revocation, denied launch, another VPN, offline recovery, storage corruption/faults and ordinary administration deactivation/uninstall. Test Settings, unlocking, calls, keyboard and launcher access throughout.

The development host cannot create a kernel WireGuard interface or complete a real deployment. Full systemd boot/power-loss recovery, ARM64 execution, physical roaming and home routing remain unverified. Old device-owner removal is neither guaranteed nor phone-tested; new owner creation/operation is disabled.

No real household data or physical device is used in automated fixtures. No stable release tag or automatic-update promotion is created by this source change.

## Verification interruptions in 1.1.4

The first full API run stalled in the CSV erasure check: it registered its close listener after awaiting erasure, so an already-closed paused stream could leave the test waiting forever. Cancellation listeners now register before logout/erase, preserve the incomplete-stream assertions and have a five-second failure timeout. The focused export checks and complete suite were rerun.

The normal container build received HTTP 403 for a locked crate from the development proxy. A temporary build stage was seeded with 204 cached crate archives verified against Cargo.lock SHA-256 checksums and compiled offline. TLS/checksum checks and dependencies were unchanged; the repository Dockerfile was not modified. The runtime container smoke uses that resulting binary and current dashboard.

## 1.1.5 recovery and tracking changes

Fixed the photo uploader passing its 20-second worker deadline into a native HTTP transport limited to 10 seconds, which could reject every photo request before transmission. Added regression coverage for request-budget clamping, photo-ID tombstones and all-device erasure, RAM-only photo queue acknowledgement/session changes, current-streak reporting, short-window GPS estimation with a conservative uncertainty floor, moving/date-line fixes, collection-source filters before pagination/recurrence and matching CSV, individual queued/offered-command cancellation and late receipts, and authenticated PMTiles byte ranges. Real bundled DB-IP Lite records are decoded for IPv4 and IPv6 in the API test; artificial raster/vector fixtures remain explicitly synthetic. Native WireGuard tests carry the new command preflight path through the fixed-home allowlist.

The PMTiles CLI release binary checksum was verified and its regional dry-run/verification tested against a local artificial archive. Full US extraction requires access to Protomaps catalogue/build hosts; this development environment blocks those hosts. The host command checks estimates, file-size limits and free encrypted capacity before import, and preserves a running map if acquisition fails. Actual US archive size/coverage must be verified by the host acquisition run. Physical Android/GrapheneOS camera callbacks, locked capture, alarm volume/flash behavior and signal availability still require on-device acceptance; unit/build/browser tests do not establish those hardware results.

Final checks for this source: 17 Rust unit tests, 106 API tests, six GPS presentation tests, 21 browser tests (including local vector rendering), and 60 host tests (58 pass, two age-binary-dependent checks skipped in this executor). Native transport race tests and direct hybrid-TLS checks pass. Android unit/lint/APK build results are recorded by the release workflow; physical-device limits above still apply.

1.1.6 preserves readable legacy queued photos by adopting them into RAM before removing the old encrypted preference. Migration retries deduplicate photo IDs, and invalid legacy data cannot partially replace the current RAM queue. Android build/lint and 94 unit tests cover the corrected upgrade.

## 1.1.7 recovery-photo quality and bounded capacity

Front-camera selection now chooses the largest suitable sensor output within explicit pixel/byte bounds, prepares exposure/white-balance/supported focus using brief discarded metering frames, and targets a 2048-pixel long edge at JPEG quality 90. The encoder uses a reusable bounded output sink: an oversized trial never retains more than 1 MiB and cannot be returned as a truncated JPEG. Pixel subsampling happens before bitmap allocation; temporary image buffers and the eight-picture RAM-only queue remain bounded. Camera attempts require three more failed entries, at least 30 seconds apart, with a shared 20/hour budget across local tests and same-boot restarts. Old same-boot checkpoints upgrade without inventing new failed-entry events.

New phone uploads use a dedicated signed `/v1/photos` route: 1-MiB JPEG / 2-MiB JSON / 60-second native-client deadline, with two concurrent server body slots and an independent 75-second server deadline. Ordinary request bodies/deadlines remain 32 KiB / ten seconds. The server permits 28 new photos/hour so an eight-picture offline backlog can catch up alongside current attempts. Tests transmit a near-1-MiB synthetic 2048×1536 JPEG intact, reject oversized bodies/dimensions, preserve authentication/idempotence/erasure, and release admission slots after completion and cancellation. The native WireGuard test carries a full-size photo body. Camera exposure/focus and real facial detail still require a physical-phone check; synthetic fixtures and unit tests do not establish an identification-quality result.

Local verification for 1.1.7: 101 Android unit tests and lint/APK build, 17 Rust unit tests and all-target clippy, 108 API tests plus six GPS presentation tests, 21 browser tests, and the native transport race test pass. The larger-photo route tests include completion/cancellation of slow bodies and preservation of ordinary body/deadline limits. Physical-device camera quality remains to be checked.

Map download diagnostics: unit tests cover the explicit client identifier, HTTP 403 stage/endpoint reporting without redirect queries, connection failures, tool checksums/byte limits and preservation of the running generation when map acquisition fails. The pinned public GitHub tool is reachable from this workspace. The operator's Debian host confirmed that the catalogue rejects Python's default user agent with HTTP 403 / error 1010, and accepts `Bungee map installer` with HTTP 200; the downloader now uses that exact identifier. This workspace's network policy excludes the Protomaps catalogue/archive hosts. Full live US extraction remains unverified here.

## 1.1.8: active-action stop, regional maps and DNS path diagnostics

Local checks pass: 105 Android unit tests plus APK build/lint, 17 Rust unit tests plus all-target clippy, 113 API tests plus eight GPS/street presentation tests, 22 browser checks, the native WireGuard race/round-trip tests, and 85 host Python tests (two age-tool-dependent cases skipped locally). The map-manager tests cover reviewed plans, region/size/count limits, current snapshot/swap/staging reserves, low-space refusal before tool download, failed/canceled/interrupted downloads, safe publication/removal, hostile request-file types and child-process cleanup. The actual pinned PMTiles CLI extracts and verifies a synthetic gzip-directory regional archive. Browser checks render its named street on GPS history, use the checkbox/aggregate-size workflow, verify mobile layout, and observe no external provider requests. They also verify automatic photo display and that purge does not open pairing implicitly.

Stop-all API checks fill and offer the command queue, then prove the stop can still be queued, invalidates old offers, disables lost mode/haste, gets urgent-only delivery and records its receipt. Android counter tests cover duplicate credential callbacks and a third eligible failure waiting through the shared cooldown without requiring a fourth. The signed personal-phone DNS test reaches a test upstream and records a labelled diagnostic; the API explicitly reports that browser DNS is not routed, and Android DNS configuration is kept distinct from capture evidence.

Container checks include an actual UID-10001 map-job write through the dedicated request mount and failed writes to read-only archives/status. Local Docker is unavailable; these checks run in CI. Full live provider extraction and actual phone camera/alarm/torch/lock behaviour still require deployment/physical-phone validation. No Android VPN service, forced system DNS, credential reset or wipe capability was added. The automated APK workflow still uses development signing; signing continuity must be checked before trying an in-place install.


## 1.1.9: server-directed APK updates and retained recovery history

Checks cover a persistent server signing identity using the real keytool/zipalign/apksigner binaries, APK package/version/checksum verification and refusal to silently replace a missing key. The signing container receives only an isolated APK work directory and encrypted signing directory; runtime containers receive only public APKs. Phone downloads use authenticated, bounded chunks through the existing app-contained WireGuard connection, with private disk staging, resume offsets, disk reserves, SHA-256 verification, package/version/certificate checks and Android’s installation confirmation. Native tests retain ordinary response limits and prove larger APK chunks remain bounded. Android tests reject changed signers, downgrades and malformed release metadata.

API checks reconnect a reinstalled phone to the same saved device ID, reject the former phone’s signing key, rotate epochs, preserve retained history/cache and keep disconnected archives readable. CSV restores validate complete files before bounded batches, keep original times/accuracy, identify imported rows, and skip existing timestamps. Explicit erasure remains destructive and is never undone by cache repair. A browser test shows an old 800-metre-accuracy saved marker after disconnect even when the street archive request fails, then restores a CSV into that same device. Physical Android Package Installer acceptance and preservation across an actual on-device upgrade still need device validation. Old CI certificates cannot be changed in place; the documented one-time reinstall/reconnect is required to switch to the persistent server certificate.

Local verification: 107 Android unit tests, APK build/lint, 17 Rust unit tests/clippy, 116 API tests and ten GPS/street/CSV presentation tests, 24 browser checks, native transport race tests and 88 Python tests (two age-dependent skips locally). The photo admission check waits for HTTP 100 Continue from each admitted body before probing saturation, rather than assuming a client socket write has reached the handler. The actual signing check also runs in a dedicated Docker CI job; local checks use the same real Android/JDK tools.


## 1.1.10: map metadata permissions and in-place host repair

The map worker inherited the host/systemd `0077` file mask, turning requested `0644` metadata into root-only files. The server’s UID 10001 could not read either regional-library or worker-status JSON; the regional-library failure also suppressed otherwise usable overview metadata. The publisher now explicitly sets public metadata to `0644`, and startup/repair normalize the two known metadata files while rejecting symlinks/hardlinks. Private keys, history and the private request directory retain their restrictions.

The `repair-maps` command refreshes host helpers, publishes status and restarts the map worker without replacing server containers or data. It refuses interrupted server transactions and active map jobs. Tests cover the real restrictive file mask, repair without changing the generation/history/library, and forbidden link targets. An actual UID-10001 container reads the resulting public metadata and cannot read private fixtures. The production container check now uses the real publisher under `0077` instead of manually fixing fixture permissions, and checks overview/tile access when regional metadata is unreadable. API/browser tests verify the overview remains rendered and the download panel recovers after permission repair.

Local checks: 93 Python tests (two age-dependent skips), 17 Rust tests/clippy, 117 API tests plus ten presentation tests, and 25 browser checks. Full production-container build verification runs in CI; the local full Docker build exceeded this workspace’s temporary storage.


## 1.1.11: map library workflows

The map manager separates browsing/downloading from downloaded-map management, with distinct download, selection, deletion and stop controls. It supports single places, a whole displayed region and custom batches across filters. Plans show the combined size and current safe capacity; deletion requires a confirmation with map names and bytes to reclaim. The world overview remains included. The artificial 24-region limit is replaced by a bounded 256-ID request limit, while the 25 GB budget and disk/swap/backup reserves remain enforced. Worldwide detail still exceeds that budget.

Verified regions publish individually during a batch. Cancellation or failure keeps completed pieces available; a fresh plan excludes those pieces. Size checks and verification subprocesses can be stopped, queued jobs accept cancellation, old catalogue entries remain deletable from the installed library, and restart cleanup reclaims only unreferenced generated archives. Region archive URLs include their revision so redownloads can refresh the map source.

Tests exercise individual/region planning and downloads, a capacity reduction before confirmation, cancellation after a completed piece, re-planning only the remainder, single/bulk deletion, redownload availability, host whole-region selection above 24 pieces, child cancellation and orphan cleanup. Browser workflows check the light/dark manager, mobile width and compact touch controls, with a custom deletion dialog instead of a browser confirmation.

Local validation: 17 Rust unit tests and clippy, 99 Python tests (two age-dependent skips), 118 API tests plus ten presentation tests, and 26 browser checks. The updated region-rendering test verifies local street labels with archive revisions; map-library tests cover both desktop themes and 390-pixel layouts.

## 1.1.12: phone updater status and signing recovery

The updater separates checking, downloading, verification, paused and ready states. It shows the installed and paired-server versions, bytes and percentage after each received chunk, and a persistent signing mismatch with a recovery button instead of the ordinary check/download loop. An explicit check can open Bungee’s app-contained connection without starting GPS sharing or claiming an existing telemetry peer. Local Stop still blocks requests. Policy sync preserves an active download, paused state and actionable errors. A different certificate remains blocked by both Bungee and Android; an updater cannot recover a discarded CI private key.

Host preparation publishes download bytes and tool/check/sign stages, including safe error messages. Both the signed phone check and policy sync include that preparation state. The manager displays progress and distinguishes restoring a missing original server signing identity from switching an old GitHub APK once. The latter removes unsent local data on uninstall; already saved server history is retained only when reconnecting the same saved device. No signing key, pairing or history is automatically replaced.

Regression coverage includes the 1.1.9/code-25 to 1.1.11/code-27 compatibility case, changed/equal/newer certificates, checking versus download progress, background-sync interference, retry eligibility, host progress/size limits and sanitized HTTP failures. API checks verify authenticated preparation status and bounded chunks. Mobile browser checks verify byte progress, a preparation failure, retained-history instructions and no horizontal overflow. APK build/lint/unit checks and the actual persistent keytool/apksigner pipeline are run separately; physical Android upgrade acceptance still requires an on-device check.

Local checks passed: 112 Android unit tests and APK build/lint; the real persistent-signing tool check; 17 Rust unit tests and clippy; 101 Python tests (two age-dependent skips); 118 API tests and ten GPS/map/CSV presentation tests; two focused mobile browser checks; and the TypeScript production build. These are automated results, not physical-phone upgrade verification.

## 1.1.13: encrypted-storage boot recovery

Debian provides the cryptsetup target, generator and unlock binary in a separate `systemd-cryptsetup` package. Installation checks those components before creating storage or building images. The per-volume service is generated from crypttab; no vendor service template is required. A new `repair-boot` command works without Docker or an active encrypted mount: it validates the existing image/key and exact installer-owned boot records, preserves other records and file permissions, adds `nofail` with a 30-second device timeout, retains Docker’s `RequiresMountsFor` guard and reloads systemd. Source rebuilds apply the same repair before replacing images. Neither repair path formats or unlocks storage, replaces keys, or changes phone history.

Storage regressions cover absent boot components before allocation, missing mounts, unchanged key/image contents, idempotence and modes, refusal of duplicate/custom entries and unsafe Docker drop-ins, both old/new uninstall entries, and rejection before rebuild changes. A real systemd fstab-generator check verifies that the Bungee mount is wanted rather than required by host boot, while retaining its mapper source and timeout. This check is skipped locally because the container has a read-only `/sys`; it runs on the CI VM. The local Python suite passed 109 tests with three skips (that generator check and the two age-dependent archive checks). Physical reboot verification remains a host check.

The actual Debian 257.13 package was extracted into a temporary workspace and passed prerequisite detection. Its real generator created `systemd-cryptsetup@bungee.service` with an optional cryptsetup-target dependency and the backing-image mount requirement. A regression fixture uses Debian’s shipped layout without a service template. The API fixture also prevents assigning the same free port to its admin/device/DNS listeners.

## 1.1.14: browser sign-in and phone version/signature status

Sign-in reads the native password field at submission, preserving spaces and Unicode even when autofill or a password manager does not emit React input events. The browser confirms its new session before opening household views. A rejected password, an accepted password without a usable cookie, and session expiry have separate messages. Secure, HttpOnly, SameSite=Strict cookies and origin/source restrictions remain enabled. Existing verifiers, passwords, pairing and APK signing keys are preserved. Server restarts expire browser sessions using the existing policy.

Browser regressions cover fresh contexts with typing, paste and native autofill, exact password bytes, retained sessions after reload, incorrect-password retry, and accepted credentials with cookies omitted. A production Rust HTTPS fixture also checks a fresh browser with a local-certificate exception and verifies Secure/HttpOnly/SameSite cookie attributes. The same cases run in Chromium and Firefox in CI; local standalone Firefox could not start within this execution environment, so that browser's results must come from CI rather than being inferred from Chromium.

On Android, a matching installed/server version is reported as current even if the signing certificates differ. That difference remains visible as future update compatibility information. A newer APK with a different signer still cannot download/install over the app. Regression checks distinguish matching versions from blocked upgrades and preserve signature and downgrade verification.

## 1.1.15: HTTP/2 session cookies

The server previously read only the first Cookie header field. HTTP/2 permits a browser to split cookies across fields; when another host cookie came first, a valid password returned 200 but the session check returned 401. Cookie extraction now traverses every field and cookie pair. Authentication and logout share that parser, including database-backed session revocation. Cookie attributes, source/origin checks, token hashing and expiry rules are unchanged.

A regression uses real Rust HTTPS with negotiated HTTP/2 and separate Cookie fields. It reproduced the 200-login/401-session failure before the fix and passes after it. It also checks protected device access through the common guard, invalid/missing sessions, and revocation of the actual token after logout. Fresh browser HTTPS tests now include an unrelated cookie on the same host, preserving Secure/HttpOnly/SameSite=Strict assertions. No password, signing key or phone records are reset by this change.

## 1.1.16: historical DNS feature and current lifecycle/reboot changes

The DNS functionality described in this historical release record was removed in 1.1.17.

The DNS workspace separates received traffic from signed path tests, aggregates all phones, and provides per-phone scopes, time ranges, literal domain search, pagination and isolated history erasure. Chromium desktop and 390-pixel mobile regressions exercise navigation, totals, filtering, diagnostics, fallback preferences, Off/removal requests, and history controls; other device-care features remain covered.

An optional public DoT listener uses separate conventional TLS and random per-phone hostname profiles. A real TLS/DNS integration fixture verifies per-phone attribution behind one source address, unknown-profile rejection, relay continuity while Off/removal is pending, refusal to treat an error as restoration, confirmed cleanup, and revocation. It uses an explicitly trusted fixture certificate, not a production public certificate. Host tests check optional port/certificate wiring, configuration validation and refusal to remove a relay before restoration is confirmed. Docker CI checks separate optional TLS ingress while retaining management isolation.

Android controller tests cover exact restoration of prior settings, write-ahead undo persistence, failure fallback to Automatic, explicit retry, manual Android changes, no-grant/no-approval/no-endpoint behavior, failed storage/removal, interrupted mutation and process restart. The native transport regression exercises the signed-control route through the actual app-contained stack. Android debug build, lint and unit tests and Go race tests are required. No Android VPN service or device-owner DNS policy was added.

The deployed Debian host, public DNS/TCP-853 reachability, public certificate issuance, physical Android Private DNS validation/ADB writes, and battery/process restrictions have not been tested in this workspace. A public hostname/certificate is still required for activation. The watchdog works only while running; blind uninstall/force-stop cannot execute restoration. See [legacy DNS restoration](SAFETY.md#upgrade-cleanup-for-retired-dns).

The same release moves phone lifecycle actions into **Pairing & history**, exposes disconnect/erase as separate actions, fixes the revoke label to include all deleted records, and keeps confirmation targets stable. Browser fixtures exercise cancellation, a second-phone revoke, history retention on disconnect, and mobile layout. Optional resume/camera-attention boot alerts were removed; required foreground notifications remain silent. Android build/lint and existing boot-gate tests cover compilation and restart-state logic; physical notification behavior remains unverified.

## 1.1.17: DNS removal

DNS relay listeners, upstream exchanges, probes, rollups, APIs, commands, manager navigation and phone controls/services are removed. The native allowlist rejects both retired routes. Old host DNS answers are accepted only for migration and discarded; no DNS ports, certificate mounts or outbound exceptions are generated. The Docker checks now require DNS ingress, redirects and outbound resolver traffic to remain blocked while C2 and internal administration work.

A live upgrade regression seeds old DNS tables, a diagnostic, a management report and ordinary phone records. Restart removes only the retired tables/diagnostic/report fields and preserves pairing keys, GPS/photo generations, locations, photos and other commands. Old phones can still send their former report fields/capability during an upgrade, but the server discards them and refuses new DNS commands/policies.

Android retains only offline, restore-only migration of 1.1.16's undo record. Six unit tests cover strict/fallback/interrupted settings, exact nullable baselines, preserving manual changes, missing grants, failed/unconfirmed writes, retries and partial restoration. Unconfigured phones never change Android settings. The protected permission declaration remains solely to preserve an existing restoration grant; no activation or grant setup remains. Physical Android settings writes remain unverified.

Local checks passed: Rust formatting/Clippy and 15 unit tests; 107 API/integration tests plus 10 TypeScript helper tests; 112 host tests (four environment-dependent skips); Go race tests; Android assembly/lint and 116 unit tests; Chromium dashboard, login, pairing/history and map regressions. Firefox and Docker namespace checks run in hosted CI. Pairing/history actions and the removal of optional reboot reminder alerts remain covered.


## 1.1.17: shared official APK identity

Official releases are signed once with a persistent publisher key after all checks. The release job receives protected repository secrets only on main/tag push or explicit dispatch, never pull requests; publication fails if signing credentials or the public certificate pin are missing. CI exposes an unsigned build input and an official signed artifact, eliminating installable disposable-key workflow downloads. Both main and tagged APK publications use the persistent signing output.

The real keytool/apksigner/zipalign regression signs the optimized unsigned APK with disposable fixture identities, exercises the production signing CLI, refuses wrong certificate pins and corrupted build-input checksums, proves GitHub and the normal server download are byte-identical, proves a fresh server creates no private APK key, and retains a distinct existing household identity for compatible older clients. Live API tests select the correct variant by installed certificate, preserve the old-client default, reject malformed certificate reports, and keep the manager download on the official APK.

Local validation passed: optimized unsigned release and debug assembly, Android lint and 116 unit tests; real signing/host distribution checks; Rust format/Clippy and 15 unit tests; 108 API tests plus 10 TypeScript helper tests; 120 Python host/publisher/setup tests (four environment-dependent skips); and Chromium browser regressions. The production key has not been configured or activated from this workspace. Physical Android installation remains unverified, and discarded historical GitHub signing keys cannot be recreated.
