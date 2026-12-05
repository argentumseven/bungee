package org.bungee.app

import android.content.Context
import org.json.JSONObject

/** How often Bungee checks in, samples GPS and reports, in seconds. */
data class ConnectionIntervals(val commandCheckS: Int, val gpsSampleS: Int, val gpsUploadS: Int, val statusS: Int) {
    operator fun get(key: String) = when (key) {
        "command_check_s" -> commandCheckS
        "gps_sample_s" -> gpsSampleS
        "gps_upload_s" -> gpsUploadS
        "status_s" -> statusS
        else -> throw IllegalArgumentException(key)
    }
    fun with(key: String, value: Int) = when (key) {
        "command_check_s" -> copy(commandCheckS = value)
        "gps_sample_s" -> copy(gpsSampleS = value)
        "gps_upload_s" -> copy(gpsUploadS = value)
        "status_s" -> copy(statusS = value)
        else -> throw IllegalArgumentException(key)
    }
    fun json(): JSONObject = JSONObject().also { json -> ConnectionProfiles.KEYS.forEach { json.put(it, this[it]) } }
    companion object {
        fun parse(json: JSONObject) = ConnectionIntervals(json.getInt("command_check_s"), json.getInt("gps_sample_s"), json.getInt("gps_upload_s"), json.getInt("status_s"))
    }
}

data class ConnectionSettings(val profile: String, val intervals: ConnectionIntervals) {
    fun json(): JSONObject = JSONObject().put("profile", profile).put("intervals", intervals.json())
}

/** Effective intervals and, for each, what set it: household, phone, lost_mode, haste or limit. */
data class ResolvedConnection(val intervals: ConnectionIntervals, val sources: Map<String, String>) {
    val haste get() = sources["gps_sample_s"] == "haste"
}

/** The same presets, limits and override rules as the server's connection module. */
object ConnectionProfiles {
    val KEYS = listOf("command_check_s", "gps_sample_s", "gps_upload_s", "status_s")
    val STANDARD = ConnectionIntervals(15, 60, 15, 60)
    val PRESETS: Map<String, ConnectionIntervals> = linkedMapOf(
        "responsive" to ConnectionIntervals(15, 30, 15, 30),
        "standard" to STANDARD,
        "battery_saver" to ConnectionIntervals(60, 300, 300, 300),
        "low_power" to ConnectionIntervals(300, 900, 900, 900),
    )
    val LABELS = mapOf("responsive" to "Responsive", "standard" to "Standard", "battery_saver" to "Battery saver", "low_power" to "Low power", "custom" to "Custom")
    val LIMITS = mapOf("command_check_s" to 15..1800, "gps_sample_s" to 30..3600, "gps_upload_s" to 15..3600, "status_s" to 30..3600)
    /** Choices offered on the phone for a custom profile. */
    val STEPS = mapOf(
        "command_check_s" to listOf(15, 30, 60, 120, 300, 600, 900, 1800),
        "gps_sample_s" to listOf(30, 60, 120, 300, 600, 900, 1800, 3600),
        "gps_upload_s" to listOf(15, 30, 60, 120, 300, 600, 900, 1800, 3600),
        "status_s" to listOf(30, 60, 120, 300, 600, 900, 1800, 3600),
    )
    val SETTING_LABELS = mapOf("command_check_s" to "Command check & status sync", "gps_sample_s" to "GPS sampling", "gps_upload_s" to "Send new GPS fixes", "status_s" to "Battery & status report")
    val SOURCE_LABELS = mapOf("household" to "household setting", "phone" to "chosen on this phone", "lost_mode" to "lost mode", "haste" to "haste", "limit" to "limited by command check")
    const val HASTE_GPS_S = 10
    const val LOST_COMMAND_CHECK_S = 15
    const val LOST_GPS_UPLOAD_S = 15
    const val LOST_STATUS_S = 30
    val DEFAULT = ConnectionSettings("standard", STANDARD)

    /** A preset always means its published values; only "custom" carries its own, within limits. */
    fun normalized(profile: String, intervals: ConnectionIntervals?): ConnectionSettings? {
        PRESETS[profile]?.let { return ConnectionSettings(profile, it) }
        if (profile != "custom" || intervals == null) return null
        return ConnectionSettings(profile, intervals).takeIf { KEYS.all { key -> intervals[key] in LIMITS.getValue(key) } }
    }
    fun parse(json: JSONObject?): ConnectionSettings? = runCatching {
        json ?: return null
        normalized(json.getString("profile"), json.optJSONObject("intervals")?.let(ConnectionIntervals::parse))
    }.getOrNull()

    /** Lost mode and haste only shorten intervals. Nothing is sent more often than the phone connects. */
    fun resolve(base: ConnectionIntervals, baseSource: String, lostMode: Boolean, haste: Boolean): ResolvedConnection {
        var intervals = base
        val sources = KEYS.associateWith { baseSource }.toMutableMap()
        fun cap(key: String, value: Int, source: String) {
            if (intervals[key] > value) { intervals = intervals.with(key, value); sources[key] = source }
        }
        if (lostMode) {
            cap("command_check_s", LOST_COMMAND_CHECK_S, "lost_mode")
            cap("gps_upload_s", LOST_GPS_UPLOAD_S, "lost_mode")
            cap("status_s", LOST_STATUS_S, "lost_mode")
        }
        if (lostMode && haste) cap("gps_sample_s", HASTE_GPS_S, "haste")
        for (key in listOf("gps_upload_s", "status_s")) {
            if (intervals[key] < intervals.commandCheckS) { intervals = intervals.with(key, intervals.commandCheckS); sources[key] = "limit" }
        }
        return ResolvedConnection(intervals, sources)
    }

    fun describe(seconds: Int) = when {
        seconds < 60 -> "$seconds s"
        seconds < 3600 -> "${seconds / 60} min"
        else -> "${seconds / 3600} h"
    }
}

/**
 * The household setting last received from the paired server, and an optional profile chosen on
 * this phone. A local choice replaces the household setting here; lost mode and haste still
 * shorten intervals while active. Non-secret: intervals reveal nothing about location.
 */
object ConnectionPreferences {
    private const val FILE = "connection-profile"
    data class Household(val revision: Long, val settings: ConnectionSettings, val lostMode: Boolean, val haste: Boolean)
    private fun prefs(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
    fun listen(context: Context, listener: android.content.SharedPreferences.OnSharedPreferenceChangeListener) = prefs(context).registerOnSharedPreferenceChangeListener(listener)
    fun unlisten(context: Context, listener: android.content.SharedPreferences.OnSharedPreferenceChangeListener) = prefs(context).unregisterOnSharedPreferenceChangeListener(listener)

    /** A setting saved for another pairing never applies to this one. */
    fun household(context: Context, deviceId: String?): Household = runCatching {
        val saved = JSONObject(prefs(context).getString("household", null) ?: return@runCatching null)
        if (saved.optString("device_id") != deviceId) return@runCatching null
        Household(saved.getLong("revision"), ConnectionProfiles.parse(saved) ?: return@runCatching null, saved.optBoolean("lost_mode"), saved.optBoolean("haste"))
    }.getOrNull() ?: Household(0, ConnectionProfiles.DEFAULT, lostMode = false, haste = false)

    /** Stores the server's setting. Returns true when what the phone uses could have changed. */
    fun saveHousehold(context: Context, deviceId: String, payload: JSONObject?): Boolean {
        payload ?: return false
        val settings = ConnectionProfiles.parse(payload) ?: return false
        val revision = payload.optLong("revision", -1).takeIf { it >= 0 } ?: return false
        val previous = household(context, deviceId)
        val next = Household(revision, settings, payload.optBoolean("lost_mode"), payload.optBoolean("lost_mode") && payload.optBoolean("haste"))
        if (next == previous) return false
        prefs(context).edit().putString("household", settings.json().put("revision", revision).put("device_id", deviceId)
            .put("lost_mode", next.lostMode).put("haste", next.haste).toString()).apply()
        return true
    }

    fun local(context: Context): ConnectionSettings? = runCatching { ConnectionProfiles.parse(JSONObject(prefs(context).getString("local", null) ?: return null)) }.getOrNull()
    /** Null follows the household setting again. */
    fun setLocal(context: Context, settings: ConnectionSettings?) {
        check(prefs(context).edit().apply { if (settings == null) remove("local") else putString("local", settings.json().toString()) }.commit()) { "Connection profile could not be saved" }
    }

    /** Lost mode and haste as this installation applies them: only with its own recovery consent.
     * A linked profile has no lost mode of its own and follows the main installation's request. */
    fun overrides(context: Context, identity: Identity, deviceId: String?): Pair<Boolean, Boolean> {
        if (!identity.allowCommands) return false to false
        if (identity.profileCompanion) return household(context, deviceId).let { it.lostMode to it.haste }
        val management = identity.state("management")
        val lost = management.optBoolean("lost_mode_active")
        return lost to (lost && management.optBoolean("haste"))
    }

    fun resolve(context: Context, deviceId: String?, lostMode: Boolean, haste: Boolean): ResolvedConnection {
        val local = local(context)
        val base = local ?: household(context, deviceId).settings
        return ConnectionProfiles.resolve(base.intervals, if (local != null) "phone" else "household", lostMode, haste)
    }

    /** Sent in the sync report so the dashboard can show what this installation really uses. */
    fun report(context: Context, deviceId: String?, lostMode: Boolean, haste: Boolean): JSONObject {
        val local = local(context)
        val household = household(context, deviceId)
        val resolved = resolve(context, deviceId, lostMode, haste)
        return JSONObject().put("revision", household.revision).put("source", if (local != null) "phone" else "household")
            .put("profile", (local ?: household.settings).profile).put("effective", resolved.intervals.json())
            .put("sources", JSONObject().apply { resolved.sources.forEach { (key, source) -> put(key, source) } }).put("reported_at", System.currentTimeMillis() / 1000)
    }
}
