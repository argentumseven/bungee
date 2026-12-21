package org.bungee.app

import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull

/**
 * One instance per loop, confined to the service's main dispatcher. No timer of its own.
 * A planned wait is measured across sleep. A stuck operation needs actual awake time.
 */
internal class SharingWatchdog(private val connection: Boolean) {
    enum class Action { RECHECK, CANCEL_REQUEST, REPLACE, REBUILD_TUNNEL, RESTART_SERVICE }

    private var due: Long? = null
    private var expires = Long.MAX_VALUE
    private var level = 0
    private var repairing = false

    fun working(uptime: Long, budget: Long) {
        due = null
        expires = uptime + budget
    }

    fun waiting(untilElapsed: Long) {
        due = untilElapsed
        expires = Long.MAX_VALUE
    }

    /** Only a completed cycle clears escalation. Launching a coroutine proves nothing. */
    fun completed() { level = 0 }

    fun inspect(elapsed: Long, uptime: Long, active: Boolean, hasRequest: Boolean = false): Action? {
        if (repairing) return null
        if (active) {
            due?.let { target ->
                if (elapsed - target < GRACE) return null
                // A delayed Android timer may simply need to re-evaluate an expired wait.
                working(uptime, GRACE)
                return Action.RECHECK
            }
            if (uptime < expires) return null
        }
        working(uptime, GRACE)
        if (connection && level == 0 && (!active || !hasRequest)) level = 1
        return when (level++) {
            0 -> if (connection) Action.CANCEL_REQUEST else Action.REPLACE
            1 -> Action.REPLACE
            2 -> if (connection) Action.REBUILD_TUNNEL else Action.RESTART_SERVICE
            else -> Action.RESTART_SERVICE
        }
    }

    /** Retire the old task before replacing it. Permission can change at every suspension. */
    suspend fun repair(
        action: Action,
        old: Job?,
        allowed: () -> Boolean,
        cancelRequest: suspend () -> Unit,
        record: suspend (SharingReason) -> Unit,
        disconnect: suspend () -> Unit,
        replace: () -> Unit,
        restartService: () -> Unit,
    ) {
        if (repairing || !allowed()) return
        val reason = when (action) {
            Action.CANCEL_REQUEST -> SharingReason.REQUEST_CANCEL
            Action.REPLACE -> if (connection) SharingReason.WORKER_RESTART else SharingReason.SAMPLER_RESTART
            Action.REBUILD_TUNNEL -> SharingReason.TUNNEL_REBUILD
            Action.RESTART_SERVICE -> SharingReason.SERVICE_RESTART
            Action.RECHECK -> return
        }
        repairing = true
        try {
            if (action != Action.CANCEL_REQUEST) old?.cancel()
            if (connection) cancelRequest()
            record(reason)
            if (action == Action.CANCEL_REQUEST) return
            val deferred = old != null && withTimeoutOrNull(30_000) { old.join(); true } != true
            if (deferred) {
                record(SharingReason.RECOVERY_DEFERRED)
                if (connection && allowed()) disconnect()
                // Never multiply workers if a native call cannot be interrupted.
                old?.join()
            }
            if (!allowed()) return
            if (action == Action.RESTART_SERVICE) {
                restartService()
                return
            }
            if (action == Action.REBUILD_TUNNEL && !deferred) disconnect()
            if (allowed()) replace()
        } finally { repairing = false }
    }

    companion object {
        const val GRACE = 60_000L
        const val SAMPLING = 150_000L // Longest listener is 60 s, plus storage and cleanup.
        const val CONNECTING = 120_000L
        const val PROCESSING = 240_000L // 90 s cycle, plus a final command, receipt and cleanup.
    }
}

/** Reuse the existing emergency-stop check. The idle delay can be interrupted by a new action. */
internal object StopCheck {
    const val ACTIVE = 2_000L
    const val IDLE = 30_000L

    suspend fun await(active: Boolean, wakeup: Channel<Unit>) {
        if (active || withTimeoutOrNull(IDLE) { wakeup.receive(); true } == true) delay(ACTIVE)
        wakeup.tryReceive()
    }
}

/** Capture the specific native reservation, so a late cancellation cannot affect the next request. */
internal class WorkerRequests {
    @Volatile var current: Long? = null
        private set

    fun <T> exchange(id: Long, send: () -> T): T {
        current = id
        return try { send() } finally { current = null }
    }
}
