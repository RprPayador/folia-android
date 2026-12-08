package top.izuna.foliamajor.android

import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.SourceProxyPolicy
import top.izuna.foliamajor.android.source.SourceProxyRegistry
import top.izuna.foliamajor.android.source.SourceProxyRequest
import top.izuna.foliamajor.android.source.SourceWebViewLoginDialog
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
}
