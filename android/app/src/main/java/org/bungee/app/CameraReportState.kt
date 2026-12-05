package org.bungee.app

/** What the phone tells the server about theft-photo protection. Pure, so it can be unit tested. */
object CameraReportState {
    /** Theft photos are on only while the local opt-in is saved and Bungee is not stopped locally. */
    fun enabled(optedIn: Boolean, locallyStopped: Boolean) = optedIn && !locallyStopped
    /** A running camera service counts as armed only with the opt-in. */
    fun armed(serviceReady: Boolean, enabled: Boolean) = serviceReady && enabled
}
