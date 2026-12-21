package org.bungee.app

import org.json.JSONObject

/** Stored with the existing sharing journal. No request contents, identifiers, errors or fixes. */
internal class SharingProgress {
    private var poll = 0L
    private var cycle = 0L
    private var offline: Boolean? = null
    private var saver: Boolean? = null
    private var restricted: Boolean? = null
    private var connection: SharingReason? = null
    private var sampler: SharingReason? = null
    private var gpsBlocked = false
    private var lastCheckpoint: Long? = null
    val lastCompleted get() = cycle.takeIf { it > 0 }

    /** Normal reports use live values. Coalesce durable checkpoints, flushing on other writes. */
    fun needsCheckpoint(elapsed: Long) = lastCheckpoint?.let { elapsed - it >= 900_000L } ?: true
    fun checkpointed(elapsed: Long) { if (poll > 0) lastCheckpoint = elapsed }
    fun resuming() { connection = SharingReason.SERVICE_RESTART }

    fun restore(saved: JSONObject?) {
        lastCheckpoint = null
        poll = saved?.optLong("poll") ?: 0
        cycle = saved?.optLong("cycle") ?: 0
        offline = saved?.opt("offline") as? Boolean
        saver = saved?.opt("saver") as? Boolean
        restricted = saved?.opt("restricted") as? Boolean
        fun issue(key: String) = saved?.optString(key)?.let { code ->
            SharingReason.entries.find { it.kind == "sharing_health" && it.code == code }
        }
        connection = issue("connection")
        sampler = issue("sampler")
        gpsBlocked = saved?.optBoolean("gps_blocked") == true
    }

    fun save() = JSONObject().put("poll", poll).put("cycle", cycle)
        .put("offline", offline).put("saver", saver).put("restricted", restricted)
        .put("connection", connection?.code).put("sampler", sampler?.code).put("gps_blocked", gpsBlocked)

    /** Report the preceding cycle. A successful poll alone doesn't prove the rest of the work ran. */
    fun report(now: Long, access: String, queueUnavailable: Boolean) = JSONObject().apply {
        if (poll in 1..now + 60) put("last_poll_at", poll)
        if (cycle in 1..now + 60) put("last_cycle_at", cycle)
        put("connection_recovering", connection != null)
        put("sampler_recovering", sampler != null)
        put("gps_access", access)
        put("queue_unavailable", queueUnavailable)
        put("power_save", saver)
        put("background_restricted", restricted)
    }

    fun network(unavailable: Boolean): List<SharingReason> {
        val was = offline
        offline = unavailable
        if (was == unavailable || (was == null && !unavailable)) return emptyList()
        if (unavailable && connection == null) connection = SharingReason.NETWORK_UNAVAILABLE
        return listOf(if (unavailable) SharingReason.NETWORK_UNAVAILABLE else SharingReason.NETWORK_AVAILABLE)
    }

    fun power(powerSave: Boolean?, backgroundRestricted: Boolean?) = buildList {
        if (powerSave != null) {
            if (saver != null && powerSave != saver) add(if (powerSave) SharingReason.POWER_SAVE_ON else SharingReason.POWER_SAVE_OFF)
            saver = powerSave
        }
        if (backgroundRestricted != null) {
            if (restricted != null && restricted != backgroundRestricted)
                add(if (backgroundRestricted) SharingReason.BACKGROUND_RESTRICTED else SharingReason.BACKGROUND_RESTORED)
            restricted = backgroundRestricted
        }
    }

    fun promotion(allowed: Boolean): List<SharingReason> {
        if (gpsBlocked && !allowed) return emptyList()
        gpsBlocked = !allowed
        return listOf(SharingReason.GPS_START_RETRY, if (allowed) SharingReason.GPS_START_RESTORED else SharingReason.GPS_START_BLOCKED)
    }

    fun issue(reason: SharingReason, sampling: Boolean): List<SharingReason> {
        require(reason.kind == "sharing_health")
        val previous = if (sampling) sampler else connection
        if (previous == reason && reason.category != "automatic") return emptyList()
        if (sampling) sampler = reason else connection = reason
        return listOf(reason)
    }

    fun sampled(): List<SharingReason> {
        if (sampler == null) return emptyList()
        sampler = null
        return listOf(SharingReason.SAMPLER_RESTORED)
    }

    fun finish(pollAt: Long?, completedAt: Long?): List<SharingReason> {
        if (pollAt != null) poll = pollAt
        if (completedAt == null) return emptyList()
        cycle = completedAt
        if (connection == null) return emptyList()
        connection = null
        return listOf(SharingReason.CONNECTION_RESTORED)
    }
}
