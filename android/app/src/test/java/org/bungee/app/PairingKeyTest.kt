package org.bungee.app

import com.wireguard.crypto.Key
import com.wireguard.crypto.KeyPair
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.math.BigInteger
import java.security.KeyFactory
import java.security.spec.NamedParameterSpec
import java.security.spec.XECPrivateKeySpec
import java.security.spec.XECPublicKeySpec
import java.util.Base64
import javax.crypto.KeyAgreement

class PairingKeyTest {
    // Shared with the dashboard tests. This public key includes both + and /.
    private val publicKey = "+hcjrGk5ZzSuVpJLBkGlHVXVU8s9/wvrurVmfyzMXEQ="

    @Test fun wireGuardBase64IsUsedDirectlyForPairing() {
        val key = Key.fromBase64(publicKey)
        assertEquals(publicKey, key.toBase64())
        assertNull(ProfileCompanionPolicy.keyMismatch(JSONObject().put("client_public_key", publicKey), key.toBase64()))
        assertNotNull(ProfileCompanionPolicy.keyMismatch(JSONObject(), key.toBase64()))
    }

    @Test fun invitationParsesLiteralAndJsonEscapedSlashesAndRequiresAnExactMatch() {
        for (encoded in listOf(publicKey, publicKey.replace("/", "\\/"))) {
            val invitation = JSONObject("""{"client_public_key":"$encoded"}""")
            ProfileCompanionPolicy.requireMatchingKey(invitation, publicKey)
        }
        for (position in listOf(0, 12, 28, 39)) {
            val different = publicKey.replaceRange(position, position + 1, "B")
            val error = assertThrows(IllegalArgumentException::class.java) {
                ProfileCompanionPolicy.requireMatchingKey(JSONObject().put("client_public_key", different), publicKey)
            }.message!!
            assertTrue(error.contains("character ${position + 1}"))
            assertFalse(error.contains(publicKey) || error.contains(different))
        }
        for (bad in listOf(" $publicKey", publicKey.lowercase(), publicKey.replace("/", "_"), publicKey.dropLast(1))) {
            assertThrows(IllegalArgumentException::class.java) {
                ProfileCompanionPolicy.requireMatchingKey(JSONObject().put("client_public_key", bad), publicKey)
            }
        }
    }

    @Test fun generatedKeysMatchAfterStorageRoundTripAndAgreeWithJdkX25519() {
        val factory = KeyFactory.getInstance("X25519")
        val params = NamedParameterSpec.X25519
        val basePoint = factory.generatePublic(XECPublicKeySpec(params, BigInteger.valueOf(9)))
        repeat(128) {
            val pair = KeyPair()
            val saved = pair.privateKey.toBase64()
            val reloaded = KeyPair(Key.fromBase64(saved)).publicKey.toBase64()
            assertEquals(pair.publicKey.toBase64(), reloaded)
            val agreement = KeyAgreement.getInstance("X25519")
            agreement.init(factory.generatePrivate(XECPrivateKeySpec(params, Base64.getDecoder().decode(saved))))
            agreement.doPhase(basePoint, true)
            assertEquals(Base64.getEncoder().encodeToString(agreement.generateSecret()), reloaded)
            assertEquals(44, reloaded.length)
        }
    }
}
