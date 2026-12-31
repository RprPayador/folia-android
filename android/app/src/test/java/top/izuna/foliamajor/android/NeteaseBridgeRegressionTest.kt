package top.izuna.foliamajor.android

import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.netease.NeteaseBridge
import top.izuna.foliamajor.android.netease.NeteaseBridgeCache
import top.izuna.foliamajor.android.netease.NeteaseCrypto
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher
import javax.crypto.spec.SecretKeySpec

class NeteaseBridgeRegressionTest {

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    private fun mockClient(handler: (url: String, cookieHeader: String, attempt: Int) -> Pair<Int, String>): OkHttpClient {
        val counter = AtomicInteger(0)
        return OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val cookie = req.header("Cookie") ?: ""
                val (code, body) = handler(req.url.toString(), cookie, counter.incrementAndGet())
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(code)
                    .message(if (code == 200) "OK" else "Error")
                    .body(body.toResponseBody(jsonMediaType))
                    .build()
            })
            .build()
    }

    @Test
    fun cacheEnforcesTtlAccountIsolationAndMutationInvalidation() {
        val now = AtomicLong(1_000L)
        val cache = NeteaseBridgeCache(clockMs = { now.get() }, maxResponses = 4, maxPlaylistTrackLists = 4)

        val fpA = NeteaseBridgeCache.accountFingerprint(mapOf("MUSIC_U" to "session-alpha"))
        val fpB = NeteaseBridgeCache.accountFingerprint(mapOf("MUSIC_U" to "session-beta"))
        assertNotEquals(fpA, fpB)
        assertFalse(fpA.contains("session-alpha"))
        assertEquals("anon", NeteaseBridgeCache.accountFingerprint(emptyMap()))

        cache.putResponse(fpA, "/album:10", """{"code":200,"album":{"id":10}}""", 5_000L)
        assertEquals("""{"code":200,"album":{"id":10}}""", cache.getResponse(fpA, "/album:10"))
        assertNull(cache.getResponse(fpB, "/album:10"))

        cache.invalidateResponsePrefixes(fpA, "/album:10")
        assertNull(cache.getResponse(fpA, "/album:10"))

        cache.putTrackIds(fpA, "900", listOf(1L, 2L, 3L), 2_000L)
        assertEquals(listOf(1L, 2L, 3L), cache.getTrackIds(fpA, "900"))
        now.addAndGet(2_500L)
        assertNull(cache.getTrackIds(fpA, "900"))
    }

    @Test
    fun explicitQueryCookieStripsStaleSessionTokensAndSkipsAnonFallbackOnLoginStatus() {
        val seenCookies = ArrayList<String>()
        val client = mockClient { _, cookie, _ ->
            seenCookies.add(cookie)
            200 to """{"code":301,"msg":"需要登录"}"""
        }
        val bridge = NeteaseBridge(httpClient = client)

        val res = bridge.handleRequest(
            "/login/status",
            "cookie=MUSIC_U%3Dfresh_candidate",
            extraCookieHeader = "MUSIC_U=stale_webview_token; MUSIC_A=stale_anon; __csrf=keep",
        )
        assertEquals(200, res.statusCode)
        assertEquals(301, JSONObject(res.bodyJson).getInt("code"))
        assertTrue(seenCookies[0].contains("MUSIC_U=fresh_candidate"))
        assertFalse(seenCookies[0].contains("stale_webview_token"))
        assertFalse(seenCookies[0].contains("stale_anon"))
    }

    @Test
    fun playlistTrackAllCachesTrackIdsChunksOver400AndEmitsPaginationMetadata() {
        val detailHits = AtomicInteger(0)
        val songDetailHits = AtomicInteger(0)
        val totalTracks = 450

        val client = mockClient { url, _, _ ->
            when {
                url.contains("/playlist/detail") -> {
                    detailHits.incrementAndGet()
                    val trackIds = JSONArray()
                    for (i in 1..totalTracks) {
                        trackIds.put(JSONObject().put("id", 10_000L + i))
                    }
                    200 to JSONObject()
                        .put("code", 200)
                        .put("playlist", JSONObject().put("trackIds", trackIds))
                        .toString()
                }
                url.contains("/song/detail") -> {
                    val call = songDetailHits.incrementAndGet()
                    val count = if (call == 1) 400 else 20
                    val songs = JSONArray()
                    for (i in 1..count) {
                        songs.put(JSONObject().put("id", call * 1000 + i).put("name", "Song $i"))
                    }
                    200 to JSONObject()
                        .put("code", 200)
                        .put("songs", songs)
                        .put("privileges", JSONArray())
                        .toString()
                }
                else -> 200 to """{"code":200}"""
            }
        }
        val bridge = NeteaseBridge(httpClient = client)

        // Page 1: 420 tracks -> 1 detail call + 2 chunked song/detail calls (400 + 20)
        val page1 = bridge.handleRequest("/playlist/track/all", "id=555&limit=420&offset=0&cookie=MUSIC_U%3DuserA")
        assertEquals(200, page1.statusCode)
        val p1Json = JSONObject(page1.bodyJson)
        assertEquals(420, p1Json.getJSONArray("songs").length())
        assertEquals(totalTracks, p1Json.getInt("total"))
        assertTrue(p1Json.getBoolean("hasMore"))
        assertEquals(420, p1Json.getInt("nextOffset"))
        assertEquals(1, detailHits.get())
        assertEquals(2, songDetailHits.get())

        // Page 2: reuses cached trackIds (still only 1 detail hit!)
        val page2 = bridge.handleRequest("/playlist/track/all", "id=555&limit=420&offset=420&cookie=MUSIC_U%3DuserA")
        val p2Json = JSONObject(page2.bodyJson)
        assertEquals(totalTracks, p2Json.getInt("total"))
        assertFalse(p2Json.getBoolean("hasMore"))
        assertEquals(totalTracks, p2Json.getInt("nextOffset"))
        assertEquals(1, detailHits.get())

        // Mutation invalidates cached trackIds so next read fetches detail again
        bridge.handleRequest("/playlist/subscribe", "id=555&t=1&cookie=MUSIC_U%3DuserA")
        bridge.handleRequest("/playlist/track/all", "id=555&limit=10&offset=0&cookie=MUSIC_U%3DuserA")
        assertEquals(2, detailHits.get())
    }

    @Test
    fun songUrlHelperCoversEncodeTypesFallbackLadderAndHttpsUpgrade() {
        assertEquals("mp3", NeteaseBridge.encodeTypeForLevel("standard"))
        assertEquals("mp3", NeteaseBridge.encodeTypeForLevel("exhigh"))
        assertEquals("flac", NeteaseBridge.encodeTypeForLevel("lossless"))
        assertEquals("flac", NeteaseBridge.encodeTypeForLevel("hires"))

        assertEquals(
            listOf("hires", "lossless", "exhigh", "standard"),
            NeteaseBridge.fallbackLevelsFor("hires"),
        )
        assertEquals(
            listOf("exhigh", "higher", "standard"),
            NeteaseBridge.fallbackLevelsFor("exhigh"),
        )
        assertEquals(listOf("standard"), NeteaseBridge.fallbackLevelsFor("standard"))

        val upgraded = NeteaseBridge.normalizeHttpsAudioUrl(
            """{"code":200,"data":[{"id":1,"url":"http://m701.music.126.net/demo.mp3"}]}""",
            forceHttps = true,
        )
        assertTrue(upgraded.contains("https://m701.music.126.net/demo.mp3"))
    }

    @Test
    fun songUrlDowngradesWhenHigherQualityReturnsEmptyAndPreservesAuthRefusal() {
        val eapiCalls = AtomicInteger(0)
        val downgradeClient = mockClient { url, _, _ ->
            when {
                // Force XEAPI key exchange failure so we deterministically exercise EAPI fallback ladder
                url.contains("/api/bsr/sk/get") -> 500 to """{"code":500}"""
                url.contains("/eapi/song/enhance/player/url/v1") -> {
                    val call = eapiCalls.incrementAndGet()
                    if (call < 3) {
                        // hires & lossless unavailable -> empty URL
                        200 to """{"code":200,"data":[{"id":42,"url":null,"code":404}]}"""
                    } else {
                        // exhigh succeeds with http URL -> upgraded to https
                        200 to """{"code":200,"data":[{"id":42,"url":"http://m8.music.126.net/ok.mp3","code":200,"level":"exhigh"}]}"""
                    }
                }
                else -> 200 to """{"code":200}"""
            }
        }
        val bridge = NeteaseBridge(httpClient = downgradeClient)
        val res = bridge.handleRequest("/song/url/v1", "id=42&level=hires&https=true")
        assertEquals(200, res.statusCode)
        val item = JSONObject(res.bodyJson).getJSONArray("data").getJSONObject(0)
        assertEquals("https://m8.music.126.net/ok.mp3", item.getString("url"))
        assertEquals(3, eapiCalls.get())

        // Auth refusal (301) must short-circuit immediately without burning fallback tiers
        val authCalls = AtomicInteger(0)
        val authClient = mockClient { url, _, _ ->
            when {
                url.contains("/api/bsr/sk/get") -> 500 to """{"code":500}"""
                url.contains("/eapi/song/enhance/player/url/v1") -> {
                    authCalls.incrementAndGet()
                    200 to """{"code":301,"msg":"需要登录"}"""
                }
                else -> 200 to """{"code":200}"""
            }
        }
        val authBridge = NeteaseBridge(httpClient = authClient)
        val authRes = authBridge.handleRequest("/song/url/v1", "id=42&level=hires")
        assertEquals(301, JSONObject(authRes.bodyJson).getInt("code"))
        assertEquals(1, authCalls.get())
    }

    @Test
    fun albumReadCacheHitsBypassesOnRefreshAndInvalidatesOnSubscriptionChange() {
        val albumHits = AtomicInteger(0)
        val client = mockClient { url, _, _ ->
            if (url.contains("/weapi/v1/album/123")) {
                albumHits.incrementAndGet()
                200 to """{"code":200,"album":{"id":123,"name":"Cached Album"},"songs":[]}"""
            } else {
                200 to """{"code":200}"""
            }
        }
        val bridge = NeteaseBridge(httpClient = client)

        bridge.handleRequest("/album", "id=123&cookie=MUSIC_U%3DuserA")
        bridge.handleRequest("/album", "id=123&cookie=MUSIC_U%3DuserA")
        assertEquals(1, albumHits.get())

        // refresh=true bypasses cache
        bridge.handleRequest("/album", "id=123&refresh=true&cookie=MUSIC_U%3DuserA")
        assertEquals(2, albumHits.get())

        // /album/sub invalidates cache
        bridge.handleRequest("/album/sub", "id=123&t=1&cookie=MUSIC_U%3DuserA")
        bridge.handleRequest("/album", "id=123&cookie=MUSIC_U%3DuserA")
        assertEquals(3, albumHits.get())
    }

    @Test
    fun likeAndLikelistRequireMusicUAndOnlyInvalidateCacheOnSuccess() {
        val networkHits = AtomicInteger(0)
        val cache = NeteaseBridgeCache()
        val client = mockClient { url, _, _ ->
            networkHits.incrementAndGet()
            when {
                url.contains("/weapi/radio/like") -> 200 to """{"code":500,"msg":"server busy"}"""
                else -> 200 to """{"code":200}"""
            }
        }
        val bridge = NeteaseBridge(httpClient = client, bridgeCache = cache)

        // Signed-out requests must fail fast with 301 without falling back to anonymous cookies.
        val unauthLike = bridge.handleRequest("/like", "id=5201314&like=true")
        assertEquals(200, unauthLike.statusCode)
        assertEquals(301, JSONObject(unauthLike.bodyJson).getInt("code"))

        val unauthList = bridge.handleRequest("/likelist", "uid=1001")
        assertEquals(200, unauthList.statusCode)
        assertEquals(301, JSONObject(unauthList.bodyJson).getInt("code"))
        assertEquals(0, networkHits.get())

        // Failed /like with authenticated cookie must NOT evict cached playlist data.
        val fp = NeteaseBridgeCache.accountFingerprint(mapOf("MUSIC_U" to "userA"))
        cache.putResponse(fp, "/user/playlist:1001:50:0", """{"code":200,"playlist":[]}""", 60_000L)
        val failedLike = bridge.handleRequest("/like", "id=5201314&like=true&cookie=MUSIC_U%3DuserA")
        assertEquals(500, JSONObject(failedLike.bodyJson).getInt("code"))
        assertEquals(1, networkHits.get())
        assertEquals("""{"code":200,"playlist":[]}""", cache.getResponse(fp, "/user/playlist:1001:50:0"))
    }

    @Test
    fun cloudSearchSupportsUtf8KeywordsFallbackAndArtistCatalogRoutes() {
        val seenUrls = ArrayList<String>()
        val client = mockClient { url, _, _ ->
            seenUrls.add(url)
            when {
                url.contains("/eapi/cloudsearch/pc") ->
                    200 to """{"code":200,"result":{"songs":[{"id":101,"name":"月光奏鸣曲"}],"songCount":1}}"""
                url.contains("/weapi/search/get") ->
                    200 to """{"code":200,"result":{"songs":[{"id":102,"name":"Night"}],"songCount":1}}"""
                url.contains("/eapi/v1/artist/songs") ->
                    200 to """{"code":200,"songs":[{"id":201,"name":"Artist Track"}],"total":1}"""
                url.contains("/weapi/artist/albums/77") ->
                    200 to """{"code":200,"hotAlbums":[{"id":301,"name":"Artist Album"}]}"""
                else -> 200 to """{"code":200}"""
            }
        }
        val bridge = NeteaseBridge(httpClient = client)

        // 1. UTF-8 Chinese keywords route cleanly to /eapi/cloudsearch/pc
        val res = bridge.handleRequest("/cloudsearch", "keywords=%E6%9C%88%E5%85%89&limit=30&offset=0&cookie=MUSIC_U%3DuserA")
        assertEquals(200, res.statusCode)
        val json = JSONObject(res.bodyJson)
        assertEquals(200, json.getInt("code"))
        assertEquals(1, json.getJSONObject("result").getInt("songCount"))
        assertTrue(seenUrls.any { it.contains("/eapi/cloudsearch/pc") })

        // 2. Empty keywords return clean empty payload without network hit
        val emptyRes = bridge.handleRequest("/cloudsearch", "keywords=&limit=30&offset=0")
        assertEquals(200, emptyRes.statusCode)
        assertEquals(0, JSONObject(emptyRes.bodyJson).getJSONObject("result").getInt("songCount"))

        // 3. Legacy /search and artist catalog routes return 200 instead of 404
        val legacyRes = bridge.handleRequest("/search", "keywords=Night&type=1&cookie=MUSIC_U%3DuserA")
        assertEquals(200, legacyRes.statusCode)
        assertEquals(1, JSONObject(legacyRes.bodyJson).getJSONObject("result").getInt("songCount"))

        val artistSongs = bridge.handleRequest("/artist/songs", "id=77&limit=50&offset=0&cookie=MUSIC_U%3DuserA")
        assertEquals(200, artistSongs.statusCode)
        assertEquals(1, JSONObject(artistSongs.bodyJson).getInt("total"))

        val artistAlbums = bridge.handleRequest("/artist/album", "id=77&limit=30&offset=0&cookie=MUSIC_U%3DuserA")
        assertEquals(200, artistAlbums.statusCode)
        assertEquals(1, JSONObject(artistAlbums.bodyJson).getJSONArray("hotAlbums").length())

        // 4. When EAPI cloudsearch fails, bridge falls back cleanly to WEAPI cloudsearch
        val fallbackUrls = ArrayList<String>()
        val fallbackClient = mockClient { url, _, _ ->
            fallbackUrls.add(url)
            when {
                url.contains("/eapi/cloudsearch/pc") -> 502 to """{"code":502}"""
                url.contains("/weapi/cloudsearch/get/web") ->
                    200 to """{"code":200,"result":{"songs":[{"id":103,"name":"Fallback Song"}],"songCount":1}}"""
                else -> 200 to """{"code":200}"""
            }
        }
        val fallbackBridge = NeteaseBridge(httpClient = fallbackClient)
        val fbRes = fallbackBridge.handleRequest("/cloudsearch", "keywords=Test&type=1&cookie=MUSIC_U%3DuserA")
        assertEquals(200, fbRes.statusCode)
        assertEquals("Fallback Song", JSONObject(fbRes.bodyJson).getJSONObject("result").getJSONArray("songs").getJSONObject(0).getString("name"))
        assertTrue(fallbackUrls.any { it.contains("/weapi/cloudsearch/get/web") })
    }

    private fun buildEncryptedXeapiKeyResponse(version: String = "v2026"): String {
        val peerPriv = NeteaseCrypto.hexToBytes(
            "5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb"
        )
        val peerPubB64 = Base64.getEncoder().encodeToString(NeteaseCrypto.x25519PublicKey(peerPriv))
        val keyJson = JSONObject().apply {
            put("version", version)
            put("publicKey", peerPubB64)
            put("sk", "session-key-token-xyz")
        }.toString()
        val staticKey = NeteaseCrypto.hexToBytes("ab1d5a430f6bb04a3f01e81ddd72bd916d5ce591248ac128714806d7f8fb1b84")
        val cipher = Cipher.getInstance("AES/ECB/PKCS5Padding").apply {
            init(Cipher.ENCRYPT_MODE, SecretKeySpec(staticKey, "AES"))
        }
        val encryptedData = Base64.getEncoder().encodeToString(cipher.doFinal(keyJson.toByteArray(StandardCharsets.UTF_8)))
        return JSONObject()
            .put("code", 200)
            .put("data", JSONObject().put("encryptedData", encryptedData))
            .toString()
    }

    @Test
    fun defaultClientSetsFiniteCallTimeoutAndSharesConnectionPool() {
        val client = NeteaseBridge.defaultClient()
        assertTrue("Expected finite callTimeoutMillis, got ${client.callTimeoutMillis}", client.callTimeoutMillis in 1..30_000)
        assertTrue(client.connectionPool === FoliaHttpClients.connectionPool)
        assertTrue(client.dispatcher === FoliaHttpClients.dispatcher)
        assertNull("NeteaseBridge client must never attach the public cover disk cache", client.cache)
    }

    @Test
    fun singleFlightXeapiKeyRefreshDeduplicatesConcurrentCallersAndEnforcesWaitTimeout() {
        val keyHits = AtomicInteger(0)
        val releaseKeyExchange = CountDownLatch(1)
        val leaderEntered = CountDownLatch(1)
        val keyResponseJson = buildEncryptedXeapiKeyResponse("v-sf-1")

        val client = mockClient { url, _, _ ->
            when {
                url.contains("/api/bsr/sk/get") -> {
                    keyHits.incrementAndGet()
                    leaderEntered.countDown()
                    releaseKeyExchange.await(3, TimeUnit.SECONDS)
                    200 to keyResponseJson
                }
                url.contains("/xeapi/song/enhance/player/url/v1") ->
                    200 to """{"code":200,"data":[{"id":1,"url":"https://m8.music.126.net/full.mp3","code":200}]}"""
                else -> 200 to """{"code":200}"""
            }
        }
        val bridge = NeteaseBridge(httpClient = client, keyRefreshWaitTimeoutMs = 3_000L)
        val pool = Executors.newFixedThreadPool(4)
        val allWorkersSubmitted = CountDownLatch(4)
        try {
            val futures = (1..4).map { idx ->
                pool.submit<NeteaseBridge.BridgeResponse> {
                    allWorkersSubmitted.countDown()
                    bridge.handleRequest("/song/url/v1", "id=$idx&level=standard")
                }
            }
            assertTrue("Expected all 4 workers to start", allWorkersSubmitted.await(5, TimeUnit.SECONDS))
            assertTrue("Leader should enter key exchange", leaderEntered.await(5, TimeUnit.SECONDS))
            releaseKeyExchange.countDown()

            for (f in futures) {
                val res = f.get(5, TimeUnit.SECONDS)
                assertEquals(200, res.statusCode)
                assertTrue(res.bodyJson.contains("full.mp3"))
            }
            assertEquals("Single-flight key refresh must issue only 1 upstream key exchange", 1, keyHits.get())
        } finally {
            releaseKeyExchange.countDown()
            pool.shutdownNow()
            bridge.close()
        }

        // Bounded wait timeout: waiting caller times out and falls back to EAPI without hanging behind slow leader.
        val slowLeaderStarted = CountDownLatch(1)
        val slowRelease = CountDownLatch(1)
        val eapiFallbackHits = AtomicInteger(0)
        val slowClient = mockClient { url, _, _ ->
            when {
                url.contains("/api/bsr/sk/get") -> {
                    slowLeaderStarted.countDown()
                    slowRelease.await(5, TimeUnit.SECONDS)
                    200 to keyResponseJson
                }
                url.contains("/eapi/song/enhance/player/url/v1") -> {
                    eapiFallbackHits.incrementAndGet()
                    200 to """{"code":200,"data":[{"id":9,"url":"https://m8.music.126.net/eapi-ok.mp3","code":200}]}"""
                }
                else -> 200 to """{"code":200}"""
            }
        }
        val boundedBridge = NeteaseBridge(httpClient = slowClient, keyRefreshWaitTimeoutMs = 50L, songUrlDeadlineMs = 2_000L)
        val pool2 = Executors.newFixedThreadPool(2)
        try {
            val leaderFuture = pool2.submit<NeteaseBridge.BridgeResponse> {
                boundedBridge.handleRequest("/song/url/v1", "id=9&level=standard")
            }
            assertTrue(slowLeaderStarted.await(5, TimeUnit.SECONDS))

            val waiterRes = boundedBridge.handleRequest("/song/url/v1", "id=9&level=standard")
            assertEquals(200, waiterRes.statusCode)
            assertTrue(waiterRes.bodyJson.contains("eapi-ok.mp3"))
            assertFalse("Waiter must fall back to EAPI while slow leader is still blocked", leaderFuture.isDone)
            assertTrue(eapiFallbackHits.get() >= 1)

            slowRelease.countDown()
            leaderFuture.get(5, TimeUnit.SECONDS)
        } finally {
            slowRelease.countDown()
            pool2.shutdownNow()
            boundedBridge.close()
        }
    }

    @Test
    fun playlistTrackAllParallelizes1000TracksPreservesOrderCancelsOnErrorAndMeasuresSpeedup() {
        val totalTracks = 1000
        val allThreeDispatched = CountDownLatch(3)
        val laterChunksFinished = CountDownLatch(2)
        val songDetailHits = AtomicInteger(0)

        fun decryptSongDetailIds(req: okhttp3.Request): JSONArray {
            val buf = okio.Buffer()
            req.body?.writeTo(buf)
            val form = buf.readUtf8()
            val paramsHex = form.substringAfter("params=").substringBefore('&')
            val eapiKey = "e82ckenh8dichen8".toByteArray(StandardCharsets.UTF_8)
            val dec = Cipher.getInstance("AES/ECB/PKCS5Padding").apply {
                init(Cipher.DECRYPT_MODE, SecretKeySpec(eapiKey, "AES"))
            }
            val plain = String(dec.doFinal(NeteaseCrypto.hexToBytes(paramsHex)), StandardCharsets.UTF_8)
            val payloadJson = JSONObject(plain.split("-36cd479b6b5-")[1])
            return JSONArray(payloadJson.getString("c"))
        }

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val url = req.url.toString()
                val body = when {
                    url.contains("/playlist/detail") -> {
                        val trackIds = JSONArray()
                        for (i in 1..totalTracks) {
                            trackIds.put(JSONObject().put("id", i.toLong()))
                        }
                        JSONObject()
                            .put("code", 200)
                            .put("playlist", JSONObject().put("trackIds", trackIds))
                            .toString()
                    }
                    url.contains("/song/detail") -> {
                        // Decrypt EAPI params to identify exact requested track IDs so we can verify ordering
                        val cArr = decryptSongDetailIds(req)

                        songDetailHits.incrementAndGet()
                        allThreeDispatched.countDown()
                        // All 3 chunks must arrive concurrently on the bounded worker pool!
                        assertTrue("Expected all 3 song/detail chunks to run concurrently", allThreeDispatched.await(5, TimeUnit.SECONDS))

                        // Hold chunk 0 until chunks 1 & 2 finish to deterministically prove out-of-order completion preserves order.
                        val firstId = cArr.getJSONObject(0).getLong("id")
                        if (firstId == 1L) {
                            assertTrue(
                                "Expected later chunks to finish before releasing chunk 0",
                                laterChunksFinished.await(5, TimeUnit.SECONDS),
                            )
                        }

                        val songs = JSONArray()
                        val privileges = JSONArray()
                        for (i in 0 until cArr.length()) {
                            val id = cArr.getJSONObject(i).getLong("id")
                            songs.put(JSONObject().put("id", id).put("name", "Track $id"))
                            privileges.put(JSONObject().put("id", id).put("fee", 0))
                        }
                        if (firstId != 1L) {
                            laterChunksFinished.countDown()
                        }
                        JSONObject()
                            .put("code", 200)
                            .put("songs", songs)
                            .put("privileges", privileges)
                            .toString()
                    }
                    else -> """{"code":200}"""
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body(body.toResponseBody(jsonMediaType))
                    .build()
            })
            .build()

        val bridge = NeteaseBridge(httpClient = client)
        try {
            val res = bridge.handleRequest("/playlist/track/all", "id=1000&limit=1000&offset=0&cookie=MUSIC_U%3DuserA")

            assertEquals(200, res.statusCode)
            assertEquals(3, songDetailHits.get())
            val json = JSONObject(res.bodyJson)
            val songs = json.getJSONArray("songs")
            val privileges = json.getJSONArray("privileges")
            assertEquals(1000, songs.length())
            assertEquals(1000, privileges.length())
            assertEquals(1000, json.getInt("total"))
            assertFalse(json.getBoolean("hasMore"))
            assertEquals(1000, json.getInt("nextOffset"))
            // Exact original chunk order preserved even though chunk 0 finished strictly after chunks 1 & 2
            assertEquals(1L, songs.getJSONObject(0).getLong("id"))
            assertEquals(400L, songs.getJSONObject(399).getLong("id"))
            assertEquals(401L, songs.getJSONObject(400).getLong("id"))
            assertEquals(801L, songs.getJSONObject(800).getLong("id"))
            assertEquals(1000L, songs.getJSONObject(999).getLong("id"))
            assertEquals(1000L, privileges.getJSONObject(999).getLong("id"))
        } finally {
            repeat(3) { allThreeDispatched.countDown() }
            repeat(2) { laterChunksFinished.countDown() }
            bridge.close()
        }

        // Error in chunk 0 cancels remaining in-flight futures and returns the error response.
        val siblingEntered = CountDownLatch(1)
        val releaseSiblings = CountDownLatch(1)
        val siblingInterrupted = CountDownLatch(1)
        val errClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val url = req.url.toString()
                val (code, body) = when {
                    url.contains("/playlist/detail") -> {
                        val trackIds = JSONArray()
                        for (i in 1..900) trackIds.put(JSONObject().put("id", i.toLong()))
                        200 to JSONObject().put("code", 200).put("playlist", JSONObject().put("trackIds", trackIds)).toString()
                    }
                    url.contains("/song/detail") -> {
                        val firstId = decryptSongDetailIds(req).getJSONObject(0).getLong("id")
                        if (firstId == 1L) {
                            assertTrue("Expected sibling chunk to be in-flight before chunk 0 fails", siblingEntered.await(5, TimeUnit.SECONDS))
                            500 to """{"code":500,"msg":"chunk boom"}"""
                        } else {
                            siblingEntered.countDown()
                            try {
                                releaseSiblings.await(5, TimeUnit.SECONDS)
                            } catch (_: InterruptedException) {
                                siblingInterrupted.countDown()
                                throw IOException("Interrupted")
                            }
                            200 to """{"code":200,"songs":[],"privileges":[]}"""
                        }
                    }
                    else -> 200 to """{"code":200}"""
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(code)
                    .message(if (code == 200) "OK" else "ERR")
                    .body(body.toResponseBody(jsonMediaType))
                    .build()
            })
            .build()
        val errBridge = NeteaseBridge(httpClient = errClient)
        try {
            val errRes = errBridge.handleRequest("/playlist/track/all", "id=2000&limit=900&offset=0&cookie=MUSIC_U%3DuserA")
            assertEquals(500, errRes.statusCode)
            assertEquals(500, JSONObject(errRes.bodyJson).getInt("code"))
            assertTrue("Sibling chunk must be interrupted when chunk 0 fails", siblingInterrupted.await(5, TimeUnit.SECONDS))
        } finally {
            siblingEntered.countDown()
            releaseSiblings.countDown()
            errBridge.close()
        }
    }

    @Test
    fun songUrlV1ShortCircuitsDefinitiveTrialSkipsFailedXeapiAndEnforcesDeadline() {
        val keyResponseJson = buildEncryptedXeapiKeyResponse("v-trial-1")
        val xeapiHits = AtomicInteger(0)
        val eapiHits = AtomicInteger(0)

        val trialClient = mockClient { url, _, _ ->
            when {
                url.contains("/api/bsr/sk/get") -> 200 to keyResponseJson
                url.contains("/xeapi/song/enhance/player/url/v1") -> {
                    xeapiHits.incrementAndGet()
                    200 to """{"code":200,"data":[{"id":77,"url":"http://m8.music.126.net/trial.mp3","code":200,"freeTrialInfo":{"start":0,"end":30}}]}"""
                }
                url.contains("/eapi/song/enhance/player/url/v1") -> {
                    eapiHits.incrementAndGet()
                    200 to """{"code":200,"data":[{"id":77,"url":"http://m8.music.126.net/trial.mp3","code":200,"freeTrialInfo":{"start":0,"end":30}}]}"""
                }
                else -> 200 to """{"code":200}"""
            }
        }

        val trialBridge = NeteaseBridge(httpClient = trialClient)
        try {
            val res = trialBridge.handleRequest("/song/url/v1", "id=77&level=jymaster&https=true&cookie=MUSIC_U%3Dvip_free_user")

            assertEquals(200, res.statusCode)
            assertTrue(res.bodyJson.contains("https://m8.music.126.net/trial.mp3"))
            assertEquals("XEAPI should be probed once before short-circuit", 1, xeapiHits.get())
            assertEquals("EAPI should be probed once to confirm trial restriction", 1, eapiHits.get())
        } finally {
            trialBridge.close()
        }

        // After an XEAPI transport error, lower tiers skip XEAPI and go directly to EAPI.
        val xeapiFailHits = AtomicInteger(0)
        val eapiTierHits = AtomicInteger(0)
        val xeapiErrorClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val url = req.url.toString()
                if (url.contains("/api/bsr/sk/get") || url.contains("/xeapi/")) {
                    xeapiFailHits.incrementAndGet()
                    throw IOException("Simulated XEAPI transport timeout")
                }
                val body = if (url.contains("/eapi/song/enhance/player/url/v1")) {
                    val hit = eapiTierHits.incrementAndGet()
                    if (hit == 1) {
                        """{"code":200,"data":[{"id":88,"url":null,"code":404}]}"""
                    } else {
                        """{"code":200,"data":[{"id":88,"url":"http://m8.music.126.net/tier2.mp3","code":200}]}"""
                    }
                } else {
                    """{"code":200}"""
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body(body.toResponseBody(jsonMediaType))
                    .build()
            })
            .build()
        val xeapiErrorBridge = NeteaseBridge(httpClient = xeapiErrorClient)
        try {
            val res = xeapiErrorBridge.handleRequest("/song/url/v1", "id=88&level=jymaster&https=true&cookie=MUSIC_U%3DuserA")
            assertEquals(200, res.statusCode)
            assertTrue(res.bodyJson.contains("https://m8.music.126.net/tier2.mp3"))
            assertEquals("XEAPI must not be retried on lower levels after transport failure", 1, xeapiFailHits.get())
            assertEquals(2, eapiTierHits.get())
        } finally {
            xeapiErrorBridge.close()
        }

        // Total deadline bounds fallback loop so slow upstream cannot stall for 5 tiers (driven by virtual monotonic clock).
        val slowProbeHits = AtomicInteger(0)
        val nowNanos = AtomicLong(1_000_000_000L)
        val slowDeadlineClient = mockClient { url, _, _ ->
            when {
                url.contains("/api/bsr/sk/get") -> 500 to """{"code":500}"""
                url.contains("/eapi/song/enhance/player/url/v1") -> {
                    slowProbeHits.incrementAndGet()
                    nowNanos.addAndGet(TimeUnit.MILLISECONDS.toNanos(90L))
                    200 to """{"code":200,"data":[{"id":99,"url":null,"code":404}]}"""
                }
                else -> 200 to """{"code":200}"""
            }
        }
        val deadlineBridge = NeteaseBridge(
            httpClient = slowDeadlineClient,
            songUrlDeadlineMs = 150L,
            monotonicNanos = { nowNanos.get() },
        )
        try {
            deadlineBridge.handleRequest("/song/url/v1", "id=99&level=jymaster&cookie=MUSIC_U%3DuserA")
            assertEquals("Expected fallback loop to stop after 2 tiers once 150ms deadline is exhausted", 2, slowProbeHits.get())
        } finally {
            deadlineBridge.close()
        }
    }

    @Test
    fun songUrlV1EnforcesSharedDeadlineAcrossXeapi460KeyRefreshAndRetry() {
        val keyResponseJson = buildEncryptedXeapiKeyResponse("v-deadline-1")
        val keyHits = AtomicInteger(0)
        val xeapiHits = AtomicInteger(0)
        val eapiHits = AtomicInteger(0)
        val nowNanos = AtomicLong(1_000_000_000L)

        val slow460Client = mockClient { url, _, _ ->
            when {
                url.contains("/api/bsr/sk/get") -> {
                    keyHits.incrementAndGet()
                    nowNanos.addAndGet(TimeUnit.MILLISECONDS.toNanos(60L))
                    200 to keyResponseJson
                }
                url.contains("/xeapi/song/enhance/player/url/v1") -> {
                    xeapiHits.incrementAndGet()
                    nowNanos.addAndGet(TimeUnit.MILLISECONDS.toNanos(75L))
                    200 to """{"code":-460,"msg":"cheating"}"""
                }
                url.contains("/eapi/song/enhance/player/url/v1") -> {
                    eapiHits.incrementAndGet()
                    nowNanos.addAndGet(TimeUnit.MILLISECONDS.toNanos(75L))
                    200 to """{"code":200,"data":[{"id":100,"url":null,"code":404}]}"""
                }
                else -> 200 to """{"code":200}"""
            }
        }

        // Total budget 170ms: initial key (60ms) + first XEAPI -460 (75ms) = 135ms, forced key refresh (60ms)
        // exhausts budget (195ms >= 170ms) so recursive XEAPI retry and lower tiers must not run.
        val bridge = NeteaseBridge(
            httpClient = slow460Client,
            songUrlDeadlineMs = 170L,
            songUrlHedgeDelayMs = 10_000L,
            monotonicNanos = { nowNanos.get() },
        )
        try {
            bridge.handleRequest("/song/url/v1", "id=100&level=jymaster&cookie=MUSIC_U%3DuserA")

            assertEquals("Recursive XEAPI retry must be skipped once shared deadline is exhausted", 1, xeapiHits.get())
            assertTrue("Key exchange should run at most twice (initial + forced refresh), got ${keyHits.get()}", keyHits.get() <= 2)
            assertEquals("EAPI should not run after deadline exhaustion", 0, eapiHits.get())
        } finally {
            bridge.close()
        }
    }

    @Test
    fun songUrlV1CrossRequestXeapiCooldownSkipsProbesAndRecoversAfterExpiryOrAccountSwitch() {
        val keyResponseJson = buildEncryptedXeapiKeyResponse("v-cooldown-1")
        val nowMs = AtomicLong(10_000L)
        val xeapiHits = AtomicInteger(0)
        val eapiHits = AtomicInteger(0)
        var xeapiHealthy = false

        val client = mockClient { url, _, _ ->
            when {
                url.contains("/api/bsr/sk/get") -> 200 to keyResponseJson
                url.contains("/xeapi/song/enhance/player/url/v1") -> {
                    xeapiHits.incrementAndGet()
                    if (xeapiHealthy) {
                        200 to """{"code":200,"data":[{"id":105,"url":"http://m8.music.126.net/xeapi-recovered.mp3","code":200}]}"""
                    } else {
                        200 to """{"code":-460,"msg":"risk control"}"""
                    }
                }
                url.contains("/eapi/song/enhance/player/url/v1") -> {
                    val hit = eapiHits.incrementAndGet()
                    if (hit == 1) {
                        // First tier missing -> forces downgrade to second tier in Call 1
                        200 to """{"code":200,"data":[{"id":101,"url":null,"code":404}]}"""
                    } else {
                        200 to """{"code":200,"data":[{"id":101,"url":"http://m8.music.126.net/eapi-ok-$hit.mp3","code":200}]}"""
                    }
                }
                else -> 200 to """{"code":200}"""
            }
        }

        val bridge = NeteaseBridge(
            httpClient = client,
            xeapiCooldownMs = 5_000L,
            songUrlHedgeDelayMs = 500L,
            clockMs = { nowMs.get() },
        )
        try {
            // Call 1 (userA): XEAPI returns -460 (1 initial + 1 key-retry = 2 hits) -> triggers cooldown.
            // Lower tier in Call 1 must skip XEAPI and resolve via EAPI.
            val res1 = bridge.handleRequest("/song/url/v1", "id=101&level=jymaster&https=true&cookie=MUSIC_U%3DuserA")
            assertEquals(200, res1.statusCode)
            assertTrue(res1.bodyJson.contains("https://m8.music.126.net/eapi-ok-2.mp3"))
            assertEquals("XEAPI should only run on first tier before entering cooldown", 2, xeapiHits.get())
            assertEquals(2, eapiHits.get())

            // Call 2 (userA, still inside 5s cooldown): XEAPI must be skipped completely (0 new hits).
            nowMs.addAndGet(2_000L)
            val xeapiBeforeCall2 = xeapiHits.get()
            val res2 = bridge.handleRequest("/song/url/v1", "id=102&level=lossless&https=true&cookie=MUSIC_U%3DuserA")
            assertEquals(200, res2.statusCode)
            assertTrue(res2.bodyJson.contains("https://m8.music.126.net/eapi-ok-3.mp3"))
            assertEquals("Cooldown must suppress XEAPI on subsequent requests", xeapiBeforeCall2, xeapiHits.get())

            // Call 3 (userB): account switch resets cooldown, so XEAPI is probed again (still unhealthy -> re-enters cooldown).
            val xeapiBeforeUserB = xeapiHits.get()
            val res3 = bridge.handleRequest("/song/url/v1", "id=103&level=exhigh&https=true&cookie=MUSIC_U%3DuserB")
            assertEquals(200, res3.statusCode)
            assertTrue("Account switch should reset XEAPI cooldown", xeapiHits.get() > xeapiBeforeUserB)

            // Call 4 (userB, inside cooldown): skipped again.
            val xeapiBeforeCall4 = xeapiHits.get()
            bridge.handleRequest("/song/url/v1", "id=104&level=exhigh&https=true&cookie=MUSIC_U%3DuserB")
            assertEquals("UserB cooldown must suppress XEAPI", xeapiBeforeCall4, xeapiHits.get())

            // Advance past cooldown & make XEAPI healthy -> half-open probe succeeds and restores XEAPI.
            nowMs.addAndGet(6_000L)
            xeapiHealthy = true
            val res5 = bridge.handleRequest("/song/url/v1", "id=105&level=exhigh&https=true&cookie=MUSIC_U%3DuserB")
            assertEquals(200, res5.statusCode)
            assertTrue(res5.bodyJson.contains("https://m8.music.126.net/xeapi-recovered.mp3"))
            assertEquals("Half-open probe after cooldown expiry must probe XEAPI", xeapiBeforeCall4 + 1, xeapiHits.get())
        } finally {
            bridge.close()
        }
    }

    @Test
    fun songUrlV1StaggeredHedgingAvoidsAmplificationWhenFastAndCancelsSlowXeapiWhenEapiWins() {
        val keyResponseJson = buildEncryptedXeapiKeyResponse("v-hedge-1")

        // 1) Normal fast path: XEAPI finishes within hedge delay -> zero EAPI calls.
        val fastXeapiHits = AtomicInteger(0)
        val fastEapiHits = AtomicInteger(0)
        val fastClient = mockClient { url, _, _ ->
            when {
                url.contains("/api/bsr/sk/get") -> 200 to keyResponseJson
                url.contains("/xeapi/song/enhance/player/url/v1") -> {
                    fastXeapiHits.incrementAndGet()
                    200 to """{"code":200,"data":[{"id":201,"url":"http://m8.music.126.net/fast-xeapi.mp3","code":200}]}"""
                }
                url.contains("/eapi/song/enhance/player/url/v1") -> {
                    fastEapiHits.incrementAndGet()
                    200 to """{"code":200,"data":[{"id":201,"url":"http://m8.music.126.net/eapi-unused.mp3","code":200}]}"""
                }
                else -> 200 to """{"code":200}"""
            }
        }
        val fastBridge = NeteaseBridge(httpClient = fastClient, songUrlHedgeDelayMs = 200L)
        try {
            val res = fastBridge.handleRequest("/song/url/v1", "id=201&level=exhigh&https=true&cookie=MUSIC_U%3DuserA")
            assertEquals(200, res.statusCode)
            assertTrue(res.bodyJson.contains("https://m8.music.126.net/fast-xeapi.mp3"))
            assertEquals(1, fastXeapiHits.get())
            assertEquals("Fast XEAPI within hedge delay must not trigger EAPI", 0, fastEapiHits.get())
        } finally {
            fastBridge.close()
        }

        // 2) Slow XEAPI path: XEAPI stalls beyond hedge delay -> EAPI hedges concurrently, wins, and cancels slow XEAPI.
        val hedgeDelayMs = 40L
        val slowXeapiHits = AtomicInteger(0)
        val hedgeEapiHits = AtomicInteger(0)
        val xeapiStarted = CountDownLatch(1)
        val releaseSlowXeapi = CountDownLatch(1)
        val xeapiCancelled = CountDownLatch(1)
        val xeapiCompletedNormally = AtomicBoolean(false)

        val hedgeClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val url = req.url.toString()
                val body = when {
                    url.contains("/api/bsr/sk/get") -> keyResponseJson
                    url.contains("/xeapi/song/enhance/player/url/v1") -> {
                        slowXeapiHits.incrementAndGet()
                        xeapiStarted.countDown()
                        if (chain.call().isCanceled() || Thread.currentThread().isInterrupted) {
                            xeapiCancelled.countDown()
                            throw IOException("Canceled")
                        }
                        try {
                            releaseSlowXeapi.await(5, TimeUnit.SECONDS)
                        } catch (_: InterruptedException) {
                            xeapiCancelled.countDown()
                            throw IOException("Interrupted")
                        }
                        if (chain.call().isCanceled() || Thread.currentThread().isInterrupted) {
                            xeapiCancelled.countDown()
                            throw IOException("Canceled")
                        }
                        xeapiCompletedNormally.set(true)
                        """{"code":200,"data":[{"id":202,"url":"http://m8.music.126.net/slow-xeapi.mp3","code":200}]}"""
                    }
                    url.contains("/eapi/song/enhance/player/url/v1") -> {
                        hedgeEapiHits.incrementAndGet()
                        assertTrue("Expected slow XEAPI to be in flight before EAPI hedge", xeapiStarted.await(5, TimeUnit.SECONDS))
                        """{"code":200,"data":[{"id":202,"url":"http://m8.music.126.net/hedge-eapi.mp3","code":200}]}"""
                    }
                    else -> """{"code":200}"""
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body(body.toResponseBody(jsonMediaType))
                    .build()
            })
            .build()

        val hedgeBridge = NeteaseBridge(
            httpClient = hedgeClient,
            songUrlDeadlineMs = 3_000L,
            songUrlHedgeDelayMs = hedgeDelayMs,
        )
        try {
            val res = hedgeBridge.handleRequest("/song/url/v1", "id=202&level=exhigh&https=true&cookie=MUSIC_U%3DuserA")

            assertEquals(200, res.statusCode)
            assertTrue("Expected EAPI hedge to win with playable HTTPS URL", res.bodyJson.contains("https://m8.music.126.net/hedge-eapi.mp3"))
            assertEquals(1, slowXeapiHits.get())
            assertEquals(1, hedgeEapiHits.get())
            assertTrue("Slow XEAPI call must be cancelled once EAPI wins", xeapiCancelled.await(2, TimeUnit.SECONDS))
            assertFalse("Slow XEAPI must not finish normally before EAPI hedge wins", xeapiCompletedNormally.get())
        } finally {
            releaseSlowXeapi.countDown()
            hedgeBridge.close()
        }
    }

    @Test
    fun emptyQueryCookieStripsStaleWebViewAuthTokensWhileKeepingAuxiliaryCookies() {
        val seenCookies = ArrayList<Pair<String, String>>()
        val client = mockClient { url, cookie, _ ->
            seenCookies.add(url to cookie)
            200 to """{"code":301,"msg":"需要登录"}"""
        }
        val bridge = NeteaseBridge(httpClient = client)
        try {
            val staleWebViewCookie = "MUSIC_U=stale_webview_user; MUSIC_A=stale_webview_anon; __csrf=keep_csrf; NMTID=keep_nmtid"

            val loginStatusRes = bridge.handleRequest("/login/status", "timestamp=1", extraCookieHeader = staleWebViewCookie)
            val userAccountRes = bridge.handleRequest("/user/account", null, extraCookieHeader = staleWebViewCookie)
            val logoutRes = bridge.handleRequest("/logout", null, extraCookieHeader = staleWebViewCookie)

            assertEquals(301, JSONObject(loginStatusRes.bodyJson).getInt("code"))
            assertEquals(301, JSONObject(userAccountRes.bodyJson).getInt("code"))
            assertEquals(301, JSONObject(logoutRes.bodyJson).getInt("code"))
            assertEquals(3, seenCookies.size)

            for ((url, cookie) in seenCookies) {
                assertFalse("MUSIC_U must be stripped from $url", cookie.contains("MUSIC_U="))
                assertFalse("MUSIC_A must be stripped from $url", cookie.contains("MUSIC_A="))
                assertFalse("Stale user token must not leak to $url", cookie.contains("stale_webview_user"))
                assertFalse("Stale anon token must not leak to $url", cookie.contains("stale_webview_anon"))
                assertTrue("Auxiliary __csrf cookie must be preserved on $url", cookie.contains("__csrf=keep_csrf"))
            }
        } finally {
            bridge.close()
        }
    }

    @Test
    fun anonymousWeapiAndEapiAuthRefusalClearsCachedAnonTokenAndInvalidatesBridgeCache() {
        val keyResponseJson = buildEncryptedXeapiKeyResponse("v-anon-refusal")
        val seenAlbumCookies = ArrayList<String>()
        val seenPlaylistCookies = ArrayList<String>()
        val albumHits = AtomicInteger(0)
        val failNextAlbum = AtomicBoolean(false)
        val failNextPlaylist = AtomicBoolean(false)
        val anonIssueCount = AtomicInteger(0)

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val url = req.url.toString()
                val cookie = req.header("Cookie") ?: ""
                val builder = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                val body = when {
                    url.contains("/api/bsr/sk/get") -> keyResponseJson
                    url.contains("/xeapi/register/anonimous") -> {
                        val seq = anonIssueCount.incrementAndGet()
                        builder.addHeader("Set-Cookie", "MUSIC_A=anon_token_v$seq; Path=/")
                        """{"code":200,"userId":9000$seq}"""
                    }
                    url.contains("/weapi/v1/album/") -> {
                        seenAlbumCookies.add(cookie)
                        albumHits.incrementAndGet()
                        if (failNextAlbum.compareAndSet(true, false)) """{"code":301,"msg":"需要登录"}"""
                        else """{"code":200,"album":{"id":42,"name":"Anon Album"}}"""
                    }
                    url.contains("/eapi/v6/playlist/detail") -> {
                        seenPlaylistCookies.add(cookie)
                        if (failNextPlaylist.compareAndSet(true, false)) """{"code":403,"msg":"无权限"}"""
                        else """{"code":200,"playlist":{"id":77,"trackIds":[]}}"""
                    }
                    else -> """{"code":200}"""
                }
                builder.body(body.toResponseBody(jsonMediaType)).build()
            })
            .build()

        val bridge = NeteaseBridge(httpClient = client)
        try {
            assertEquals(200, JSONObject(bridge.handleRequest("/register/anonimous", null).bodyJson).getInt("code"))
            assertEquals(200, JSONObject(bridge.handleRequest("/album", "id=42").bodyJson).getInt("code"))
            assertEquals(1, albumHits.get())
            assertTrue(seenAlbumCookies.last().contains("MUSIC_A=anon_token_v1"))

            // Cached hit before refusal does not call upstream.
            assertEquals(200, JSONObject(bridge.handleRequest("/album", "id=42").bodyJson).getInt("code"))
            assertEquals(1, albumHits.get())

            // WEAPI 301 clears cachedAnonToken and invalidates anon cache.
            failNextAlbum.set(true)
            assertEquals(301, JSONObject(bridge.handleRequest("/album", "id=42&refresh=true").bodyJson).getInt("code"))
            assertEquals(200, JSONObject(bridge.handleRequest("/album", "id=42").bodyJson).getInt("code"))
            assertEquals("Expected anon cache entry to be invalidated after 301 refusal", 3, albumHits.get())
            assertFalse("Stale anon_token_v1 must not be injected after WEAPI 301", seenAlbumCookies.last().contains("anon_token_v1"))

            // Re-register anon token v2, then EAPI 403 clears cachedAnonToken.
            bridge.handleRequest("/register/anonimous", null)
            failNextPlaylist.set(true)
            assertEquals(403, JSONObject(bridge.handleRequest("/playlist/detail", "id=77").bodyJson).getInt("code"))
            assertTrue(seenPlaylistCookies.last().contains("MUSIC_A=anon_token_v2"))

            bridge.handleRequest("/playlist/detail", "id=77")
            assertFalse("Stale anon_token_v2 must not be injected after EAPI 403", seenPlaylistCookies.last().contains("anon_token_v2"))
        } finally {
            bridge.close()
        }
    }

    @Test
    fun anonymousSongUrlProbeAuthRefusalClearsCachedAnonToken() {
        val keyResponseJson = buildEncryptedXeapiKeyResponse("v-song-url-refusal")
        val seenSongUrlCookies = ArrayList<String>()
        val seenAlbumCookies = ArrayList<String>()
        val failNextSongUrl = AtomicBoolean(true)

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val url = req.url.toString()
                val cookie = req.header("Cookie") ?: ""
                val builder = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                val body = when {
                    url.contains("/api/bsr/sk/get") -> keyResponseJson
                    url.contains("/xeapi/register/anonimous") -> {
                        builder.addHeader("Set-Cookie", "MUSIC_A=anon_song_url_token; Path=/")
                        """{"code":200,"userId":90099}"""
                    }
                    url.contains("/xeapi/song/enhance/player/url/v1") || url.contains("/eapi/song/enhance/player/url/v1") -> {
                        seenSongUrlCookies.add(cookie)
                        if (failNextSongUrl.compareAndSet(true, false)) """{"code":401,"msg":"token expired"}"""
                        else """{"code":200,"data":[{"id":101,"url":"http://m8.music.126.net/ok.mp3","code":200}]}"""
                    }
                    url.contains("/weapi/v1/album/") -> {
                        seenAlbumCookies.add(cookie)
                        """{"code":200,"album":{"id":42,"name":"Anon Album"}}"""
                    }
                    else -> """{"code":200}"""
                }
                builder.body(body.toResponseBody(jsonMediaType)).build()
            })
            .build()

        val bridge = NeteaseBridge(httpClient = client)
        try {
            bridge.handleRequest("/register/anonimous", null)
            val songUrlRefused = bridge.handleRequest("/song/url/v1", "id=101&level=exhigh")
            assertEquals(401, JSONObject(songUrlRefused.bodyJson).getInt("code"))
            assertTrue(seenSongUrlCookies.last().contains("MUSIC_A=anon_song_url_token"))

            bridge.handleRequest("/album", "id=42&refresh=true")
            assertFalse(
                "Stale anon_song_url_token must not be injected after song/url/v1 401",
                seenAlbumCookies.last().contains("anon_song_url_token"),
            )
        } finally {
            bridge.close()
        }
    }
}
