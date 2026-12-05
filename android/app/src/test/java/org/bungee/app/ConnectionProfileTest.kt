package org.bungee.app

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ConnectionProfileTest {
    @Test fun standardKeepsTheBuiltInIntervals() {
        // 1.1.26 checked every 15 s, sampled GPS every minute, sent new fixes at the next check and reported status every minute.
        assertEquals(ConnectionIntervals(15, 60, 15, 60), ConnectionProfiles.STANDARD)
        val lost = ConnectionProfiles.resolve(ConnectionProfiles.STANDARD, "household", lostMode = true, haste = false)
        assertEquals("lost mode reported status every 30 s", 30, lost.intervals.statusS)
        val haste = ConnectionProfiles.resolve(ConnectionProfiles.STANDARD, "household", lostMode = true, haste = true)
        assertEquals("haste sampled every 10 s", 10, haste.intervals.gpsSampleS)
        assertTrue(haste.haste)
    }
    @Test fun presetsCannotCarryOtherValuesAndCustomStaysInRange() {
        assertEquals(ConnectionProfiles.PRESETS["low_power"], ConnectionProfiles.normalized("low_power", ConnectionProfiles.STANDARD)!!.intervals)
        assertNull(ConnectionProfiles.normalized("unknown", ConnectionProfiles.STANDARD))
        assertNotNull(ConnectionProfiles.normalized("custom", ConnectionIntervals(15, 30, 15, 30)))
        assertNull("only haste samples faster than 30 s", ConnectionProfiles.normalized("custom", ConnectionIntervals(15, 10, 15, 30)))
        assertNull(ConnectionProfiles.normalized("custom", ConnectionIntervals(1801, 60, 60, 60)))
        assertNull(ConnectionProfiles.normalized("custom", null))
        ConnectionProfiles.PRESETS.forEach { (name, intervals) -> assertNotNull(name, ConnectionProfiles.normalized("custom", intervals)) }
        ConnectionProfiles.STEPS.forEach { (key, steps) -> steps.forEach { assertTrue("$key $it", it in ConnectionProfiles.LIMITS.getValue(key)) } }
    }
    @Test fun overridesOnlyShortenAndNothingIsSentBetweenConnections() {
        val low = ConnectionProfiles.PRESETS.getValue("low_power")
        val normal = ConnectionProfiles.resolve(low, "phone", lostMode = false, haste = false)
        assertEquals(low, normal.intervals)
        assertTrue(normal.sources.values.all { it == "phone" })
        val lost = ConnectionProfiles.resolve(low, "phone", lostMode = true, haste = true)
        assertEquals(ConnectionIntervals(15, 10, 15, 30), lost.intervals)
        assertEquals(mapOf("command_check_s" to "lost_mode", "gps_sample_s" to "haste", "gps_upload_s" to "lost_mode", "status_s" to "lost_mode"), lost.sources)
        // Haste never applies without lost mode.
        assertEquals(900, ConnectionProfiles.resolve(low, "household", lostMode = false, haste = true).intervals.gpsSampleS)
        // A custom upload interval shorter than the command check cannot be honoured; say so instead of pretending.
        val clamped = ConnectionProfiles.resolve(ConnectionIntervals(300, 60, 15, 30), "household", lostMode = false, haste = false)
        assertEquals(300, clamped.intervals.gpsUploadS); assertEquals("limit", clamped.sources["gps_upload_s"])
        assertEquals(300, clamped.intervals.statusS); assertEquals("limit", clamped.sources["status_s"])
        val quick = ConnectionProfiles.resolve(ConnectionIntervals(15, 1800, 3600, 3600), "household", lostMode = true, haste = false)
        assertEquals("lost mode does not shorten passive GPS without haste", 1800, quick.intervals.gpsSampleS)
    }
    @Test fun parsingIsTolerant() {
        assertNull(ConnectionProfiles.parse(null))
        assertNull(ConnectionProfiles.parse(JSONObject().put("profile", "custom")))
        assertEquals(ConnectionProfiles.DEFAULT, ConnectionProfiles.parse(JSONObject().put("profile", "standard")))
        val custom = ConnectionSettings("custom", ConnectionIntervals(30, 120, 60, 300))
        assertEquals(custom, ConnectionProfiles.parse(custom.json()))
        assertEquals("1 min", ConnectionProfiles.describe(60)); assertEquals("15 s", ConnectionProfiles.describe(15)); assertEquals("1 h", ConnectionProfiles.describe(3600))
    }
}
