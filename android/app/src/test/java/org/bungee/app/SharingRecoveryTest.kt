package org.bungee.app

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class SharingRecoveryTest {
    @Test fun serviceTeardownCanScheduleOneEarlyRetryWithoutARestartLoop() {
        val retries = RetryWindow(SharingProcessRecovery.INTERVAL)
        assertTrue(retries.reserve(100))
        assertFalse(retries.reserve(30_100))
        assertFalse(retries.reserve(900_099))
        assertTrue(retries.reserve(900_100))
    }

    @Test fun recoveryLeavesHealthyPollsAloneAndKeepsTheAuthenticationCooldown() {
        assertFalse(SharingRecovery.needsPoll(true, 100, 90_099))
        assertTrue(SharingRecovery.needsPoll(true, 100, 90_100))
        assertTrue(SharingRecovery.needsPoll(false, 100, 101))
        assertTrue(SharingRecovery.needsPoll(false, null, 101))
        assertFalse(SharingRecovery.needsPoll(true, 100, 599_999, checkSeconds = 300))
        assertTrue(SharingRecovery.needsPoll(true, 100, 600_100, checkSeconds = 300))
        val retry = DdilRetry { 1.0 }
        retry.attempted(100)
        retry.failed(100, authentication = true)
        retry.networkChanged(90_100)
        assertEquals(900_100L, retry.nextAttempt)
    }

    @Test fun correctedClockAndLongSuspensionCannotPoisonFutureReports() {
        val probes = ProbeStats(9000)
        probes.success(70)
        probes.failed()
        val reset = probes.snapshot(8000)
        assertEquals(8000, reset.getInt("since"))
        assertEquals(0, reset.getInt("attempts"))
        probes.success(86_400_001)
        assertTrue(probes.snapshot(8001).isNull("last_rtt_ms"))
        probes.success(40)
        val after = probes.snapshot(8002)
        assertEquals(40, after.getInt("mean_rtt_ms"))
        assertEquals(0, after.getInt("jitter_ms"))
        assertEquals(2, after.getInt("succeeded"))
        assertTrue(after.getLong("since") <= after.getLong("reported_at"))
    }

    @Test fun anUnavailableQueueIsUnknownAndDoesNotSwallowCancellation() {
        assertNull(optionalGpsQueue<Int> { error("storage unavailable") })
        assertEquals(0, optionalGpsQueue { 0 })
        assertThrows(CancellationException::class.java) {
            optionalGpsQueue<Int> { throw CancellationException() }
        }
    }

    @Test fun temporaryTaskFailuresDoNotStopTheNextCycle() = runBlocking {
        val failures = mutableListOf<Exception>()
        var cycles = 0
        sharingLoop(onFailure = { failures.add(it) }) {
            when (++cycles) {
                1 -> error("Transient encrypted preference read")
                2 -> throw CancellationException("Canceled operation while service is still active")
                else -> {
                    assertEquals(2, failures.size)
                    assertTrue(failures[0] is IllegalStateException)
                    assertTrue(failures[1] is CancellationException)
                    return@runBlocking
                }
            }
        }
        fail("Loop exited before the next cycle")
    }

    @Test fun stoppingTheServiceCannotRestartItsWorkers() = runBlocking {
        var cycles = 0
        val job = launch {
            sharingLoop(onFailure = { fail("A canceled service must not retry") }) {
                cycles++
                cancel()
                throw CancellationException()
            }
        }
        job.join()
        assertTrue(job.isCancelled)
        assertEquals(1, cycles)
    }

    @Test fun automaticAndRequestedRecoveryRespectEveryGpsGate() {
        val choices = listOf(false, true)
        for (consent in choices) for (precise in choices) for (background in choices)
            for (active in choices) for (provider in choices) for (requested in choices) {
                val access = LocationAccess.describe(precise, background, consent, active, providerEnabled = provider)
                var starts = 0
                val promoted = SharingRecovery().retryLocation(access, 100, requested) { starts++ }
                val allowed = consent && precise && background && provider && !active
                assertEquals(allowed, promoted)
                assertEquals(if (allowed) 1 else 0, starts)
                assertTrue(SharingRecovery.receipt(access).toByteArray().size <= 256)
            }
    }

    @Test fun aBackgroundAndroidUserOrDisabledLocationSwitchCannotBePromoted() {
        val background = LocationAccess.describe(true, true, true, false, activeProfile = false)
        val disabled = LocationAccess.describe(true, true, true, false, androidLocationOn = false)
        assertEquals("inactive_profile", background)
        assertEquals("location_services_off", disabled)
        for (access in listOf(background, disabled)) {
            assertFalse(SharingRecovery().retryLocation(access, 5000, true) { fail("GPS cannot start") })
        }
    }

    @Test fun deniedPromotionIsBoundedAndACommandCanRequestAnEarlierRecheck() {
        val recovery = SharingRecovery()
        var attempts = 0
        assertFalse(recovery.retryLocation("start_restricted", 100, false) { attempts++; throw SecurityException() })
        assertFalse(recovery.retryLocation("start_restricted", 200, false) { attempts++ })
        assertFalse(recovery.retryLocation("start_restricted", 300, true) { attempts++; throw IllegalStateException() })
        assertFalse(recovery.retryLocation("start_restricted", 60_299, false) { attempts++ })
        assertTrue(recovery.retryLocation("start_restricted", 60_300, false) { attempts++ })
        assertEquals(3, attempts)
    }

    @Test fun receiptDistinguishesACheckInFromGpsRecovery() {
        assertTrue(SharingRecovery.receipt("disabled").contains("off"))
        assertTrue(SharingRecovery.receipt("permission_denied").contains("precise location"))
        assertTrue(SharingRecovery.receipt("provider_disabled").contains("Android Location"))
        assertTrue(SharingRecovery.receipt("needs_foreground_start").contains("Open Bungee"))
        assertTrue(SharingRecovery.receipt("start_restricted").contains("blocked"))
        assertTrue(SharingRecovery.receipt("background").contains("depends on GPS reception"))
        assertTrue(SharingRecovery.receipt("background", queueUploadFailed = true).contains("Check storage"))
    }
}
