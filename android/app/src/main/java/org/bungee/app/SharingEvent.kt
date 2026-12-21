package org.bungee.app

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

enum class SharingReason(val kind: String, val category: String, val label: String) {
    USER_START("started", "manual", "Started manually in Bungee"),
    AUTOMATIC_START("started", "automatic", "Started through approved automatic recovery"),
    SYSTEM_RESTART("started", "system", "Android restarted the sharing service"),
    USER_STOP("stopped", "manual", "Stopped manually in Bungee"),
    NOTIFICATION_STOP("stopped", "manual", "Stopped using the sharing notification"),
    LOCAL_RECOVERY("stopped", "manual", "Stopped through local recovery"),
    GPS_ON("gps_enabled", "manual", "Automatic GPS sharing enabled manually"),
    GPS_OFF("gps_disabled", "manual", "Automatic GPS sharing disabled manually"),
    CONSENT_STORAGE_ERROR("stopped", "error", "Stopped after a consent/settings storage error"),
    START_RESTRICTED("error", "error", "Android refused to start the sharing service"),
    MANAGEMENT_BLOCKED("stopped", "error", "Stopped because Android management blocked operation"),
    PAIRING_UNAVAILABLE("stopped", "error", "Stopped because pairing was unavailable"),
    WORKER_ERROR("stopped", "error", "Stopped after an unexpected sharing-service error"),
    SERVICE_ENDED("stopped", "unknown", "Sharing service ended; Android supplied no reason"),
    CRASH("stopped", "crash", "Android reported an app crash"),
    NATIVE_CRASH("stopped", "crash", "Android reported a native app crash"),
    ANR("stopped", "error", "Android reported that the app stopped responding"),
    LOW_MEMORY("stopped", "system", "Android stopped the app because memory was low"),
    ANDROID_USER_STOPPED("stopped", "manual", "Android reported a user-requested app stop"),
    PERMISSION_CHANGE("stopped", "system", "Android ended the app after a permission change"),
    PACKAGE_CHANGED("stopped", "system", "Android ended the app during a package change"),
    SYSTEM_KILLED("stopped", "system", "Android ended the app process"),
    ANDROID_EXIT_UNKNOWN("stopped", "unknown", "Android reported a process exit with an unknown cause"),
    LOCATE_START("locate_started", "manual", "Temporary GPS requested through recovery commands"),
    LOCATE_FINISHED("locate_finished", "automatic", "Temporary GPS request completed"),
    LOCATE_ERROR("error", "error", "Temporary GPS request failed or was canceled"),
    UNEXPECTED_EXIT("stopped", "unknown", "Previous sharing session ended; cause and stop time unknown"),
    // Fixed codes only. A server must advertise support before these events can leave the phone.
    NETWORK_UNAVAILABLE("sharing_health", "system", "Android reported no network. Saved data will wait."),
    NETWORK_AVAILABLE("sharing_health", "system", "Android reported a network again."),
    NETWORK_CHANGED("sharing_health", "system", "Android switched the default network."),
    POWER_SAVE_ON("sharing_health", "system", "Android Battery Saver turned on."),
    POWER_SAVE_OFF("sharing_health", "system", "Android Battery Saver turned off."),
    BACKGROUND_RESTRICTED("sharing_health", "system", "Android restricted background work for Bungee."),
    BACKGROUND_RESTORED("sharing_health", "system", "Android lifted the background restriction on Bungee."),
    CONNECTION_FAILED("sharing_health", "error", "The private connection failed. Bungee will retry with backoff."),
    AUTHENTICATION_FAILED("sharing_health", "error", "The server rejected authentication. Check pairing and both clocks."),
    REPORT_FAILED("sharing_health", "error", "The server rejected a sharing request. Check server and app versions."),
    SAMPLER_FAILED("sharing_health", "error", "GPS sampling was interrupted. Bungee will retry."),
    REQUEST_CANCEL("sharing_health", "automatic", "The connection stopped making progress. Bungee requested cancellation of the current exchange."),
    WORKER_RESTART("sharing_health", "automatic", "Bungee is restarting the stalled connection worker."),
    TUNNEL_REBUILD("sharing_health", "automatic", "The replacement worker stalled. Bungee is rebuilding its private tunnel."),
    SAMPLER_RESTART("sharing_health", "automatic", "Bungee is restarting the stalled GPS sampler."),
    SERVICE_RESTART("sharing_health", "automatic", "Recovery did not restore progress. Bungee is requesting a sharing service restart."),
    RECOVERY_DEFERRED("sharing_health", "error", "The old worker has not finished. Recovery will wait to avoid overlapping work."),
    CONNECTION_RESTORED("sharing_health", "automatic", "Bungee completed a check-in after an interruption."),
    SAMPLER_RESTORED("sharing_health", "automatic", "The GPS sampling loop completed again. A usable fix still depends on access and reception."),
    GPS_START_RETRY("sharing_health", "automatic", "Bungee retried GPS startup with existing permission."),
    GPS_START_RESTORED("sharing_health", "automatic", "Android allowed Bungee to resume GPS."),
    GPS_START_BLOCKED("sharing_health", "error", "Android still blocked GPS startup. Open Bungee to resume GPS."),
    // Device-state events: observations of Android settings, never actions taken by Bungee.
    AIRPLANE_MODE_ON("airplane_on", "system", "Airplane mode turned on; Android does not report who or what changed it"),
    AIRPLANE_MODE_OFF("airplane_off", "system", "Airplane mode turned off; Android does not report who or what changed it"),
    LOCATION_SERVICES_OFF("location_off", "system", "Android location services turned off; GPS cannot be collected"),
    LOCATION_SERVICES_ON("location_on", "system", "Android location services turned back on"),
    GPS_PROVIDER_OFF("location_off", "system", "Android's GPS provider was disabled while location services stayed on"),
    GPS_PROVIDER_ON("location_on", "system", "Android's GPS provider was enabled again"),
    LOCATION_PERMISSION_LOST("permission_lost", "system", "Precise location permission was removed from Bungee"),
    LOCATION_PERMISSION_RESTORED("permission_restored", "system", "Precise location permission was granted to Bungee again"),
    BACKGROUND_LOCATION_LOST("permission_lost", "system", "Background location permission was removed; automatic GPS restart is limited"),
    BACKGROUND_LOCATION_RESTORED("permission_restored", "system", "Background location permission was granted again"),
    GPS_NO_FIX("gps_gap", "system", "No usable GPS fix for several minutes although location services were available"),
    GPS_FIX_RESTORED("gps_gap_ended", "system", "Usable GPS fixes resumed");

    /** Reported by the device-state monitor rather than by a sharing start/stop. */
    val deviceState get() = kind in DEVICE_STATE_KINDS

    val code get() = name.lowercase()
    companion object {
        private val DEVICE_STATE_KINDS = setOf("airplane_on", "airplane_off", "location_off", "location_on", "permission_lost", "permission_restored", "gps_gap", "gps_gap_ended")
    }
}

/** [detail] holds only fixed flags and counters (see the server's Detail); it never carries
 * coordinates, network names or free text, and is allowed only on device-state reasons. */
data class SharingEvent(val id: String, val reason: SharingReason, val at: Long?, val recordedAt: Long, val pending: Boolean = true, val detail: JSONObject? = null) {
    fun json(local: Boolean = false) = JSONObject().put("id", id).put("reason", reason.code)
        .put("at", at ?: JSONObject.NULL).put("recorded_at", recordedAt).apply {
            detail?.let { put("detail", JSONObject(it.toString())) }
            if (local) put("pending", pending)
        }
    /** An unobserved change is the one case besides an unexplained exit with no trustworthy time. */
    val timeUnknown get() = at == null
    companion object {
        fun create(reason: SharingReason, recordedAt: Long, at: Long? = recordedAt, detail: JSONObject? = null) = SharingEvent(UUID.randomUUID().toString(), reason, at, recordedAt, true, detail)
        fun parse(value: JSONObject): SharingEvent {
            val detail = value.optJSONObject("detail")
            val event = SharingEvent(value.getString("id"), SharingReason.valueOf(value.getString("reason").uppercase()),
                if (value.isNull("at")) null else value.getLong("at"), value.getLong("recorded_at"), value.optBoolean("pending", true), detail)
            require(UUID.fromString(event.id).toString() == event.id && event.recordedAt > 0 && (event.at == null || event.at > 0))
            require(detail == null || event.reason.deviceState) { "Only device-state events carry detail" }
            require(event.at != null || event.reason == SharingReason.UNEXPECTED_EXIT ||
                (event.reason.deviceState && detail?.optString("source") == "reconciled"))
            return event
        }
    }
}

/** Retain recent local history and retry unacknowledged events; never block a stop to make room. */
object SharingEventJournal {
    const val CAPACITY = 128
    const val BATCH = 20
    /** Acknowledged events only exist to fill the phone's short recent list; the server is the record. */
    const val KEEP_ACKNOWLEDGED = 12
    fun events(state: JSONObject): List<SharingEvent> = state.optJSONArray("events")?.let { rows ->
        require(rows.length() <= CAPACITY)
        (0 until rows.length()).map { SharingEvent.parse(rows.getJSONObject(it)) }
    } ?: emptyList()
    fun append(state: JSONObject, event: SharingEvent): JSONObject {
        val rows = events(state).toMutableList()
        if (rows.any { it.id == event.id }) return state
        rows.add(event)
        if (rows.size > CAPACITY) {
            // Never let a flapping network evict a pending stop, permission change or Android exit.
            val acknowledged = rows.indexOfFirst { !it.pending }
            val remove = if (acknowledged >= 0) acknowledged else rows.indexOfFirst { it.reason.kind == "sharing_health" }.coerceAtLeast(0)
            if (rows.removeAt(remove).pending) state.put("dropped", (state.optLong("dropped") + 1).coerceAtMost(9_007_199_254_740_991L))
        }
        return replace(state, rows)
    }
    fun pending(state: JSONObject, before: Long = Long.MAX_VALUE, healthSupported: Boolean = false) = JSONArray(events(state).filter {
        it.pending && (healthSupported || it.reason.kind != "sharing_health") &&
            it.recordedAt <= before && (it.at == null || it.at <= before)
    }.take(BATCH).map { it.json() })
    fun acknowledge(state: JSONObject, ids: Set<String>): JSONObject {
        val rows = events(state).map { if (it.id in ids) it.copy(pending = false) else it }
        // Keep every unsent event and only the newest few acknowledged ones.
        var surplus = rows.count { !it.pending } - KEEP_ACKNOWLEDGED
        return replace(state, rows.filter { it.pending || surplus-- <= 0 })
    }
    fun reconcileEpoch(state: JSONObject, epoch: String): JSONObject {
        require(epoch.matches(Regex("[A-Za-z0-9_-]{43}|[a-f0-9]{64}")))
        if (state.has("epoch") && state.getString("epoch") != epoch) {
            replace(state, events(state).map { it.copy(pending = false) })
            state.put("dropped", 0)
        }
        return state.put("epoch", epoch)
    }
    private fun replace(state: JSONObject, events: List<SharingEvent>) = state.put("events", JSONArray(events.map { it.json(local = true) }))
}
