package org.bungee.app

import org.junit.Assert.*
import org.junit.Test

class LocalSafetyStateTest {
    private val recoveryActions = listOf(null, "PROCESS_RECOVERY", "VISIBLE_PROCESS_RECOVERY")

    @Test fun noProcessRecoveryBeforeAnApprovedStartEvenIfBootRecoveryIsOn() {
        for (state in listOf(LocalSafetyState(), LocalSafetyState(restartAllowed = true), LocalSafetyState(cameraEnabled = true))) {
            for (action in recoveryActions) {
                assertFalse(state.mayStart(action, "2:38"))
                assertThrows(IllegalStateException::class.java) { state.started(action, "2:38") }
            }
            assertFalse(state.mayStart("recover_sharing", "2:38"))
            assertFalse(state.mayStart("STOP_RING", "2:38"))
            assertTrue(state.mayStart("USER_START", "2:38"))
        }
    }

    @Test fun activeSharingCanRecoverWithoutGrantingRebootPermission() {
        val active = LocalSafetyState().started("USER_START", "2:38")
        assertFalse(active.connectionRestartAllowed)
        for (action in recoveryActions) {
            assertEquals(active, active.started(action, "2:38"))
            for (other in listOf("3:38", "2:39", null, "")) assertFalse(active.mayStart(action, other))
        }
        assertFalse(active.mayStart("AUTO_START", "2:38"))
        assertFalse(active.mayStart("VISIBLE_RECOVERY", "2:38"))
        assertFalse(LocalSafetyState(sharingSession = "").mayStart(null, ""))
    }

    @Test fun aSavedStopBlocksPendingRestartsAndClearingItDoesNotResume() {
        val stopped = LocalSafetyState().allowRestart(true).started("AUTO_START", "2:38").stop()
        assertNull(stopped.sharingSession)
        for (action in recoveryActions + listOf("AUTO_START", "VISIBLE_RECOVERY")) {
            assertFalse(stopped.mayStart(action, "2:38"))
            assertFalse(stopped.clearStop().mayStart(action, "2:38"))
        }
        assertThrows(IllegalStateException::class.java) { stopped.started("USER_START", "2:38") }
        assertThrows(IllegalArgumentException::class.java) { stopped.copy(sharingSession = "2:38") }
        assertTrue(stopped.clearStop().started("USER_START", "2:38").sharingRequested("2:38"))
    }

    @Test fun bootRecoveryMustStartANewSessionAfterAnUpdateOrReboot() {
        val previous = LocalSafetyState().allowRestart(true).started("USER_START", "2:38")
        for (session in listOf("2:39", "3:38")) {
            assertFalse(previous.mayStart(null, session))
            val recovered = previous.started("AUTO_START", session)
            assertTrue(recovered.mayStart(null, session))
            assertFalse(recovered.mayStart(null, "2:38"))
            assertFalse(recovered.cameraEnabled)
        }
    }

    @Test fun stoppingWithdrawsAnEarlierRestartOptIn() {
        val stopped = LocalSafetyState().allowRestart(true).stop()
        assertTrue(stopped.stopped); assertFalse(stopped.restartAllowed)
    }
    @Test fun clearingStopDoesNotRestoreOldConsentOrAuthorizeAnAutomaticRestart() {
        val cleared = LocalSafetyState().allowRestart(true).stop().clearStop()
        assertFalse(cleared.stopped); assertFalse(cleared.restartAllowed)
        assertTrue(cleared.allowRestart(true).restartAllowed)
    }
    @Test fun inconsistentOrRemoteRestartWhileLocallyStoppedCannotBeAccepted() {
        assertThrows(IllegalArgumentException::class.java) { LocalSafetyState(stopped = true, restartAllowed = true) }
        assertThrows(IllegalStateException::class.java) { LocalSafetyState(stopped = true).allowRestart(true) }
    }
    @Test fun cameraOptInKeepsItsConnectionRecoverableButStopWithdrawsBoth() {
        val enabled = LocalSafetyState().allowCamera(true)
        assertTrue(enabled.cameraEnabled); assertTrue(enabled.connectionRestartAllowed)
        assertFalse(enabled.restartAllowed) // The independent sharing-only preference is unchanged.
        val stopped = enabled.allowRestart(true).stop()
        assertFalse(stopped.cameraEnabled); assertFalse(stopped.connectionRestartAllowed)
        assertFalse(stopped.clearStop().cameraEnabled)
        assertThrows(IllegalStateException::class.java) { stopped.allowCamera(true) }
        assertThrows(IllegalArgumentException::class.java) { LocalSafetyState(stopped = true, cameraEnabled = true) }
    }
    @Test fun cameraDisarmDoesNotUndoAnIndependentSharingRestartChoice() {
        assertFalse(LocalSafetyState().allowCamera(true).allowCamera(false).connectionRestartAllowed)
        assertTrue(LocalSafetyState().allowRestart(true).allowCamera(true).allowCamera(false).connectionRestartAllowed)
    }
    @Test fun automaticBootWindowsRequireSeparateCameraConsentAndLocalOptIn() {
        assertThrows(IllegalStateException::class.java) { LocalSafetyState().allowCameraRestart(true) }
        val optedIn = LocalSafetyState().allowCamera(true).allowCameraRestart(true)
        assertTrue(optedIn.cameraRestartAllowed)
        assertFalse(optedIn.allowCamera(false).cameraRestartAllowed)
        assertFalse(optedIn.stop().clearStop().allowCamera(true).cameraRestartAllowed)
    }
    @Test fun disablingAutomaticBootRecoveryLeavesCurrentCameraAndSharingChoicesAlone() {
        val state = LocalSafetyState().allowRestart(true).allowCamera(true).allowCameraRestart(true).allowCameraRestart(false)
        assertFalse(state.cameraRestartAllowed); assertTrue(state.cameraEnabled); assertTrue(state.restartAllowed)
        assertThrows(IllegalArgumentException::class.java) { LocalSafetyState(cameraRestartAllowed = true) }
    }
}
