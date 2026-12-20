package org.bungee.app

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive

/** Leave unreadable records in place. They must not prevent a check-in or command poll. */
internal inline fun <T> optionalGpsQueue(operation: () -> T): T? = try {
    operation()
} catch (e: CancellationException) {
    throw e
} catch (_: Exception) {
    null
}

/** Each job owns its retry delay. A canceled operation can be retried, a canceled service cannot. */
internal suspend inline fun sharingLoop(onFailure: (Exception) -> Unit, cycle: () -> Unit) {
    while (currentCoroutineContext().isActive) {
        try {
            cycle()
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            onFailure(e)
        }
    }
}

/** Throttle using elapsed time, independently of any phone clock correction. */
internal class RetryWindow(private val interval: Long) {
    private var next = 0L

    fun reserve(now: Long, requested: Boolean = false): Boolean {
        if (!requested && now < next) return false
        next = now + interval
        return true
    }
}

/** Only retry a missing location service when passive GPS and both permissions are already granted. */
internal class SharingRecovery {
    private val promotions = RetryWindow(60_000)

    fun retryLocation(access: String, now: Long, requested: Boolean, promote: () -> Unit): Boolean {
        if (access != "start_restricted" || !promotions.reserve(now, requested)) return false
        return try {
            promote()
            true
        } catch (_: SecurityException) {
            false
        } catch (_: IllegalStateException) {
            false
        }
    }

    companion object {
        fun needsPoll(connected: Boolean, lastPoll: Long?, now: Long, checkSeconds: Int = 15) =
            !connected || lastPoll == null || now - lastPoll >= maxOf(90_000L, checkSeconds * 2_000L)

        fun receipt(access: String, queueUploadFailed: Boolean = false) = "Check-in accepted. " + when (access) {
            "disabled" -> "Automatic GPS sharing is off. Enable it on the phone to resume."
            "permission_denied" -> "Grant precise location on the phone to resume GPS."
            "location_services_off" -> "Turn on Location in Android Settings to resume GPS."
            "inactive_profile" -> "The active Android profile supplies GPS. Check its sharing status."
            "provider_disabled" -> "GPS is unavailable. Check Android Location on the phone."
            "needs_foreground_start" -> "Open Bungee on the phone and tap Resume GPS from this screen."
            "start_restricted" -> "Android blocked the GPS restart. Open Bungee on the phone to resume GPS."
            "foreground", "background" -> if (queueUploadFailed) "GPS queue unavailable. Check storage on the phone."
                else "Automatic GPS service is active. A new fix depends on GPS reception."
            else -> "GPS status unavailable. Check Bungee on the phone."
        }
    }
}
