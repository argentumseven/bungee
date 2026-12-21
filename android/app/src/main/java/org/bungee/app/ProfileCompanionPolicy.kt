package org.bungee.app

import org.json.JSONObject

/**
 * A linked installation handles actions, camera events and GPS in its own Android user. Android gives
 * GPS only to the foreground user, so while this profile is active it supplies the phone's fixes.
 */
object ProfileCompanionPolicy {
    val commands = setOf("message", "clear_message", "stop_all", "take_picture", "diagnostics", "locate", "best_guess")
    fun requireMatchingKey(wireguard: JSONObject, publicKey: String) {
        require(publicKey.isNotBlank() && wireguard.optString("client_public_key") == publicKey) {
            "This invitation uses a different public key. Copy the key from Bungee in this Android profile, create a new invitation and scan it here."
        }
    }

    fun isCompanion(bundle: JSONObject): Boolean {
        if (bundle.isNull("profile")) return false
        val profile = bundle.getJSONObject("profile")
        val companion = profile.getString("role") == "companion"
        require(companion || profile.getString("role") == "main") { "Unsupported profile role" }
        val parent = profile.getString("primary_device_id")
        require(runCatching { java.util.UUID.fromString(parent).toString() == parent }.getOrDefault(false) && (if (companion) parent != bundle.optString("device_id") else parent == bundle.optString("device_id"))) { "Invalid primary phone" }
        return companion
    }
    fun permits(companion: Boolean, command: String) = !companion || command in commands
}

/** Android gives GPS only to the foreground Android user, so on a multi-profile phone only the active installation collects. */
object ProfileGps {
    const val BACKGROUND_PROFILE = "This Android profile is in the background. Android gives GPS only to the active profile; open Bungee there and allow location to collect fixes."
    fun collects(profileWorkflow: Boolean, companion: Boolean, serverAcceptsProfileGps: Boolean, foregroundUser: Boolean) = when {
        !profileWorkflow -> true
        !foregroundUser -> false
        else -> !companion || serverAcceptsProfileGps
    }
}
