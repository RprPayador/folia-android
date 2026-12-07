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
import java.util.Base64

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
    fun artworkUrlAllowlistBlocksNonNeteaseAndCleartextUrls() {
        assertTrue(MediaPlaybackService.isAllowedArtworkUrl("https://p1.music.126.net/abc/123.jpg?param=512y512"))
        assertTrue(MediaPlaybackService.isAllowedArtworkUrl("https://p4.music.126.net/cover.png"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("http://p1.music.126.net/abc/123.jpg"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("https://127.0.0.1/secret"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("file:///etc/passwd"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("https://evil.example.com/music.126.net.jpg"))
    }
}
