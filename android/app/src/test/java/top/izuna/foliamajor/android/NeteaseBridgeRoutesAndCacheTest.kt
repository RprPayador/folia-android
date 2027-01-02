package top.izuna.foliamajor.android

import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.netease.NeteaseBridge
import top.izuna.foliamajor.android.netease.NeteaseBridgeCache
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher
import javax.crypto.spec.SecretKeySpec

// NeteaseBridge 全路由与缓存失效纯 JVM 单测：覆盖 18 条零测路由、/logout 副作用、缓存与失效契约、二维码 Set-Cookie 与 502/VirtualMachineError 边界。
class NeteaseBridgeRoutesAndCacheTest {

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()
    private val eapiKeyBytes = "e82ckenh8dichen8".toByteArray(StandardCharsets.UTF_8)
    private val xeapiStaticKeyBytes = hexToBytes("ab1d5a430f6bb04a3f01e81ddd72bd916d5ce591248ac128714806d7f8fb1b84")

    private data class MockReply(
        val code: Int,
        val body: String,
        val setCookies: List<String> = emptyList(),
    )

    private fun mockClient(handler: (req: Request) -> MockReply): OkHttpClient =
        OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val reply = handler(req)
                val builder = Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(reply.code)
                    .message(if (reply.code == 200) "OK" else "Error")
                    .body(reply.body.toResponseBody(jsonMediaType))
                for (cookie in reply.setCookies) {
                    builder.addHeader("Set-Cookie", cookie)
                }
                builder.build()
            })
            .build()

    private fun hexToBytes(hex: String): ByteArray {
        val out = ByteArray(hex.length / 2)
        for (i in out.indices) {
            out[i] = hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
        return out
    }

    private fun decryptEapiRequestPayload(req: Request): JSONObject {
        val buf = Buffer()
        req.body?.writeTo(buf)
        val form = buf.readUtf8()
        val encodedHex = form.split('&')
            .firstOrNull { it.startsWith("params=") }
            ?.substringAfter("params=")
            .orEmpty()
        val hex = URLDecoder.decode(encodedHex, StandardCharsets.UTF_8.name())
        val cipher = Cipher.getInstance("AES/ECB/PKCS5Padding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(eapiKeyBytes, "AES"))
        val plain = String(cipher.doFinal(hexToBytes(hex)), StandardCharsets.UTF_8)
        val parts = plain.split("-36cd479b6b5-")
        assertTrue("Expected EAPI delimiter parts, got: $plain", parts.size >= 2)
        return JSONObject(parts[1])
    }

    private fun buildEncryptedXeapiKeyResponse(version: String): String {
        val payload = JSONObject().apply {
            put("version", version)
            put("publicKey", Base64.getEncoder().encodeToString(ByteArray(32) { (it + 1).toByte() }))
            put("sk", "0123456789abcdef0123456789abcdef")
        }.toString().toByteArray(StandardCharsets.UTF_8)
        val cipher = Cipher.getInstance("AES/ECB/PKCS5Padding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(xeapiStaticKeyBytes, "AES"))
        val encrypted = Base64.getEncoder().encodeToString(cipher.doFinal(payload))
        return JSONObject()
            .put("code", 200)
            .put("data", JSONObject().put("encryptedData", encrypted))
            .toString()
    }

    @Test
    fun logoutInvalidatesAnonTokenResetsXeapiCooldownClearsAccountCacheAndSkipsAnonFallback() {
        val nowMs = AtomicLong(10_000L)
        val cache = NeteaseBridgeCache(clockMs = { nowMs.get() })
        val keyResponse = buildEncryptedXeapiKeyResponse("v-logout-test")
        val xeapiSongUrlHits = AtomicInteger(0)
        val failXeapi = AtomicBoolean(true)
        val seenLogoutCookies = ArrayList<String>()
        val seenAlbumCookies = ArrayList<String>()
        val seenLogoutUrl = ArrayList<String>()

        val client = mockClient { req ->
            val url = req.url.toString()
            val cookie = req.header("Cookie") ?: ""
            when {
                url.contains("/api/bsr/sk/get") -> MockReply(200, keyResponse)
                url.contains("/xeapi/register/anonimous") -> MockReply(
                    code = 200,
                    body = """{"code":200,"userId":777}""",
                    setCookies = listOf("MUSIC_A=anon_before_logout; Path=/"),
                )
                url.contains("/xeapi/song/enhance/player/url/v1") -> {
                    xeapiSongUrlHits.incrementAndGet()
                    if (failXeapi.get()) {
                        MockReply(200, """{"code":-460,"msg":"cheating"}""")
                    } else {
                        MockReply(200, """{"code":200,"data":[{"id":55,"url":"https://m8.music.126.net/ok.mp3"}]}""")
                    }
                }
                url.contains("/eapi/song/enhance/player/url/v1") ->
                    MockReply(200, """{"code":200,"data":[{"id":55,"url":"https://m8.music.126.net/eapi.mp3"}]}""")
                url.contains("/eapi/logout") -> {
                    seenLogoutUrl.add(url)
                    seenLogoutCookies.add(cookie)
                    MockReply(200, """{"code":200}""")
                }
                url.contains("/weapi/v1/album/") -> {
                    seenAlbumCookies.add(cookie)
                    MockReply(200, """{"code":200,"album":{"id":12}}""")
                }
                else -> MockReply(200, """{"code":200}""")
            }
        }

        val bridge = NeteaseBridge(
            httpClient = client,
            bridgeCache = cache,
            xeapiCooldownMs = 60_000L,
            clockMs = { nowMs.get() },
        )
        try {
            // 1. Seed anonymous token + account cache + trigger XEAPI cooldown
            bridge.handleRequest("/register/anonimous", null)
            val userCookie = "cookie=MUSIC_U%3Duser_alpha"
            val userFp = NeteaseBridgeCache.accountFingerprint(mapOf("MUSIC_U" to "user_alpha"))
            cache.putResponse(userFp, "/user/playlist:1:50:0", """{"code":200,"playlist":[]}""", 30_000L)
            cache.putTrackIds(userFp, "901", listOf(11L, 22L), 30_000L)

            bridge.handleRequest("/song/url/v1", "id=55&level=exhigh&$userCookie")
            val hitsBeforeCooldown = xeapiSongUrlHits.get()
            assertTrue(hitsBeforeCooldown >= 1)
            // During cooldown, XEAPI is skipped
            bridge.handleRequest("/song/url/v1", "id=55&level=exhigh&$userCookie")
            assertEquals(hitsBeforeCooldown, xeapiSongUrlHits.get())

            // 2. Call /logout -> clears anon token, resets XEAPI cooldown, clears user cache, skips anon fallback
            val logoutRes = bridge.handleRequest("/logout", userCookie)
            assertEquals(200, logoutRes.statusCode)
            assertEquals(1, seenLogoutUrl.size)
            assertTrue(seenLogoutUrl[0].endsWith("/eapi/logout"))
            assertFalse(seenLogoutCookies[0].contains("anon_before_logout"))
            assertNull(cache.getResponse(userFp, "/user/playlist:1:50:0"))
            assertNull(cache.getTrackIds(userFp, "901"))

            // 3. After /logout, XEAPI cooldown is reset so /song/url/v1 probes XEAPI again immediately
            failXeapi.set(false)
            bridge.handleRequest("/song/url/v1", "id=55&level=exhigh&$userCookie")
            assertTrue(xeapiSongUrlHits.get() > hitsBeforeCooldown)

            // 4. Subsequent anonymous request does NOT reuse cleared anon_before_logout
            bridge.handleRequest("/album", "id=12&refresh=true")
            assertFalse(seenAlbumCookies.last().contains("anon_before_logout"))
        } finally {
            bridge.close()
        }
    }

    @Test
    fun userPlaylistAndAlbumSublistCacheHitsRefreshBypassAndCacheIfSuccessFiltering() {
        val nowMs = AtomicLong(20_000L)
        val cache = NeteaseBridgeCache(clockMs = { nowMs.get() })
        val playlistHits = AtomicInteger(0)
        val albumHits = AtomicInteger(0)
        val playlistReplyCode = AtomicInteger(200)
        val playlistBizCode = AtomicInteger(200)
        val albumBizCode = AtomicInteger(200)

        val client = mockClient { req ->
            val url = req.url.toString()
            when {
                url.contains("/weapi/user/playlist") -> {
                    val n = playlistHits.incrementAndGet()
                    MockReply(playlistReplyCode.get(), """{"code":${playlistBizCode.get()},"hit":$n}""")
                }
                url.contains("/weapi/album/sublist") -> {
                    val n = albumHits.incrementAndGet()
                    MockReply(200, """{"code":${albumBizCode.get()},"hit":$n}""")
                }
                else -> MockReply(200, """{"code":200}""")
            }
        }

        val bridge = NeteaseBridge(httpClient = client, bridgeCache = cache, clockMs = { nowMs.get() })
        try {
            val auth = "cookie=MUSIC_U%3Dcache_user"
            // /user/playlist: write cache -> cache hit -> refresh=true bypass
            val p1 = bridge.handleRequest("/user/playlist", "uid=42&limit=50&offset=0&$auth")
            val p2 = bridge.handleRequest("/user/playlist", "uid=42&limit=50&offset=0&$auth")
            assertEquals(200, p1.statusCode)
            assertEquals(p1.bodyJson, p2.bodyJson)
            assertEquals(1, playlistHits.get())

            val p3 = bridge.handleRequest("/user/playlist", "uid=42&limit=50&offset=0&refresh=true&$auth")
            assertEquals(2, JSONObject(p3.bodyJson).getInt("hit"))
            assertEquals(2, playlistHits.get())

            // /album/sublist: write cache -> cache hit -> refresh=true bypass
            val a1 = bridge.handleRequest("/album/sublist", "limit=25&offset=0&$auth")
            val a2 = bridge.handleRequest("/album/sublist", "limit=25&offset=0&$auth")
            assertEquals(a1.bodyJson, a2.bodyJson)
            assertEquals(1, albumHits.get())
            bridge.handleRequest("/album/sublist", "limit=25&offset=0&refresh=true&$auth")
            assertEquals(2, albumHits.get())

            // cacheIfSuccess rejects non-200 HTTP status and non-200 business code
            playlistReplyCode.set(500)
            bridge.handleRequest("/user/playlist", "uid=99&limit=10&offset=0&$auth")
            bridge.handleRequest("/user/playlist", "uid=99&limit=10&offset=0&$auth")
            assertEquals(4, playlistHits.get())

            playlistReplyCode.set(200)
            playlistBizCode.set(301)
            bridge.handleRequest("/user/playlist", "uid=100&limit=10&offset=0&$auth")
            bridge.handleRequest("/user/playlist", "uid=100&limit=10&offset=0&$auth")
            assertEquals(6, playlistHits.get())

            albumBizCode.set(400)
            bridge.handleRequest("/album/sublist", "limit=10&offset=5&$auth")
            bridge.handleRequest("/album/sublist", "limit=10&offset=5&$auth")
            assertEquals(4, albumHits.get())
        } finally {
            bridge.close()
        }
    }

    @Test
    fun playlistTracksAndUnsubscribeInvalidateUserPlaylistPrefixAndTargetTrackIdsOnly() {
        val nowMs = AtomicLong(30_000L)
        val cache = NeteaseBridgeCache(clockMs = { nowMs.get() })
        val seenUrls = ArrayList<String>()

        val client = mockClient { req ->
            seenUrls.add(req.url.toString())
            MockReply(200, """{"code":200}""")
        }

        val bridge = NeteaseBridge(httpClient = client, bridgeCache = cache, clockMs = { nowMs.get() })
        try {
            val auth = "cookie=MUSIC_U%3Dmut_user"
            val fp = NeteaseBridgeCache.accountFingerprint(mapOf("MUSIC_U" to "mut_user"))
            cache.putResponse(fp, "/user/playlist:1:50:0", """{"code":200}""", 60_000L)
            cache.putResponse(fp, "/album/sublist:25:0", """{"code":200}""", 60_000L)
            cache.putTrackIds(fp, "501", listOf(1L, 2L), 60_000L)
            cache.putTrackIds(fp, "502", listOf(3L, 4L), 60_000L)

            // /playlist/tracks op=add with non-digit IDs filtered
            val addRes = bridge.handleRequest("/playlist/tracks", "op=add&pid=501&tracks=101,abc,202,,303&$auth")
            assertEquals(200, addRes.statusCode)
            assertTrue(seenUrls.last().endsWith("/weapi/playlist/manipulate/tracks"))
            assertNull(cache.getResponse(fp, "/user/playlist:1:50:0"))
            assertNull(cache.getTrackIds(fp, "501"))
            assertNotNull(cache.getResponse(fp, "/album/sublist:25:0"))
            assertEquals(listOf(3L, 4L), cache.getTrackIds(fp, "502"))

            // /playlist/tracks op=del
            cache.putResponse(fp, "/user/playlist:1:50:0", """{"code":200}""", 60_000L)
            cache.putTrackIds(fp, "501", listOf(1L), 60_000L)
            val delRes = bridge.handleRequest("/playlist/tracks", "op=del&pid=501&tracks=101&$auth")
            assertEquals(200, delRes.statusCode)
            assertNull(cache.getResponse(fp, "/user/playlist:1:50:0"))
            assertNull(cache.getTrackIds(fp, "501"))

            // /playlist/subscribe t=0 -> unsubscribe branch & invalidates /user/playlist: + target trackIds
            cache.putResponse(fp, "/user/playlist:1:50:0", """{"code":200}""", 60_000L)
            cache.putTrackIds(fp, "502", listOf(3L, 4L), 60_000L)
            val unsubRes = bridge.handleRequest("/playlist/subscribe", "id=502&t=0&$auth")
            assertEquals(200, unsubRes.statusCode)
            assertTrue(seenUrls.last().endsWith("/weapi/playlist/unsubscribe"))
            assertNull(cache.getResponse(fp, "/user/playlist:1:50:0"))
            assertNull(cache.getTrackIds(fp, "502"))
        } finally {
            bridge.close()
        }
    }

    @Test
    fun loginQrKeyAndQrCheckUseEapiWrapPayloadAndForwardNormalizedSetCookies() {
        val seenEapiPayloads = LinkedHashMap<String, JSONObject>()
        val client = mockClient { req ->
            val url = req.url.toString()
            seenEapiPayloads[url] = decryptEapiRequestPayload(req)
            when {
                url.endsWith("/eapi/login/qrcode/unikey") ->
                    MockReply(200, """{"code":200,"unikey":"qr-key-999"}""")
                url.endsWith("/eapi/login/qrcode/client/login") ->
                    MockReply(
                        code = 200,
                        body = """{"code":803,"message":"授权登录成功"}""",
                        setCookies = listOf(
                            "MUSIC_U=qr_session_token; Max-Age=86400; Path=/; HttpOnly",
                            "__csrf=qr_csrf_token; Path=/",
                        ),
                    )
                else -> MockReply(200, """{"code":200}""")
            }
        }

        val bridge = NeteaseBridge(httpClient = client)
        try {
            val keyRes = bridge.handleRequest("/login/qr/key", null)
            assertEquals(200, keyRes.statusCode)
            val keyJson = JSONObject(keyRes.bodyJson)
            assertEquals(200, keyJson.getInt("code"))
            assertEquals("qr-key-999", keyJson.getJSONObject("data").getString("unikey"))
            val keyReqPayload = seenEapiPayloads["https://interfacepc.music.163.com/eapi/login/qrcode/unikey"]
            assertNotNull(keyReqPayload)
            assertEquals(3, keyReqPayload?.getInt("type"))

            val checkRes = bridge.handleRequest("/login/qr/check", "key=qr-key-999")
            assertEquals(200, checkRes.statusCode)
            val checkJson = JSONObject(checkRes.bodyJson)
            assertEquals(803, checkJson.getInt("code"))
            val cookieField = checkJson.getString("cookie")
            assertTrue(cookieField.contains("MUSIC_U=qr_session_token"))
            assertTrue(cookieField.contains("__csrf=qr_csrf_token"))
            val checkReqPayload = seenEapiPayloads["https://interfacepc.music.163.com/eapi/login/qrcode/client/login"]
            assertNotNull(checkReqPayload)
            assertEquals("qr-key-999", checkReqPayload?.getString("key"))
            assertEquals(3, checkReqPayload?.getInt("type"))
        } finally {
            bridge.close()
        }
    }

    @Test
    fun remainingFourteenRoutesForwardExpectedUpstreamPathsParametersAndEmptyStubs() {
        val seenUrls = ArrayList<String>()
        val seenEapiPayloads = LinkedHashMap<String, JSONObject>()

        val client = mockClient { req ->
            val url = req.url.toString()
            seenUrls.add(url)
            if (url.contains("/eapi/")) {
                seenEapiPayloads[url] = decryptEapiRequestPayload(req)
            }
            MockReply(200, """{"code":200,"ok":true}""")
        }

        val bridge = NeteaseBridge(httpClient = client)
        try {
            val auth = "cookie=MUSIC_U%3Droute_user"

            // EAPI routes with payload assertions
            assertEquals(200, bridge.handleRequest("/playlist/detail/dynamic", "id=888&s=5&$auth").statusCode)
            val dynPlaylist = seenEapiPayloads["https://interfacepc.music.163.com/eapi/playlist/detail/dynamic"]
            assertEquals("888", dynPlaylist?.getString("id"))
            assertEquals(100000, dynPlaylist?.getInt("n"))
            assertEquals(5, dynPlaylist?.getInt("s"))

            assertEquals(200, bridge.handleRequest("/lyric/new", "id=777&$auth").statusCode)
            val lyricPayload = seenEapiPayloads["https://interfacepc.music.163.com/eapi/song/lyric/v1"]
            assertEquals("777", lyricPayload?.getString("id"))
            assertFalse(lyricPayload?.getBoolean("cp") ?: true)
            assertEquals(0, lyricPayload?.getInt("yv"))

            assertEquals(200, bridge.handleRequest("/song/chorus", "id=666&$auth").statusCode)
            val chorusPayload = seenEapiPayloads["https://interfacepc.music.163.com/eapi/song/chorus"]
            assertEquals("""["666"]""", chorusPayload?.getString("ids"))

            // WEAPI routes
            assertEquals(200, bridge.handleRequest("/album/detail/dynamic", "id=321&$auth").statusCode)
            assertTrue(seenUrls.last().endsWith("/weapi/album/detail/dynamic"))

            assertEquals(200, bridge.handleRequest("/personalized", "limit=20&$auth").statusCode)
            assertTrue(seenUrls.last().endsWith("/weapi/personalized/playlist"))

            assertEquals(200, bridge.handleRequest("/recommend/resource", auth).statusCode)
            assertTrue(seenUrls.last().endsWith("/weapi/v1/discovery/recommend/resource"))

            assertEquals(200, bridge.handleRequest("/recommend/songs", "afresh=true&$auth").statusCode)
            assertTrue(seenUrls.last().endsWith("/weapi/v3/discovery/recommend/songs"))

            assertEquals(200, bridge.handleRequest("/homepage/block/page", "refresh=true&cursor=cur-1&$auth").statusCode)
            assertTrue(seenUrls.last().endsWith("/weapi/homepage/block/page"))

            // /artists strips non-digits from id
            assertEquals(200, bridge.handleRequest("/artists", "id=art-456xyz&$auth").statusCode)
            assertTrue(seenUrls.last().endsWith("/weapi/v1/artist/456"))

            // /song/detail: empty/invalid short-circuits without upstream call; valid batch calls /weapi/v3/song/detail
            val hitsBeforeEmptySongDetail = seenUrls.size
            val emptyDetail = bridge.handleRequest("/song/detail", "ids=abc,,xyz&$auth")
            assertEquals(200, emptyDetail.statusCode)
            assertEquals(0, JSONObject(emptyDetail.bodyJson).getJSONArray("songs").length())
            assertEquals(hitsBeforeEmptySongDetail, seenUrls.size)

            assertEquals(200, bridge.handleRequest("/song/detail", "ids=1001,bad,1002&$auth").statusCode)
            assertTrue(seenUrls.last().endsWith("/weapi/v3/song/detail"))

            // Auxiliary empty stubs (no upstream HTTP calls)
            val hitsBeforeStubs = seenUrls.size
            val userRecord = JSONObject(bridge.handleRequest("/user/record", null).bodyJson)
            assertEquals(200, userRecord.getInt("code"))
            assertEquals(0, userRecord.getJSONArray("weekData").length())
            assertEquals(0, userRecord.getJSONArray("allData").length())

            val personalFm = JSONObject(bridge.handleRequest("/personal_fm", null).bodyJson)
            assertEquals(200, personalFm.getInt("code"))
            assertEquals(0, personalFm.getJSONArray("data").length())

            val personalFmMode = JSONObject(bridge.handleRequest("/personal/fm/mode", null).bodyJson)
            assertEquals(200, personalFmMode.getInt("code"))
            assertEquals(0, personalFmMode.getJSONArray("data").length())

            val scrobble = JSONObject(bridge.handleRequest("/scrobble/v1", null).bodyJson)
            assertEquals(200, scrobble.getInt("code"))
            assertEquals(hitsBeforeStubs, seenUrls.size)
        } finally {
            bridge.close()
        }
    }

    @Test
    fun handleRequestReturns502WithSimpleClassNameOnExceptionAndRethrowsVirtualMachineError() {
        val failingClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor {
                throw IllegalStateException("simulated interceptor crash")
            })
            .build()
        val failingBridge = NeteaseBridge(httpClient = failingClient)
        try {
            val res = failingBridge.handleRequest("/recommend/resource", "cookie=MUSIC_U%3Du1")
            assertEquals(502, res.statusCode)
            val json = JSONObject(res.bodyJson)
            assertEquals(502, json.getInt("code"))
            assertEquals("IllegalStateException", json.getString("msg"))
        } finally {
            failingBridge.close()
        }

        val vmErrorClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor {
                throw object : VirtualMachineError("simulated fatal vm error") {}
            })
            .build()
        val vmErrorBridge = NeteaseBridge(httpClient = vmErrorClient)
        try {
            val caught = try {
                vmErrorBridge.handleRequest("/recommend/resource", "cookie=MUSIC_U%3Du1")
                null
            } catch (err: VirtualMachineError) {
                err
            }
            assertNotNull("VirtualMachineError must be rethrown rather than swallowed as 502", caught)
            assertEquals("simulated fatal vm error", caught?.message)
        } finally {
            vmErrorBridge.close()
        }
    }
}
