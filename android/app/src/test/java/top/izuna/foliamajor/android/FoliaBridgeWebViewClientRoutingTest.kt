package top.izuna.foliamajor.android

import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.netease.NeteaseBridge
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import java.io.IOException
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import javax.crypto.KeyGenerator

// FoliaBridgeWebViewClient CORS 预检、Origin 白名单回落、媒体代理别名、URL 解码边界与网易云路由的 JVM 单元测试。
class FoliaBridgeWebViewClientRoutingTest {

    private class InMemoryStorage : KeyValueStorage {
        private val map = LinkedHashMap<String, String>()
        override fun getString(key: String): String? = map[key]
        override fun putString(key: String, value: String) {
            map[key] = value
        }
        override fun remove(key: String) {
            map.remove(key)
        }
    }

    private fun createSourceHttpProxy(interceptor: Interceptor): AndroidSourceHttpProxy {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val secretStore = AndroidSourceSecretStore(
            storage = InMemoryStorage(),
            cipher = InMemoryAesGcmCipher(keyGen.generateKey()),
        )
        val okHttp = OkHttpClient.Builder().addInterceptor(interceptor).build()
        return AndroidSourceHttpProxy(secretStore = secretStore, baseClient = okHttp, coverClient = okHttp)
    }

    private fun urlEncode(value: String): String = URLEncoder.encode(value, StandardCharsets.UTF_8.name())

    private fun buildTextResponse(
        chain: Interceptor.Chain,
        code: Int,
        body: String,
        mediaType: String = "application/json",
    ): Response = Response.Builder()
        .request(chain.request())
        .protocol(Protocol.HTTP_1_1)
        .code(code)
        .message("Status $code")
        .body(body.toResponseBody(mediaType.toMediaType()))
        .build()

    private fun createMediaAliasProxy(
        fullPayload: ByteArray,
        observedMethodsAndRanges: MutableList<Pair<String, String?>>,
    ): AndroidSourceHttpProxy = createSourceHttpProxy(Interceptor { chain ->
        val req = chain.request()
        observedMethodsAndRanges.add(req.method to req.header("Range"))
        when {
            req.url.encodedPath.endsWith(".m3u8") -> buildTextResponse(chain, 200, "#EXTM3U\n", "application/vnd.apple.mpegurl")
            req.method == "HEAD" -> Response.Builder()
                .request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .header("Content-Length", fullPayload.size.toString())
                .header("Accept-Ranges", "bytes")
                .body(ByteArray(0).toResponseBody("audio/mpeg".toMediaType()))
                .build()
            req.header("Range") == "bytes=2-5" -> Response.Builder()
                .request(req).protocol(Protocol.HTTP_1_1).code(206).message("Partial Content")
                .header("Content-Range", "bytes 2-5/10")
                .header("Accept-Ranges", "bytes")
                .body(fullPayload.copyOfRange(2, 6).toResponseBody("audio/mpeg".toMediaType()))
                .build()
            else -> Response.Builder()
                .request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .header("Accept-Ranges", "bytes")
                .body(fullPayload.toResponseBody("audio/mpeg".toMediaType()))
                .build()
        }
    })

    @Test
    fun optionsPreflightAndCorsOriginAllowlistEchoTrustedAndFallbackUntrustedOrigins() {
        val jpegBytes = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 0x00, 0x10)
        val sourceProxy = createSourceHttpProxy(Interceptor { chain ->
            Response.Builder()
                .request(chain.request())
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .header("Content-Type", "image/jpeg")
                .body(jpegBytes.toResponseBody("image/jpeg".toMediaType()))
                .build()
        })
        val neteaseBridge = NeteaseBridge(OkHttpClient())

        val originCases = listOf(
            mapOf("Origin" to "https://localhost") to "https://localhost",
            mapOf("Origin" to "http://localhost") to "http://localhost",
            mapOf("origin" to "  https://127.0.0.1  ") to "https://127.0.0.1",
            mapOf("Origin" to "https://evil.example.com") to "https://localhost",
            mapOf("Origin" to "http://127.0.0.1") to "https://localhost",
            mapOf("Origin" to "https://localhost:8080") to "https://localhost",
            mapOf("Origin" to "   ") to "https://localhost",
            emptyMap<String, String>() to "https://localhost",
            null to "https://localhost",
        )

        for ((headers, expectedOrigin) in originCases) {
            val preflight = requireNotNull(
                FoliaBridgeWebViewClient.interceptLocalRequest(
                    host = "localhost",
                    path = FoliaBridgeWebViewClient.SOURCE_API_MEDIA_PROXY_PATH,
                    method = "OPTIONS",
                    encodedQuery = null,
                    targetUrlParam = null,
                    requestHeaders = headers,
                    neteaseBridge = neteaseBridge,
                    sourceHttpProxy = sourceProxy,
                ),
            )
            assertEquals(204, preflight.statusCode)
            assertEquals("No Content", preflight.reasonPhrase)
            assertEquals("text/plain", preflight.mimeType)
            assertEquals("utf-8", preflight.encoding)
            assertEquals(0, preflight.body.size)
            assertEquals(expectedOrigin, preflight.headers["Access-Control-Allow-Origin"])
            assertEquals("true", preflight.headers["Access-Control-Allow-Credentials"])
            assertEquals("GET, HEAD, OPTIONS", preflight.headers["Access-Control-Allow-Methods"])
            assertEquals("Range, Accept, Content-Type, X-Folia-Cover-Priority", preflight.headers["Access-Control-Allow-Headers"])
            assertEquals("Content-Range, Content-Length, Accept-Ranges", preflight.headers["Access-Control-Expose-Headers"])
            assertEquals("3600", preflight.headers["Access-Control-Max-Age"])
            assertEquals("Origin", preflight.headers["Vary"])
        }

        val getUntrusted = requireNotNull(
            FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = FoliaBridgeWebViewClient.LYRIC_PROXY_PATH,
                method = "GET",
                encodedQuery = "url=${urlEncode("https://p1.music.126.net/cover.jpg")}",
                targetUrlParam = null,
                requestHeaders = mapOf("Origin" to "https://attacker.invalid"),
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = sourceProxy,
            ),
        )
        assertEquals(200, getUntrusted.statusCode)
        assertEquals("https://localhost", getUntrusted.headers["Access-Control-Allow-Origin"])
        assertEquals("Origin", getUntrusted.headers["Vary"])
        requireNotNull(getUntrusted.stream).use { it.readBytes() }
    }

    @Test
    fun sourceApiMediaProxyAliasHandlesGetHeadAndRangeRequests() {
        val fullPayload = "0123456789".toByteArray(StandardCharsets.UTF_8)
        val observed = mutableListOf<Pair<String, String?>>()
        val sourceProxy = createMediaAliasProxy(fullPayload, observed)
        val neteaseBridge = NeteaseBridge(OkHttpClient())
        val audioUrl = "https://t4.bcbits.com/stream/track.mp3"

        val getAudio = requireNotNull(
            FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = FoliaBridgeWebViewClient.SOURCE_API_MEDIA_PROXY_PATH,
                method = "GET",
                encodedQuery = "url=${urlEncode(audioUrl)}",
                targetUrlParam = null,
                requestHeaders = mapOf("Origin" to "http://localhost"),
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = sourceProxy,
            ),
        )
        assertEquals(200, getAudio.statusCode)
        assertEquals("OK", getAudio.reasonPhrase)
        assertNull(getAudio.encoding)
        assertEquals("public, max-age=3600", getAudio.headers["Cache-Control"])
        assertEquals("http://localhost", getAudio.headers["Access-Control-Allow-Origin"])
        assertArrayEquals(fullPayload, requireNotNull(getAudio.stream).use { it.readBytes() })

        val headAudio = requireNotNull(
            FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = FoliaBridgeWebViewClient.SOURCE_API_MEDIA_PROXY_PATH,
                method = "HEAD",
                encodedQuery = "url=${urlEncode(audioUrl)}",
                targetUrlParam = null,
                requestHeaders = null,
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = sourceProxy,
            ),
        )
        assertEquals(200, headAudio.statusCode)
        assertEquals("10", headAudio.headers["Content-Length"])
        assertEquals(0, requireNotNull(headAudio.stream).use { it.readBytes() }.size)

        val rangeAudio = requireNotNull(
            FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = FoliaBridgeWebViewClient.SOURCE_API_MEDIA_PROXY_PATH,
                method = "GET",
                encodedQuery = "url=${urlEncode(audioUrl)}",
                targetUrlParam = null,
                requestHeaders = mapOf("range" to "bytes=2-5"),
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = sourceProxy,
            ),
        )
        assertEquals(206, rangeAudio.statusCode)
        assertEquals("Partial Content", rangeAudio.reasonPhrase)
        assertEquals("bytes 2-5/10", rangeAudio.headers["Content-Range"])
        assertArrayEquals("2345".toByteArray(StandardCharsets.UTF_8), requireNotNull(rangeAudio.stream).use { it.readBytes() })
        assertEquals(listOf("GET" to null, "HEAD" to null, "GET" to "bytes=2-5"), observed)
    }

    @Test
    fun sourceApiMediaProxyAliasHandlesOptionsPlaylistNoStoreAndPolicyRejection() {
        val observed = mutableListOf<Pair<String, String?>>()
        val sourceProxy = createMediaAliasProxy("audio".toByteArray(StandardCharsets.UTF_8), observed)
        val neteaseBridge = NeteaseBridge(OkHttpClient())

        val optionsRes = requireNotNull(
            FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = FoliaBridgeWebViewClient.SOURCE_API_MEDIA_PROXY_PATH,
                method = "OPTIONS",
                encodedQuery = null,
                targetUrlParam = null,
                requestHeaders = mapOf("Origin" to "https://127.0.0.1"),
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = sourceProxy,
            ),
        )
        assertEquals(204, optionsRes.statusCode)
        assertEquals("https://127.0.0.1", optionsRes.headers["Access-Control-Allow-Origin"])

        val playlistUrl = "https://cf-hls-media.sndcdn.com/playlist/index.m3u8?token=abc"
        val playlist = requireNotNull(
            FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = FoliaBridgeWebViewClient.SOURCE_API_MEDIA_PROXY_PATH,
                method = "GET",
                encodedQuery = "url=${urlEncode(playlistUrl)}",
                targetUrlParam = null,
                requestHeaders = null,
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = sourceProxy,
            ),
        )
        assertEquals(200, playlist.statusCode)
        assertEquals("utf-8", playlist.encoding)
        assertEquals("no-store", playlist.headers["Cache-Control"])
        assertEquals("#EXTM3U\n", String(requireNotNull(playlist.stream).use { it.readBytes() }, StandardCharsets.UTF_8))

        val rejected = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.SOURCE_API_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = "url=${urlEncode("https://evil.example.com/audio.mp3")}",
            targetUrlParam = null,
            requestHeaders = null,
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = sourceProxy,
        )
        assertNull(rejected)
        assertEquals(listOf("GET" to null), observed)
    }

    @Test
    fun extractEncodedQueryParamPreservesLiteralPlusDecodesUtf8AndToleratesMalformedPercent() {
        val signedQuery = "foo=1&url=https%3A%2F%2Ft4.bcbits.com%2Fstream%3Fsig%3Da+b%2Bc%2F1%3D%3D&bar=2"
        assertEquals(
            "https://t4.bcbits.com/stream?sig=a+b+c/1==",
            FoliaBridgeWebViewClient.extractEncodedQueryParam(signedQuery, "url"),
        )

        val utf8Query = "url=https%3A%2F%2Ft4.bcbits.com%2F%E9%9F%B3%E4%B9%90%2Ftrack.mp3"
        assertEquals(
            "https://t4.bcbits.com/音乐/track.mp3",
            FoliaBridgeWebViewClient.extractEncodedQueryParam(utf8Query, "url"),
        )

        assertEquals("abc%", FoliaBridgeWebViewClient.extractEncodedQueryParam("url=abc%", "url"))
        assertEquals("abc%2", FoliaBridgeWebViewClient.extractEncodedQueryParam("url=abc%2", "url"))
        assertEquals("a%ZZb%2Gc", FoliaBridgeWebViewClient.extractEncodedQueryParam("url=a%ZZb%2Gc", "url"))
        assertEquals("%ZZ/", FoliaBridgeWebViewClient.extractEncodedQueryParam("url=%ZZ%2F", "url"))

        assertNull(FoliaBridgeWebViewClient.extractEncodedQueryParam(null, "url"))
        assertNull(FoliaBridgeWebViewClient.extractEncodedQueryParam("   ", "url"))
        assertNull(FoliaBridgeWebViewClient.extractEncodedQueryParam("url=abc", ""))
        assertNull(FoliaBridgeWebViewClient.extractEncodedQueryParam("other=abc", "url"))
    }

    @Test
    fun neteaseRouteExtractsCaseInsensitiveCookiesAndRejectsExternalHost() {
        val capturedCookies = mutableListOf<String?>()
        val okHttp = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                capturedCookies.add(chain.request().header("Cookie"))
                buildTextResponse(chain, 200, """{"code":200,"account":{"id":42}}""")
            })
            .build()
        val neteaseBridge = NeteaseBridge(okHttp)

        val upperRes = requireNotNull(
            FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = "${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}/login/status",
                method = "GET",
                encodedQuery = null,
                targetUrlParam = null,
                requestHeaders = mapOf("Cookie" to "MUSIC_U=upper_token"),
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = null,
            ),
        )
        assertEquals(200, upperRes.statusCode)
        assertEquals("OK", upperRes.reasonPhrase)
        assertEquals("application/json", upperRes.mimeType)
        assertEquals("utf-8", upperRes.encoding)
        assertEquals("no-store", upperRes.headers["Cache-Control"])
        assertEquals("https://localhost", upperRes.headers["Access-Control-Allow-Origin"])
        assertEquals("true", upperRes.headers["Access-Control-Allow-Credentials"])
        assertTrue(requireNotNull(capturedCookies.last()).contains("MUSIC_U=upper_token"))

        val lowerRes = requireNotNull(
            FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "127.0.0.1",
                path = "${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}/login/status",
                method = "GET",
                encodedQuery = null,
                targetUrlParam = null,
                requestHeaders = mapOf("cookie" to "MUSIC_U=lower_token"),
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = null,
            ),
        )
        assertEquals(200, lowerRes.statusCode)
        assertTrue(requireNotNull(capturedCookies.last()).contains("MUSIC_U=lower_token"))

        val externalRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "example.com",
            path = "${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}/login/status",
            method = "GET",
            encodedQuery = null,
            targetUrlParam = null,
            requestHeaders = mapOf("Cookie" to "MUSIC_U=secret"),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
        )
        assertNull(externalRes)
        assertEquals(2, capturedCookies.size)
        assertFalse(capturedCookies.any { it?.contains("MUSIC_U=secret") == true })
    }

    @Test
    fun neteaseRouteNormalizesEmptySuffixAndMapsStatusReasonPhrases() {
        var nextStatus = 200
        var nextBody = """{"code":200,"account":{"id":42}}"""
        var shouldFailIo = false
        val okHttp = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                if (shouldFailIo) throw IOException("simulated upstream outage")
                buildTextResponse(chain, nextStatus, nextBody)
            })
            .build()
        val neteaseBridge = NeteaseBridge(okHttp)

        fun callNetease(path: String): LocalInterceptResponse = requireNotNull(
            FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = path,
                method = "GET",
                encodedQuery = null,
                targetUrlParam = null,
                requestHeaders = null,
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = null,
            ),
        )

        val res200 = callNetease("${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}/login/status")
        assertEquals(200, res200.statusCode)
        assertEquals("OK", res200.reasonPhrase)

        val res400 = callNetease("${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}/login/qr/create")
        assertEquals(400, res400.statusCode)
        assertEquals("Bad Request", res400.reasonPhrase)

        val resEmptySuffix = callNetease(FoliaBridgeWebViewClient.NETEASE_API_PREFIX)
        assertEquals(404, resEmptySuffix.statusCode)
        assertEquals("Not Found", resEmptySuffix.reasonPhrase)

        shouldFailIo = true
        val res502 = callNetease("${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}/login/status")
        assertEquals(502, res502.statusCode)
        assertEquals("Bad Gateway", res502.reasonPhrase)

        shouldFailIo = false
        nextStatus = 503
        nextBody = """{"code":503,"msg":"Service Unavailable"}"""
        val res503 = callNetease("${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}/login/status")
        assertEquals(503, res503.statusCode)
        assertEquals("Response", res503.reasonPhrase)
        assertEquals("no-store", res503.headers["Cache-Control"])
        assertEquals("https://localhost", res503.headers["Access-Control-Allow-Origin"])
    }
}
