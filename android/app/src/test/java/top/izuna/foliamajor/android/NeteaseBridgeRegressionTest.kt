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
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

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
}
