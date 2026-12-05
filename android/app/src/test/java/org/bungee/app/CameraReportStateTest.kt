package org.bungee.app

import org.junit.Assert.*
import org.junit.Test

class CameraReportStateTest {
    @Test fun aDisabledOrStoppedCameraIsNeverReportedArmed() {
        assertTrue(CameraReportState.armed(serviceReady = true, enabled = CameraReportState.enabled(optedIn = true, locallyStopped = false)))
        // The in-memory service status can lag a disarm; the saved opt-in decides.
        assertFalse(CameraReportState.armed(serviceReady = true, enabled = CameraReportState.enabled(optedIn = false, locallyStopped = false)))
        assertFalse(CameraReportState.armed(serviceReady = true, enabled = CameraReportState.enabled(optedIn = true, locallyStopped = true)))
        assertFalse(CameraReportState.armed(serviceReady = false, enabled = true))
    }
}
