package org.bungee.app

import android.Manifest
import android.app.*
import android.app.admin.DevicePolicyManager
import android.content.*
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import java.util.concurrent.atomic.AtomicBoolean
import org.bungee.transport.Transport
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.Network
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.*
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.channels.Channel
import org.json.JSONArray
import org.json.JSONObject
import kotlin.coroutines.resume

data class SharingStatus(val running: Boolean = false, val connected: Boolean = false, val text: String = "Sharing is stopped", val lastSent: Long? = null, val queuedFixes: Int = 0, val droppedFixes: Long = 0, val nextRetryAt: Long? = null, val gpsAccess: String = "paused", val airplane: Boolean = false)

class TelemetryService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main + CoroutineExceptionHandler { _, _ ->
        SharingHistory.ended(this, SharingReason.WORKER_ERROR)
        stopSelf()
    })
    private lateinit var identity: Identity
    private var worker: Job? = null
    private lateinit var recoveryAlarm: RecoveryAlarm
    private var ringJob: Job? = null
    private var remoteAction: Deferred<Unit>? = null
    private val actionsLock = Any()
    private var actionGeneration = 0L
    private var sampler: Job? = null
    private var queueUploadFailed = false
    private val progress = SharingProgress()
    private val connectionWatch = SharingWatchdog(connection = true)
    private val sampleWatch = SharingWatchdog(connection = false)
    private val retry = DdilRetry()
    private var workerApi: HomeApi? = null
    private val stopCheckWakeup = Channel<Unit>(Channel.CONFLATED)
    private val powerCheck = RetryWindow(5 * 60_000L)
    private data class Observation(val point: JSONObject, val epoch: String, val stamp: DisclosureFence.Stamp)
    @Volatile private var network: Network? = null
    private var watchingNetwork = false
    private var watchingUnlock = false
    private var watchingDeviceState = false
    private var watchingForeground = false
    private var watchingTick = false
    private var locationAlertShown = false
    private val sampleTick = Channel<Unit>(Channel.CONFLATED)
    private val tickIntent by lazy { PendingIntent.getBroadcast(this, 7, Intent(ACTION_SAMPLE_TICK).setPackage(packageName), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT) }
    /** Alarm wake-ups end a sampling pause. Handler timers stop counting while the CPU sleeps, which is exactly
     * what happens with no radio traffic (airplane mode, no signal) and the screen off. */
    private val tickReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) { sampleTick.trySend(Unit); checkProgress() }
    }
    private val deviceStateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            // Never let a diagnostic failure take down the service, and never block the main thread on storage.
            scope.launch(Dispatchers.IO) { recordDeviceState(live = true, sharing = status.value.running); withContext(Dispatchers.Main) { runCatching { updateLocationStatus() } } }
        }
    }
    private class AttemptTrace { @Volatile var listened = false }
    private val unlockReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action != Intent.ACTION_USER_PRESENT) return
            CameraBootRecovery.resumePending(this@TelemetryService)
            checkProgress()
        }
    }
    /** Called only on the main thread from existing wakeups. A healthy check does no I/O. */
    private fun checkProgress() {
        if (activeService !== this || !status.value.running) return
        val now = elapsed()
        val uptime = SystemClock.uptimeMillis()
        val request = workerApi?.requests?.current
        connectionWatch.inspect(now, uptime, worker?.isActive == true, request != null)?.let {
            repair(connectionWatch, it, worker, request)
        }
        sampleWatch.inspect(now, uptime, sampler?.isActive == true)?.let {
            repair(sampleWatch, it, sampler, null)
        }
    }

    private fun repair(watch: SharingWatchdog, action: SharingWatchdog.Action, old: Job?, request: Long?) {
        val sampling = watch === sampleWatch
        if (action == SharingWatchdog.Action.RECHECK) {
            // Only an expired wait. No peer teardown, permission promotion or forced sample.
            if (sampling) sampleTick.trySend(Unit) else connectionWakeup.trySend(Unit)
            return
        }
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            watch.repair(action, old, allowed = ::canRepair,
                cancelRequest = {
                    if (request != null) withContext(Dispatchers.IO) { runCatching { Transport.cancelRequest(request) } }
                },
                record = { reason -> withContext(Dispatchers.IO) {
                    SharingHistory.observe(this@TelemetryService, progress) { issue(reason, sampling) }
                } },
                disconnect = { disconnectPeer() },
                replace = { if (sampling) startSampler() else startWorker() },
                restartService = { stopSelf() }, // onDestroy uses the bounded session recovery path.
            )
        }
    }
    private fun canRepair() = runCatching {
        activeService === this && status.value.running && LocalSafety.sharingRequested(this) &&
            identity.enrolled && identity.requestsAllowed()
    }.getOrDefault(false)
    @Volatile private var locationForeground = false
    @Volatile private var sharingRecoverySupported = false
    private val recovery = SharingRecovery()
    @Volatile private var diagnosticsSupported = false
    /** The server accepts these 1.1.27 report fields. An older server rejects a report that has them. */
    @Volatile private var connectionPolicySupported = false
    @Volatile private var cameraOptInSupported = false
    @Volatile private var profileFocusSupported = false
    /** The server stores a linked profile's GPS in the phone's history (1.1.26+). Persisted so an offline start still collects. */
    @Volatile private var profileGpsSupported = false
    /** Set when this Android user changes foreground state, so the sampler starts or pauses without waiting out its pause. */
    private val resample = AtomicBoolean(false)
    private var wasForeground = false
    private var lastForegroundMs: Long? = null
    @Synchronized private fun foregroundReport(): Pair<Boolean, Long?> {
        val active = ArmedCameraService.isForegroundUser(this)
        if (active && !wasForeground) lastForegroundMs = System.currentTimeMillis()
        wasForeground = active
        return active to lastForegroundMs
    }
    private val foregroundReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            foregroundReport()
            resample.set(true)
            sampleTick.trySend(Unit)
            connectionWakeup.trySend(Unit)
        }
    }
    private fun deviceId() = runCatching { JSONObject(identity.bundle!!).getString("device_id") }.getOrNull()
    private fun overrides() = ConnectionPreferences.overrides(this, identity, deviceId())
    /** One place decides every interval, so the household setting, a profile chosen on the phone,
     * lost mode and haste cannot compete. A storage failure falls back to the standard profile. */
    private fun connectionNow(): ResolvedConnection = runCatching {
        val (lost, haste) = overrides()
        ConnectionPreferences.resolve(this, deviceId(), lost, haste)
    }.getOrElse { ConnectionProfiles.resolve(ConnectionProfiles.STANDARD, "household", lostMode = false, haste = false) }
    private fun connectionReport(): JSONObject {
        val (lost, haste) = runCatching { overrides() }.getOrDefault(false to false)
        return ConnectionPreferences.report(this, deviceId(), lost, haste)
    }
    private fun canSample(command: Boolean = false) = TemporaryLocatePolicy.allowed(identity.allowLocate, command, identity.allowCommands, hasLocation(this), locationForeground) && !ManagementAgent.blocksPersonalOperation(this)
    private fun gpsAccess(device: DeviceSnapshot = DeviceStateMonitor.snapshot(this)): String =
        LocationAccess.describe(hasLocation(this), hasBackgroundLocation(this), identity.allowLocate, locationForeground,
            androidLocationOn = device.locationServices != false, providerEnabled = device.gpsProvider != false,
            activeProfile = !identity.profileWorkflow || ArmedCameraService.isForegroundUser(this))

    private fun updateLocationStatus() {
        val device = DeviceStateMonitor.snapshot(this)
        val servicesOff = device.locationServices == false
        status.value = status.value.copy(gpsAccess = gpsAccess(device), airplane = device.airplane == true)
        syncLocationAlert(servicesOff)
    }
    /** Android does not let any app switch Location on, so the one useful thing is a one-tap path to the setting. */
    private fun syncLocationAlert(servicesOff: Boolean) {
        val needed = servicesOff && identity.allowLocate && hasLocation(this)
        val manager = getSystemService(NotificationManager::class.java)
        if (needed && !locationAlertShown) {
            locationAlertShown = true
            val open = PendingIntent.getActivity(this, 4, Intent(android.provider.Settings.ACTION_LOCATION_SOURCE_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE)
            runCatching { manager.notify(3, NotificationCompat.Builder(this, "location-alert").setSmallIcon(R.drawable.ic_bungee)
                .setContentTitle("Location services are off").setContentText("Bungee cannot collect GPS fixes. Tap to open Android location settings.")
                .setStyle(NotificationCompat.BigTextStyle().bigText("Bungee cannot collect GPS fixes while Android location services are off. Tap to open Android location settings and turn Location on. Fixes already saved are kept."))
                .setAutoCancel(true).setOnlyAlertOnce(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setContentIntent(open).build()) }
        } else if (!needed && locationAlertShown) {
            locationAlertShown = false
            runCatching { manager.cancel(3) }
        }
    }
    /** Records changes in airplane mode, location services and permissions. Blocking; call off the main thread. */
    private fun recordDeviceState(live: Boolean, sharing: Boolean) {
        if (!::identity.isInitialized) return
        if (synchronized(powerCheck) { powerCheck.reserve(elapsed()) }) {
            val saver = runCatching { getSystemService(PowerManager::class.java).isPowerSaveMode }.getOrNull()
            val restricted = runCatching { getSystemService(ActivityManager::class.java).isBackgroundRestricted }.getOrNull()
            SharingHistory.observe(this, progress) { power(saver, restricted) }
        }
        if (identity.profileCompanion) return
        runCatching { DeviceStateMonitor.check(this, live, sharing) }
    }
    /** A gap is reported once when it is noticed and once when it ends, with the circumstances Android shows. */
    private fun recordGpsGap(restored: Boolean, wall: Long, gapSeconds: Long?) {
        runCatching {
            val detail = DeviceStateChanges.context(DeviceStateMonitor.snapshot(this), live = true, since = null, sharing = true)
            if (restored) { gapSeconds?.let { detail.put("minutes", (it / 60).coerceAtMost(5_256_000)) } }
            else { detail.put("failures", gpsHealth.failures.coerceAtMost(1_000_000)); gpsHealth.gapSeconds(wall)?.let { detail.put("minutes", (it / 60).coerceAtMost(5_256_000)) } }
            SharingHistory.recordDevice(this, if (restored) SharingReason.GPS_FIX_RESTORED else SharingReason.GPS_NO_FIX, wall, detail)
        }
    }
    /** Waits for [target] (elapsed realtime). An inexact idle-capable alarm wakes the CPU if it slept through the timer. */
    private suspend fun sleepUntil(target: Long) {
        val alarms = getSystemService(AlarmManager::class.java)
        runCatching { alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, target, tickIntent) }
        try {
            while (elapsed() < target && !resample.getAndSet(false)) withTimeoutOrNull((target - elapsed()).coerceIn(1L, 30_000L)) { sampleTick.receive() }
        } finally { runCatching { alarms.cancel(tickIntent) } }
    }
    private fun foreground(location: Boolean) {
        val type = when {
            location -> ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            Build.VERSION.SDK_INT >= 34 -> ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            else -> ServiceInfo.FOREGROUND_SERVICE_TYPE_NONE
        }
        startForeground(1, notification(location), type)
        locationForeground = location
    }
    private fun retryLocation(requested: Boolean = false) {
        val stamp = PrivacySends.fence.stamp()
        val access = gpsAccess()
        var attempted = false
        val promoted = recovery.retryLocation(access, elapsed(), requested) {
            attempted = true
            PrivacySends.fence.checked(stamp, {
                activeService === this && identity.requestsAllowed() && identity.enrolled &&
                    (!requested || identity.allowCommands) && gpsAccess() == "start_restricted"
            }) { foreground(true) }
        }
        status.value = status.value.copy(gpsAccess = if (promoted) gpsAccess() else access)
        if (attempted) scope.launch(Dispatchers.IO) {
            SharingHistory.observe(this@TelemetryService, progress) { promotion(promoted) }
        }
        if (requested && promoted) { resample.set(true); sampleTick.trySend(Unit) }
    }
    private fun restartMode() = if (LocalSafety.sharingRequested(this)) START_STICKY else START_NOT_STICKY
    private val tunnelOwner = Any()
    private val connectionWakeup = Channel<Unit>(Channel.CONFLATED)
    private val tunnelRestartRequested = AtomicBoolean(false)
    private val networkSwitched = AtomicBoolean(false)
    private fun wakeForNetworkChange() {
        tunnelRestartRequested.set(true)
        connectionWakeup.trySend(Unit)
    }
    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(value: Network) {
            if (network != null && network != value) networkSwitched.set(true)
            network = value
            wakeForNetworkChange()
        }
        override fun onLost(value: Network) { if (network == value) { network = null; wakeForNetworkChange() } }
    }
    private fun elapsed() = SystemClock.elapsedRealtime()
    private suspend fun updateQueueStatus(sampled: Boolean = false): Boolean {
        val report = withContext(Dispatchers.IO) {
            if (sampled) SharingHistory.observe(this@TelemetryService, progress) { sampled() }
            optionalGpsQueue { identity.backlogReport() }
        } ?: return false
        status.value = status.value.copy(queuedFixes = report.getInt("queued_fixes"), droppedFixes = report.getLong("dropped_fixes"))
        return true
    }
    override fun onBind(intent: Intent?) = null
    override fun onCreate() {
        super.onCreate()
        activeService = this
        recoveryAlarm = RecoveryAlarm(this)
    }
    private fun watchConnection() {
        val cm = getSystemService(ConnectivityManager::class.java)
        network = runCatching { cm.activeNetwork }.getOrNull()
        watchingNetwork = runCatching {
            cm.registerDefaultNetworkCallback(callback)
            true
        }.getOrDefault(false)
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("sharing", "Private household connection", NotificationManager.IMPORTANCE_LOW))
        nm.createNotificationChannel(NotificationChannel("recovery", "Phone recovery messages", NotificationManager.IMPORTANCE_HIGH).apply { lockscreenVisibility = Notification.VISIBILITY_PUBLIC })
        nm.createNotificationChannel(NotificationChannel("location-alert", "Location services alerts", NotificationManager.IMPORTANCE_HIGH))
        watchingUnlock = runCatching {
            ContextCompat.registerReceiver(this, unlockReceiver, IntentFilter(Intent.ACTION_USER_PRESENT), ContextCompat.RECEIVER_NOT_EXPORTED)
            true
        }.getOrDefault(false)
        watchingDeviceState = runCatching {
            ContextCompat.registerReceiver(this, deviceStateReceiver, IntentFilter().apply {
                addAction(Intent.ACTION_AIRPLANE_MODE_CHANGED); addAction(LocationManager.MODE_CHANGED_ACTION); addAction(LocationManager.PROVIDERS_CHANGED_ACTION)
            }, ContextCompat.RECEIVER_NOT_EXPORTED)
            true
        }.getOrDefault(false)
        watchingForeground = runCatching {
            ContextCompat.registerReceiver(this, foregroundReceiver, IntentFilter().apply {
                addAction(Intent.ACTION_USER_FOREGROUND)
                addAction(Intent.ACTION_USER_BACKGROUND)
            }, ContextCompat.RECEIVER_EXPORTED)
            true
        }.getOrDefault(false)
        watchingTick = runCatching {
            ContextCompat.registerReceiver(this, tickReceiver, IntentFilter(ACTION_SAMPLE_TICK), ContextCompat.RECEIVER_NOT_EXPORTED)
            true
        }.getOrDefault(false)
        CameraBootRecovery.resumePending(this)
    }
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // A notification stop must take effect even when a role or pairing check fails.
        if (intent?.action == "STOP") {
            runCatching { LocalSafety.setStopped(this, true, SharingReason.NOTIFICATION_STOP) }.onFailure { android.widget.Toast.makeText(this, "Stop could not be saved. Deactivate Bungee administration, then force-stop it in Android Settings.", android.widget.Toast.LENGTH_LONG).show() }
            runCatching { ArmedCameraService.disarm(this) }; stopSelf(); return START_NOT_STICKY
        }
        if (LocalSafety.isStopped(this) || ManagementAgent.blocksPersonalOperation(this)) {
            if (!LocalSafety.isStopped(this)) SharingHistory.ended(this, SharingReason.MANAGEMENT_BLOCKED)
            stopSelf(); return START_NOT_STICKY
        }
        if (intent?.action == "STOP_RING") {
            if (worker?.isActive != true) { stopSelf(); return START_NOT_STICKY }
            if (!getSystemService(KeyguardManager::class.java).isDeviceLocked) stopRinging()
            return restartMode()
        }
        if (!LocalSafety.mayStart(this, intent?.action)) {
            if (worker?.isActive == true) return restartMode()
            stopSelf(); return START_NOT_STICKY
        }
        // A second automatic start must not downgrade an existing while-in-use location service.
        val visible = intent?.action in listOf("USER_START", "VISIBLE_RECOVERY", "VISIBLE_PROCESS_RECOVERY")
        if (worker != null && !visible) { checkProgress(); return restartMode() }
        val enrolledId: String
        val locationType: Boolean
        try {
            check(Identity.hasSavedEnrollment(this))
            if (!::identity.isInitialized) identity = Identity(this)
            check(identity.enrolled && identity.requestsAllowed())
            enrolledId = JSONObject(checkNotNull(identity.bundle)).getString("device_id")
            locationType = LocationAccess.canStartLocation(visible, hasLocation(this), hasBackgroundLocation(this), identity.allowLocate)
        } catch (_: Exception) {
            // The keystore can be temporarily unavailable when Android recreates the process.
            if (SharingHistory.events.value.firstOrNull()?.reason != SharingReason.PAIRING_UNAVAILABLE)
                SharingHistory.record(this, SharingReason.PAIRING_UNAVAILABLE)
            status.value = SharingStatus(text = "Pairing unavailable · open Bungee to check pairing")
            stopSelf()
            return START_NOT_STICKY
        }
        if (worker == null) watchConnection()
        try {
            if (locationType) {
                try { foreground(true) }
                catch (_: RuntimeException) { foreground(false) }
            } else foreground(false)
        } catch (_: RuntimeException) {
            RecoveryStartup.reportResumeNeeded(this)
            stopSelf(); return START_NOT_STICKY
        }
        runCatching { updateLocationStatus() }
        if (worker != null) { checkProgress(); return restartMode() }
        try { SharingProcessRecovery.started(this, intent?.action) }
        catch (_: Exception) {
            SharingHistory.record(this, SharingReason.CONSENT_STORAGE_ERROR)
            stopSelf(); return START_NOT_STICKY
        }
        SharingHistory.bind(this, enrolledId, progress)
        SharingHistory.started(this, when (intent?.action) {
            "USER_START" -> SharingReason.USER_START
            "AUTO_START", "VISIBLE_RECOVERY", "PROCESS_RECOVERY", "VISIBLE_PROCESS_RECOVERY" -> SharingReason.AUTOMATIC_START
            else -> SharingReason.SYSTEM_RESTART
        })
        status.value = status.value.copy(running = true, connected = false, text = "Connecting to your household",
            nextRetryAt = null, lastSent = progress.lastCompleted?.times(1000))
        profileGpsSupported = runCatching { identity.profileCompanion && identity.profileGpsSupported }.getOrDefault(false)
        // Anything that changed while Bungee was not running is recorded now, without a claimed time.
        scope.launch(Dispatchers.IO) { recordDeviceState(live = false, sharing = true) }
        // A GPS wait or photo upload must not hold up an emergency stop.
        scope.launch {
            val urgent = HomeApi(identity)
            var active = false
            sharingLoop(onFailure = { /* The regular poll owns network backoff. */ }) {
                StopCheck.await(active, stopCheckWakeup)
                checkProgress()
                active = status.value.connected && identity.enrolled && identity.allowCommands &&
                    (ringJob?.isActive == true || remoteAction?.isActive == true ||
                        withContext(Dispatchers.IO) { identity.state("management").optBoolean("lost_mode_active") || identity.recoveryMessage != null })
                if (!active) return@sharingLoop
                val response = withContext(Dispatchers.IO) { urgent.request("/v1/commands", JSONObject().put("only_stop", true)) }
                val stops = response.getJSONArray("commands")
                for (n in 0 until stops.length()) execute(urgent, stops.getJSONObject(n), elapsed()+20_000)
            }
        }
        startSampler()
        startWorker()
        return restartMode()
    }

    private fun startSampler() {
        // Sampling is independent: a long network timeout/backoff cannot suspend the GPS trail.
        sampler = scope.launch {
            sharingLoop(onFailure = {
                sampleWatch.working(SystemClock.uptimeMillis(), SharingWatchdog.SAMPLING)
                withContext(Dispatchers.IO) { SharingHistory.observe(this@TelemetryService, progress) { issue(SharingReason.SAMPLER_FAILED, true) } }
                status.value = status.value.copy(text = "GPS sampling interrupted · retrying")
                delay(60_000)
            }) {
                sampleWatch.working(SystemClock.uptimeMillis(), SharingWatchdog.SAMPLING)
                if (!identity.requestsAllowed() || !identity.enrolled) {
                    delay(60_000)
                    return@sharingLoop
                }
                val connection = connectionNow()
                val haste = connection.haste
                val cycleStart = elapsed()
                val spacing = connection.intervals.gpsSampleS * 1000L
                // Android delivers GPS only to the foreground user. On a phone with sandbox profiles the active
                // profile's installation collects the fixes; a background installation waits for its user to return
                // instead of counting the silence as missed satellites.
                val collecting = ProfileGps.collects(identity.profileWorkflow, identity.profileCompanion, profileGpsSupported, ArmedCameraService.isForegroundUser(this@TelemetryService))
                updateLocationStatus()
                withContext(Dispatchers.IO) { recordDeviceState(live = true, sharing = true) }
                if (collecting) {
                    retryLocation()
                    val trace = AttemptTrace()
                    val fix = freshObservation(mode = if (haste) "haste" else "passive", trace = trace)
                    val wall = System.currentTimeMillis() / 1000
                    // GPS gap events stay with the main installation's phone-wide device events.
                    if (fix != null) {
                        val gap = gpsHealth.gapSeconds(wall)
                        withContext(Dispatchers.IO) { identity.queueLocation(fix.point, fix.stamp, fix.epoch) }
                        if (gpsHealth.fix(wall) && !identity.profileCompanion) withContext(Dispatchers.IO) { recordGpsGap(restored = true, wall = wall, gapSeconds = gap) }
                    } else if (trace.listened) {
                        // The phone really waited for satellites and none produced a usable fix.
                        if (gpsHealth.miss(wall) && !identity.profileCompanion) withContext(Dispatchers.IO) { recordGpsGap(restored = false, wall = wall, gapSeconds = null) }
                    }
                }
                updateQueueStatus(sampled = true)
                sampleWatch.completed()
                val target = cycleStart + if (haste || !collecting) spacing else gpsHealth.spacingMillis(spacing)
                sampleWatch.waiting(target)
                sleepUntil(target)
            }
        }
    }

    private fun startWorker() {
        worker = scope.launch {
            val api = HomeApi(identity).also { workerApi = it }
            var nextTelemetry = 0L
            var lastUpload = Long.MIN_VALUE / 2
            var draining = false
            var nextPhotoAttempt = 0L
            var advertised: List<String>? = null
            suspend fun handleWakeup() {
                if (tunnelRestartRequested.getAndSet(false)) {
                    disconnectPeer(switched = networkSwitched.getAndSet(false))
                }
                retry.networkChanged(elapsed())
            }
            while (isActive) {
                connectionWatch.working(SystemClock.uptimeMillis(), SharingWatchdog.CONNECTING)
                if (LocalSafety.isStopped(this@TelemetryService) || ManagementAgent.blocksPersonalOperation(this@TelemetryService)) {
                    if (!LocalSafety.isStopped(this@TelemetryService)) SharingHistory.ended(this@TelemetryService, SharingReason.MANAGEMENT_BLOCKED)
                    stopSelf(); break
                }
                var pollAt: Long? = null
                var completedAt: Long? = null
                var acknowledgement: JSONObject? = null
                try {
                    if (connectionWakeup.tryReceive().isSuccess) handleWakeup()
                    val noNetwork = watchingNetwork && network == null
                    val wait = if (noNetwork) 60_000L else (retry.nextAttempt - elapsed()).coerceAtLeast(0)
                    if (noNetwork || wait > 0) {
                        if (noNetwork) {
                            withContext(Dispatchers.IO) { SharingHistory.observe(this@TelemetryService, progress) { network(true) } }
                            disconnectPeer()
                            status.value = status.value.copy(running = true, connected = false, text = "No network · GPS stays queued on this phone", nextRetryAt = null)
                        }
                        connectionWatch.waiting(elapsed() + wait)
                        val event = withTimeoutOrNull(wait.coerceAtLeast(1)) { connectionWakeup.receive(); true } == true
                        connectionWatch.working(SystemClock.uptimeMillis(), SharingWatchdog.CONNECTING)
                        if (event) handleWakeup()
                        if (noNetwork && network == null) {
                            val available = runCatching { getSystemService(ConnectivityManager::class.java).activeNetwork }.getOrNull()
                            if (available != null) { network = available; retry.networkChanged(elapsed()) }
                        }
                        continue
                    }
                    val started = elapsed()
                    retry.attempted(started)
                    withContext(Dispatchers.IO) {
                        if (watchingNetwork) SharingHistory.observe(this@TelemetryService, progress) { network(false) }
                        HomeTunnel.connect(this@TelemetryService, identity, JSONObject(identity.bundle!!), tunnelOwner)
                    }
                    // Commands and saved receipts take precedence over bulk GPS catch-up on a short link.
                    val probeStarted = elapsed()
                    val polled = try { withContext(Dispatchers.IO) { api.request("/v1/commands") }.also { if (!identity.profileCompanion) ConnectionHealth.success(elapsed()-probeStarted) } } catch (e: Exception) { if (!identity.profileCompanion) ConnectionHealth.failed(); throw e }
                    pollAt = System.currentTimeMillis() / 1000
                    connectionWatch.working(SystemClock.uptimeMillis(), SharingWatchdog.PROCESSING)
                    if (!status.value.connected) stopCheckWakeup.trySend(Unit)
                    status.value = status.value.copy(connected = true)
                    sharingRecoverySupported = polled.optBoolean("supports_sharing_recovery")
                    updateLocationStatus()
                    profileFocusSupported = polled.optBoolean("profile_focus_supported")
                    if (identity.profileCompanion) {
                        val gpsSupported = polled.optBoolean("profile_gps_supported")
                        if (gpsSupported != profileGpsSupported) {
                            profileGpsSupported = gpsSupported
                            withContext(Dispatchers.IO) { runCatching { identity.profileGpsSupported = gpsSupported } }
                            if (gpsSupported) { resample.set(true); sampleTick.trySend(Unit) }
                        }
                    }
                    diagnosticsSupported = polled.optBoolean("diagnostics_supported") && (!identity.profileCompanion || profileFocusSupported)
                    connectionPolicySupported = polled.optBoolean("connection_policy_supported")
                    cameraOptInSupported = polled.optBoolean("camera_opt_in_supported")
                    val connectionBefore = connectionNow()
                    var connectionChanged = false
                    withContext(Dispatchers.IO) { identity.reconcileGpsEpoch(polled.getString("gps_epoch")) }
                    polled.optString("photo_epoch").takeIf { it.isNotEmpty() }?.let { epoch -> withContext(Dispatchers.IO) { identity.reconcilePhotoEpoch(epoch) } }
                    val batch = polled.getJSONArray("commands")
                    val deadline = elapsed() + 90_000
                    val generation = synchronized(actionsLock) { actionGeneration }
                    // Set when this report released a request for this profile: collect it now, not one interval later.
                    var commandsWaiting = false
                    if (elapsed() < deadline) { withContext(Dispatchers.IO) {
                        val reportStamp = PrivacySends.fence.stamp()
                        val (foreground, since) = foregroundReport()
                        val report = ManagementAgent.report(this@TelemetryService, identity, foreground, cameraOptInSupported)
                        SharingHistory.addReport(this@TelemetryService, report, progress.takeIf { polled.optBoolean("supports_sharing_health") },
                            status.value.gpsAccess, queueUploadFailed || (report.has("delivery") && report.isNull("delivery")))
                        if (connectionPolicySupported) report.put("connection_policy", connectionReport())
                        if (profileFocusSupported) {
                            report.put("foreground_since_ms", since ?: JSONObject.NULL)
                                .put("app_version_code", BuildConfig.VERSION_CODE)
                                .put("diagnostics_ready", diagnosticsSupported && identity.allowCommands && !LocalSafety.isStopped(this@TelemetryService))
                        }
                        val desired = api.request("/v1/sync", JSONObject().put("report", report), authorization = reportStamp)
                        commandsWaiting = desired.optBoolean("commands_waiting")
                        acknowledgement = desired
                        runCatching { AppUpdates.observe(this@TelemetryService,desired.optJSONObject("app_update"),desired.optString("server_version").takeIf { it.isNotBlank() },desired.optJSONObject("app_update_preparation")) }
                        identity.reconcileGpsEpoch(desired.getString("gps_epoch"))
                        deviceId()?.let { id -> runCatching { ConnectionPreferences.saveHousehold(this@TelemetryService, id, desired.optJSONObject("connection")) } }
                        synchronized(actionsLock) {
                            if (generation == actionGeneration) {
                                val policy = desired.getJSONObject("policy")
                                ManagementAgent.apply(this@TelemetryService, identity, desired.getLong("revision"), policy)
                                if (policy.optBoolean("lost_mode") && identity.allowCommands) stopCheckWakeup.trySend(Unit)
                            }
                        }
                    } }
                    // A new profile, lost mode or haste applies at once: wake the GPS pause and report the change soon.
                    val connection = connectionNow()
                    if (connection != connectionBefore) {
                        connectionChanged = true
                        resample.set(true); sampleTick.trySend(Unit)
                    }
                    flushReceipts(api, deadline)
                    // Act on already offered short recovery commands before a larger photo upload.
                    for (n in 0 until batch.length()) {
                        if (elapsed() >= deadline) break
                        val command=batch.getJSONObject(n)
                        if(command.getString("kind") !in listOf("locate","best_guess")) {
                            if(command.getString("kind")=="stop_all") execute(api,command,deadline) else executeTracked(api,command,deadline)
                        }
                    }
                    if (elapsed() < deadline && elapsed() >= nextPhotoAttempt) {
                        try { uploadPhoto(api, deadline) }
                        catch (e: Exception) {
                            if (e is CancellationException) throw e
                            nextPhotoAttempt = elapsed() + 10_000
                            val reason = if (e is HomeApiException) "HTTP ${e.status}" else e.javaClass.simpleName
                            if (ArmedCameraService.currentSession() != null) ArmedCameraService.status.value = ArmedCameraService.status.value.copy(detail = "Photo queued in memory · upload failed ($reason); retrying")
                        }
                    }
                    for (n in 0 until batch.length()) {
                        if (elapsed() >= deadline) break
                        val command=batch.getJSONObject(n)
                        if(command.getString("kind") in listOf("locate","best_guess")) executeTracked(api,command,deadline)
                    }
                    // The phone-level dashboard decides what to offer from these capabilities, so a change
                    // (for example the camera becoming ready or this Android user going to the background)
                    // is sent now rather than at the next minute-long telemetry interval.
                    val capabilitiesNow = if (identity.profileCompanion) null else capabilities(this@TelemetryService, identity)
                    // Saved fixes wait up to the profile's upload interval; a backlog still drains while the link is fast.
                    val gpsUploadDue = draining || elapsed() - lastUpload >= connection.intervals.gpsUploadS * 1000L
                    var moreQueued = false
                    if (!identity.profileCompanion && elapsed() < deadline && (capabilitiesNow != advertised || elapsed() >= nextTelemetry || (status.value.queuedFixes > 0 && gpsUploadDue))) {
                        moreQueued = drainBacklog(api, retry, deadline)
                        lastUpload = elapsed()
                        advertised = capabilitiesNow
                        nextTelemetry = elapsed() + connection.intervals.statusS * 1000L
                    } else if (identity.profileCompanion && profileGpsSupported && identity.allowLocate && elapsed() < deadline) {
                        // A linked profile sends only the fixes it collected while active; they join the phone's history.
                        if (updateQueueStatus() && status.value.queuedFixes > 0 && gpsUploadDue) { moreQueued = drainBacklog(api, retry, deadline); lastUpload = elapsed() }
                    }
                    draining = moreQueued
                    retry.succeeded(elapsed(), moreQueued || connectionChanged || commandsWaiting, connection.intervals.commandCheckS * 1000L)
                    val queueAvailable = updateQueueStatus() && !queueUploadFailed
                    val detail = when {
                        !queueAvailable -> "Connected · GPS queue unavailable. Check local storage."
                        identity.profileCompanion && status.value.queuedFixes > 0 -> "Profile connected · sending saved GPS"
                        identity.profileCompanion && profileGpsSupported && identity.allowLocate -> "Profile connected · photos, messages and GPS while this profile is active"
                        identity.profileCompanion -> "Profile connected · photos and messages"
                        status.value.queuedFixes > 0 -> "Connected · sending saved GPS in bounded batches"
                        else -> "Connected to your household"
                    }
                    status.value = status.value.copy(running = true, connected = true, text = detail, nextRetryAt = null, lastSent = System.currentTimeMillis())
                    if (acknowledgement?.optBoolean("report_accepted", true) == true) {
                        completedAt = System.currentTimeMillis() / 1000
                        connectionWatch.completed()
                    }
                } catch (e: Exception) {
                    currentCoroutineContext().ensureActive()
                    retry.failed(elapsed(), e is HomeApiException && e.status == 401, connectionNow().intervals.commandCheckS * 1000L)
                    val reason = when {
                        e is HomeApiException && e.status == 401 -> SharingReason.AUTHENTICATION_FAILED
                        e is HomeApiException -> SharingReason.REPORT_FAILED
                        else -> SharingReason.CONNECTION_FAILED
                    }
                    withContext(Dispatchers.IO) { SharingHistory.observe(this@TelemetryService, progress) { issue(reason, false) } }
                    // Close keepalives during denial/backoff. This changes only Bungee's own socket.
                    disconnectPeer()
                    status.value = status.value.copy(running = true, connected = false,
                        text = if (e is HomeApiException && e.status == 401) "Authentication rejected · check pairing and phone/server clocks" else "Home unavailable · saved data waits for retry",
                        nextRetryAt = System.currentTimeMillis() + retry.nextAttempt - elapsed())
                } finally {
                    if (pollAt != null) withContext(Dispatchers.IO) {
                        SharingHistory.finish(this@TelemetryService, progress, acknowledgement, pollAt, completedAt)
                    }
                }
            }
        }
    }
    private suspend fun disconnectPeer(switched: Boolean = false) = withContext(Dispatchers.IO) {
        // HomeTunnel clears ownership in finally, even when the native teardown fails.
        try { HomeTunnel.disconnectOwned(tunnelOwner) } catch (_: Exception) { currentCoroutineContext().ensureActive() }
        if (switched) SharingHistory.observe(this@TelemetryService, progress) { listOf(SharingReason.NETWORK_CHANGED) }
    }
    private fun notification(location: Boolean): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val pause = PendingIntent.getService(this, 1, Intent(this, TelemetryService::class.java).setAction("STOP"), PendingIntent.FLAG_IMMUTABLE)
        val hush = PendingIntent.getService(this, 2, Intent(this, TelemetryService::class.java).setAction("STOP_RING"), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, "sharing").setSilent(true).setOnlyAlertOnce(true).setSmallIcon(R.drawable.ic_bungee).setContentTitle("Bungee sharing is active")
            .setContentText(if (identity.profileCompanion) (if (location) "Profile photos, messages and GPS while this profile is active" else "Profile photos and recovery messages") else if (location) "GPS fixes queue locally until home is reachable" else "Connection active · open Bungee to resume GPS")
            .setContentIntent(open).setOngoing(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .addAction(NotificationCompat.Action.Builder(0, "Stop sharing", pause).setAuthenticationRequired(true).build())
            .addAction(NotificationCompat.Action.Builder(0, "Stop alarm", hush).setAuthenticationRequired(true).build()).build()
    }
    private fun disclosureAllowed(epoch: String, command: Boolean) = canSample(command) && identity.gpsEpoch == epoch &&
        !LocalSafety.isStopped(this) && (!command || identity.allowCommands)
    private suspend fun freshObservation(command: Boolean = false, mode: String = "passive", trace: AttemptTrace? = null): Observation? {
        val epoch = identity.gpsEpoch ?: return null
        val stamp = PrivacySends.fence.stamp()
        if (!disclosureAllowed(epoch, command)) return null
        val manager = getSystemService(LocationManager::class.java)
        if (!manager.isProviderEnabled(LocationManager.GPS_PROVIDER)) return null
        val started = SystemClock.elapsedRealtimeNanos()
        var ticket: DisclosureFence.Ticket? = null
        var bestFix: Location? = null
        val samples = mutableListOf<Location>()
        // After missed fixes a longer window lets a receiver without assistance data collect satellite ephemeris.
        val duration = when (mode) { "best_guess" -> 60_000L; "haste" -> 8_000L; else -> gpsHealth.windowMillis(25_000L) }
        // Bounded to this window: the CPU must stay up to receive fixes and finish, even with no radio traffic.
        val wake = runCatching { getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Bungee:gps-sample").apply { setReferenceCounted(false); acquire(duration + 10_000L) } }.getOrNull()
        try {
            val fix: Location = (withTimeoutOrNull(duration) {
                suspendCancellableCoroutine { continuation ->
                    val done = AtomicBoolean(false)
                    lateinit var listener: LocationListener
                    fun finish(location: Location?) {
                        if (done.compareAndSet(false, true)) {
                            runCatching { manager.removeUpdates(listener) }
                            if (continuation.isActive) continuation.resume(location)
                        }
                    }
                    listener = LocationListener { location ->
                        // Never re-label an OS-cached pre-generation fix as new data.
                        if (!done.get() && location.elapsedRealtimeNanos >= started &&
                            location.time > 0 && location.time <= System.currentTimeMillis() + 60_000 &&
                            GpsFixQuality.usable(location.latitude, location.longitude, location.accuracy, location.hasAccuracy())) {
                            if (samples.none { it.elapsedRealtimeNanos == location.elapsedRealtimeNanos }) samples.add(location)
                            if (samples.size > 120) samples.removeAt(0)
                            if (GpsFixQuality.prefer(location.accuracy, bestFix?.accuracy)) bestFix = location
                            val minimum = if (mode == "best_guess") 30 else if (mode == "haste") 3 else 8
                            if (samples.size >= minimum && SystemClock.elapsedRealtimeNanos()-started >= duration*750_000) finish(location)
                        }
                    }
                    continuation.invokeOnCancellation {
                        done.set(true)
                        runCatching { manager.removeUpdates(listener) }
                    }
                    try {
                        ticket = PrivacySends.fence.reserve(stamp, { disclosureAllowed(epoch, command) }, { finish(null) })
                        PrivacySends.fence.checked(stamp, { disclosureAllowed(epoch, command) && !done.get() }) {
                            try {
                                manager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 0L, 0f, listener, Looper.getMainLooper())
                                trace?.listened = true
                            }
                            catch (_: SecurityException) {
                                // A previously accepted foreground type no longer proves GPS access.
                                // Keep the connection alive and recheck eligibility on the next sample.
                                if (!command && activeService === this@TelemetryService) {
                                    locationForeground = false
                                    runCatching { foreground(false) }
                                    updateLocationStatus()
                                }
                                finish(null)
                            }
                        }
                    } catch (_: Exception) { finish(null) }
                }
            } ?: bestFix) ?: return null
            val estimate = GpsEstimate.estimate(samples.map { GpsEstimate.Fix(it.latitude,it.longitude,it.accuracy.toDouble(),it.time/1000) })
            val point = if (estimate == null) locationJson(fix) else JSONObject().put("latitude",estimate.fix.latitude).put("longitude",estimate.fix.longitude).put("accuracy",estimate.fix.accuracy).put("observed_at",estimate.fix.time)
            point.put("source",mode).put("samples",estimate?.used ?: 1).put("system_vpn",ConnectionHealth.systemVpn(this))
            return PrivacySends.fence.checked(stamp, { disclosureAllowed(epoch, command) }) { Observation(point, epoch, stamp) }
        } finally {
            ticket?.let { PrivacySends.fence.release(it) }
            runCatching { if (wake?.isHeld == true) wake.release() }
        }
    }
    /** Sends saved GPS in as many bounded batches as the link carries comfortably. True when more remains and the link is healthy. */
    private suspend fun drainBacklog(api: HomeApi, retry: DdilRetry, deadline: Long): Boolean {
        val started = elapsed()
        var batches = 0
        while (true) {
            val requestStarted = elapsed()
            val sent = try { upload(api, limit = retry.batchSize) }
                catch (e: Exception) { if (e !is CancellationException) retry.uploadFailed(); throw e }
            val took = elapsed() - requestStarted
            retry.uploaded(took)
            batches++
            if (!updateQueueStatus() || queueUploadFailed) return false
            val queued = status.value.queuedFixes
            if (!DdilDrain.shouldContinue(sent, queued, took, elapsed() - started, batches, deadline - elapsed())) return DdilDrain.comeBackSoon(sent, queued, took)
        }
    }
    private fun locationJson(location: Location): JSONObject = JSONObject().put("latitude", location.latitude).put("longitude", location.longitude).put("accuracy", location.accuracy.toDouble()).put("observed_at", location.time / 1000)
    private suspend fun uploadPhoto(api: HomeApi, deadline: Long) {
        val session = PendingPhotos.session() ?: return
        val stamp = PrivacySends.fence.stamp()
        val epoch = identity.photoEpoch ?: return
        val photo = withContext(Dispatchers.IO) { identity.pendingPhoto(session) } ?: return
        val data = JSONObject().put("photo_epoch", epoch).put("photo", photo)
        val allowed = { PendingPhotos.session() == session && LocalSafety.isCameraEnabled(this) && identity.requestsAllowed() && identity.enrolled && identity.allowCommands && identity.photoEpoch == epoch && elapsed() < deadline }
        val result = withContext(Dispatchers.IO) {
            DisclosureRequest(PrivacySends.fence, { Transport.reserveRequest() }, { Transport.cancelRequest(it) })
                .exchange(stamp, allowed, { minOf(HomeRequestBudget.PHOTO_MAX_MILLIS, deadline - elapsed()) }, maxMillis = HomeRequestBudget.PHOTO_MAX_MILLIS) { reservation, remaining ->
                    api.request("/v1/photos", data, reservation = reservation, timeoutMillis = remaining, deadlineElapsed = deadline)
                }
        }
        if (result.getString("photo_epoch") != epoch) {
            withContext(Dispatchers.IO) { identity.reconcilePhotoEpoch(result.getString("photo_epoch")) }
            return
        }
        check(result.optString("accepted_photo") == photo.getString("id")) { "Home did not accept the recovery photo" }
        withContext(Dispatchers.IO) { identity.acknowledgePhoto(photo.getString("id"), session, stamp, allowed) }
        ArmedCameraService.refreshQueue(identity, session)
        ArmedCameraService.status.value = ArmedCameraService.status.value.copy(detail = "Photo delivered to server · removed from phone memory")
    }
    private suspend fun upload(api: HomeApi, observation: Observation? = null, limit: Int = 25, commandId: String? = null, deadline: Long = Long.MAX_VALUE, expires: Long? = null, recoveryStamp: DisclosureFence.Stamp? = null): Int {
        val stamp = recoveryStamp ?: observation?.stamp ?: PrivacySends.fence.stamp()
        val epoch = observation?.epoch ?: identity.gpsEpoch
        val battery = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, 0) ?: 0
        val scale = battery?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
        val charging = battery?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0
        val cutoff = api.clock.gpsCutoff(elapsed())
        // Recovery verifies a check-in without requesting GPS or touching a possibly stalled GPS queue.
        val sharing = recoveryStamp == null && identity.allowLocate && epoch != null
        val batch = if (sharing && commandId == null) withContext(Dispatchers.IO) {
            optionalGpsQueue { identity.pendingLocations(limit, cutoff) }
        } else JSONArray()
        val pending = batch ?: JSONArray()
        val point = observation?.point?.takeIf { GpsBacklog.usable(it, cutoff) }
        if (commandId != null) check(point != null) { "Requested GPS fix is unavailable" }
        val data = JSONObject().put("battery", (level * 100 / scale.coerceAtLeast(1)).coerceIn(0, 100)).put("charging", charging)
            .put("location", point ?: JSONObject.NULL).put("locations", pending).put("gps_epoch", epoch ?: JSONObject.NULL)
            .put("capabilities", JSONArray(capabilities(this, identity))).put("device_owner", false)
        commandId?.let { data.put("locate_command", it) }
        val allowed = {
            !LocalSafety.isStopped(this) && (!sharing || identity.allowLocate && identity.gpsEpoch == epoch) &&
                (recoveryStamp == null || canRecoverSharing()) &&
                (commandId == null || epoch != null && disclosureAllowed(epoch, true)) && elapsed() < deadline &&
                (expires == null || api.clock.upperNow(elapsed()) < expires)
        }
        val response = withContext(Dispatchers.IO) {
            DisclosureRequest(PrivacySends.fence, { Transport.reserveRequest() }, { Transport.cancelRequest(it) }).exchange(stamp, allowed, {
                minOf(10000L, deadline - elapsed(), expires?.let { (it - api.clock.upperNow(elapsed())) * 1000 } ?: 10000L)
            }) { reservation, remaining -> api.request("/v1/telemetry", data, reservation = reservation, timeoutMillis = remaining, deadlineElapsed = deadline) }
        }
        check(response.optBoolean("accepted")) { "Telemetry was not committed" }
        if (response.getString("gps_epoch") != epoch) {
            withContext(Dispatchers.IO) { identity.reconcileGpsEpoch(response.getString("gps_epoch")) }
            if (commandId != null) error("Home erased earlier GPS; requested fix was not accepted")
            status.value = status.value.copy(lastSent = System.currentTimeMillis())
            return 0
        }
        PrivacySends.fence.checked(stamp, { !LocalSafety.isStopped(this) && (!sharing || identity.allowLocate) && (commandId == null || identity.allowCommands) }) {
            if (commandId != null) {
                check(response.optBoolean("gps_accepted") && response.getJSONArray("accepted_observations").let { accepted -> (0 until accepted.length()).any { accepted.getLong(it) == point!!.getLong("observed_at") } }) { "Home did not accept the requested GPS fix" }
            }
        }
        if (commandId == null && recoveryStamp == null) {
            queueUploadFailed = batch == null || (pending.length() > 0 && withContext(Dispatchers.IO) {
                optionalGpsQueue { identity.acknowledgeLocations(pending, stamp, checkNotNull(epoch)) } == null
            })
        }
        status.value = status.value.copy(lastSent = System.currentTimeMillis())
        return if (sharing && !queueUploadFailed) pending.length() else 0
    }
    private fun canRecoverSharing() = activeService === this && sharingRecoverySupported && !RuntimeLease.conflict &&
        identity.enrolled && identity.requestsAllowed() && !identity.profileCompanion && identity.allowCommands

    private suspend fun recoverSharing(api: HomeApi, stamp: DisclosureFence.Stamp, deadline: Long, expires: Long): String {
        val job = currentCoroutineContext()
        PrivacySends.fence.checked(stamp, {
            job.isActive && canRecoverSharing() && elapsed() < deadline && api.clock.upperNow(elapsed()) < expires
        }) { retryLocation(requested = true) }
        upload(api, deadline = deadline, expires = expires, recoveryStamp = stamp)
        return SharingRecovery.receipt(status.value.gpsAccess, queueUploadFailed)
    }
    private suspend fun flushReceipts(api: HomeApi, deadline: Long) {
        val pending = withContext(Dispatchers.IO) { identity.pendingReceipts() }
        for (i in 0 until pending.length()) {
            if (elapsed() >= deadline) break
            sendReceipt(api, pending.getJSONObject(i))
        }
    }
    private suspend fun sendReceipt(api: HomeApi, receipt: JSONObject) {
        val response = withContext(Dispatchers.IO) { api.request("/v1/ack", receipt) }
        if (ReceiptOutbox.confirmed(response)) withContext(Dispatchers.IO) { identity.settleReceipt(receipt.getString("id")) }
    }
    private suspend fun executeTracked(api: HomeApi, command: JSONObject, deadline: Long) = supervisorScope {
        val running = async { execute(api,command,deadline) }
        remoteAction = running
        stopCheckWakeup.trySend(Unit)
        try { running.await() } catch (e: CancellationException) { currentCoroutineContext().ensureActive() }
        finally { if (remoteAction === running) remoteAction = null }
    }
    private suspend fun execute(api: HomeApi, command: JSONObject, deadline: Long) {
        if (LocalSafety.isStopped(this) || ManagementAgent.blocksPersonalOperation(this)) return
        val id = command.getString("id")
        val old = identity.result(id)
        if (old != null) { sendReceipt(api, old); return }
        val attempted = api.clock.upperNow(elapsed())
        val expires = command.getLong("expires")
        if (expires <= attempted) return
        val kind = command.getString("kind")
        val recoveryStamp = if (kind == "recover_sharing") PrivacySends.fence.stamp() else null
        val requireForeground = command.optJSONObject("payload")?.optBoolean("require_foreground") == true
        check(ProfileCompanionPolicy.permits(identity.profileCompanion, kind)) { "This action belongs to the primary phone" }
        val check = withContext(Dispatchers.IO) { api.request("/v1/command-check", JSONObject().put("id", id)) }
        if (!check.getBoolean("allowed")) return
        // Persist before acting: a crash cannot cause a lock or alarm to execute twice.
        val receipt = JSONObject().put("id", id).put("status", "failed").put("result", "Outcome unknown after interruption; not repeated").put("attempted_at", attempted)
        withContext(Dispatchers.IO) { identity.saveResult(id, receipt, expires) }
        try {
            if (api.clock.upperNow(elapsed()) >= expires || elapsed() >= deadline) {
                receipt.put("status", "rejected").put("result", "Deadline passed before execution; not repeated")
            } else if (kind == "take_picture" && !ArmedCameraService.isForegroundUser(this)) {
                receipt.put("status", "rejected").put("result", ArmedCameraService.INACTIVE_PROFILE)
            } else if (requireForeground && !ArmedCameraService.isForegroundUser(this)) {
                receipt.put("status", "rejected").put("result", "Android switched profiles before this command ran. Check the active profile and retry.")
            } else if (!capabilities(this, identity).contains(kind)) {
                receipt.put("status", "rejected").put("result", "Permission or local consent was revoked")
            } else {
                val result = when (kind) {
                    "recover_sharing" -> recoverSharing(api, checkNotNull(recoveryStamp), deadline, expires)
                    "diagnostics" -> {
                        val checks = withContext(Dispatchers.IO) { PhoneDiagnostics.collect(this@TelemetryService, identity, locationForeground, connectionNow()) }
                        identity.ifCommandsAllowed { LocalSafety.ifAllowed(this) {
                            check(!requireForeground || ArmedCameraService.isForegroundUser(this)) { "Android switched profiles before the checks finished. Check the active profile and retry." }
                            receipt.put("diagnostic_checks", checks)
                        } }
                        "Phone diagnostics completed"
                    }
                    "take_picture" -> {
                        val actionContext = currentCoroutineContext()
                        ArmedCameraService.takePicture {
                            elapsed() < deadline && api.clock.upperNow(elapsed()) < expires && actionContext.isActive
                        }
                    }
                    "locate", "best_guess" -> {
                        check(!identity.profileWorkflow || ArmedCameraService.isForegroundUser(this)) { ProfileGps.BACKGROUND_PROFILE }
                        val previousLocationType = locationForeground
                        try {
                            if (!locationForeground) {
                                check(hasBackgroundLocation(this)) { "Grant background location on the phone for temporary remote GPS" }
                                foreground(true)
                            }
                            val available = minOf(deadline - elapsed(), (expires - api.clock.upperNow(elapsed())) * 1000).coerceAtLeast(0)
                            SharingHistory.record(this, SharingReason.LOCATE_START)
                            val fix = withTimeoutOrNull(available) { freshObservation(command = true, mode = if (kind == "best_guess") "best_guess" else "homing") } ?: error("No timely, authorized location fix available")
                            upload(api, fix, commandId = id, deadline = deadline, expires = expires)
                            SharingHistory.record(this, SharingReason.LOCATE_FINISHED)
                            "Temporary GPS fix accepted by home; automatic sharing setting unchanged" + backgroundNote()
                        } catch (e: Exception) {
                            SharingHistory.record(this, SharingReason.LOCATE_ERROR)
                            throw e
                        } finally {
                            if (!previousLocationType) {
                                locationForeground = false
                                // Late cancellation after a local stop must not recreate its notification.
                                if (activeService === this && !LocalSafety.isStopped(this) && !ManagementAgent.blocksPersonalOperation(this)) {
                                    runCatching { foreground(false) }
                                }
                            }
                            updateLocationStatus()
                        }
                    }
                    "ring", "ring_flash", "flash" -> {
                        // Preparing local audio does not hold the consent/stop locks or start playback.
                        var prepared: MediaPlayer? = null
                        try {
                            // Assignment inside the block also permits cleanup on prompt coroutine cancellation.
                            withContext(Dispatchers.IO) {
                                if (kind != "flash") prepared = MediaPlayer.create(this@TelemetryService, R.raw.recovery_siren,
                                    AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM)
                                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build(), 0)
                                    ?: error("Alarm audio could not be prepared")
                            }
                            val ready = prepared
                            identity.ifCommandsAllowed { LocalSafety.ifAllowed(this) {
                                check(elapsed() < deadline && api.clock.upperNow(elapsed()) < expires) { "Alarm request expired" }
                                startRinging(ready, kind != "ring")
                            } }
                            prepared = null // Playback/service cleanup now owns the resource.
                        } finally { runCatching { prepared?.release() } }
                        "Alarm started for up to 30 seconds; previous alarm volume restored afterward" + backgroundNote()
                    }
                    "stop_ringing" -> { identity.ifCommandsAllowed { stopRinging() }; "Sound stopped" }
                    "stop_all" -> {
                        remoteAction?.cancel()
                        stopRinging()
                        synchronized(actionsLock) {
                            actionGeneration++
                            ManagementAgent.stopActions(this, identity)
                        }
                        "Bungee actions stopped: sound, flashlight, remote GPS and recovery message; lost mode ended. Android stays locked if already locked."
                    }
                    "message" -> identity.ifCommandsAllowed {
                        val text = command.getJSONObject("payload").getString("message").take(240)
                        identity.recoveryMessage = text
                        val open = PendingIntent.getActivity(this, 3, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
                        LocalSafety.ifAllowed(this) { getSystemService(NotificationManager::class.java).notify(2, NotificationCompat.Builder(this, "recovery")
                            .setSmallIcon(R.drawable.ic_bungee).setContentTitle("A message from your household").setContentText(text)
                            .setStyle(NotificationCompat.BigTextStyle().bigText(text)).setVisibility(NotificationCompat.VISIBILITY_PUBLIC).setContentIntent(open).setOngoing(true).build()) }
                        "Recovery notification posted"
                    }
                    "clear_message" -> identity.ifCommandsAllowed { identity.recoveryMessage = null; getSystemService(NotificationManager::class.java).cancel(2); "Message cleared" }
                    "lock" -> { identity.ifCommandsAllowed { LocalSafety.ifAllowed(this) { getSystemService(DevicePolicyManager::class.java).lockNow() } }; "Device lock requested" + backgroundNote() }
                    else -> error("Unknown command")
                }
                receipt.put("status", "executed").put("result", result)
            }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            val explained = kind == "take_picture" || kind == "diagnostics" || (kind == "locate" || kind == "best_guess") && (e is IllegalStateException || e is HomeApiException)
            receipt.put("status", "failed").put("result", if (explained) (e.message ?: "Device could not complete this command").take(240) else "Device could not complete this command")
        }
        withContext(Dispatchers.IO) { identity.saveResult(id, receipt, expires) }
        sendReceipt(api, receipt)
    }
    /** Shared hardware actions run in this installation's Android user. Android can mute, block or
     * not deliver them while another user is in the foreground, so do not report plain success. */
    private fun backgroundNote() = if (ArmedCameraService.isForegroundUser(this)) "" else
        ". This Android user was in the background; Android may have muted, blocked or not shown it to whoever holds the phone"
    private fun startRinging(prepared: MediaPlayer?, flash: Boolean) {
        stopRinging()
        prepared?.setOnErrorListener { _, _, _ -> stopRinging(); true }
        prepared?.setOnCompletionListener { stopRinging() }
        recoveryAlarm.start(prepared, flash)
        ringJob = scope.launch {
            repeat(60) {
                if (!identity.allowCommands || LocalSafety.isStopped(this@TelemetryService)) { stopRinging(); return@launch }
                delay(500)
                if (flash) try { recoveryAlarm.pulse() } catch (_: Exception) { stopRinging(); return@launch }
            }
            stopRinging()
        }
    }
    private fun stopRinging() {
        ringJob?.cancel(); ringJob = null
        if (::recoveryAlarm.isInitialized) recoveryAlarm.stop()
    }
    override fun onDestroy() {
        SharingHistory.ended(this)
        if (activeService === this) activeService = null
        // Unexpected connection-service teardown does not withdraw the camera's standing opt-in.
        // A deliberate local stop still cancels capture and clears its queue independently.
        if (LocalSafety.isStopped(this)) runCatching { ArmedCameraService.disarm(this) }
        if (watchingNetwork) runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(callback) }
        if (watchingUnlock) runCatching { unregisterReceiver(unlockReceiver) }
        if (watchingDeviceState) runCatching { unregisterReceiver(deviceStateReceiver) }
        if (watchingForeground) runCatching { unregisterReceiver(foregroundReceiver) }
        if (watchingTick) runCatching { unregisterReceiver(tickReceiver); getSystemService(AlarmManager::class.java).cancel(tickIntent) }
        runCatching { getSystemService(NotificationManager::class.java).cancel(3) }
        stopRinging(); scope.cancel()
        connectionWakeup.close()
        val stopped = LocalSafety.isStopped(this)
        Thread { runCatching {
            if (stopped) RecoveryConnection.current.stop() else HomeTunnel.disconnectOwned(tunnelOwner)
        } }.start()
        if (!stopped && status.value.running && LocalSafety.sharingRequested(this)) {
            status.value = SharingStatus(text = "Sharing interrupted · Bungee will try to reconnect")
            SharingProcessRecovery.interrupted(this)
        } else if (stopped || status.value.running) status.value = SharingStatus()
        super.onDestroy()
    }
    companion object {
        @Volatile private var activeService: TelemetryService? = null
        internal fun checkRunningService(): Boolean {
            val service = activeService ?: return false
            if (!status.value.running) return false
            service.checkProgress()
            return true
        }
        fun requestPhotoUpload() { activeService?.connectionWakeup?.trySend(Unit) }
        fun addSharingStatus(context: Context, delivery: JSONObject): JSONObject {
            val access = status.value.gpsAccess
            if (activeService?.sharingRecoverySupported == true) {
                return delivery.put("gps_access", access).put("restart_allowed", LocalSafety.isConnectionRestartAllowed(context))
            }
            return delivery.put("gps_access", if (access == "provider_disabled" || access == "inactive_profile") "paused" else access)
        }
        /** A connection profile was chosen on this phone: apply it now and report it at the next connection. */
        fun connectionSettingsChanged() {
            activeService?.let { service ->
                service.resample.set(true)
                service.sampleTick.trySend(Unit)
                service.connectionWakeup.trySend(Unit)
            }
        }
        val status = MutableStateFlow(SharingStatus())
        const val ACTION_SAMPLE_TICK = "org.bungee.app.SAMPLE_TICK"
        /** Process-wide: the periodic delivery report reads it. It restarts with the process, never persists coordinates. */
        val gpsHealth = GpsCollectionHealth()
        fun hasLocation(context: Context) = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        fun hasBackgroundLocation(context: Context) = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED
        fun capabilities(context: Context, identity: Identity): List<String> = buildList {
            if (LocalSafety.isStopped(context) || ManagementAgent.blocksPersonalOperation(context)) return@buildList
            if (identity.allowCommands) {
                if (ArmedCameraService.canTakePicture()) add("take_picture")
                if (activeService?.diagnosticsSupported == true) add("diagnostics")
                val canLocate = hasLocation(context) && (activeService?.locationForeground == true || hasBackgroundLocation(context))
                if (identity.profileCompanion) {
                    add("stop_all")
                    if (Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) addAll(listOf("message", "clear_message"))
                    // An older server rejects a linked profile that claims location requests.
                    if (canLocate && activeService?.profileGpsSupported == true) addAll(listOf("locate", "best_guess"))
                    return@buildList
                }
                if (activeService?.sharingRecoverySupported == true && !RuntimeLease.conflict) add("recover_sharing")
                if (canLocate) addAll(listOf("locate", "best_guess"))
                addAll(listOf("ring", "stop_ringing", "stop_all"))
                if (RecoveryAlarm.flashCamera(context) != null) addAll(listOf("flash", "ring_flash"))
                if (Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) addAll(listOf("message", "clear_message"))
                if (context.getSystemService(DevicePolicyManager::class.java).isAdminActive(ComponentName(context, BungeeAdminReceiver::class.java))) add("lock")
            }
        }
    }
}
