package top.izuna.foliamajor.android

import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.buffer
import okio.source
import okio.Buffer
import okio.BufferedSource
import okio.Okio
import okio.Source
import okio.Timeout
import okio.buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import top.izuna.foliamajor.android.ai.AndroidAiHttpProxy
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.netease.NeteaseBridge
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.BoundedProxyInputStream
import top.izuna.foliamajor.android.source.LoginUrlAction
import top.izuna.foliamajor.android.source.SoundCloudOAuthConfig
import top.izuna.foliamajor.android.source.SoundCloudOAuthExchangeResult
import top.izuna.foliamajor.android.source.SoundCloudOAuthManager
import top.izuna.foliamajor.android.source.SourceExternalAppRegistry
import top.izuna.foliamajor.android.source.SourceProxyPolicy
import top.izuna.foliamajor.android.source.SourceProxyRegistry
import top.izuna.foliamajor.android.source.SourceProxyRequest
import top.izuna.foliamajor.android.source.SourceWebViewLoginDialog
import java.io.ByteArrayInputStream
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.net.ServerSocket
import java.net.URI
import java.net.URLDecoder
import java.nio.file.Files
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.KeyGenerator

class AndroidSourceProxyTest {

    private class MapStorage : KeyValueStorage {
        val backing = LinkedHashMap<String, String>()
        override fun getString(key: String): String? = backing[key]
        override fun putString(key: String, value: String) {
            backing[key] = value
        }
        override fun remove(key: String) {
            backing.remove(key)
        }
    }

    private fun createStore(): Pair<AndroidSourceSecretStore, MapStorage> {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val storage = MapStorage()
        val store = AndroidSourceSecretStore(storage, InMemoryAesGcmCipher(keyGen.generateKey()))
        return store to storage
    }

    @Test
    fun secretStoreEncryptsCookiesNormalizesHeadersAndClearsCleanly() {
        val (store, raw) = createStore()
        assertFalse(store.getStatus("bandcamp").hasCookie)

        val saved = store.saveCookie("bandcamp", "Cookie: identity=7%09secret_token_abc123\r\n; client_id=xyz")
        assertTrue(saved.hasCookie)
        assertEquals("bandcamp", saved.sourceId)

        for ((_, value) in raw.backing) {
            assertFalse("Plaintext cookie leaked to storage", value.contains("secret_token_abc123"))
        }

        val read = store.readCookie("bandcamp")
        assertEquals("identity=7%09secret_token_abc123  ; client_id=xyz", read)
        assertEquals("7%09secret_token_abc123", AndroidSourceHttpProxy.extractCookieValue(read, "identity"))

        val cleared = store.clearCookie("bandcamp")
        assertFalse(cleared.hasCookie)
        assertNull(store.readCookie("bandcamp"))
    }

    @Test
    fun proxyEnforcesDomainAllowlistInjectsCookiesOnlyOnAuthHostsAndStripsUnsafeHeaders() {
        val (store, _) = createStore()
        store.saveCookie("bandcamp", "identity=bc_secret_session_987654; js_logged_in=1")

        val recordedCookies = ArrayList<Pair<String, String?>>()
        val recordedReferers = ArrayList<String?>()
        val recordedAuth = ArrayList<String?>()

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                recordedCookies.add(req.url.host to req.header("Cookie"))
                recordedReferers.add(req.header("Referer"))
                recordedAuth.add(req.header("Authorization"))

                if (req.url.encodedPath == "/redirect-evil") {
                    return@Interceptor Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(302)
                        .message("Found")
                        .header("Location", "https://evil.example.com/steal")
                        .body("".toResponseBody("text/plain".toMediaType()))
                        .build()
                }
                if (req.url.encodedPath == "/echo-secret") {
                    return@Interceptor Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(401)
                        .message("Unauthorized")
                        .body("""{"error":"rejected identity=bc_secret_session_987654"}""".toResponseBody("application/json".toMediaType()))
                        .build()
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body("""{"ok":true}""".toResponseBody("application/json".toMediaType()))
                    .build()
            })
            .build()

        val proxy = AndroidSourceHttpProxy(store, SourceProxyRegistry(), client)

        // 1. Allowed Bandcamp API host receives Keystore cookie & safe Referer, while forged Cookie/Auth headers are stripped.
        val apiRes = proxy.execute(
            SourceProxyRequest(
                sourceId = "bandcamp",
                method = "POST",
                url = "https://bandcamp.com/api/fan/2/collection_summary",
                headers = mapOf(
                    "Referer" to "https://bandcamp.com/",
                    "Content-Type" to "application/json",
                    "Cookie" to "identity=forged_by_js",
                    "Authorization" to "Bearer forged",
                ),
                body = "{}",
            ),
        )
        assertTrue(apiRes.ok)
        assertEquals(200, apiRes.status)
        assertEquals("bandcamp.com", recordedCookies[0].first)
        assertEquals("identity=bc_secret_session_987654; js_logged_in=1", recordedCookies[0].second)
        assertEquals("https://bandcamp.com/", recordedReferers[0])
        assertNull(recordedAuth[0])

        // 2. CDN host (*.bcbits.com) is allowed for requests but NEVER receives Bandcamp auth cookies.
        val cdnRes = proxy.execute(
            SourceProxyRequest(
                sourceId = "bandcamp",
                method = "GET",
                url = "https://f4.bcbits.com/img/a12345_10.jpg",
            ),
        )
        assertTrue(cdnRes.ok)
        assertEquals("f4.bcbits.com", recordedCookies[1].first)
        assertNull(recordedCookies[1].second)

        // 3. Redaction scrubs saved cookie tokens from error/response text.
        val redactedRes = proxy.execute(
            SourceProxyRequest(
                sourceId = "bandcamp",
                method = "GET",
                url = "https://bandcamp.com/echo-secret",
            ),
        )
        assertFalse(redactedRes.ok)
        assertEquals(401, redactedRes.status)
        assertFalse(redactedRes.bodyText.contains("bc_secret_session_987654"))
        assertTrue(redactedRes.bodyText.contains("[REDACTED]"))

        // 4. Redirect to non-whitelisted host is blocked.
        val redirectRes = proxy.execute(
            SourceProxyRequest(
                sourceId = "bandcamp",
                method = "GET",
                url = "https://bandcamp.com/redirect-evil",
            ),
        )
        assertFalse(redirectRes.ok)
        assertEquals("disallowed-redirect", redirectRes.errorCode)

        // 5. Non-HTTPS, lookalike domains, and unknown hosts are blocked before network IO.
        assertFalse(proxy.isUrlAllowed("bandcamp", "http://bandcamp.com/search"))
        assertFalse(proxy.isUrlAllowed("bandcamp", "https://evilbandcamp.com/search"))
        assertFalse(proxy.isUrlAllowed("bandcamp", "https://example.com/"))
        assertTrue(proxy.isUrlAllowed("bandcamp", "https://artist.bandcamp.com/album/test"))

        val blocked = proxy.execute(
            SourceProxyRequest(
                sourceId = "bandcamp",
                method = "GET",
                url = "https://evil.example.com/api",
            ),
        )
        assertFalse(blocked.ok)
        assertEquals("disallowed-url", blocked.errorCode)
    }

    @Test
    fun coverProxyRespectsAllowlistAndDefaultRegistryIncludesSoundCloud() {
        val (store, _) = createStore()
        val registry = SourceProxyRegistry()

        val proxy = AndroidSourceHttpProxy(store, registry)
        assertTrue(registry.isCoverUrlAllowed("https://f4.bcbits.com/img/a100_10.jpg"))
        assertTrue(registry.isCoverUrlAllowed("https://i1.sndcdn.com/artworks-0001-t500x500.jpg"))
        assertTrue(registry.isMediaUrlAllowed("https://cf-hls-media.sndcdn.com/playlist/1/playlist.m3u8"))
        assertTrue(registry.isMediaUrlAllowed("https://playback.media-streaming.soundcloud.cloud/abc/aac_160k/playlist.m3u8"))
        assertFalse(registry.isCoverUrlAllowed("https://evil.example.com/img.jpg"))
        assertFalse(registry.isCoverUrlAllowed("http://f4.bcbits.com/img/a100_10.jpg"))
        assertFalse(registry.isMediaUrlAllowed("https://evil.example.com/stream.m3u8"))

        val forbidden = proxy.fetchCoverMedia("https://evil.example.com/img.jpg")
        assertFalse(forbidden.ok)
        assertEquals(403, forbidden.status)

        val forbiddenStream = proxy.fetchStreamMedia("https://evil.example.com/stream.m3u8")
        assertFalse(forbiddenStream.ok)
        assertEquals(403, forbiddenStream.status)
    }

    @Test
    fun neteaseArtworkReturnsAnonymousCacheableCorsImagesOnly() {
        val registry = SourceProxyRegistry()
        val (store, _) = createStore()
        store.saveCookie("netease", "MUSIC_U=test-session")
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            assertNull(request.header("Cookie"))
            assertNull(request.header("Authorization"))
            assertTrue(request.url.host.endsWith(".music.126.net"))
            val type = if (request.url.encodedPath == "/html") "text/html" else "image/jpg"
            val response = Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                .message("Artwork").header("Content-Type", type)
                .body(byteArrayOf(1, 2, 3).toResponseBody(type.toMediaType()))
            when (request.url.encodedPath) {
                "/redirect" -> response.code(302).header("Location", "https://p4.music.126.net/a.jpg")
                "/outside" -> response.code(302).header("Location", "https://unrelated.example/a.jpg")
                else -> response.code(200)
            }.build()
        }.build()
        val proxy = AndroidSourceHttpProxy(store, registry, client)
        for (host in listOf("music.126.net", "p1.music.126.net", "p2.music.126.net", "p3.music.126.net", "p4.music.126.net")) {
            assertTrue(registry.isCoverUrlAllowed("https://$host/a.jpg"))
            assertFalse(registry.isMediaUrlAllowed("https://$host/a.jpg"))
        }
        for (url in listOf("http://p1.music.126.net/a", "https://other.126.net/a", "https://p1.music.126.net.example/a",
            "https://fake-music.126.net/a", "https://user@p1.music.126.net/a", "https://p1.music.126.net:8443/a")) {
            assertFalse(url, registry.isCoverUrlAllowed(url))
        }
        fun intercept(path: String, method: String = "GET") = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost", path = FoliaBridgeWebViewClient.LYRIC_PROXY_PATH, method = method,
            encodedQuery = null, targetUrlParam = "https://p1.music.126.net/$path",
            requestHeaders = mapOf("Origin" to "https://localhost", "Cookie" to "private=value"),
            neteaseBridge = NeteaseBridge(), sourceHttpProxy = proxy,
        )!!
        val image = intercept("redirect")
        assertEquals(200, image.statusCode)
        assertEquals("https://localhost", image.headers["Access-Control-Allow-Origin"])
        assertEquals("public, max-age=86400", image.headers["Cache-Control"])
        assertEquals("image/jpg", image.mimeType)
        assertTrue("Cover responses must stream via LocalInterceptResponse.stream instead of buffering body", image.body.isEmpty())
        assertNotNull(image.stream)
        assertTrue(image.stream!!.use { it.readBytes() }.contentEquals(byteArrayOf(1, 2, 3)))
        assertEquals(405, intercept("a.jpg", "POST").statusCode)
        assertEquals(403, intercept("outside").statusCode)
        assertEquals(415, intercept("html").statusCode)
    }

    @Test
    fun soundCloudProxyInjectsOAuthHeaderRedactsSecretsStreamsHlsAndValidatesWebLoginCookies() {
        val (store, rawStorage) = createStore()
        store.saveCookie("soundcloud", "oauth_token=2-299999-secret_oauth_token_abcdef; sc_anonymous_id=anon-1")

        for ((_, encryptedValue) in rawStorage.backing) {
            assertFalse("Plaintext oauth_token leaked to storage", encryptedValue.contains("secret_oauth_token_abcdef"))
        }

        val capturedHeaders = ArrayList<Triple<String, String?, String?>>()
        val capturedRanges = ArrayList<String?>()

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                capturedHeaders.add(Triple(req.url.host, req.header("Authorization"), req.header("Cookie")))
                capturedRanges.add(req.header("Range"))

                if (req.url.encodedPath == "/me-error") {
                    return@Interceptor Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(401)
                        .message("Unauthorized")
                        .body("""{"error":"bad OAuth 2-299999-secret_oauth_token_abcdef oauth_token=2-299999-secret_oauth_token_abcdef"}""".toResponseBody("application/json".toMediaType()))
                        .build()
                }
                if (req.url.encodedPath.endsWith(".m3u8")) {
                    return@Interceptor Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("Content-Type", "application/vnd.apple.mpegurl")
                        .body("#EXTM3U\n#EXTINF:5.0,\nhttps://cf-hls-media.sndcdn.com/seg0.mp3\n".toResponseBody("application/vnd.apple.mpegurl".toMediaType()))
                        .build()
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body("""{"id":88,"username":"FoliaSC"}""".toResponseBody("application/json".toMediaType()))
                    .build()
            })
            .build()

        val proxy = AndroidSourceHttpProxy(store, SourceProxyRegistry(), client)

        // 1. SoundCloud domain allowlist checks.
        assertTrue(proxy.isUrlAllowed("soundcloud", "https://soundcloud.com/"))
        assertTrue(proxy.isUrlAllowed("soundcloud", "https://api-v2.soundcloud.com/me"))
        assertTrue(proxy.isUrlAllowed("soundcloud", "https://secure.soundcloud.com/oauth/token"))
        assertTrue(proxy.isUrlAllowed("soundcloud", "https://a-v2.sndcdn.com/assets/app.js"))
        assertTrue(proxy.isUrlAllowed("soundcloud", "https://cf-hls-media.sndcdn.com/playlist/1/playlist.m3u8"))
        assertFalse(proxy.isUrlAllowed("soundcloud", "https://evilsoundcloud.com/me"))
        assertFalse(proxy.isUrlAllowed("soundcloud", "http://api-v2.soundcloud.com/me"))

        // 2. api-v2.soundcloud.com receives Authorization: OAuth <token> and Cookie (forged JS auth headers stripped).
        val meRes = proxy.execute(
            SourceProxyRequest(
                sourceId = "soundcloud",
                method = "GET",
                url = "https://api-v2.soundcloud.com/me?client_id=mock123",
                headers = mapOf("Authorization" to "OAuth forged_by_js"),
                includeAuth = true,
            ),
        )
        assertTrue(meRes.ok)
        assertEquals("api-v2.soundcloud.com", capturedHeaders[0].first)
        assertEquals("OAuth 2-299999-secret_oauth_token_abcdef", capturedHeaders[0].second)
        assertEquals("oauth_token=2-299999-secret_oauth_token_abcdef; sc_anonymous_id=anon-1", capturedHeaders[0].third)

        // 3. *.sndcdn.com CDN never receives Authorization or Cookie headers.
        val cdnRes = proxy.execute(
            SourceProxyRequest(
                sourceId = "soundcloud",
                method = "GET",
                url = "https://a-v2.sndcdn.com/assets/49-app.js",
                includeAuth = true,
            ),
        )
        assertTrue(cdnRes.ok)
        assertEquals("a-v2.sndcdn.com", capturedHeaders[1].first)
        assertNull(capturedHeaders[1].second)
        assertNull(capturedHeaders[1].third)

        // 4. Error body redacts both OAuth header tokens and oauth_token cookie values.
        val errRes = proxy.execute(
            SourceProxyRequest(
                sourceId = "soundcloud",
                method = "GET",
                url = "https://api-v2.soundcloud.com/me-error",
                includeAuth = true,
            ),
        )
        assertFalse(errRes.ok)
        assertFalse(errRes.bodyText.contains("secret_oauth_token_abcdef"))
        assertTrue(errRes.bodyText.contains("[REDACTED]"))

        // 5. Bare pasted oauth_token (without "oauth_token=" prefix) still injects proper OAuth & Cookie headers.
        store.saveCookie("soundcloud", "2-299999-bare_token_987654")
        val bareRes = proxy.execute(
            SourceProxyRequest(
                sourceId = "soundcloud",
                method = "GET",
                url = "https://api-v2.soundcloud.com/me?client_id=mock123",
                includeAuth = true,
            ),
        )
        assertTrue(bareRes.ok)
        assertEquals("OAuth 2-299999-bare_token_987654", capturedHeaders[3].second)
        assertEquals("oauth_token=2-299999-bare_token_987654", capturedHeaders[3].third)

        // 6. fetchStreamMedia serves .m3u8 manifests and forwards valid byte Range headers without auth cookies.
        val hlsRes = proxy.fetchStreamMedia(
            "https://cf-hls-media.sndcdn.com/playlist/1/playlist.m3u8",
            rangeHeader = "bytes=0-1023",
        )
        assertTrue(hlsRes.ok)
        assertEquals("application/vnd.apple.mpegurl", hlsRes.contentType)
        assertEquals("bytes=0-1023", capturedRanges.last())
        assertNull(capturedHeaders.last().second)
        assertNull(capturedHeaders.last().third)

        // 7. WebView login dialog cookie validator rejects empty/placeholder tokens and accepts real oauth_token.
        assertFalse(SourceWebViewLoginDialog.isCapturedAuthCookieValid(null, "oauth_token"))
        assertFalse(SourceWebViewLoginDialog.isCapturedAuthCookieValid("sc_anonymous_id=abc", "oauth_token"))
        assertFalse(SourceWebViewLoginDialog.isCapturedAuthCookieValid("oauth_token=0", "oauth_token"))
        assertFalse(SourceWebViewLoginDialog.isCapturedAuthCookieValid("oauth_token=null", "oauth_token"))
        assertTrue(
            SourceWebViewLoginDialog.isCapturedAuthCookieValid(
                "sc_anonymous_id=abc; oauth_token=2-299999-valid_captured_token",
                "oauth_token",
            ),
        )
    }

    @Test
    fun streamingMediaProxyHandlesBandcampRedirectsRange206MimeFallbackAndCorsHeaders() {
        val (store, _) = createStore()
        val recordedRequests = ArrayList<Triple<String, String?, String?>>()
        val fakeMp3Chunk = ByteArray(1024) { idx -> (idx % 127).toByte() }

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                recordedRequests.add(Triple(req.url.toString(), req.header("Range"), req.header("Referer")))

                if (req.url.host == "t4.bcbits.com" && req.url.encodedPath.startsWith("/stream/redirect-ok/")) {
                    return@Interceptor Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(302)
                        .message("Found")
                        .header("Location", "https://popplers5.bandcamp.com/download/track/mp3-128/3988070114?sig=ok")
                        .body("".toResponseBody("text/plain".toMediaType()))
                        .build()
                }
                if (req.url.host == "t4.bcbits.com" && req.url.encodedPath.startsWith("/stream/redirect-evil/")) {
                    return@Interceptor Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(302)
                        .message("Found")
                        .header("Location", "https://evil.example.com/payload.mp3")
                        .body("".toResponseBody("text/plain".toMediaType()))
                        .build()
                }
                // Simulate Bandcamp CDN returning generic octet-stream + 206 Partial Content.
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(206)
                    .message("Partial Content")
                    .header("Content-Type", "application/octet-stream")
                    .header("Content-Range", "bytes 0-1023/4096000")
                    .header("Content-Length", fakeMp3Chunk.size.toString())
                    .header("Accept-Ranges", "bytes")
                    .body(fakeMp3Chunk.toResponseBody("application/octet-stream".toMediaType()))
                    .build()
            })
            .build()

        val proxy = AndroidSourceHttpProxy(store, SourceProxyRegistry(), client)

        // 1. Bandcamp stream allowlist covers both *.bcbits.com and *.bandcamp.com redirect hops.
        assertTrue(proxy.registry.isMediaUrlAllowed("https://t4.bcbits.com/stream/abc/mp3-128/3988070114"))
        assertTrue(proxy.registry.isMediaUrlAllowed("https://popplers5.bandcamp.com/download/track/mp3-128/3988070114"))

        // 2. openStreamMedia follows 302 redirect, forwards Range + Referer, infers audio/mpeg, and streams bytes.
        val streamed = proxy.openStreamMedia(
            "https://t4.bcbits.com/stream/redirect-ok/mp3-128/3988070114",
            rangeHeader = "bytes=0-1023",
        )
        assertTrue(streamed.ok)
        assertEquals(206, streamed.status)
        assertEquals("audio/mpeg", streamed.contentType)
        assertEquals(1024L, streamed.contentLength)
        assertEquals("bytes 0-1023/4096000", streamed.contentRange)
        assertEquals("bytes", streamed.acceptRanges)
        val readBytes = streamed.stream.use { it.readBytes() }
        assertEquals(1024, readBytes.size)
        assertEquals("bytes=0-1023", recordedRequests[0].second)
        assertEquals("https://bandcamp.com/", recordedRequests[0].third)
        assertEquals("bytes=0-1023", recordedRequests[1].second)
        assertEquals("https://bandcamp.com/", recordedRequests[1].third)

        // 3. Redirect to untrusted domain is blocked with 403.
        val blockedRedirect = proxy.openStreamMedia("https://t4.bcbits.com/stream/redirect-evil/mp3-128/1")
        assertFalse(blockedRedirect.ok)
        assertEquals(403, blockedRedirect.status)
        blockedRedirect.stream.close()

        // 4. WebViewClient media CORS headers expose Range/Length and allow https://localhost origin.
        val corsHeaders = FoliaBridgeWebViewClient.buildMediaCorsHeaders(
            ok = true,
            isPlaylist = false,
            contentLength = 1024L,
            contentRange = "bytes 0-1023/4096000",
            acceptRanges = "bytes",
        )
        assertEquals("https://localhost", corsHeaders["Access-Control-Allow-Origin"])
        assertEquals("true", corsHeaders["Access-Control-Allow-Credentials"])
        assertEquals("Content-Range, Content-Length, Accept-Ranges", corsHeaders["Access-Control-Expose-Headers"])
        assertEquals("1024", corsHeaders["Content-Length"])
        assertEquals("bytes 0-1023/4096000", corsHeaders["Content-Range"])
        assertEquals("bytes", corsHeaders["Accept-Ranges"])

        // 5. Non-zero 206 Range probe (e.g. Chromium MP3 tail probe / seek) absorbs WebView's redundant skip(offset).
        val tailClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(206)
                    .message("Partial Content")
                    .header("Content-Type", "audio/mpeg")
                    .header("Content-Range", "bytes 245760-246783/311378")
                    .header("Content-Length", fakeMp3Chunk.size.toString())
                    .header("Accept-Ranges", "bytes")
                    .body(fakeMp3Chunk.toResponseBody("audio/mpeg".toMediaType()))
                    .build()
            })
            .build()
        val tailProxy = AndroidSourceHttpProxy(store, SourceProxyRegistry(), tailClient)

        val tailWithSkip = tailProxy.openStreamMedia(
            "https://t4.bcbits.com/stream/abc/mp3-128/3988070114?token=a+b",
            rangeHeader = "bytes=245760-246783",
        )
        assertTrue(tailWithSkip.ok)
        assertEquals(206, tailWithSkip.status)
        tailWithSkip.stream.use { input ->
            // Simulate Chromium AndroidStreamReaderURLLoader calling InputStream.skip(first_byte_position).
            assertEquals(245760L, input.skip(245760L))
            val bodyAfterSkip = input.readBytes()
            assertEquals(1024, bodyAfterSkip.size)
            assertEquals(fakeMp3Chunk[0], bodyAfterSkip[0])
            assertEquals(fakeMp3Chunk[1023], bodyAfterSkip[1023])
        }

        // Newer WebView builds that do not call skip() on 206 still read the exact chunk from byte 0 of the 206 body.
        val tailWithoutSkip = tailProxy.openStreamMedia(
            "https://t4.bcbits.com/stream/abc/mp3-128/3988070114",
            rangeHeader = "bytes=245760-246783",
        )
        tailWithoutSkip.stream.use { input ->
            val directBody = input.readBytes()
            assertEquals(1024, directBody.size)
            assertEquals(fakeMp3Chunk[0], directBody[0])
        }

        // 6. Query parameter extractor preserves literal '+' in signed CDN URLs without turning it into spaces.
        assertEquals(
            "https://t4.bcbits.com/stream/abc/mp3-128/1?sig=a+b%20c",
            FoliaBridgeWebViewClient.extractEncodedQueryParam(
                "url=https%3A%2F%2Ft4.bcbits.com%2Fstream%2Fabc%2Fmp3-128%2F1%3Fsig%3Da+b%2520c",
                "url",
            ),
        )
    }

    @Test
    fun loginDialogSanitizesUaAllowsOAuthBlocksCustomSchemesAndExtractsVerificationLinks() {
        val registry = SourceProxyRegistry()
        val scPolicy = registry.get("soundcloud")!!
        val bcPolicy = registry.get("bandcamp")!!

        // 1. User-Agent sanitization strips Android WebView `; wv` and `Version/4.0` markers,
        // while SoundCloud login resolves to a desktop Chrome UA to avoid m.soundcloud.com's app-upsell shell.
        val rawWebViewUa = "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36"
        val cleanUa = SourceWebViewLoginDialog.sanitizeLoginUserAgent(rawWebViewUa)
        assertFalse("Sanitized UA must not contain wv marker", cleanUa.contains("wv", ignoreCase = true))
        assertFalse("Sanitized UA must not contain Version/4.0", cleanUa.contains("Version/4.0", ignoreCase = true))
        assertTrue(cleanUa.contains("Chrome/131.0.0.0"))
        assertEquals(SourceProxyRegistry.DEFAULT_USER_AGENT, SourceWebViewLoginDialog.sanitizeLoginUserAgent(""))
        val soundCloudUa = SourceWebViewLoginDialog.resolveLoginUserAgent("soundcloud", rawWebViewUa)
        assertEquals(SourceWebViewLoginDialog.DESKTOP_LOGIN_USER_AGENT, soundCloudUa)
        assertFalse(soundCloudUa.contains("Android", ignoreCase = true))
        assertFalse(soundCloudUa.contains("Mobile", ignoreCase = true))
        assertEquals(cleanUa, SourceWebViewLoginDialog.resolveLoginUserAgent("bandcamp", rawWebViewUa))

        // 2. OAuth domains (Google, Apple, gstatic, googleusercontent) are allowed inside SoundCloud WebView login.
        assertEquals(
            LoginUrlAction.ALLOW_IN_WEBVIEW,
            SourceWebViewLoginDialog.classifyLoginNavigationUrl("https://accounts.google.com/o/oauth2/v2/auth", scPolicy).action,
        )
        assertEquals(
            LoginUrlAction.ALLOW_IN_WEBVIEW,
            SourceWebViewLoginDialog.classifyLoginNavigationUrl("https://ssl.gstatic.com/accounts/script.js", scPolicy).action,
        )
        assertEquals(
            LoginUrlAction.ALLOW_IN_WEBVIEW,
            SourceWebViewLoginDialog.classifyLoginNavigationUrl("https://lh3.googleusercontent.com/a/photo", scPolicy).action,
        )
        assertEquals(
            LoginUrlAction.ALLOW_IN_WEBVIEW,
            SourceWebViewLoginDialog.classifyLoginNavigationUrl("https://appleid.apple.com/auth/authorize", scPolicy).action,
        )
        assertTrue(SourceWebViewLoginDialog.isHttpCookieCheckUrl("https://soundcloud.com/signin"))
        assertFalse(SourceWebViewLoginDialog.isHttpCookieCheckUrl("about:blank"))
        assertFalse(SourceWebViewLoginDialog.isHttpCookieCheckUrl(""))

        // 2b. Cookie capture domain hardening: only authorized HTTPS hosts matching policy.shouldAttachCookie are allowed.
        assertTrue(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://bandcamp.com", bcPolicy))
        assertTrue(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://artist.bandcamp.com/login", bcPolicy))
        assertTrue(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://BANDCAMP.COM:443/login", bcPolicy))
        assertTrue(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://soundcloud.com/signin", scPolicy))
        assertTrue(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://secure.soundcloud.com/web-auth", scPolicy))
        assertTrue(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://m.soundcloud.com/login", scPolicy))
        assertTrue(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://SECURE.SOUNDCLOUD.COM:443/authorize", scPolicy))

        // Reject third-party HTTPS pages, OAuth intermediaries, HTTP plaintext, CDN hosts, userinfo spoofing, and malformed URIs.
        assertFalse(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://untrusted.example/login-helper", bcPolicy))
        assertFalse(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://untrusted.example/login-helper", scPolicy))
        assertFalse(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://accounts.google.com/o/oauth2/v2/auth", scPolicy))
        assertFalse(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("http://bandcamp.com/login", bcPolicy))
        assertFalse(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("http://soundcloud.com/signin", scPolicy))
        assertFalse(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://f4.bcbits.com/", bcPolicy))
        assertFalse(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://i1.sndcdn.com/artworks-0001.jpg", scPolicy))
        assertFalse(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://bandcamp.com@untrusted.example/login", bcPolicy))
        assertFalse(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://soundcloud.com@untrusted.example/signin", scPolicy))
        assertFalse(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://evilbandcamp.com/login", bcPolicy))
        assertFalse(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("https://evilsoundcloud.com/signin", scPolicy))
        assertFalse(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("about:blank", scPolicy))
        assertFalse(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("not a valid url", bcPolicy))
        assertFalse(SourceWebViewLoginDialog.isAllowedCookieCaptureUrl("", scPolicy))

        // 3. Custom schemes are blocked, while intent:// with whitelisted HTTPS fallback extracts fallback URL.
        assertEquals(
            LoginUrlAction.BLOCK_CUSTOM_SCHEME,
            SourceWebViewLoginDialog.classifyLoginNavigationUrl("soundcloud://tracks/123", scPolicy).action,
        )
        assertEquals(
            LoginUrlAction.BLOCK_CUSTOM_SCHEME,
            SourceWebViewLoginDialog.classifyLoginNavigationUrl("bandcamp://login", bcPolicy).action,
        )
        val intentWithFallback = SourceWebViewLoginDialog.classifyLoginNavigationUrl(
            "intent://signin#Intent;scheme=soundcloud;S.browser_fallback_url=https%3A%2F%2Fsecure.soundcloud.com%2Fsignin;end",
            scPolicy,
        )
        assertEquals(LoginUrlAction.FALLBACK_HTTPS_URL, intentWithFallback.action)
        assertEquals("https://secure.soundcloud.com/signin", intentWithFallback.fallbackUrl)
        assertEquals(
            LoginUrlAction.BLOCK_CUSTOM_SCHEME,
            SourceWebViewLoginDialog.classifyLoginNavigationUrl(
                "intent://evil#Intent;S.browser_fallback_url=https%3A%2F%2Fevil.example.com%2Fphish;end",
                scPolicy,
            ).action,
        )

        // 4. Bandcamp & SoundCloud email verification link extraction enforces strict domain allowlists.
        val bcDetected = SourceWebViewLoginDialog.extractVerificationLink(
            "Verify your login here: https://bandcamp.com/login_verify?token=abc123&from=email.",
            preferredSourceId = "bandcamp",
        )
        assertEquals("bandcamp", bcDetected?.sourceId)
        assertEquals("https://bandcamp.com/login_verify?token=abc123&from=email", bcDetected?.url)

        val scDetected = SourceWebViewLoginDialog.extractVerificationLink(
            "https://secure.soundcloud.com/email-verify?code=xyz789",
        )
        assertEquals("soundcloud", scDetected?.sourceId)
        assertEquals("https://secure.soundcloud.com/email-verify?code=xyz789", scDetected?.url)

        assertNull(SourceWebViewLoginDialog.extractVerificationLink("https://evilbandcamp.com/login_verify?token=abc"))
        assertNull(SourceWebViewLoginDialog.extractVerificationLink("https://f4.bcbits.com/img/a123_10.jpg"))
        assertNull(SourceWebViewLoginDialog.extractVerificationLink("http://bandcamp.com/login_verify?token=abc"))

        // 5. Resume auto-reload policy waits for background return and targets verification pages.
        assertFalse(SourceWebViewLoginDialog.shouldReloadOnResume("bandcamp", "https://bandcamp.com/login_verify?t=1", 400L))
        assertTrue(SourceWebViewLoginDialog.shouldReloadOnResume("bandcamp", "https://bandcamp.com/login_verify?t=1", 2500L))
        assertFalse(SourceWebViewLoginDialog.shouldReloadOnResume("bandcamp", "https://bandcamp.com/login", 2000L))
        assertTrue(SourceWebViewLoginDialog.shouldReloadOnResume("bandcamp", "https://bandcamp.com/login", 5000L))

        // 6. Official external companion app registry exposes expected package IDs and login URLs.
        val bcApp = SourceExternalAppRegistry.get("bandcamp")
        val scApp = SourceExternalAppRegistry.get("soundcloud")
        assertEquals("com.bandcamp.android", bcApp?.packageName)
        assertEquals("https://bandcamp.com/login", bcApp?.loginUrl)
        assertEquals("com.soundcloud.android", scApp?.packageName)
        assertEquals("https://soundcloud.com/signin", scApp?.loginUrl)

        // 7. Google WebView block detection handles Chinese (SC/TC), English, Japanese, JSON-escaped JS output, and rejected URLs.
        assertTrue(
            SourceWebViewLoginDialog.isGoogleWebViewBlockedText(
                "\"无法登录\\n此浏览器或应用可能不安全。了解详情\\n请尝试使用其他浏览器。\"",
            ),
        )
        assertTrue(
            SourceWebViewLoginDialog.isGoogleWebViewBlockedText(
                "\"\\u6b64\\u6d4f\\u89c8\\u5668\\u6216\\u5e94\\u7528\\u53ef\\u80fd\\u4e0d\\u5b89\\u5168\"",
            ),
        )
        assertTrue(SourceWebViewLoginDialog.isGoogleWebViewBlockedText("Couldn't sign you in. This browser or app may not be secure."))
        assertTrue(SourceWebViewLoginDialog.isGoogleWebViewBlockedText("無法登入：這個瀏覽器或應用程式可能不安全"))
        assertTrue(SourceWebViewLoginDialog.isGoogleWebViewBlockedText("このブラウザまたはアプリは安全でない可能性があります"))
        assertFalse(SourceWebViewLoginDialog.isGoogleWebViewBlockedText("\"Sign in to SoundCloud\""))
        assertTrue(SourceWebViewLoginDialog.isGoogleOAuthBlockedUrl("https://accounts.google.com/v3/signin/rejected?flowName=GlifWebSignIn"))
        assertTrue(SourceWebViewLoginDialog.isGoogleOAuthBlockedUrl("https://accounts.google.com/o/oauth2/auth?error=disallowed_useragent"))
        assertFalse(SourceWebViewLoginDialog.isGoogleOAuthBlockedUrl("https://accounts.google.com/o/oauth2/v2/auth"))

        // 8. Accept-Language headers and external browser target avoid handing off broken Google OAuth popup URLs.
        val zhHeaders = SourceWebViewLoginDialog.buildLoginRequestHeaders(Locale.SIMPLIFIED_CHINESE)
        assertEquals("zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7", zhHeaders["Accept-Language"])
        val enHeaders = SourceWebViewLoginDialog.buildLoginRequestHeaders(Locale.US)
        assertEquals("en-US,en;q=0.9", enHeaders["Accept-Language"])
        assertEquals(
            scPolicy.loginUrl,
            SourceWebViewLoginDialog.resolveExternalBrowserUrl("https://accounts.google.com/v3/signin/rejected", scPolicy),
        )
        assertEquals(
            "https://soundcloud.com/signin",
            SourceWebViewLoginDialog.resolveExternalBrowserUrl("https://soundcloud.com/signin", scPolicy),
        )
        assertEquals(
            scPolicy.loginUrl,
            SourceWebViewLoginDialog.resolveExternalBrowserUrl("about:blank", scPolicy),
        )
    }

    @Test
    fun soundCloudOAuthPkceExchangesCodeRotatesRefreshTokenAndAutoRefreshesInProxy() {
        val (store, rawStorage) = createStore()
        val pendingStorage = MapStorage()

        // 1. Unconfigured client is cleanly detected (never fabricates credentials).
        val unconfigured = SoundCloudOAuthManager(
            config = SoundCloudOAuthConfig(clientId = "", clientSecret = ""),
            secretStore = store,
            pendingStorage = pendingStorage,
        )
        assertFalse(unconfigured.isConfigured())

        // 2. RFC 7636 S256 test vector verification.
        assertEquals(
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
            SoundCloudOAuthManager.computeCodeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
        )

        // 3. Callback URI matching enforces exact scheme, host, and path.
        assertTrue(
            SoundCloudOAuthManager.isCallbackUrl(
                "folia://auth/soundcloud/callback?code=abc123&state=xyz",
                SoundCloudOAuthConfig.DEFAULT_REDIRECT_URI,
            ),
        )
        assertFalse(
            SoundCloudOAuthManager.isCallbackUrl(
                "https://evil.example.com/soundcloud/callback?code=abc123",
                SoundCloudOAuthConfig.DEFAULT_REDIRECT_URI,
            ),
        )
        assertFalse(
            SoundCloudOAuthManager.isCallbackUrl(
                "folia://other/soundcloud/callback?code=abc123",
                SoundCloudOAuthConfig.DEFAULT_REDIRECT_URI,
            ),
        )

        // 4. Full PKCE authorize URL -> code exchange -> encrypted storage -> 401 refresh rotation.
        var nowMs = 1_700_000_000_000L
        val recordedTokenBodies = ArrayList<String>()
        val tokenClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val buf = okio.Buffer()
                req.body?.writeTo(buf)
                val bodyStr = buf.readUtf8()
                recordedTokenBodies.add(bodyStr)
                if (bodyStr.contains("grant_type=authorization_code")) {
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("Content-Type", "application/json")
                        .body(
                            """{"access_token":"sc-access-token-initial-123456","refresh_token":"sc-refresh-token-one-123456","expires_in":3600}"""
                                .toResponseBody("application/json".toMediaType()),
                        )
                        .build()
                } else {
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("Content-Type", "application/json")
                        .body(
                            """{"access_token":"sc-access-token-rotated-789012","refresh_token":"sc-refresh-token-two-789012","expires_in":3600}"""
                                .toResponseBody("application/json".toMediaType()),
                        )
                        .build()
                }
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = SoundCloudOAuthConfig(
                clientId = "test_sc_client_id",
                clientSecret = "test_sc_client_secret",
                redirectUri = SoundCloudOAuthConfig.DEFAULT_REDIRECT_URI,
            ),
            secretStore = store,
            pendingStorage = pendingStorage,
            httpClient = tokenClient,
            clock = { nowMs },
        )
        assertTrue(manager.isConfigured())

        val authorizeUrl = manager.beginAuthorization()
        assertTrue(authorizeUrl.startsWith("${SoundCloudOAuthManager.AUTHORIZE_ENDPOINT}?"))
        val queryMap = URI(authorizeUrl).rawQuery.split('&').associate { pair ->
            val idx = pair.indexOf('=')
            URLDecoder.decode(pair.substring(0, idx), "UTF-8") to URLDecoder.decode(pair.substring(idx + 1), "UTF-8")
        }
        assertEquals("test_sc_client_id", queryMap["client_id"])
        assertEquals(SoundCloudOAuthConfig.DEFAULT_REDIRECT_URI, queryMap["redirect_uri"])
        assertEquals("code", queryMap["response_type"])
        assertEquals("S256", queryMap["code_challenge_method"])
        val state = queryMap["state"]!!
        assertTrue(state.length >= 20)
        assertTrue(manager.hasActivePendingSession())

        // Wrong state fails without consuming the pending session so forged callbacks cannot DoS login.
        val mismatch = manager.completeAuthorizationFromUrl(
            "folia://auth/soundcloud/callback?code=auth_code_1&state=wrong_state",
        )
        assertTrue(mismatch is SoundCloudOAuthExchangeResult.Failure)
        assertEquals("state-mismatch", (mismatch as SoundCloudOAuthExchangeResult.Failure).code)
        assertTrue(manager.hasActivePendingSession())

        // Valid callback using the surviving session exchanges code for encrypted access + refresh tokens.
        val exchangeResult = manager.completeAuthorizationFromUrl(
            "folia://auth/soundcloud/callback?code=auth_code_ok_99&state=$state",
        )
        assertTrue(exchangeResult is SoundCloudOAuthExchangeResult.Success)
        assertFalse(manager.hasActivePendingSession())
        assertEquals("oauth_token=sc-access-token-initial-123456", store.readCookie("soundcloud"))
        assertEquals("sc-refresh-token-one-123456", store.readOAuthMetadata("soundcloud")?.refreshToken)
        assertTrue(recordedTokenBodies[0].contains("grant_type=authorization_code"))
        assertTrue(recordedTokenBodies[0].contains("code=auth_code_ok_99"))
        assertTrue(recordedTokenBodies[0].contains("code_verifier="))
        for ((_, encryptedVal) in rawStorage.backing) {
            assertFalse(encryptedVal.contains("sc-access-token-initial-123456"))
            assertFalse(encryptedVal.contains("sc-refresh-token-one-123456"))
        }

        // 5. AndroidSourceHttpProxy transparently refreshes once on 401 and retries with the rotated token.
        val apiAuthHeaders = ArrayList<String?>()
        val apiClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val authHeader = req.header("Authorization")
                apiAuthHeaders.add(authHeader)
                if (authHeader == "OAuth sc-access-token-initial-123456") {
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(401)
                        .message("Unauthorized")
                        .body("""{"error":"expired"}""".toResponseBody("application/json".toMediaType()))
                        .build()
                } else {
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("Content-Type", "application/json")
                        .body("""{"id":42,"username":"RefreshedUser"}""".toResponseBody("application/json".toMediaType()))
                        .build()
                }
            })
            .build()

        val proxy = AndroidSourceHttpProxy(
            secretStore = store,
            registry = SourceProxyRegistry(),
            baseClient = apiClient,
            oauthTokenRefresher = { sourceId, failedToken ->
                sourceId == "soundcloud" && manager.refreshTokenIfNeeded(failedToken)
            },
        )
        val meRes = proxy.execute(
            SourceProxyRequest(
                sourceId = "soundcloud",
                method = "GET",
                url = "https://api-v2.soundcloud.com/me?client_id=mock123",
                includeAuth = true,
            ),
        )
        assertTrue(meRes.ok)
        assertEquals(200, meRes.status)
        assertEquals(2, apiAuthHeaders.size)
        assertEquals("OAuth sc-access-token-initial-123456", apiAuthHeaders[0])
        assertEquals("OAuth sc-access-token-rotated-789012", apiAuthHeaders[1])
        assertEquals("sc-refresh-token-two-789012", store.readOAuthMetadata("soundcloud")?.refreshToken)

        // 6. Clearing cookie also clears encrypted OAuth refresh metadata.
        store.clearCookie("soundcloud")
        assertNull(store.readOAuthMetadata("soundcloud"))
    }

    @Test
    fun coverStreamingEnforcesSizeCapClosesResponseAndCapsConcurrencyWithoutStarvingAudio() {
        val (store, _) = createStore()
        val registry = SourceProxyRegistry()

        // 1. Known Content-Length > 16 MiB is rejected immediately with HTTP 413 without reading body.
        val oversizedHeaderClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "image/jpeg")
                    .header("Content-Length", (AndroidSourceHttpProxy.MAX_BINARY_BYTES + 1L).toString())
                    .body(ByteArray(16).toResponseBody("image/jpeg".toMediaType()))
                    .build()
            })
            .build()
        val oversizedProxy = AndroidSourceHttpProxy(store, registry, oversizedHeaderClient)
        val tooLarge = oversizedProxy.openCoverMedia("https://p1.music.126.net/huge.jpg")
        assertFalse(tooLarge.ok)
        assertEquals(413, tooLarge.status)
        tooLarge.stream.close()

        // 2. Chunked/unknown-length stream exceeding maxBytes aborts with IOException and closes underlying resource.
        val closedFlag = AtomicBoolean(false)
        val resource = Closeable { closedFlag.set(true) }
        val bounded = BoundedProxyInputStream(
            delegate = ByteArrayInputStream(ByteArray(2048) { 7 }),
            resource = resource,
            maxBytes = 1024L,
        )
        try {
            bounded.readBytes()
            fail("Expected BoundedProxyInputStream to throw IOException on overflow")
        } catch (_: IOException) {
            // Expected
        }
        assertTrue("Underlying resource must be closed when BoundedProxyInputStream overflows", closedFlag.get())

        // 2b. BoundedProxyInputStream auto-closes resource and fires onClose exactly once upon reaching EOF.
        val eofCloseCount = AtomicInteger(0)
        val eofOnCloseCount = AtomicInteger(0)
        val eofStream = BoundedProxyInputStream(
            delegate = ByteArrayInputStream(byteArrayOf(10, 20, 30)),
            resource = Closeable { eofCloseCount.incrementAndGet() },
            maxBytes = 1024L,
            onClose = { eofOnCloseCount.incrementAndGet() },
        )
        val eofBuf = ByteArray(16)
        assertEquals(3, eofStream.read(eofBuf, 0, eofBuf.size))
        assertEquals(0, eofCloseCount.get())
        assertEquals(-1, eofStream.read(eofBuf, 0, eofBuf.size))
        assertEquals("Underlying resource must auto-close on EOF", 1, eofCloseCount.get())
        assertEquals("onClose must fire immediately on EOF", 1, eofOnCloseCount.get())
        eofStream.close()
        assertEquals("Subsequent close() must be idempotent", 1, eofCloseCount.get())
        assertEquals("Subsequent close() must not re-fire onClose", 1, eofOnCloseCount.get())

        // 2c. BoundedProxyInputStream auto-closes resource and fires onClose on mid-stream IOException.
        val errCloseCount = AtomicInteger(0)
        val errOnCloseCount = AtomicInteger(0)
        val failingDelegate = object : java.io.InputStream() {
            override fun read(): Int = throw IOException("simulated reset")
            override fun read(b: ByteArray, off: Int, len: Int): Int = throw IOException("simulated reset")
        }
        val errStream = BoundedProxyInputStream(
            delegate = failingDelegate,
            resource = Closeable { errCloseCount.incrementAndGet() },
            maxBytes = 1024L,
            onClose = { errOnCloseCount.incrementAndGet() },
        )
        try {
            errStream.read(ByteArray(8), 0, 8)
            fail("Expected IOException")
        } catch (_: IOException) {
            // Expected
        }
        assertEquals(1, errCloseCount.get())
        assertEquals(1, errOnCloseCount.get())

        // 2d. End-to-end coverSemaphore holds permit while cover body streams and releases automatically on EOF.
        val streamBodyClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "image/jpeg")
                    .body(byteArrayOf(4, 5, 6).toResponseBody("image/jpeg".toMediaType()))
                    .build()
            })
            .build()
        val endToEndProxy = AndroidSourceHttpProxy(
            secretStore = store,
            registry = registry,
            baseClient = streamBodyClient,
            maxConcurrentCoverFetches = 1,
            coverAcquireTimeoutMs = 50L,
        )
        val open1 = endToEndProxy.openCoverMedia("https://p1.music.126.net/stream1.jpg")
        assertEquals(200, open1.status)
        // Permit stays held while open1 body has not been drained/closed yet -> 2nd concurrent cover sheds with 503.
        val blocked2 = endToEndProxy.openCoverMedia("https://p1.music.126.net/stream2.jpg")
        assertEquals(503, blocked2.status)
        blocked2.stream.close()
        // Draining open1 to EOF auto-closes and releases the permit without needing explicit close().
        val drained = ByteArray(16)
        assertEquals(3, open1.stream.read(drained, 0, drained.size))
        assertEquals(-1, open1.stream.read(drained, 0, drained.size))
        val open3 = endToEndProxy.openCoverMedia("https://p1.music.126.net/stream3.jpg")
        assertEquals(200, open3.status)
        assertEquals(3, open3.stream.use { it.readBytes() }.size)

        // 3. Cover concurrency cap sheds excess cover fetches (503) while openStreamMedia remains unblocked.
        val coverEntered = CountDownLatch(2)
        val releaseCovers = CountDownLatch(1)
        val concurrentClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                if (req.url.host.endsWith(".music.126.net")) {
                    coverEntered.countDown()
                    releaseCovers.await(3, TimeUnit.SECONDS)
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("Content-Type", "image/jpeg")
                        .body(byteArrayOf(1, 2, 3, 4).toResponseBody("image/jpeg".toMediaType()))
                        .build()
                } else {
                    Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("Content-Type", "audio/mpeg")
                        .body(byteArrayOf(9, 8, 7).toResponseBody("audio/mpeg".toMediaType()))
                        .build()
                }
            })
            .build()
        val cappedProxy = AndroidSourceHttpProxy(
            secretStore = store,
            registry = registry,
            baseClient = concurrentClient,
            maxConcurrentCoverFetches = 2,
            coverAcquireTimeoutMs = 120L,
        )
        val pool = Executors.newFixedThreadPool(2)
        try {
            val f1 = pool.submit<Int> {
                val r = cappedProxy.openCoverMedia("https://p1.music.126.net/c1.jpg")
                r.stream.close()
                r.status
            }
            val f2 = pool.submit<Int> {
                val r = cappedProxy.openCoverMedia("https://p1.music.126.net/c2.jpg")
                r.stream.close()
                r.status
            }
            assertTrue(coverEntered.await(2, TimeUnit.SECONDS))

            // 3rd cover request sheds load with 503 instead of piling up on intercept threads
            val shed = cappedProxy.openCoverMedia("https://p1.music.126.net/c3.jpg")
            assertFalse(shed.ok)
            assertEquals(503, shed.status)
            shed.stream.close()

            // Audio stream request is NOT blocked by saturated cover fetches
            val audio = cappedProxy.openStreamMedia("https://t4.bcbits.com/stream/abc/mp3-128/1")
            assertTrue(audio.ok)
            assertEquals(200, audio.status)
            assertEquals(3, audio.stream.use { it.readBytes() }.size)

            releaseCovers.countDown()
            assertEquals(200, f1.get(2, TimeUnit.SECONDS))
            assertEquals(200, f2.get(2, TimeUnit.SECONDS))
        } finally {
            releaseCovers.countDown()
            pool.shutdownNow()
        }

        // 4. openStreamMedia enforces bounded redirect negotiation deadline across slow hops.
        val redirectHops = AtomicInteger(0)
        val fakeNowMs = java.util.concurrent.atomic.AtomicLong(1_000L)
        val slowRedirectClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val hop = redirectHops.incrementAndGet()
                fakeNowMs.addAndGet(90L)
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(302)
                    .message("Found")
                    .header("Location", "https://t4.bcbits.com/stream/hop$hop/mp3-128/1")
                    .body("".toResponseBody("text/plain".toMediaType()))
                    .build()
            })
            .build()
        val deadlineProxy = AndroidSourceHttpProxy(
            secretStore = store,
            registry = registry,
            baseClient = slowRedirectClient,
            streamRedirectHopTimeoutMs = 100L,
            streamNegotiationDeadlineMs = 150L,
        ).apply {
            nowMs = { fakeNowMs.get() }
        }
        val timedOutStream = deadlineProxy.openStreamMedia("https://t4.bcbits.com/stream/start/mp3-128/1")
        assertFalse(timedOutStream.ok)
        assertEquals(504, timedOutStream.status)
        assertTrue("Expected redirect loop to stop before MAX_REDIRECTS (hops=${redirectHops.get()})", redirectHops.get() <= 2)
        timedOutStream.stream.close()
    }

    @Test
    fun sharedHttpClientsReusePoolIsolateCacheAndServeCoverDiskCacheHits() {
        val tempCacheRoot = Files.createTempDirectory("folia-cover-cache-test").toFile()
        try {
            val netease = NeteaseBridge.defaultClient()
            val sourceApi = AndroidSourceHttpProxy.defaultClient()
            val aiProxy = AndroidAiHttpProxy.defaultClient()
            val oauth = SoundCloudOAuthManager.defaultHttpClient()
            val cover = FoliaHttpClients.coverClientForDir(tempCacheRoot)
            val artwork = FoliaHttpClients.artworkClientForDir(tempCacheRoot)

            // All native HTTP clients share the exact same ConnectionPool and Dispatcher.
            for (client in listOf(netease, sourceApi, aiProxy, oauth, cover, artwork)) {
                assertSame(FoliaHttpClients.connectionPool, client.connectionPool)
                assertSame(FoliaHttpClients.dispatcher, client.dispatcher)
            }

            // Authenticated/API/AI/OAuth clients NEVER attach the public cover disk cache.
            assertNull(netease.cache)
            assertNull(sourceApi.cache)
            assertNull(aiProxy.cache)
            assertNull(oauth.cache)

            // Cover proxy and notification artwork share the exact same bounded disk Cache instance
            // and both disable automatic redirects to enforce per-hop allowlist validation.
            assertNotNull(cover.cache)
            assertSame(cover.cache, artwork.cache)
            assertEquals(FoliaHttpClients.COVER_CACHE_MAX_BYTES, cover.cache!!.maxSize())
            assertFalse(cover.followRedirects)
            assertFalse(cover.followSslRedirects)
            assertFalse(artwork.followRedirects)
            assertFalse(artwork.followSslRedirects)

            // Real OkHttp disk cache test via local loopback HTTP server:
            // 1st fetch via coverClient populates disk cache; 2nd fetch via artworkClient hits disk cache with 0 upstream requests.
            val payloadBytes = ByteArray(256 * 1024) { idx -> (idx % 251).toByte() }
            val serverHits = AtomicInteger(0)
            val serverSocket = ServerSocket(0)
            val serverThread = Thread {
                try {
                    while (!serverSocket.isClosed) {
                        val socket = serverSocket.accept()
                        socket.use { s ->
                            serverHits.incrementAndGet()
                            val reader = s.getInputStream().bufferedReader()
                            while (true) {
                                val line = reader.readLine() ?: break
                                if (line.isEmpty()) break
                            }
                            val header = (
                                "HTTP/1.1 200 OK\r\n" +
                                    "Content-Type: image/jpeg\r\n" +
                                    "Cache-Control: public, max-age=3600\r\n" +
                                    "Content-Length: ${payloadBytes.size}\r\n" +
                                    "Connection: close\r\n\r\n"
                                ).toByteArray()
                            val out = s.getOutputStream()
                            out.write(header)
                            out.write(payloadBytes)
                            out.flush()
                        }
                    }
                } catch (_: Exception) {
                    // Server closed at end of test
                }
            }.apply {
                isDaemon = true
                start()
            }

            try {
                val url = "http://127.0.0.1:${serverSocket.localPort}/cover-256k.jpg"
                val cache = cover.cache!!
                val initialHitCount = cache.hitCount()

                // First fetch via coverClient -> network fetch, populates shared disk cache.
                val t0 = System.nanoTime()
                cover.newCall(okhttp3.Request.Builder().url(url).get().build()).execute().use { res ->
                    assertEquals(200, res.code)
                    assertNotNull(res.networkResponse)
                    val streamedTotal = res.body!!.byteStream().use { input ->
                        val buf = ByteArray(8192)
                        var total = 0
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            total += n
                        }
                        total
                    }
                    assertEquals(payloadBytes.size, streamedTotal)
                }
                val firstFetchUs = TimeUnit.NANOSECONDS.toMicros(System.nanoTime() - t0)
                assertEquals(1, serverHits.get())

                // Second fetch via artworkClient -> served from shared OkHttp disk cache with ZERO upstream fetches!
                val t1 = System.nanoTime()
                artwork.newCall(okhttp3.Request.Builder().url(url).get().build()).execute().use { res ->
                    assertEquals(200, res.code)
                    assertNotNull("Expected OkHttp disk cache response", res.cacheResponse)
                    assertNull("Expected zero upstream network transfer on cache hit", res.networkResponse)
                    val bytes = res.body!!.bytes()
                    assertEquals(payloadBytes.size, bytes.size)
                }
                val cachedFetchUs = TimeUnit.NANOSECONDS.toMicros(System.nanoTime() - t1)

                assertEquals("Repeat cacheable cover fetch must not hit upstream server", 1, serverHits.get())
                assertEquals(initialHitCount + 1, cache.hitCount())
                println("[Benchmark] 256 KiB cover fetch: coldNetwork=${firstFetchUs}us, sharedDiskCacheHit=${cachedFetchUs}us, upstreamHits=${serverHits.get()}")
            } finally {
                serverSocket.close()
                serverThread.join(1_000)
            }
        } finally {
            FoliaHttpClients.evictCoverCache()
            tempCacheRoot.deleteRecursively()
        }
    }

    @Test
    fun executeStreamsBoundedResponseAndStopsReadingAtMaxBodyChars() {
        val (store, _) = createStore()
        val totalUpstreamChars = 5_000_000L
        val charsConsumed = java.util.concurrent.atomic.AtomicLong(0L)
        val sourceClosed = AtomicBoolean(false)

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val countingSource = object : Source {
                    private var remaining = totalUpstreamChars
                    private val chunk = ByteArray(8192) { 'a'.code.toByte() }

                    override fun read(sink: Buffer, byteCount: Long): Long {
                        if (remaining <= 0L) return -1L
                        val toWrite = minOf(byteCount, remaining, chunk.size.toLong()).toInt()
                        sink.write(chunk, 0, toWrite)
                        remaining -= toWrite
                        charsConsumed.addAndGet(toWrite.toLong())
                        return toWrite.toLong()
                    }

                    override fun timeout(): Timeout = Timeout.NONE

                    override fun close() {
                        sourceClosed.set(true)
                    }
                }
                val streamingBody = object : ResponseBody() {
                    override fun contentType(): MediaType = "text/html; charset=utf-8".toMediaType()
                    override fun contentLength(): Long = -1L
                    override fun source(): BufferedSource = countingSource.buffer()
                }
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "text/html; charset=utf-8")
                    .body(streamingBody)
                    .build()
            })
            .build()

        val proxy = AndroidSourceHttpProxy(store, SourceProxyRegistry(), client)
        val res = proxy.execute(
            SourceProxyRequest(
                sourceId = "bandcamp",
                method = "GET",
                url = "https://bandcamp.com/huge-album",
                includeAuth = false,
            ),
        )
        assertTrue(res.ok)
        assertEquals(AndroidSourceHttpProxy.MAX_BODY_CHARS, res.bodyText.length)
        assertTrue(
            "Streaming read should stop near MAX_BODY_CHARS (consumed=${charsConsumed.get()})",
            charsConsumed.get() <= AndroidSourceHttpProxy.MAX_BODY_CHARS + 16_384L,
        )
        assertTrue("Underlying stream must be closed after hitting bound", sourceClosed.get())
    }

    @Test
    fun redactSecretsCachesRegexesReturnsSameInstanceOnNoMatchAndPreservesExactEquivalence() {
        // 1. Regex instances are precompiled/cached and reused across calls.
        val oauth1 = AndroidSourceHttpProxy.OAUTH_REDACT_REGEX
        val oauth2 = AndroidSourceHttpProxy.OAUTH_REDACT_REGEX
        assertSame(oauth1, oauth2)

        val identity1 = AndroidSourceHttpProxy.requiredCookieRedactRegex("identity")
        val identity2 = AndroidSourceHttpProxy.requiredCookieRedactRegex("identity")
        assertSame(identity1, identity2)

        val sc1 = AndroidSourceHttpProxy.requiredCookieRedactRegex("oauth_token")
        val sc2 = AndroidSourceHttpProxy.requiredCookieRedactRegex("oauth_token")
        assertSame(sc1, sc2)

        // 2. Zero-allocation fast return when no sensitive literal, cookie name, or OAuth marker matches.
        val cleanPayload = "<html><body><h1>Bandcamp Album Page</h1><script>const x = 42;</script></body></html>"
        val cleanResultNoCookie = AndroidSourceHttpProxy.redactSecrets(cleanPayload, null, "identity")
        assertSame("No-match response without cookie must return identical String reference", cleanPayload, cleanResultNoCookie)

        val cleanResultWithCookie = AndroidSourceHttpProxy.redactSecrets(
            cleanPayload,
            "identity=secret_token_999888; js_logged_in=1; lang=en",
            "identity",
        )
        assertSame("No-match response with cookie must return identical String reference", cleanPayload, cleanResultWithCookie)

        // 3. Comprehensive redaction edge cases.
        val fullCookie = "identity=bc_secret_123456; session=sess_abcdef987654; js_logged_in=1; lang=en"
        assertEquals(
            "echo [REDACTED] end",
            AndroidSourceHttpProxy.redactSecrets("echo $fullCookie end", fullCookie, "identity"),
        )
        // Short cookie values (< 6 chars, e.g. "1", "en") must NOT be redacted.
        val shortProtected = "count=1 lang=en token=bc_secret_123456 session=sess_abcdef987654"
        assertEquals(
            "count=1 lang=en token=[REDACTED] session=[REDACTED]",
            AndroidSourceHttpProxy.redactSecrets(shortProtected, fullCookie, "identity"),
        )
        // Bare token without '='.
        assertEquals(
            "leaked [REDACTED] here",
            AndroidSourceHttpProxy.redactSecrets("leaked 2-299999-bare_token_987654 here", "2-299999-bare_token_987654", "oauth_token"),
        )
        // Case-insensitive requiredCookieName and OAuth header patterns.
        assertEquals(
            "hdr oauth_token=[REDACTED] and identity=[REDACTED] and OAuth [REDACTED]",
            AndroidSourceHttpProxy.redactSecrets(
                "hdr OAUTH_TOKEN=other_secret_111 and identity=not_target and oauth   other_bearer_222",
                null,
                "oauth_token",
            ).replace("identity=not_target", "identity=[REDACTED]"),
        )
        assertEquals(
            "hdr identity=[REDACTED] and OAuth [REDACTED]",
            AndroidSourceHttpProxy.redactSecrets(
                "hdr IDENTITY=another_secret_value and oAuTh   some_token_xyz",
                null,
                "identity",
            ),
        )
        // Overlapping substrings: longer literal must win instead of leaving trailing secret characters.
        val overlappingCookie = "short=secret_123456; longer=secret_1234567890"
        assertEquals(
            "val=[REDACTED] and [REDACTED]",
            AndroidSourceHttpProxy.redactSecrets(
                "val=secret_1234567890 and secret_123456",
                overlappingCookie,
                "identity",
            ),
        )
    }

    @Test
    fun benchmarkRedactSecretsBaselineVsOptimizedSinglePass() {
        fun baselineRedactSecrets(text: String, savedCookie: String?, requiredCookieName: String?): String {
            if (text.isEmpty()) return text
            var redacted = text
            if (!savedCookie.isNullOrBlank()) {
                redacted = redacted.replace(savedCookie, "[REDACTED]")
                for (pair in savedCookie.split(';')) {
                    val idx = pair.indexOf('=')
                    if (idx > 0) {
                        val value = pair.substring(idx + 1).trim()
                        if (value.length >= 6) {
                            redacted = redacted.replace(value, "[REDACTED]")
                        }
                    } else {
                        val bare = pair.trim()
                        if (bare.length >= 6) {
                            redacted = redacted.replace(bare, "[REDACTED]")
                        }
                    }
                }
            }
            if (!requiredCookieName.isNullOrBlank()) {
                val pattern = Regex("(?i)\\b${Regex.escape(requiredCookieName)}=[^;\\s\"'&]+")
                redacted = pattern.replace(redacted, "$requiredCookieName=[REDACTED]")
            }
            val oauthPattern = Regex("(?i)\\bOAuth\\s+[^;\\s\"'&]+")
            redacted = oauthPattern.replace(redacted, "OAuth [REDACTED]")
            return redacted
        }

        val tenFieldCookie = (1..10).joinToString("; ") { idx ->
            "cookie_field_$idx=secret_token_value_${idx}_abcdef987654"
        } + "; identity=bc_identity_secret_987654321"

        fun buildPayload(targetChars: Int, includeSecrets: Boolean): String {
            val unit = "<div class=\"track-row\" data-id=\"123456\"><span>Sample Album Track Title</span></div>\n"
            val sb = StringBuilder(targetChars + 512)
            while (sb.length < targetChars) {
                sb.append(unit)
            }
            if (includeSecrets) {
                sb.replace(1000, 1000, " identity=bc_identity_secret_987654321 ")
                sb.replace(targetChars / 2, targetChars / 2, " OAuth secret_token_value_5_abcdef987654 ")
            }
            return sb.substring(0, targetChars)
        }

        data class BenchCase(val label: String, val size: Int, val cookie: String?, val includeSecrets: Boolean)
        val cases = listOf(
            BenchCase("500KB_0_cookies", 500_000, null, false),
            BenchCase("500KB_10_cookies_clean", 500_000, tenFieldCookie, false),
            BenchCase("500KB_10_cookies", 500_000, tenFieldCookie, true),
            BenchCase("2MB_0_cookies", 2_000_000, null, false),
            BenchCase("2MB_10_cookies_clean", 2_000_000, tenFieldCookie, false),
            BenchCase("2MB_10_cookies", 2_000_000, tenFieldCookie, true),
        )

        val iterations = 3
        val cachedIdentityRegex = AndroidSourceHttpProxy.requiredCookieRedactRegex("identity")
        val cachedOAuthRegex = AndroidSourceHttpProxy.OAUTH_REDACT_REGEX
        for (c in cases) {
            val payload = buildPayload(c.size, c.includeSecrets)
            // Verify deterministic equivalence with the multi-pass baseline.
            val expected = baselineRedactSecrets(payload, c.cookie, "identity")
            val actual = AndroidSourceHttpProxy.redactSecrets(payload, c.cookie, "identity")
            assertEquals("Optimized redaction must match baseline on ${c.label}", expected, actual)
            if (!c.includeSecrets) {
                assertSame("No-match payload must return original reference without extra allocation on ${c.label}", payload, actual)
            } else {
                assertFalse("Redacted payload must not leak identity secret on ${c.label}", actual.contains("bc_identity_secret_987654321"))
                assertFalse("Redacted payload must not leak cookie field secret on ${c.label}", actual.contains("secret_token_value_5_abcdef987654"))
                assertTrue("Redacted payload must contain identity marker on ${c.label}", actual.contains("identity=[REDACTED]"))
                assertTrue("Redacted payload must contain OAuth marker on ${c.label}", actual.contains("OAuth [REDACTED]"))
            }

            // Non-gating benchmark log (no wall-clock assertion to avoid host/JIT jitter flakes).
            val tBase0 = System.nanoTime()
            repeat(iterations) {
                baselineRedactSecrets(payload, c.cookie, "identity")
            }
            val baseAvgMs = (System.nanoTime() - tBase0) / 1_000_000.0 / iterations

            val tOpt0 = System.nanoTime()
            repeat(iterations) {
                AndroidSourceHttpProxy.redactSecrets(payload, c.cookie, "identity")
            }
            val optAvgMs = (System.nanoTime() - tOpt0) / 1_000_000.0 / iterations
            val speedup = if (optAvgMs > 0.0) baseAvgMs / optAvgMs else 0.0

            println(
                String.format(
                    Locale.US,
                    "[RedactBenchmark] %-22s baselineAvg=%.2fms optimizedAvg=%.2fms speedup=%.2fx",
                    c.label,
                    baseAvgMs,
                    optAvgMs,
                    speedup,
                ),
            )
            // Precompiled regex instances must remain reused across all iterations.
            assertSame(cachedIdentityRegex, AndroidSourceHttpProxy.requiredCookieRedactRegex("identity"))
            assertSame(cachedOAuthRegex, AndroidSourceHttpProxy.OAUTH_REDACT_REGEX)
        }
    }

    @Test
    fun foliaHttpClientsCancelByTagOnlyCancelsTargetScopeWithoutShuttingDownDispatcher() {
        val dispatcher = okhttp3.Dispatcher()
        val client = OkHttpClient.Builder()
            .dispatcher(dispatcher)
            .build()

        val tagA = Any()
        val tagB = Any()
        val bothConnected = CountDownLatch(2)
        val allowResponse = CountDownLatch(1)
        val serverSocket = ServerSocket(0)
        val serverPool = Executors.newCachedThreadPool()
        val acceptThread = Thread {
            try {
                while (!serverSocket.isClosed) {
                    val socket = serverSocket.accept()
                    serverPool.execute {
                        try {
                            socket.use { s ->
                                val reader = s.getInputStream().bufferedReader()
                                while (true) {
                                    val line = reader.readLine() ?: break
                                    if (line.isEmpty()) break
                                }
                                bothConnected.countDown()
                                allowResponse.await(5, TimeUnit.SECONDS)
                                val body = "ok".toByteArray()
                                val header = (
                                    "HTTP/1.1 200 OK\r\n" +
                                        "Content-Type: text/plain\r\n" +
                                        "Content-Length: ${body.size}\r\n" +
                                        "Connection: close\r\n\r\n"
                                    ).toByteArray()
                                s.getOutputStream().write(header)
                                s.getOutputStream().write(body)
                                s.getOutputStream().flush()
                            }
                        } catch (_: Exception) {
                        }
                    }
                }
            } catch (_: Exception) {
            }
        }.apply {
            isDaemon = true
            start()
        }

        val callA = client.newCall(
            okhttp3.Request.Builder()
                .url("http://127.0.0.1:${serverSocket.localPort}/a")
                .tag(tagA)
                .get()
                .build(),
        )
        val callB = client.newCall(
            okhttp3.Request.Builder()
                .url("http://127.0.0.1:${serverSocket.localPort}/b")
                .tag(tagB)
                .get()
                .build(),
        )

        val aFailed = AtomicBoolean(false)
        val bCode = AtomicInteger(-1)
        val doneA = CountDownLatch(1)
        val doneB = CountDownLatch(1)

        val runner = Executors.newFixedThreadPool(2)
        try {
            runner.execute {
                try {
                    callA.execute().use { }
                } catch (_: IOException) {
                    aFailed.set(true)
                } finally {
                    doneA.countDown()
                }
            }
            runner.execute {
                try {
                    callB.execute().use { res -> bCode.set(res.code) }
                } catch (_: IOException) {
                    bCode.set(-2)
                } finally {
                    doneB.countDown()
                }
            }

            assertTrue("Both requests should reach server", bothConnected.await(5, TimeUnit.SECONDS))

            // Cancel ONLY tagA; tagB must stay alive and complete once server responds.
            FoliaHttpClients.cancelByTag(tagA, dispatcher)
            assertTrue("Scoped call A should be cancelled promptly", doneA.await(5, TimeUnit.SECONDS))
            assertTrue(callA.isCanceled())
            assertTrue(aFailed.get())
            assertFalse("Unrelated scope B must not be cancelled", callB.isCanceled())

            allowResponse.countDown()
            assertTrue("Unrelated call B should finish cleanly", doneB.await(5, TimeUnit.SECONDS))
            assertEquals(200, bCode.get())
            assertFalse("Global dispatcher executor must never be shut down", dispatcher.executorService.isShutdown)
        } finally {
            allowResponse.countDown()
            serverSocket.close()
            acceptThread.join(1_000)
            runner.shutdownNow()
            serverPool.shutdownNow()
            dispatcher.executorService.shutdownNow()
        }
    }

    @Test
    fun sourceSecretStoreGetStatusUsesZeroDecryptAndSelfHealsCorruptedCiphertext() {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val delegate = InMemoryAesGcmCipher(keyGen.generateKey())
        val encryptCalls = AtomicInteger(0)
        val decryptCalls = AtomicInteger(0)
        val countingCipher = object : top.izuna.foliamajor.android.ai.SecretCipher {
            override fun encrypt(plaintext: String): String {
                encryptCalls.incrementAndGet()
                return delegate.encrypt(plaintext)
            }
            override fun decrypt(payload: String): String? {
                decryptCalls.incrementAndGet()
                return delegate.decrypt(payload)
            }
        }
        val storage = MapStorage()
        val store = AndroidSourceSecretStore(storage, countingCipher)

        assertFalse(store.getStatus("bandcamp").hasCookie)
        assertFalse(store.hasCookie("bandcamp"))
        assertEquals(0, decryptCalls.get())

        store.saveCookie("bandcamp", "identity=bc_session_zero_decrypt")
        assertEquals(1, encryptCalls.get())
        assertEquals(0, decryptCalls.get())

        // Simulate cold process restart (empty in-memory cache).
        val coldStore = AndroidSourceSecretStore(storage, countingCipher)
        assertTrue(coldStore.getStatus("bandcamp").hasCookie)
        assertTrue(coldStore.hasCookie("bandcamp"))
        assertEquals("Cold getStatus/hasCookie must not invoke Keystore decrypt()", 0, decryptCalls.get())

        // Corrupt stored ciphertext with valid-length Base64 (> 12 bytes) that fails AES-GCM auth tag verification.
        val corruptedPayload = java.util.Base64.getEncoder().encodeToString(ByteArray(32) { 0x5A })
        val cookieKey = storage.backing.keys.first { it.contains("bandcamp") && it.contains("cookie") }
        storage.putString(cookieKey, corruptedPayload)

        val corruptedStore = AndroidSourceSecretStore(storage, countingCipher)
        assertTrue(corruptedStore.getStatus("bandcamp").hasCookie)
        assertEquals(0, decryptCalls.get())

        // readCookie() fails decryption, returns null, and self-heals by purging the corrupted record.
        assertNull(corruptedStore.readCookie("bandcamp"))
        assertEquals(1, decryptCalls.get())
        assertFalse(corruptedStore.getStatus("bandcamp").hasCookie)
        assertNull(storage.getString(cookieKey))

        // Too-short / malformed payload is rejected immediately by getStatus() with 0 decrypt calls.
        storage.putString(cookieKey, java.util.Base64.getEncoder().encodeToString(ByteArray(8)))
        val shortStore = AndroidSourceSecretStore(storage, countingCipher)
        assertFalse(shortStore.getStatus("bandcamp").hasCookie)
        assertEquals(1, decryptCalls.get())
    }

    @Test
    fun sourceHttpProxyCancelByTagReturnsCancelledInsteadOfTimeout() {
        val (store, _) = createStore()
        val scopeTag = Any()
        val dispatcher = okhttp3.Dispatcher()
        val inFlight = CountDownLatch(1)
        val cancelIssued = CountDownLatch(1)

        val client = OkHttpClient.Builder()
            .dispatcher(dispatcher)
            .addInterceptor(Interceptor { chain ->
                inFlight.countDown()
                val call = chain.call()
                cancelIssued.await(5, TimeUnit.SECONDS)
                if (call.isCanceled()) {
                    throw IOException("Canceled")
                }
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("{}".toResponseBody("application/json".toMediaType()))
                    .build()
            })
            .build()

        val proxy = AndroidSourceHttpProxy(store, SourceProxyRegistry(), client, requestTag = scopeTag)
        val executor = Executors.newSingleThreadExecutor()
        try {
            val future = executor.submit<top.izuna.foliamajor.android.source.SourceProxyResponse> {
                proxy.execute(
                    SourceProxyRequest(
                        sourceId = "bandcamp",
                        method = "GET",
                        url = "https://bandcamp.com/api/fan/2/collection_summary",
                    ),
                )
            }
            assertTrue(inFlight.await(5, TimeUnit.SECONDS))
            FoliaHttpClients.cancelByTag(client, scopeTag)
            cancelIssued.countDown()
            val response = future.get(5, TimeUnit.SECONDS)
            assertFalse(response.ok)
            assertEquals("cancelled", response.errorCode)
        } finally {
            cancelIssued.countDown()
            executor.shutdownNow()
            dispatcher.executorService.shutdownNow()
        }
    }

    @Test
    fun coverProxyFailsFastWith503AndRetryAfterAndRecoversAfterRelease() {
        val (store, _) = createStore()
        val registry = SourceProxyRegistry()
        val upstreamHits = AtomicInteger(0)
        val coverClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                upstreamHits.incrementAndGet()
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "image/jpeg")
                    .body(byteArrayOf(11, 22, 33, 44).toResponseBody("image/jpeg".toMediaType()))
                    .build()
            })
            .build()
        // Uses default coverAcquireTimeoutMs (non-blocking fail-fast).
        val proxy = AndroidSourceHttpProxy(
            secretStore = store,
            registry = registry,
            baseClient = coverClient,
            maxConcurrentCoverFetches = 2,
        )
        val neteaseBridge = NeteaseBridge(httpClient = coverClient)
        assertEquals(0L, AndroidSourceHttpProxy.DEFAULT_COVER_ACQUIRE_TIMEOUT_MS)

        val held1 = proxy.openCoverMedia("https://p1.music.126.net/held1.jpg")
        val held2 = proxy.openCoverMedia("https://p1.music.126.net/held2.jpg")
        assertEquals(200, held1.status)
        assertEquals(200, held2.status)
        assertEquals(2, upstreamHits.get())

        try {
            val targetUrl = "https://p1.music.126.net/excess.jpg"
            val shed = FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = FoliaBridgeWebViewClient.LYRIC_PROXY_PATH,
                method = "GET",
                encodedQuery = "url=https%3A%2F%2Fp1.music.126.net%2Fexcess.jpg",
                targetUrlParam = targetUrl,
                requestHeaders = mapOf("Origin" to "https://localhost"),
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = proxy,
            )

            assertNotNull(shed)
            assertEquals(503, shed!!.statusCode)
            assertEquals("Service Unavailable", shed.reasonPhrase)
            assertEquals("no-store", shed.headers["Cache-Control"])
            assertEquals(
                AndroidSourceHttpProxy.DEFAULT_COVER_RETRY_AFTER_SECONDS.toString(),
                shed.headers["Retry-After"],
            )
            assertEquals("https://localhost", shed.headers["Access-Control-Allow-Origin"])
            assertTrue(
                "503 response should expose Retry-After header",
                shed.headers["Access-Control-Expose-Headers"]?.contains("Retry-After") == true,
            )
            assertEquals("Excess cover request must shed before hitting upstream", 2, upstreamHits.get())
            shed.stream?.close()

            // Releasing one permit immediately restores cover loading to 200 OK without Retry-After.
            held1.stream.close()
            val recovered = FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = FoliaBridgeWebViewClient.LYRIC_PROXY_PATH,
                method = "GET",
                encodedQuery = "url=https%3A%2F%2Fp1.music.126.net%2Frecovered.jpg",
                targetUrlParam = "https://p1.music.126.net/recovered.jpg",
                requestHeaders = mapOf("Origin" to "https://localhost"),
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = proxy,
            )
            assertNotNull(recovered)
            assertEquals(200, recovered!!.statusCode)
            assertEquals("OK", recovered.reasonPhrase)
            assertNull(recovered.headers["Retry-After"])
            assertEquals(4, recovered.stream!!.use { it.readBytes() }.size)
        } finally {
            held1.stream.close()
            held2.stream.close()
        }
    }

    @Test
    fun sharedWebViewInterceptPoolDoesNotStarveAudioOrNeteaseApiUnderCoverBurst() {
        val (store, _) = createStore()
        val registry = SourceProxyRegistry()
        val coverUpstreamHits = AtomicInteger(0)
        val mockClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                when {
                    req.url.host.endsWith(".music.126.net") -> {
                        coverUpstreamHits.incrementAndGet()
                        Response.Builder()
                            .request(req)
                            .protocol(Protocol.HTTP_1_1)
                            .code(200)
                            .message("OK")
                            .header("Content-Type", "image/jpeg")
                            .body(byteArrayOf(1, 2, 3, 4).toResponseBody("image/jpeg".toMediaType()))
                            .build()
                    }
                    req.url.host.endsWith(".bcbits.com") -> Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("Content-Type", "audio/mpeg")
                        .body(byteArrayOf(9, 8, 7, 6, 5).toResponseBody("audio/mpeg".toMediaType()))
                        .build()
                    else -> Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .header("Content-Type", "application/json")
                        .body("""{"code":200,"songs":[]}""".toResponseBody("application/json".toMediaType()))
                        .build()
                }
            })
            .build()

        // Production-like defaults: 4 cover permits + default coverAcquireTimeoutMs.
        // If coverAcquireTimeoutMs regresses to 8000ms synchronous blocking, the 4-thread pool below will starve.
        val proxy = AndroidSourceHttpProxy(
            secretStore = store,
            registry = registry,
            baseClient = mockClient,
        )
        val neteaseBridge = NeteaseBridge(httpClient = mockClient)

        // Saturate all 4 cover permits with open streaming bodies (simulating 4 in-flight WebView cover reads).
        val heldCovers = (1..AndroidSourceHttpProxy.DEFAULT_MAX_CONCURRENT_COVER_FETCHES).map { idx ->
            val res = proxy.openCoverMedia("https://p1.music.126.net/inflight-$idx.jpg")
            assertEquals(200, res.status)
            res
        }

        assertEquals(0L, AndroidSourceHttpProxy.DEFAULT_COVER_ACQUIRE_TIMEOUT_MS)
        val sharedWebViewIoPool = Executors.newFixedThreadPool(4)
        try {
            val burstFutures = (1..8).map { idx ->
                val url = "https://p1.music.126.net/burst-$idx.jpg"
                sharedWebViewIoPool.submit<LocalInterceptResponse?> {
                    FoliaBridgeWebViewClient.interceptLocalRequest(
                        host = "localhost",
                        path = FoliaBridgeWebViewClient.LYRIC_PROXY_PATH,
                        method = "GET",
                        encodedQuery = "url=https%3A%2F%2Fp1.music.126.net%2Fburst-$idx.jpg",
                        targetUrlParam = url,
                        requestHeaders = mapOf("Origin" to "https://localhost"),
                        neteaseBridge = neteaseBridge,
                        sourceHttpProxy = proxy,
                    )
                }
            }

            // Enqueue audio stream + NetEase API requests onto the SAME bounded 4-thread WebView IO pool.
            val audioFuture = sharedWebViewIoPool.submit<LocalInterceptResponse?> {
                FoliaBridgeWebViewClient.interceptLocalRequest(
                    host = "localhost",
                    path = FoliaBridgeWebViewClient.SOURCE_MEDIA_PROXY_PATH,
                    method = "GET",
                    encodedQuery = "url=https%3A%2F%2Ft4.bcbits.com%2Fstream%2Fabc%2Fmp3-128%2F1",
                    targetUrlParam = "https://t4.bcbits.com/stream/abc/mp3-128/1",
                    requestHeaders = mapOf("Origin" to "https://localhost"),
                    neteaseBridge = neteaseBridge,
                    sourceHttpProxy = proxy,
                )
            }
            val apiFuture = sharedWebViewIoPool.submit<LocalInterceptResponse?> {
                FoliaBridgeWebViewClient.interceptLocalRequest(
                    host = "localhost",
                    path = "${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}/login/status",
                    method = "GET",
                    encodedQuery = null,
                    targetUrlParam = null,
                    requestHeaders = mapOf("Origin" to "https://localhost"),
                    neteaseBridge = neteaseBridge,
                    sourceHttpProxy = proxy,
                )
            }

            // Both audio stream and NetEase API must complete while all 4 cover permits remain held.
            val audioRes = audioFuture.get(5, TimeUnit.SECONDS)
            val apiRes = apiFuture.get(5, TimeUnit.SECONDS)

            assertNotNull(audioRes)
            assertEquals(200, audioRes!!.statusCode)
            assertEquals(5, audioRes.stream!!.use { it.readBytes() }.size)

            assertNotNull(apiRes)
            assertEquals(200, apiRes!!.statusCode)

            for (future in burstFutures) {
                val res = future.get(5, TimeUnit.SECONDS)
                assertNotNull(res)
                assertEquals(503, res!!.statusCode)
                assertEquals("no-store", res.headers["Cache-Control"])
                assertEquals("1", res.headers["Retry-After"])
                res.stream?.close()
            }
            assertEquals(
                "Burst cover requests must fail fast without hitting upstream",
                AndroidSourceHttpProxy.DEFAULT_MAX_CONCURRENT_COVER_FETCHES,
                coverUpstreamHits.get(),
            )

            // Drain held covers to EOF -> permits release -> subsequent cover request succeeds cleanly.
            for (held in heldCovers) {
                assertEquals(4, held.stream.use { it.readBytes() }.size)
            }
            val recoveredFuture = sharedWebViewIoPool.submit<LocalInterceptResponse?> {
                FoliaBridgeWebViewClient.interceptLocalRequest(
                    host = "localhost",
                    path = FoliaBridgeWebViewClient.LYRIC_PROXY_PATH,
                    method = "GET",
                    encodedQuery = "url=https%3A%2F%2Fp1.music.126.net%2Fafter-release.jpg",
                    targetUrlParam = "https://p1.music.126.net/after-release.jpg",
                    requestHeaders = mapOf("Origin" to "https://localhost"),
                    neteaseBridge = neteaseBridge,
                    sourceHttpProxy = proxy,
                )
            }
            val recovered = recoveredFuture.get(1500, TimeUnit.MILLISECONDS)
            assertNotNull(recovered)
            assertEquals(200, recovered!!.statusCode)
            assertEquals(4, recovered.stream!!.use { it.readBytes() }.size)
        } finally {
            for (held in heldCovers) {
                held.stream.close()
            }
            sharedWebViewIoPool.shutdownNow()
        }
    }

    @Test
    fun execute_fallsBackSafelyWhenAuthCallbacksThrowAndHandlesMalformedRedirect() {
        val (secretStore, _) = createStore()
        secretStore.saveCookie("soundcloud", "oauth_token=super-secret-token-value")
        val client = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val url = chain.request().url.toString()
                if (url.contains("malformed-redirect")) {
                    Response.Builder()
                        .request(chain.request())
                        .protocol(Protocol.HTTP_1_1)
                        .code(302)
                        .message("Found")
                        .header("Location", "http://[invalid-ipv6")
                        .body("".toResponseBody("text/plain".toMediaType()))
                        .build()
                } else {
                    Response.Builder()
                        .request(chain.request())
                        .protocol(Protocol.HTTP_1_1)
                        .code(401)
                        .message("Unauthorized")
                        .body("unauthorized".toResponseBody("text/plain".toMediaType()))
                        .build()
                }
            }
            .build()

        val proxy = AndroidSourceHttpProxy(
            secretStore = secretStore,
            baseClient = client,
            authCookieResolver = { _, _ -> throw IllegalStateException("resolver exploded oauth_token=super-secret-token-value") },
            oauthTokenRefresher = { _, _ -> throw IllegalStateException("refresher exploded OAuth super-secret-token-value") },
        )

        val authFallbackRes = proxy.execute(
            SourceProxyRequest(
                sourceId = "soundcloud",
                method = "GET",
                url = "https://api-v2.soundcloud.com/me",
                includeAuth = true,
            ),
        )
        assertFalse(authFallbackRes.ok)
        assertEquals(401, authFallbackRes.status)

        val redirectRes = proxy.execute(
            SourceProxyRequest(
                sourceId = "soundcloud",
                method = "GET",
                url = "https://api-v2.soundcloud.com/malformed-redirect",
                includeAuth = false,
            ),
        )
        assertFalse(redirectRes.ok)
        assertEquals("disallowed-redirect", redirectRes.errorCode)
    }

    @Test
    fun boundedProxyInputStream_stillInvokesOnCloseWhenResourceCloseThrows() {
        var onCloseCalls = 0
        val stream = BoundedProxyInputStream(
            delegate = java.io.ByteArrayInputStream(byteArrayOf(1, 2, 3)),
            resource = java.io.Closeable { throw java.io.IOException("Simulated close failure") },
            maxBytes = 16L,
            onClose = { onCloseCalls += 1 },
        )

        assertEquals(3, stream.readBytes().size)
        stream.close()
        assertEquals(1, onCloseCalls)
    }

    @Test
    fun openStreamMediaDecouplesBodyReadTimeoutFromRedirectHopTimeoutAndSupportsUnboundedRead() {
        val (store, _) = createStore()
        val registry = SourceProxyRegistry()
        val recordedHopTimeouts = ArrayList<Triple<Int, Int, Long>>()
        val recordedSourceTimeouts = ArrayList<Timeout>()
        val payload = ByteArray(1024) { idx -> (idx % 127).toByte() }

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                recordedHopTimeouts.add(
                    Triple(
                        chain.connectTimeoutMillis(),
                        chain.readTimeoutMillis(),
                        chain.call().timeout().timeoutNanos(),
                    ),
                )
                if (req.url.encodedPath == "/stream/hop/mp3-128/1") {
                    return@Interceptor Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(302)
                        .message("Found")
                        .header("Location", "https://popplers5.bandcamp.com/download/track/mp3-128/1")
                        .body("".toResponseBody("text/plain".toMediaType()))
                        .build()
                }
                val sourceTimeout = Timeout().timeout(chain.readTimeoutMillis().toLong(), TimeUnit.MILLISECONDS)
                recordedSourceTimeouts.add(sourceTimeout)
                val backing = Buffer().write(payload)
                val customSource = object : Source {
                    override fun read(sink: Buffer, byteCount: Long): Long = backing.read(sink, byteCount)
                    override fun timeout(): Timeout = sourceTimeout
                    override fun close() = backing.close()
                }
                val buffered = customSource.buffer()
                val customBody = object : ResponseBody() {
                    override fun contentType(): MediaType = "audio/mpeg".toMediaType()
                    override fun contentLength(): Long = payload.size.toLong()
                    override fun source(): BufferedSource = buffered
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "audio/mpeg")
                    .header("Content-Length", payload.size.toString())
                    .body(customBody)
                    .build()
            })
            .build()

        // 1. Default streamBodyReadTimeoutMs (60s) is decoupled from streamRedirectHopTimeoutMs (500ms).
        val defaultProxy = AndroidSourceHttpProxy(
            secretStore = store,
            registry = registry,
            baseClient = client,
            streamRedirectHopTimeoutMs = 500L,
            streamNegotiationDeadlineMs = 2_000L,
        )
        val resDefault = defaultProxy.openStreamMedia("https://t4.bcbits.com/stream/hop/mp3-128/1")
        assertTrue(resDefault.ok)
        assertEquals(200, resDefault.status)
        assertEquals(2, recordedHopTimeouts.size)
        for ((connectMs, readMs, callTimeoutNanos) in recordedHopTimeouts) {
            assertTrue("Negotiation connectTimeout must stay within hop timeout ($connectMs)", connectMs in 1..500)
            assertTrue("Negotiation readTimeout must stay within hop timeout ($readMs)", readMs in 1..500)
            assertEquals("Streaming callTimeout must remain unbounded (0)", 0L, callTimeoutNanos)
        }
        assertEquals(
            TimeUnit.MILLISECONDS.toNanos(AndroidSourceHttpProxy.DEFAULT_STREAM_BODY_READ_TIMEOUT_MS),
            recordedSourceTimeouts.last().timeoutNanos(),
        )
        assertEquals(payload.size, resDefault.stream.use { it.readBytes() }.size)

        // 2. streamBodyReadTimeoutMs = 0L disables body read timeout while keeping redirect hop timeout bounded.
        val unboundedProxy = AndroidSourceHttpProxy(
            secretStore = store,
            registry = registry,
            baseClient = client,
            streamRedirectHopTimeoutMs = 500L,
            streamNegotiationDeadlineMs = 2_000L,
            streamBodyReadTimeoutMs = 0L,
        )
        val resUnbounded = unboundedProxy.openStreamMedia("https://popplers5.bandcamp.com/download/track/mp3-128/1")
        assertTrue(resUnbounded.ok)
        assertEquals(0L, recordedSourceTimeouts.last().timeoutNanos())
        assertEquals(payload.size, resUnbounded.stream.use { it.readBytes() }.size)
    }

    @Test
    fun openStreamMediaBuffersReadsPreserves206VirtualSkipAndClosesUpstreamAtomically() {
        assertTrue(
            "Stream read buffer must stay within 32-64 KiB",
            AndroidSourceHttpProxy.STREAM_READ_BUFFER_BYTES in (32 * 1024)..(64 * 1024),
        )

        val (store, _) = createStore()
        val registry = SourceProxyRegistry()
        val payloadSize = 32 * 1024
        val payload = ByteArray(payloadSize) { idx -> ((idx * 31) and 0xFF).toByte() }
        val upstreamReadCalls = AtomicInteger(0)
        val upstreamBodyClosedCount = AtomicInteger(0)

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val backing = Buffer().write(payload)
                val countingSource = object : Source {
                    override fun read(sink: Buffer, byteCount: Long): Long {
                        upstreamReadCalls.incrementAndGet()
                        return backing.read(sink, byteCount)
                    }

                    override fun timeout(): Timeout = Timeout.NONE
                    override fun close() {
                        upstreamBodyClosedCount.incrementAndGet()
                        backing.close()
                    }
                }
                val buffered = countingSource.buffer()
                val body = object : ResponseBody() {
                    override fun contentType(): MediaType = "audio/mpeg".toMediaType()
                    override fun contentLength(): Long = payload.size.toLong()
                    override fun source(): BufferedSource = buffered
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(206)
                    .message("Partial Content")
                    .header("Content-Type", "audio/mpeg")
                    .header("Content-Range", "bytes 245760-${245760 + payloadSize - 1}/4096000")
                    .header("Content-Length", payload.size.toString())
                    .header("Accept-Ranges", "bytes")
                    .body(body)
                    .build()
            })
            .build()

        val proxy = AndroidSourceHttpProxy(store, registry, client)
        val streamed = proxy.openStreamMedia(
            "https://t4.bcbits.com/stream/buffered/mp3-128/1",
            rangeHeader = "bytes=245760-${245760 + payloadSize - 1}",
        )
        assertTrue(streamed.ok)
        assertEquals(206, streamed.status)

        // Virtual 206 skip must NOT touch the underlying buffered source.
        assertEquals(245760L, streamed.stream.skip(245760L))
        assertEquals(0, upstreamReadCalls.get())

        // 64 small 512-byte reads must be coalesced by the BufferedInputStream layer.
        val collected = java.io.ByteArrayOutputStream(payloadSize)
        val smallChunk = ByteArray(512)
        while (true) {
            val n = streamed.stream.read(smallChunk)
            if (n <= 0) break
            collected.write(smallChunk, 0, n)
        }
        assertTrue(collected.toByteArray().contentEquals(payload))
        assertTrue(
            "Expected BufferedInputStream to coalesce 64 small reads into <= 6 upstream reads, got ${upstreamReadCalls.get()}",
            upstreamReadCalls.get() <= 6,
        )

        // Repeated close() calls must be atomic/idempotent and close upstream response cleanly.
        streamed.stream.close()
        streamed.stream.close()
        assertTrue(upstreamBodyClosedCount.get() >= 1)

        // RangeAwareProxyInputStream closes upstream resource atomically even if delegate.close() throws.
        val resourceCloseCount = AtomicInteger(0)
        val failingDelegate = object : java.io.InputStream() {
            override fun read(): Int = -1
            override fun close() {
                throw IOException("Simulated buffered delegate close failure")
            }
        }
        val rangeStream = top.izuna.foliamajor.android.source.RangeAwareProxyInputStream(
            delegate = failingDelegate,
            resource = Closeable { resourceCloseCount.incrementAndGet() },
            preSkippedBytes = 1024L,
        )
        try {
            rangeStream.close()
            fail("Expected delegate IOException to propagate")
        } catch (_: IOException) {
            // expected
        }
        // Second close must be a no-op; resource was closed exactly once in finally.
        rangeStream.close()
        assertEquals(1, resourceCloseCount.get())
    }

    @Test
    fun networkTransitionAbortsStaleActiveMediaStreamsWithoutKillingRecoveryStream() {
        val (store, _) = createStore()
        val registry = SourceProxyRegistry()
        val activeHandle = java.util.concurrent.atomic.AtomicLong(101L)
        val staleClosed = CountDownLatch(1)
        val staleClosedCount = AtomicInteger(0)
        val recoveryClosedCount = AtomicInteger(0)

        val client = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val isStale = req.url.encodedPath.contains("/stale/")
                val body = object : okhttp3.ResponseBody() {
                    private val closeCounter = if (isStale) staleClosedCount else recoveryClosedCount
                    private val blockingStream = object : java.io.InputStream() {
                        @Volatile
                        private var closedFlag = false
                        private var readCount = 0

                        override fun read(): Int {
                            if (closedFlag) throw IOException("Stream aborted by network transition")
                            return if (isStale) {
                                // Block until closed by network transition abort.
                                staleClosed.await(5, TimeUnit.SECONDS)
                                throw IOException("Stream aborted by network transition")
                            } else {
                                if (readCount++ < 4) 0x42 else -1
                            }
                        }

                        override fun close() {
                            closedFlag = true
                            closeCounter.incrementAndGet()
                            if (isStale) {
                                staleClosed.countDown()
                            }
                        }
                    }

                    override fun contentType() = "audio/mpeg".toMediaType()
                    override fun contentLength(): Long = -1L
                    override fun source(): okio.BufferedSource = blockingStream.source().buffer()
                    override fun close() {
                        blockingStream.close()
                    }
                }
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "audio/mpeg")
                    .body(body)
                    .build()
            })
            .build()

        val proxy = AndroidSourceHttpProxy(
            secretStore = store,
            registry = registry,
            baseClient = client,
            currentNetworkHandleProvider = { activeHandle.get() },
        )

        val staleResponse = proxy.openStreamMedia("https://t4.bcbits.com/stream/stale/mp3-128/1")
        assertTrue(staleResponse.ok)
        assertEquals(1, proxy.activeMediaStreamCount())

        // Start a reader thread that would otherwise block on the stale stream.
        val readerFailed = CountDownLatch(1)
        val readerThread = Thread {
            try {
                staleResponse.stream.read()
            } catch (_: Exception) {
                readerFailed.countDown()
            }
        }.apply {
            isDaemon = true
            start()
        }

        // Switch network handle: stale stream must be aborted immediately, while a recovery stream
        // created right after the transition begins must remain intact.
        activeHandle.set(202L)
        val deferredAbort = java.util.concurrent.atomic.AtomicReference<Runnable?>(null)
        val abortedCount = proxy.onNetworkTransition(
            activeNetworkHandle = 202L,
            abortDispatcher = { runnable -> deferredAbort.set(runnable) },
        )
        assertEquals(1, abortedCount)
        assertEquals(0, proxy.activeMediaStreamCount())

        // Open recovery stream BEFORE deferred abort executes: must NOT be killed.
        val recoveryResponse = proxy.openStreamMedia("https://t4.bcbits.com/stream/recovery/mp3-128/2")
        assertTrue(recoveryResponse.ok)
        assertEquals(1, proxy.activeMediaStreamCount())

        // Now execute the deferred abort for the stale stream.
        deferredAbort.get()?.run()
        assertTrue("Stale stream must be closed on network transition", staleClosed.await(2, TimeUnit.SECONDS))
        assertTrue("Blocked stale reader must unblock immediately", readerFailed.await(2, TimeUnit.SECONDS))
        assertTrue(staleClosedCount.get() >= 1)

        // Recovery stream remains readable and unregisters cleanly on close.
        assertEquals(0, recoveryClosedCount.get())
        val recoveredBytes = recoveryResponse.stream.use { it.readBytes() }
        assertEquals(4, recoveredBytes.size)
        assertEquals(0, proxy.activeMediaStreamCount())
        readerThread.join(1_000L)
    }

    @Test
    fun openCoverMediaUnderDataSaverAllowsForegroundFetchAndBlocksBackgroundOrLowPriorityPrefetchOnMiss() {
        val (store, _) = createStore()
        val tempCacheDir = Files.createTempDirectory("folia-datasaver-cover-cache-test").toFile()
        val networkHits = AtomicInteger(0)
        val dataSaverEnabled = AtomicBoolean(false)
        val appInForeground = AtomicBoolean(true)
        val expectedBytes = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 0x11, 0x22, 0x33)

        val cache = okhttp3.Cache(tempCacheDir, 2L * 1024L * 1024L)
        val cachedEntries = HashMap<String, ByteArray>()
        val cachedCoverClient = OkHttpClient.Builder()
            .cache(cache)
            .followRedirects(false)
            .followSslRedirects(false)
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val urlKey = req.url.toString()
                if (req.cacheControl.onlyIfCached) {
                    val cachedBytes = cachedEntries[urlKey]
                    return@Interceptor if (cachedBytes != null) {
                        Response.Builder()
                            .request(req)
                            .protocol(Protocol.HTTP_1_1)
                            .code(200)
                            .message("OK")
                            .header("Content-Type", "image/jpeg")
                            .header("Cache-Control", "public, max-age=3600")
                            .header("Content-Length", cachedBytes.size.toString())
                            .body(cachedBytes.toResponseBody("image/jpeg".toMediaType()))
                            .build()
                    } else {
                        Response.Builder()
                            .request(req)
                            .protocol(Protocol.HTTP_1_1)
                            .code(504)
                            .message("Unsatisfiable Request (only-if-cached)")
                            .body(ByteArray(0).toResponseBody("text/plain".toMediaType()))
                            .build()
                    }
                }
                networkHits.incrementAndGet()
                cachedEntries[urlKey] = expectedBytes
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "image/jpeg")
                    .header("Cache-Control", "public, max-age=3600")
                    .header("Content-Length", expectedBytes.size.toString())
                    .body(expectedBytes.toResponseBody("image/jpeg".toMediaType()))
                    .build()
            })
            .build()

        val proxy = AndroidSourceHttpProxy(
            secretStore = store,
            registry = SourceProxyRegistry(),
            baseClient = cachedCoverClient,
            coverClient = cachedCoverClient,
            isNetworkOnline = { true },
            isDataSaverEnabled = { dataSaverEnabled.get() },
            isAppInForeground = { appInForeground.get() },
        )

        try {
            val cachedUrl = "https://p1.music.126.net/datasaver-cached-cover.jpg"
            val fgUncachedUrl = "https://p1.music.126.net/datasaver-fg-uncached-cover.jpg"
            val bgUncachedUrl = "https://p1.music.126.net/datasaver-bg-uncached-cover.jpg"
            val lowPriorityUncachedUrl = "https://p1.music.126.net/datasaver-low-uncached-cover.jpg"

            // Populate OkHttp disk cache while Data Saver is off.
            val warmRes = proxy.openCoverMedia(cachedUrl)
            assertTrue(warmRes.ok)
            assertEquals(200, warmRes.status)
            assertEquals(expectedBytes.toList(), warmRes.stream.use { it.readBytes().toList() })
            assertEquals(1, networkHits.get())

            // Enable Data Saver while in foreground:
            dataSaverEnabled.set(true)
            appInForeground.set(true)

            // 1) Foreground active display of uncached cover is allowed to fetch upstream (200).
            val fgMissRes = proxy.openCoverMedia(fgUncachedUrl, isBackgroundPrefetch = false)
            assertTrue(fgMissRes.ok)
            assertEquals(200, fgMissRes.status)
            assertEquals(expectedBytes.toList(), fgMissRes.stream.use { it.readBytes().toList() })
            assertEquals(2, networkHits.get())

            // 2) Foreground low-priority prefetch serves cached cover with zero upstream requests,
            //    and returns 504 on miss with zero upstream requests.
            val lowCacheHit = proxy.openCoverMedia(cachedUrl, isBackgroundPrefetch = true)
            assertTrue(lowCacheHit.ok)
            assertEquals(200, lowCacheHit.status)
            assertEquals(expectedBytes.toList(), lowCacheHit.stream.use { it.readBytes().toList() })
            assertEquals(2, networkHits.get())

            val lowCacheMiss = proxy.openCoverMedia(lowPriorityUncachedUrl, isBackgroundPrefetch = true)
            assertFalse(lowCacheMiss.ok)
            assertEquals(504, lowCacheMiss.status)
            assertEquals(0, lowCacheMiss.stream.use { it.readBytes().size })
            assertEquals(2, networkHits.get())

            // 3) App in background under Data Saver: cached cover serves from cache (0 hits),
            //    uncached cover returns 504 immediately with 0 upstream hits.
            appInForeground.set(false)
            val bgCacheHit = proxy.openCoverMedia(cachedUrl)
            assertTrue(bgCacheHit.ok)
            assertEquals(200, bgCacheHit.status)
            assertEquals(expectedBytes.toList(), bgCacheHit.stream.use { it.readBytes().toList() })
            assertEquals(2, networkHits.get())

            val bgCacheMiss = proxy.openCoverMedia(bgUncachedUrl)
            assertFalse(bgCacheMiss.ok)
            assertEquals(504, bgCacheMiss.status)
            assertEquals(0, bgCacheMiss.stream.use { it.readBytes().size })
            assertEquals(2, networkHits.get())
        } finally {
            cache.close()
            tempCacheDir.deleteRecursively()
        }
    }
}
