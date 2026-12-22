package top.izuna.foliamajor.android

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.netease.NeteaseBridge
import top.izuna.foliamajor.android.netease.NeteaseCrypto
import top.izuna.foliamajor.android.netease.NeteaseQrGenerator
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.zip.GZIPOutputStream
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class NeteaseNativeTest {

    @Test
    fun x25519MatchesRfc7748Section61Vector() {
        // RFC 7748 Section 6.1 Alice private key & Bob public key test vector
        val alicePriv = NeteaseCrypto.hexToBytes(
            "77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a"
        )
        val expectedAlicePub = NeteaseCrypto.hexToBytes(
            "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a"
        )
        val bobPub = NeteaseCrypto.hexToBytes(
            "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f"
        )
        val expectedShared = NeteaseCrypto.hexToBytes(
            "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742"
        )

        val actualAlicePub = NeteaseCrypto.x25519PublicKey(alicePriv)
        assertArrayEquals(expectedAlicePub, actualAlicePub)

        val actualShared = NeteaseCrypto.x25519(alicePriv, bobPub)
        assertArrayEquals(expectedShared, actualShared)
    }

    @Test
    fun xeapiFullEncryptionPathProducesDecryptablePayloadAndValidSignatures() {
        // 1. Key exchange signature is valid standard Base64 (32-byte HMAC-SHA256 -> 44 chars).
        val signature = NeteaseCrypto.xeapiSign("1700000000000", "1234567890123456")
        assertEquals(32, Base64.getDecoder().decode(signature).size)

        // 2. Construct a valid peer X25519 keypair and encrypt XeapiPublicKeyState the same way upstream /api/bsr/sk/get does.
        val peerPriv = NeteaseCrypto.hexToBytes(
            "5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb"
        )
        val peerPub = NeteaseCrypto.x25519PublicKey(peerPriv)
        val peerPubB64 = Base64.getEncoder().encodeToString(peerPub)
        val keyJson = JSONObject().apply {
            put("version", "v2026")
            put("publicKey", peerPubB64)
            put("sk", "session-key-token-xyz")
        }.toString()
        val staticKey = NeteaseCrypto.hexToBytes("ab1d5a430f6bb04a3f01e81ddd72bd916d5ce591248ac128714806d7f8fb1b84")
        val encKeyCipher = Cipher.getInstance("AES/ECB/PKCS5Padding").apply {
            init(Cipher.ENCRYPT_MODE, SecretKeySpec(staticKey, "AES"))
        }
        val encryptedKeyB64 = Base64.getEncoder().encodeToString(
            encKeyCipher.doFinal(keyJson.toByteArray(StandardCharsets.UTF_8))
        )
        val keyState = NeteaseCrypto.xeapiDecryptPublicKey(encryptedKeyB64)
        assertEquals("v2026", keyState.version)
        assertEquals(peerPubB64, keyState.publicKey)
        assertEquals("session-key-token-xyz", keyState.sk)

        // 3. Run full NeteaseCrypto.xeapi encryption path (exercises x25519 + AES-GCM + URL-safe & standard Base64).
        val encrypted = NeteaseCrypto.xeapi(
            uri = "/api/song/enhance/player/url/v1",
            formParams = mapOf("ids" to "[12345]", "level" to "exhigh", "encodeType" to "mp3"),
            publicKeyState = keyState,
            os = "android",
        )
        val cPart = encrypted["C"] ?: ""
        val sPart = encrypted["S"] ?: ""
        val rPart = encrypted["R"] ?: ""

        assertTrue(cPart.isNotEmpty())
        assertFalse("XEAPI C parameter must be unpadded URL-safe Base64", cPart.contains('='))
        assertTrue(Base64.getUrlDecoder().decode(cPart).isNotEmpty())
        assertTrue(Base64.getDecoder().decode(rPart).isNotEmpty())

        // 4. Cryptographically decrypt S with peerPriv to verify ephemeral X25519 + HKDF + AES-GCM wire format.
        val sBytes = Base64.getDecoder().decode(sPart)
        assertTrue("Expected ephemeralPub(32) + iv(12) + gcmCiphertext+tag", sBytes.size > 32 + 12 + 16)
        val ephemeralPub = sBytes.copyOfRange(0, 32)
        val iv = sBytes.copyOfRange(32, 44)
        val cipherWithTag = sBytes.copyOfRange(44, sBytes.size)
        val shared = NeteaseCrypto.x25519(peerPriv, ephemeralPub)

        fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray =
            Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key, "HmacSHA256")) }.doFinal(data)

        val prk = hmacSha256(ByteArray(32), shared)
        val info = ByteArray(ephemeralPub.size + 1).apply {
            System.arraycopy(ephemeralPub, 0, this, 0, ephemeralPub.size)
            this[ephemeralPub.size] = 1
        }
        val derivedAesKey = hmacSha256(prk, info).copyOf(16)
        val gcmDecrypt = Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(Cipher.DECRYPT_MODE, SecretKeySpec(derivedAesKey, "AES"), GCMParameterSpec(128, iv))
        }
        val sPlaintext = String(gcmDecrypt.doFinal(cipherWithTag), StandardCharsets.UTF_8)
        val parts = sPlaintext.split('|')
        assertEquals(3, parts.size)
        assertEquals(16, Base64.getDecoder().decode(parts[0]).size)
        assertEquals("android", parts[1])
        assertEquals("session-key-token-xyz", parts[2])

        // 5. Verify xeapiResDecrypt handles both plain and gzipped EAPI-key AES-ECB response bodies.
        val eapiKey = "e82ckenh8dichen8".toByteArray(StandardCharsets.UTF_8)
        val eapiEnc = Cipher.getInstance("AES/ECB/PKCS5Padding").apply {
            init(Cipher.ENCRYPT_MODE, SecretKeySpec(eapiKey, "AES"))
        }
        val sampleJson = """{"code":200,"data":[{"id":12345}]}"""
        val rawEncryptedRes = eapiEnc.doFinal(sampleJson.toByteArray(StandardCharsets.UTF_8))
        assertEquals(sampleJson, NeteaseCrypto.xeapiResDecrypt(rawEncryptedRes))

        val gzipped = ByteArrayOutputStream().apply {
            GZIPOutputStream(this).use { it.write(sampleJson.toByteArray(StandardCharsets.UTF_8)) }
        }.toByteArray()
        val gzipEncryptedRes = eapiEnc.doFinal(gzipped)
        assertEquals(sampleJson, NeteaseCrypto.xeapiResDecrypt(gzipEncryptedRes))
    }

    @Test
    fun weapiProducesValidParamsAnd256HexEncSecKey() {
        val result = NeteaseCrypto.weapi("""{"uid":"12345","limit":30,"offset":0}""")
        val params = result["params"] ?: ""
        val encSecKey = result["encSecKey"] ?: ""

        assertTrue(params.isNotEmpty())
        assertTrue(Base64.getDecoder().decode(params).isNotEmpty())
        assertEquals(256, encSecKey.length)
        assertTrue(encSecKey.all { it in '0'..'9' || it in 'a'..'f' })
    }

    @Test
    fun eapiProducesUppercaseHexCiphertext() {
        val result = NeteaseCrypto.eapi("/api/v6/playlist/detail", """{"id":"123","n":100000,"s":8}""")
        val params = result["params"] ?: ""

        assertTrue(params.length >= 64)
        assertEquals(0, params.length % 32)
        assertTrue(params.all { it in '0'..'9' || it in 'A'..'F' })
    }

    @Test
    fun anonymousUsernameEncodingIsDeterministicBase64() {
        val encoded = NeteaseCrypto.encodeAnonymousUsername("TESTDEVICE001")
        val decoded = String(Base64.getDecoder().decode(encoded), Charsets.UTF_8)
        assertTrue(decoded.startsWith("TESTDEVICE001 "))
        assertEquals(2, decoded.split(' ').size)
    }

    @Test
    fun qrGeneratorCreatesValidPngDataUrl() {
        val dataUrl = NeteaseQrGenerator.toPngDataUrl("https://music.163.com/login?codekey=test-key-123", 180)
        assertTrue(dataUrl.startsWith("data:image/png;base64,"))
        val pngBytes = Base64.getDecoder().decode(dataUrl.removePrefix("data:image/png;base64,"))
        assertTrue(pngBytes.size > 100)
        // PNG magic header: 89 50 4E 47 0D 0A 1A 0A
        assertEquals(0x89.toByte(), pngBytes[0])
        assertEquals(0x50.toByte(), pngBytes[1])
        assertEquals(0x4E.toByte(), pngBytes[2])
        assertEquals(0x47.toByte(), pngBytes[3])
    }

    @Test
    fun cookieAndQueryParsingStripAttributesAndKeepSessionKeys() {
        val cookies = NeteaseBridge.parseCookieString(
            "MUSIC_U=sample_token_value; Path=/; HttpOnly; SameSite=None;; __csrf=abc123; Domain=.music.163.com"
        )
        assertEquals("sample_token_value", cookies["MUSIC_U"])
        assertEquals("abc123", cookies["__csrf"])
        assertFalse(cookies.containsKey("Path"))
        assertFalse(cookies.containsKey("HttpOnly"))
        assertFalse(cookies.containsKey("Domain"))

        val query = NeteaseBridge.parseQueryParams("uid=1490160909&limit=50&offset=0")
        assertEquals("1490160909", query["uid"])
        assertEquals("50", query["limit"])
        assertEquals("0", query["offset"])
    }

    @Test
    fun localBridgeRoutesReturnExpectedJsonWithoutNetwork() {
        val bridge = NeteaseBridge()

        val qrRes = bridge.handleRequest("/login/qr/create", "key=abc123&qrimg=true")
        assertEquals(200, qrRes.statusCode)
        val qrJson = JSONObject(qrRes.bodyJson)
        assertEquals(200, qrJson.getInt("code"))
        assertTrue(qrJson.getJSONObject("data").getString("qrimg").startsWith("data:image/png;base64,"))

        val cloudRes = bridge.handleRequest("/user/cloud", "limit=1&offset=0")
        assertEquals(200, cloudRes.statusCode)
        assertEquals(0, JSONObject(cloudRes.bodyJson).getInt("count"))

        val missingRes = bridge.handleRequest("/does/not/exist", null)
        assertEquals(404, missingRes.statusCode)
        assertEquals(404, JSONObject(missingRes.bodyJson).getInt("code"))
    }

    @Test
    fun xeapiReusesCachedX25519SharedSecretWhileGeneratingDistinctCiphertexts() {
        NeteaseCrypto.clearXeapiKeyCache()
        val peerPriv = NeteaseCrypto.hexToBytes(
            "5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb"
        )
        val peerPubB64 = Base64.getEncoder().encodeToString(NeteaseCrypto.x25519PublicKey(peerPriv))
        val keyV1 = NeteaseCrypto.XeapiPublicKeyState(version = "v2026", publicKey = peerPubB64, sk = "sk-token-1")
        val keyV2 = NeteaseCrypto.XeapiPublicKeyState(version = "v2027", publicKey = peerPubB64, sk = "sk-token-1")

        val enc1 = NeteaseCrypto.xeapi(
            uri = "/api/song/enhance/player/url/v1",
            formParams = mapOf("ids" to "[12345]", "level" to "exhigh"),
            publicKeyState = keyV1,
        )
        val enc2 = NeteaseCrypto.xeapi(
            uri = "/api/song/enhance/player/url/v1",
            formParams = mapOf("ids" to "[12345]", "level" to "exhigh"),
            publicKeyState = keyV1,
        )
        val encV2 = NeteaseCrypto.xeapi(
            uri = "/api/song/enhance/player/url/v1",
            formParams = mapOf("ids" to "[12345]", "level" to "exhigh"),
            publicKeyState = keyV2,
        )

        assertTrue("Consecutive XEAPI calls must produce distinct C ciphertexts", enc1["C"] != enc2["C"])
        assertTrue("Consecutive XEAPI calls must produce distinct S ciphertexts", enc1["S"] != enc2["S"])

        val s1 = Base64.getDecoder().decode(enc1["S"]!!)
        val s2 = Base64.getDecoder().decode(enc2["S"]!!)
        val sV2 = Base64.getDecoder().decode(encV2["S"]!!)

        // Same key version reuses ephemeralPub (bytes 0..31) & derived X25519 shared secret,
        // while generating a fresh 12-byte AES-GCM IV (bytes 32..43).
        assertArrayEquals(s1.copyOfRange(0, 32), s2.copyOfRange(0, 32))
        assertFalse(s1.copyOfRange(32, 44).contentEquals(s2.copyOfRange(32, 44)))
        assertFalse(s1.copyOfRange(0, 32).contentEquals(sV2.copyOfRange(0, 32)))
    }

    @Test
    fun artworkUrlAllowlistBlocksNonNeteaseAndCleartextUrls() {
        assertTrue(MediaPlaybackService.isAllowedArtworkUrl("https://p1.music.126.net/abc/123.jpg?param=512y512"))
        assertTrue(MediaPlaybackService.isAllowedArtworkUrl("https://p4.music.126.net/cover.png"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("http://p1.music.126.net/abc/123.jpg"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("https://127.0.0.1/secret"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("file:///etc/passwd"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("https://evil.example.com/music.126.net.jpg"))
    }
}
