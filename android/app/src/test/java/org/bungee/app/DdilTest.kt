package org.bungee.app

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DdilTest {
    @Test fun outagesBackOffToFiveMinutesAndResetOnlyOnSuccess() {
        val retry = DdilRetry { 1.0 }
        var now = 0L
        for (delay in listOf(15_000L,30_000L,60_000L,120_000L,240_000L,300_000L,300_000L)) {
            retry.attempted(now); retry.failed(now)
            assertEquals(delay, retry.nextAttempt-now); now=retry.nextAttempt
        }
        assertEquals("a failed connection says nothing about batch size",25,retry.batchSize)
        retry.succeeded(now)
        assertEquals(0,retry.failures); assertEquals(15_000L,retry.nextAttempt-now)
        retry.succeeded(now,more=true)
        assertEquals("saved GPS remains and the link is healthy: come back soon",2_000L,retry.nextAttempt-now)
    }
    @Test fun slowerConnectionProfilesCheckAndRetryLessOften() {
        val retry = DdilRetry { 1.0 }
        retry.succeeded(0, intervalMillis = 300_000)
        assertEquals(300_000L, retry.nextAttempt)
        retry.succeeded(0, more = true, intervalMillis = 300_000)
        assertEquals("a fast backlog drain is not slowed by the profile", 2_000L, retry.nextAttempt)
        var now = 0L
        for (delay in listOf(75_000L, 150_000L, 300_000L, 300_000L)) {
            retry.attempted(now); retry.failed(now, intervalMillis = 300_000)
            assertEquals(delay, retry.nextAttempt - now); now = retry.nextAttempt
        }
        val slowest = DdilRetry { 1.0 }
        repeat(10) { slowest.failed(0, intervalMillis = 1_800_000) }
        assertEquals("an outage never retries less often than the profile checks", 1_800_000L, slowest.nextAttempt)
    }
    @Test fun authenticationFailureHasLongCooldownAndNetworkFlappingCannotCauseAnImmediateLoop() {
        val retry=DdilRetry { 0.0 }
        retry.attempted(1000); retry.failed(1000,true)
        assertEquals(721000L,retry.nextAttempt)
        repeat(100) { retry.networkChanged(1001L + it*1000) }
        assertEquals(721000L,retry.nextAttempt)
        assertEquals(1,retry.failures)
        retry.attempted(721000); retry.failed(721000); retry.networkChanged(721001)
        assertEquals(726000L,retry.nextAttempt)
    }
    @Test fun bandwidthChangesStayBounded() {
        val retry=DdilRetry { 1.0 }
        repeat(100) { retry.uploaded(100) }; assertEquals(100,retry.batchSize)
        repeat(100) { retry.uploadFailed() }; assertEquals(1,retry.batchSize)
        repeat(100) { retry.failed(0) }; assertEquals(1,retry.batchSize)
        retry.uploaded(100); assertEquals(26,retry.batchSize)
        retry.uploaded(3_000); assertEquals("a middling request leaves the size alone",26,retry.batchSize)
        retry.uploaded(6_000); assertEquals(13,retry.batchSize)
        repeat(10) { retry.uploaded(100) }; assertEquals(100,retry.batchSize)
    }
    @Test fun aLongBacklogDrainsInSeveralBatchesPerCycleButNeverCrowdsOutCommands() {
        // 7 days of one fix a minute at 100 per batch is about 101 batches: well under three cycles.
        assertTrue(DdilDrain.shouldContinue(100,9_900,800,1_000,1,60_000))
        assertFalse("nothing was sent, so repeating cannot help",DdilDrain.shouldContinue(0,9_900,800,1_000,1,60_000))
        assertFalse("nothing is left",DdilDrain.shouldContinue(100,0,800,1_000,1,60_000))
        assertFalse("a slow batch means a struggling link",DdilDrain.shouldContinue(100,9_900,3_001,1_000,1,60_000))
        assertFalse("per-cycle time budget",DdilDrain.shouldContinue(100,9_900,800,20_000,5,60_000))
        assertFalse("per-cycle batch budget",DdilDrain.shouldContinue(100,9_900,800,5_000,DdilDrain.MAX_BATCHES,60_000))
        assertFalse("an in-flight request must still fit the cycle deadline",DdilDrain.shouldContinue(100,9_900,800,1_000,1,11_999))
        assertTrue(DdilDrain.comeBackSoon(100,50,900)); assertFalse(DdilDrain.comeBackSoon(100,50,4_000)); assertFalse(DdilDrain.comeBackSoon(0,50,900))
    }
    @Test fun commandClockUsesElapsedTimeAndConservativeLatencyWithoutChangingDeviceTime() {
        val clock=HomeClock()
        assertThrows(IllegalStateException::class.java) { clock.upperNow(0) }
        clock.observe(1000,100,2200)
        assertEquals(1004L,clock.upperNow(2200)); assertEquals(1006L,clock.upperNow(4200))
        assertEquals(1062L,clock.gpsCutoff(4200))
        assertThrows(IllegalArgumentException::class.java) { clock.observe(0,0,1) }
    }
    private fun receipt(id:String) = JSONObject().put("id",id).put("status","failed").put("result","Outcome unknown after interruption; not repeated").put("attempted_at",10)
    @Test fun interruptedAttemptSurvivesRestartAndOnlySettledReceiptsLeaveTheOutbox() {
        val started=ReceiptOutbox.save(JSONArray(),receipt("a"),100,10)
        val restarted=JSONArray(started.toString())
        assertNotNull(ReceiptOutbox.find(restarted,"a"))
        assertEquals(1,ReceiptOutbox.pending(restarted,101).length())
        val settled=ReceiptOutbox.settle(restarted,"a")
        assertEquals(0,ReceiptOutbox.pending(settled,101).length())
        assertNotNull(ReceiptOutbox.find(settled,"a"))
        assertEquals(1,ReceiptOutbox.pending(restarted,101).length())
    }
    @Test fun fullUnresolvedJournalRefusesNewActionsAndNeverEvictsALiveCommand() {
        var records=JSONArray()
        repeat(ReceiptOutbox.CAPACITY) { records=ReceiptOutbox.save(records,receipt("$it"),1000,10) }
        val original=records.toString()
        assertThrows(IllegalStateException::class.java) { ReceiptOutbox.save(records,receipt("new"),1000,10) }
        assertEquals(original,records.toString())
        val completed=receipt("0").put("status","executed")
        records=ReceiptOutbox.save(records,completed,1000,10)
        assertEquals("executed",ReceiptOutbox.find(records,"0")!!.getJSONObject("receipt").getString("status"))
        assertEquals(100,records.length())
    }
    @Test fun journalPrunesOnlyPastReceiptRetentionAndSettledExpiredEntries() {
        var records=ReceiptOutbox.save(JSONArray(),receipt("past"),10,1)
        assertEquals(0,ReceiptOutbox.pending(records,86411).length())
        records=ReceiptOutbox.save(records,receipt("new"),90000,86411)
        assertNull(ReceiptOutbox.find(records,"past")); assertNotNull(ReceiptOutbox.find(records,"new"))
    }
    @Test fun ambiguousLegacyOrUnmatchedAcknowledgementsDoNotDiscardTheReceipt() {
        assertFalse(ReceiptOutbox.confirmed(JSONObject().put("accepted",false).put("settled",true)))
        for (status in listOf("unknown_command","not_offered","conflicting_terminal","expired","invalid_attempt"))
            assertFalse(ReceiptOutbox.confirmed(JSONObject().put("accepted",false).put("receipt_status",status)))
        assertTrue(ReceiptOutbox.confirmed(JSONObject().put("accepted",true)))
        assertTrue(ReceiptOutbox.confirmed(JSONObject().put("receipt_status","already_terminal")))
    }
    @Test fun backgroundGpsNeedsExplicitPermissionAndForegroundServiceEligibility() {
        assertTrue(LocationAccess.canStartLocation(true,true,false,true))
        assertFalse(LocationAccess.canStartLocation(false,true,false,true))
        assertTrue(LocationAccess.canStartLocation(false,true,true,true))
        assertFalse(LocationAccess.canStartLocation(false,false,true,true))
        assertFalse(LocationAccess.canStartLocation(true,true,true,false))
        assertEquals("needs_foreground_start",LocationAccess.describe(true,false,true,false))
        assertEquals("start_restricted",LocationAccess.describe(true,true,true,false))
        assertEquals("permission_denied",LocationAccess.describe(false,true,true,true))
    }
}
