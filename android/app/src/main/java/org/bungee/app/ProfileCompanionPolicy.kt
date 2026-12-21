package org.bungee.app

import org.json.JSONObject

/**
 * A linked installation handles actions, camera events and GPS in its own Android user. Android gives
 * GPS only to the foreground user, so while this profile is active it supplies the phone's fixes.
 */
object ProfileCompanionPolicy {
    val commands = setOf("message", "clear_message", "stop_all", "take_picture", "diagnostics", "locate", "best_guess")
    fun keyMismatch(wireguard: JSONObject, publicKey: String): String? {
        val invitationKey = wireguard.optString("client_public_key")
        if (publicKey.isNotBlank() && invitationKey == publicKey) return null
        if (invitationKey.length == 44 && publicKey.length == 44 && invitationKey != publicKey) {
            val first = publicKey.indices.first { publicKey[it] != invitationKey[it] }
            return "The invitation’s WireGuard key differs at character ${first + 1}. Copy this Android profile’s public key and create a new invitation. Keep your current key."
        }
        return "This invitation uses a different public key. Create a new invitation using the WireGuard public key from this Android profile."
    }

    fun requireMatchingKey(wireguard: JSONObject, publicKey: String) {
        keyMismatch(wireguard, publicKey)?.let { throw IllegalArgumentException(it) }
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
