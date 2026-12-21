package org.bungee.app

import org.bungee.app.SharingWatchdog.Action
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SharingWatchdogTest {
    @Test fun sevenDaysOfHealthyIntervalsAddNoRecoveriesAndBoundCheckpointWrites() {
        val week = 7 * 86_400_000L
        for (interval in listOf(15_000L, 60_000L, 300_000L, 1_800_000L)) {
            val worker = SharingWatchdog(true)
            val sampler = SharingWatchdog(false)
            val progress = SharingProgress()
            var writes = 0
            var polls = 0
            var samples = 0
            // Existing checks every 30 awake seconds. Sample and poll clocks are independent.
            for (t in 0L until week step 15_000L) {
                if (t % interval == 0L) {
                    worker.working(t, SharingWatchdog.CONNECTING)
                    worker.working(t + 500, SharingWatchdog.PROCESSING)
                    worker.completed()
                    worker.waiting(t + interval)
                    assertTrue(progress.finish(t / 1000 + 1, t / 1000 + 2).isEmpty())
                    if (progress.needsCheckpoint(t)) { writes++; progress.checkpointed(t) }
                    polls++
                }
                if (t % 180_000L == 0L) {
                    sampler.working(t, SharingWatchdog.SAMPLING)
                    // Even a week without a usable fix is not a stalled listener.
                    assertNull(sampler.inspect(t + 60_000, t + 60_000, true))
                    sampler.completed()
                    sampler.waiting(t + 180_000)
                    samples++
                }
                if (t % 30_000L == 0L) {
                    assertNull(worker.inspect(t, t, true))
                    assertNull(sampler.inspect(t, t, true))
                }
            }
            assertEquals(week / interval, polls.toLong())
            assertEquals(week / 180_000, samples.toLong())
            assertEquals(week / maxOf(interval, 900_000L), writes.toLong())
        }
    }

    @Test fun deepSleepAndLongWaitsGetOneRecheckBeforeStallDetection() {
        for (watch in listOf(SharingWatchdog(true), SharingWatchdog(false))) {
            watch.waiting(1_800_000)
            assertNull(watch.inspect(1_859_999, 100, true))
            assertEquals(Action.RECHECK, watch.inspect(86_400_000, 101, true))
            assertNull(watch.inspect(86_430_000, 102, true))
            watch.working(102, SharingWatchdog.PROCESSING)
            assertNull(watch.inspect(172_800_000, 240_101, true))
        }
    }

    @Test fun aPersistentFreezeEscalatesOnlyOncePerDeadlineAndCompletionResetsIt() {
        val worker = SharingWatchdog(true)
        worker.working(0, 10)
        assertEquals(Action.CANCEL_REQUEST, worker.inspect(10, 10, true, hasRequest = true))
        assertNull(worker.inspect(20, 20, true))
        assertEquals(Action.REPLACE, worker.inspect(60_010, 60_010, true))
        worker.working(60_010, 120_000)
        assertEquals(Action.REBUILD_TUNNEL, worker.inspect(180_010, 180_010, true))
        worker.working(180_010, 120_000)
        assertEquals(Action.RESTART_SERVICE, worker.inspect(300_010, 300_010, true))
        worker.completed()
        worker.working(400_000, 10)
        assertEquals(Action.CANCEL_REQUEST, worker.inspect(400_010, 400_010, true, hasRequest = true))
        assertEquals(Action.REPLACE, SharingWatchdog(true).inspect(0, 0, false))
        val beforeReservation = SharingWatchdog(true)
        beforeReservation.working(0, 10)
        assertEquals(Action.REPLACE, beforeReservation.inspect(10, 10, true))
    }

    @Test fun samplerRecoveryNeverTouchesTheTunnel() {
        val watch = SharingWatchdog(false)
        watch.working(0, SharingWatchdog.SAMPLING)
        assertNull(watch.inspect(149_999, 149_999, true))
        assertEquals(Action.REPLACE, watch.inspect(150_000, 150_000, true))
        watch.completed()
        assertEquals(Action.REPLACE, watch.inspect(150_001, 150_001, false))
    }

    @Test fun cancellationCompletesAndTheStopGateIsCheckedAgainBeforeReplacement() = runBlocking {
        for (withdraw in listOf(true, false)) {
            val watch = SharingWatchdog(true)
            var consent = LocalSafetyState().started("USER_START", "1:47")
            val calls = mutableListOf<String>()
            val old = launch(start = CoroutineStart.UNDISPATCHED) {
                try { awaitCancellation() } finally { calls.add("retired") }
            }
            watch.repair(Action.REBUILD_TUNNEL, old, { consent.sharingRequested("1:47") },
                cancelRequest = { calls.add("cancel") },
                record = { assertEquals(SharingReason.TUNNEL_REBUILD, it); assertNull(watch.inspect(1, 1, false)) },
                disconnect = {
                    assertTrue(old.isCompleted)
                    calls.add("disconnect")
                    if (withdraw) consent = consent.stop()
                },
                replace = { calls.add("replace") },
                restartService = { fail("Only the worker may be replaced") })
            assertEquals(listOf("cancel", "retired", "disconnect") + if (withdraw) emptyList() else listOf("replace"), calls)
        }
    }

    @Test fun unapprovedSessionsCannotStartRecoveryAndTheSamplerCannotCancelNetworking() = runBlocking {
        val watch = SharingWatchdog(false)
        for (allowed in listOf(false, true)) {
            var replacements = 0
            watch.repair(Action.REPLACE, null, { allowed },
                cancelRequest = { fail("Wrong reservation") }, record = { assertTrue(allowed); assertEquals(SharingReason.SAMPLER_RESTART, it) },
                disconnect = { fail("GPS cannot disconnect the peer") }, replace = { replacements++ },
                restartService = { fail("Unexpected service restart") })
            assertEquals(if (allowed) 1 else 0, replacements)
        }
    }

    @Test fun idleStopChecksAreLessFrequentAndANewActionBreaksTheWait() = kotlinx.coroutines.runBlocking {
        assertEquals(2_000L, StopCheck.ACTIVE)
        assertEquals(15L, StopCheck.IDLE / StopCheck.ACTIVE)
        val channel = kotlinx.coroutines.channels.Channel<Unit>(kotlinx.coroutines.channels.Channel.CONFLATED)
        channel.trySend(Unit)
        kotlinx.coroutines.withTimeout(5_000L) { StopCheck.await(false, channel) }
        assertTrue(channel.tryReceive().isFailure)
    }

    @Test fun cancellationIsScopedToTheOriginalReservationEvenIfAnExchangeFails() {
        val worker = WorkerRequests()
        val urgent = WorkerRequests()
        var captured: Long? = null
        urgent.exchange(8) {
            assertThrows(IllegalStateException::class.java) {
                worker.exchange(9) { captured = worker.current; error("stalled") }
            }
            assertNull(worker.current)
            worker.exchange(10) {
                assertEquals(9L, captured)
                assertEquals(10L, worker.current)
                assertEquals(8L, urgent.current)
            }
        }
        assertNull(urgent.current)
    }

    @Test fun checkpointsSurviveRestartWithoutLeakingExceptionsOrClaimingACompleteCycle() {
        val first = SharingProgress()
        first.finish(100, 110)
        assertTrue(first.power(false, false).isEmpty())
        assertEquals(listOf(SharingReason.POWER_SAVE_ON, SharingReason.BACKGROUND_RESTRICTED), first.power(true, true))
        assertEquals(listOf(SharingReason.NETWORK_UNAVAILABLE), first.network(true))
        assertEquals(listOf(SharingReason.AUTHENTICATION_FAILED), first.issue(SharingReason.AUTHENTICATION_FAILED, false))
        first.issue(SharingReason.SAMPLER_FAILED, true)
        first.finish(200, null)
        val restored = SharingProgress().apply { restore(JSONObject(first.save().toString())) }
        repeat(10_000) {
            assertTrue(restored.issue(SharingReason.AUTHENTICATION_FAILED, false).isEmpty())
            assertTrue(restored.network(true).isEmpty())
        }
        val report = restored.report(250, "disabled", false)
        assertEquals(200, report.getInt("last_poll_at"))
        assertEquals(110, report.getInt("last_cycle_at"))
        assertTrue(report.getBoolean("background_restricted"))
        assertTrue(report.getBoolean("connection_recovering") && report.getBoolean("sampler_recovering"))
        assertFalse(restored.report(10, "disabled", false).has("last_poll_at"))
        assertEquals(listOf(SharingReason.NETWORK_AVAILABLE), restored.network(false))
        assertEquals(listOf(SharingReason.CONNECTION_RESTORED), restored.finish(250, 251))
        assertEquals(listOf(SharingReason.SAMPLER_RESTORED), restored.sampled())
        assertTrue(restored.sampled().isEmpty())
        restored.restore(null)
        assertNull(restored.lastCompleted)
        assertFalse(restored.report(300, "disabled", false).has("power_save"))
    }

    @Test fun olderServersCannotReceiveNewCodesOrBlockLegacyEvents() {
        val state = JSONObject()
        repeat(25) { SharingEventJournal.append(state, SharingEvent.create(SharingReason.WORKER_RESTART, 100)) }
        SharingEventJournal.append(state, SharingEvent.create(SharingReason.USER_STOP, 101))
        assertEquals("user_stop", SharingEventJournal.pending(state).getJSONObject(0).getString("reason"))
        val batch = SharingEventJournal.pending(state, healthSupported = true)
        assertEquals(20, batch.length())
        assertEquals("worker_restart", batch.getJSONObject(0).getString("reason"))
        assertFalse(batch.getJSONObject(0).has("detail"))
        SharingEventJournal.reconcileEpoch(state, "a".repeat(64))
        SharingEventJournal.reconcileEpoch(state, "b".repeat(64))
        assertEquals(0, SharingEventJournal.pending(state, healthSupported = true).length())
    }

    @Test fun networkFlappingCannotEvictAnUnreportedStopOrClaimAnEarlyRecovery() {
        val journal = JSONObject()
        val stop = SharingEvent.create(SharingReason.NOTIFICATION_STOP, 10)
        SharingEventJournal.append(journal, stop)
        repeat(SharingEventJournal.CAPACITY + 5) {
            SharingEventJournal.append(journal, SharingEvent.create(SharingReason.NETWORK_CHANGED, 100L + it))
        }
        assertEquals(stop.id, SharingEventJournal.pending(journal).getJSONObject(0).getString("id"))
        assertEquals(6, journal.getInt("dropped"))
        val session = SharingProgress()
        session.network(true)
        session.network(false)
        assertTrue(session.report(200, "foreground", false).getBoolean("connection_recovering"))
        assertTrue(session.finish(200, null).isEmpty())
        assertEquals(listOf(SharingReason.CONNECTION_RESTORED), session.finish(205, 206))
        assertFalse(session.report(210, "foreground", false).getBoolean("connection_recovering"))
    }
}
