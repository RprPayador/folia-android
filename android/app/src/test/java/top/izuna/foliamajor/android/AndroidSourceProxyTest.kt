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
    fun coverProxyRespectsAllowlistAndRegistrySupportsFutureSources() {
        val (store, _) = createStore()
        val registry = SourceProxyRegistry()
        registry.register(
            SourceProxyPolicy(
                sourceId = "soundcloud",
                displayName = "SoundCloud",
                allowedHosts = setOf("soundcloud.com", "api-v2.soundcloud.com"),
                allowedHostSuffixes = setOf(".sndcdn.com"),
                cookieHosts = setOf("soundcloud.com", "api-v2.soundcloud.com"),
                cookieHostSuffixes = emptySet(),
                coverHostSuffixes = setOf(".sndcdn.com"),
                loginUrl = "https://soundcloud.com/signin",
                loginCookieDomain = "https://soundcloud.com",
                requiredCookieName = "oauth_token",
            ),
        )

        val proxy = AndroidSourceHttpProxy(store, registry)
        assertTrue(registry.isCoverUrlAllowed("https://f4.bcbits.com/img/a100_10.jpg"))
        assertTrue(registry.isCoverUrlAllowed("https://i1.sndcdn.com/artworks-0001-t500x500.jpg"))
        assertFalse(registry.isCoverUrlAllowed("https://evil.example.com/img.jpg"))
        assertFalse(registry.isCoverUrlAllowed("http://f4.bcbits.com/img/a100_10.jpg"))

        val forbidden = proxy.fetchCoverMedia("https://evil.example.com/img.jpg")
        assertFalse(forbidden.ok)
        assertEquals(403, forbidden.status)
    }
}
