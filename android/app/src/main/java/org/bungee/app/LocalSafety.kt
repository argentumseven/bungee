package org.bungee.app

import android.content.Context

/** Independent non-secret stop and restart consent; pairing keys and server responses cannot clear it. */
object LocalSafety {
    @Volatile private var storageFailed = false
    @Synchronized private fun read(context: Context): LocalSafetyState = try {
        check(!storageFailed)
        val prefs = context.getSharedPreferences("local-safety", Context.MODE_PRIVATE)
        LocalSafetyState(
            stopped = prefs.getBoolean("stopped", false),
            restartAllowed = prefs.getBoolean("restart_allowed", false),
            cameraEnabled = prefs.getBoolean("camera_enabled", false),
            cameraRestartAllowed = prefs.getBoolean("camera_restart_allowed", false),
            sharingSession = prefs.getString("sharing_session", null),
        )
    } catch (_: Exception) { LocalSafetyState(stopped = true) }
    private fun write(context: Context, state: LocalSafetyState) {
        storageFailed = true
        check(context.getSharedPreferences("local-safety", Context.MODE_PRIVATE).edit()
            .putString("sharing_session", state.sharingSession)
            .putBoolean("stopped", state.stopped).putBoolean("restart_allowed", state.restartAllowed)
            .putBoolean("camera_enabled", state.cameraEnabled).putBoolean("camera_restart_allowed", state.cameraRestartAllowed).commit()) { "Local recovery state could not be saved" }
        storageFailed = false
    }
    fun isStopped(context: Context) = read(context).stopped
    fun isRestartAllowed(context: Context) = read(context).restartAllowed
    fun isCameraEnabled(context: Context) = read(context).cameraEnabled
    fun isCameraRestartAllowed(context: Context) = read(context).cameraRestartAllowed
    fun isConnectionRestartAllowed(context: Context) = read(context).connectionRestartAllowed
    fun sharingRequested(context: Context) = read(context).sharingRequested(SharingProcessRecovery.session(context))
    fun mayStart(context: Context, action: String?) = read(context).mayStart(action, SharingProcessRecovery.session(context))
    @Synchronized fun sharingStarted(context: Context, action: String?, session: String) {
        val state = read(context)
        val started = state.started(action, session)
        if (state != started) write(context, started)
    }
    @Synchronized fun forgetSharingSession(context: Context) {
        val state = read(context)
        if (state.sharingSession != null) write(context, state.copy(sharingSession = null))
    }
    @Synchronized fun <T> ifAllowed(context: Context, action: () -> T): T {
        check(!isStopped(context)) { "Bungee is stopped locally" }
        check(!ManagementAgent.blocksPersonalOperation(context)) { "Device/profile ownership is unsupported or unavailable" }
        return action()
    }
    fun setStopped(context: Context, stopped: Boolean, reason: SharingReason = SharingReason.SERVICE_ENDED) {
        try {
            PrivacySends.fence.change { synchronized(this) {
                val previous = read(context)
                try { write(context, if (stopped) previous.stop() else previous.clearStop()) }
                catch (e: Exception) { SharingHistory.record(context, SharingReason.CONSENT_STORAGE_ERROR); throw e }
                if (stopped && !previous.stopped) SharingHistory.record(context, reason)
            } }
        } finally {
            if (stopped) SharingProcessRecovery.cancel(context)
        }
    }
    @Synchronized fun setRestartAllowed(context: Context, allowed: Boolean) { write(context, read(context).allowRestart(allowed)) }
    fun setCameraEnabled(context: Context, enabled: Boolean) = PrivacySends.fence.change { synchronized(this) {
        write(context, read(context).allowCamera(enabled))
    } }
    fun setCameraRestartAllowed(context: Context, allowed: Boolean) = PrivacySends.fence.change { synchronized(this) {
        write(context, read(context).allowCameraRestart(allowed))
    } }
}
