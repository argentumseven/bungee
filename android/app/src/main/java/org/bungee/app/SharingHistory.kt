package org.bungee.app

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Process
import android.os.SystemClock
import kotlinx.coroutines.flow.MutableStateFlow
import org.json.JSONObject

/** Local diagnostics survive a stopped connection. They are sent only by an approved later sync. */
object SharingHistory {
    private var progress: SharingProgress? = null
    private var currentEpoch: String? = null
    private val transitions = DeviceEventLimiter(limit = 12, windowSeconds = 900)
    val events = MutableStateFlow<List<SharingEvent>>(emptyList())
    val error = MutableStateFlow<String?>(null)
    private fun now() = System.currentTimeMillis() / 1000
    private fun prefs(context: Context) = context.getSharedPreferences("sharing-history", Context.MODE_PRIVATE)
    private fun state(context: Context) = JSONObject(prefs(context).getString("journal", "{}")!!)
    private fun save(context: Context, state: JSONObject) {
        progress?.let { state.put("progress", it.save()) }
        check(prefs(context).edit().putString("journal", state.toString()).commit()) { "Sharing history could not be saved" }
        currentEpoch = state.optString("epoch").takeIf { it.isNotEmpty() }
        progress?.checkpointed(SystemClock.elapsedRealtime())
        events.value = SharingEventJournal.events(state).asReversed()
        error.value = null
    }
    private fun change(context: Context, action: (JSONObject) -> Unit) = synchronized(this) {
        runCatching { val state = state(context); action(state); save(context, state) }
            .onFailure { error.value = "Sharing history unavailable; the sharing controls still work" }
        Unit
    }
    internal fun bind(context: Context, realm: String, session: SharingProgress) = change(context) { state ->
        if (state.optString("realm") != realm) {
            SharingEventJournal.acknowledge(state, SharingEventJournal.events(state).map { it.id }.toSet())
            state.remove("epoch"); state.remove("progress"); state.put("realm", realm); state.put("dropped", 0)
        }
        session.restore(state.optJSONObject("progress"))
        progress = session
    }
    private fun admitted(reasons: List<SharingReason>): List<SharingReason> {
        if (reasons.isEmpty()) return reasons
        val at = SystemClock.elapsedRealtime() / 1000
        return reasons.filter { transitions.admit(at) }
    }
    /** Usually a no-op. A sustained outage must not write a new event on every retry. */
    @Synchronized internal fun observe(context: Context, session: SharingProgress, update: SharingProgress.() -> List<SharingReason>) {
        if (progress !== session) return
        val reasons = admitted(session.update())
        if (reasons.isNotEmpty()) change(context) { state ->
            for (reason in reasons) SharingEventJournal.append(state, SharingEvent.create(reason, now()))
        }
    }
    fun record(context: Context, reason: SharingReason) = change(context) { state ->
        SharingEventJournal.append(state, SharingEvent.create(reason, now()))
        if (reason.kind == "stopped") state.remove("active")
    }
    /** Device-state observation with its circumstances. A null [at] means the time is unknown. */
    fun recordDevice(context: Context, reason: SharingReason, at: Long?, detail: JSONObject) = change(context) { state ->
        require(reason.deviceState)
        SharingEventJournal.append(state, SharingEvent.create(reason, now(), at, detail))
    }
    fun started(context: Context, reason: SharingReason) = change(context) { state ->
        if (reason != SharingReason.USER_START) progress?.resuming()
        SharingEventJournal.append(state, SharingEvent.create(reason, now()))
        state.put("active", JSONObject().put("pid", Process.myPid()).put("since", now()))
    }
    @Synchronized fun ended(context: Context, reason: SharingReason = SharingReason.SERVICE_ENDED) {
        change(context) { state ->
            if (state.has("active")) {
                SharingEventJournal.append(state, SharingEvent.create(reason, now()))
                state.remove("active")
            }
        }
        progress = null
    }
    fun recover(context: Context): SharingReason? {
        var recovered: SharingReason? = null
        change(context) { state ->
            val active = state.optJSONObject("active") ?: return@change
            val previous = runCatching {
                context.getSystemService(ActivityManager::class.java).getHistoricalProcessExitReasons(context.packageName, active.getInt("pid"), 8)
                    .filter { it.timestamp / 1000 >= active.getLong("since") }.maxByOrNull { it.timestamp }
            }.getOrNull()
            val reason = previous?.let { classifyExit(it.reason) } ?: SharingReason.UNEXPECTED_EXIT
            recovered = reason
            SharingEventJournal.append(state, SharingEvent.create(reason, now(), previous?.timestamp?.div(1000)))
            state.remove("active")
        }
        return recovered
    }
    internal fun classifyExit(reason: Int): SharingReason = when (reason) {
            ApplicationExitInfo.REASON_CRASH -> SharingReason.CRASH
            ApplicationExitInfo.REASON_CRASH_NATIVE -> SharingReason.NATIVE_CRASH
            ApplicationExitInfo.REASON_ANR -> SharingReason.ANR
            ApplicationExitInfo.REASON_LOW_MEMORY -> SharingReason.LOW_MEMORY
            ApplicationExitInfo.REASON_USER_REQUESTED, ApplicationExitInfo.REASON_USER_STOPPED -> SharingReason.ANDROID_USER_STOPPED
            ApplicationExitInfo.REASON_PERMISSION_CHANGE -> SharingReason.PERMISSION_CHANGE
            ApplicationExitInfo.REASON_PACKAGE_STATE_CHANGE, ApplicationExitInfo.REASON_PACKAGE_UPDATED -> SharingReason.PACKAGE_CHANGED
            ApplicationExitInfo.REASON_UNKNOWN -> SharingReason.ANDROID_EXIT_UNKNOWN
            else -> SharingReason.SYSTEM_KILLED
        }
    internal fun addReport(context: Context, report: JSONObject, session: SharingProgress?, access: String, queueUnavailable: Boolean): JSONObject = synchronized(this) {
        runCatching {
            val state = state(context)
            if (state.has("epoch")) {
                val supported = session != null && progress === session
                report.put("sharing_epoch", state.getString("epoch"))
                    .put("sharing_events", SharingEventJournal.pending(state, now() + 60, supported)).put("sharing_events_dropped", state.optLong("dropped"))
                if (supported) report.put("sharing_health", session!!.report(now(), access, queueUnavailable))
            }
        }.onFailure { error.value = "Sharing history unavailable" }
        report
    }
    /** Commit the progress checkpoint in the normal acknowledgement write. */
    @Synchronized internal fun finish(context: Context, session: SharingProgress, response: JSONObject?, poll: Long?, completed: Long?) {
        if (progress !== session || poll == null) return
        val epoch = response?.optString("sharing_epoch")?.takeIf { it.isNotEmpty() }
        val changed = epoch != null && currentEpoch != epoch
        if (changed && currentEpoch != null) session.restore(null)
        val reasons = admitted(session.finish(poll, completed))
        val ids = response?.optJSONArray("accepted_sharing_events")
        if (!changed && (ids == null || ids.length() == 0) && reasons.isEmpty() && !session.needsCheckpoint(SystemClock.elapsedRealtime())) return
        change(context) { state ->
            if (epoch != null) SharingEventJournal.reconcileEpoch(state, epoch)
            if (epoch != null && ids != null && ids.length() > 0)
                SharingEventJournal.acknowledge(state, (0 until ids.length()).map { ids.getString(it) }.toSet())
            for (reason in reasons) SharingEventJournal.append(state, SharingEvent.create(reason, now()))
        }
    }
    fun clear(context: Context) = synchronized(this) {
        progress = null
        currentEpoch = null
        check(prefs(context).edit().remove("journal").commit()) { "Local sharing-history cleanup failed" }
        DeviceStateMonitor.clear(context)
        events.value = emptyList(); error.value = null
    }
}
