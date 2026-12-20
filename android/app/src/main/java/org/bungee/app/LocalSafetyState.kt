package org.bungee.app

/** Restart consent is invalidated by stop and cannot be restored by merely clearing that stop. */
data class LocalSafetyState(
    val stopped: Boolean = false,
    val restartAllowed: Boolean = false,
    val cameraEnabled: Boolean = false,
    val cameraRestartAllowed: Boolean = false,
    val sharingSession: String? = null,
) {
    init {
        require(!stopped || (!restartAllowed && !cameraEnabled && sharingSession == null))
        require(!cameraRestartAllowed || cameraEnabled)
    }
    val connectionRestartAllowed get() = restartAllowed || cameraEnabled
    fun sharingRequested(session: String?) = !stopped && !session.isNullOrBlank() && sharingSession == session
    fun mayStart(action: String?, session: String?) = !stopped && when (action) {
        "USER_START" -> true
        "AUTO_START", "VISIBLE_RECOVERY" -> connectionRestartAllowed
        null, "PROCESS_RECOVERY", "VISIBLE_PROCESS_RECOVERY" -> sharingRequested(session)
        else -> false
    }
    fun started(action: String?, session: String): LocalSafetyState {
        check(mayStart(action, session))
        return copy(sharingSession = session)
    }
    fun stop() = LocalSafetyState(stopped = true)
    fun clearStop() = LocalSafetyState()
    fun allowRestart(allowed: Boolean): LocalSafetyState {
        check(!stopped || !allowed)
        return copy(restartAllowed = allowed)
    }
    fun allowCamera(enabled: Boolean): LocalSafetyState {
        check(!stopped || !enabled)
        return copy(cameraEnabled = enabled, cameraRestartAllowed = cameraRestartAllowed && enabled)
    }
    fun allowCameraRestart(allowed: Boolean): LocalSafetyState {
        check(!allowed || (!stopped && cameraEnabled))
        return copy(cameraRestartAllowed = allowed)
    }
}
