package org.bungee.app

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ProfileCompanionPolicyTest {
    @Test fun invitationRequiresThisInstallationsKeyAndExplainsHowToCorrectAMismatch() {
        val wireguard = JSONObject().put("client_public_key", "enrolled-key")
        ProfileCompanionPolicy.requireMatchingKey(wireguard, "enrolled-key")
        val error = assertThrows(IllegalArgumentException::class.java) {
            ProfileCompanionPolicy.requireMatchingKey(wireguard, "different-key")
        }
        assertTrue(error.message!!.contains("this Android profile"))
        assertFalse(error.message!!.contains("enrolled-key"))
        assertFalse(error.message!!.contains("different-key"))
        assertThrows(IllegalArgumentException::class.java) {
            ProfileCompanionPolicy.requireMatchingKey(JSONObject(), "")
        }
    }

    @Test fun legacyPairingRemainsPrimaryAndCompanionRequiresASeparateValidParent() {
        assertFalse(ProfileCompanionPolicy.isCompanion(JSONObject().put("device_id","legacy")))
        val parent="33201124-a4e7-44d7-b07f-cf17fd11c8e7"
        val bundle=JSONObject().put("device_id","2891420d-12ef-4de9-baf3-81a6ce9c7942")
            .put("profile",JSONObject().put("role","companion").put("primary_device_id",parent))
        assertTrue(ProfileCompanionPolicy.isCompanion(bundle))
        bundle.getJSONObject("profile").put("primary_device_id",bundle.getString("device_id"))
        assertThrows(IllegalArgumentException::class.java){ProfileCompanionPolicy.isCompanion(bundle)}
        bundle.getJSONObject("profile").put("primary_device_id",parent).put("role","primary")
        assertThrows(IllegalArgumentException::class.java){ProfileCompanionPolicy.isCompanion(bundle)}
    }
    @Test fun explicitMainIsTheRootAndCannotNameAnotherPhone() {
        val id="33201124-a4e7-44d7-b07f-cf17fd11c8e7"
        val bundle=JSONObject().put("device_id",id).put("profile",JSONObject().put("role","main").put("primary_device_id",id))
        assertFalse(ProfileCompanionPolicy.isCompanion(bundle))
        bundle.getJSONObject("profile").put("primary_device_id","2891420d-12ef-4de9-baf3-81a6ce9c7942")
        assertThrows(IllegalArgumentException::class.java){ProfileCompanionPolicy.isCompanion(bundle)}
    }
    @Test fun forgedSharedHardwareCommandsCannotExecuteInACompanion() {
        for(kind in listOf("recover_sharing","ring","ring_flash","flash","lock","reboot")) {
            assertFalse(kind,ProfileCompanionPolicy.permits(true,kind))
            assertTrue(kind,ProfileCompanionPolicy.permits(false,kind))
        }
        // Android gives GPS only to the foreground user, so the active companion answers location requests.
        for(kind in listOf("message","clear_message","stop_all","take_picture","diagnostics","locate","best_guess")) assertTrue(kind,ProfileCompanionPolicy.permits(true,kind))
    }
    @Test fun onlyTheForegroundInstallationOfAProfilePhoneCollectsGps() {
        // An ordinary phone keeps sampling exactly as before, whatever Android says about the foreground.
        assertTrue(ProfileGps.collects(profileWorkflow=false, companion=false, serverAcceptsProfileGps=false, foregroundUser=false))
        assertTrue(ProfileGps.collects(profileWorkflow=false, companion=false, serverAcceptsProfileGps=false, foregroundUser=true))
        // The main installation collects while its user is active and waits while a sandbox profile is.
        assertTrue(ProfileGps.collects(profileWorkflow=true, companion=false, serverAcceptsProfileGps=false, foregroundUser=true))
        assertFalse(ProfileGps.collects(profileWorkflow=true, companion=false, serverAcceptsProfileGps=true, foregroundUser=false))
        // The active companion collects for the phone, but only when its server stores profile GPS.
        assertTrue(ProfileGps.collects(profileWorkflow=true, companion=true, serverAcceptsProfileGps=true, foregroundUser=true))
        assertFalse(ProfileGps.collects(profileWorkflow=true, companion=true, serverAcceptsProfileGps=false, foregroundUser=true))
        assertFalse(ProfileGps.collects(profileWorkflow=true, companion=true, serverAcceptsProfileGps=true, foregroundUser=false))
    }
}
