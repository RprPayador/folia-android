package top.izuna.foliamajor.android

// FoliaBridgeWebViewClient shouldInterceptRequest 本地路由、TestUri 查询解析、CORS 预检白名单、URL 解码边界与网易云离线代理的纯 JVM 单元测试。
import android.net.TestUri
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import com.getcapacitor.Bridge
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.local.AndroidLocalCoverStore
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.local.AndroidLocalMediaProxy
import top.izuna.foliamajor.android.local.LocalMediaDataSource
import top.izuna.foliamajor.android.local.LocalMediaFileMeta
import top.izuna.foliamajor.android.local.OpenedLocalMediaStream
import top.izuna.foliamajor.android.netease.NeteaseBridge
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.SourceProxyRegistry
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.KeyGenerator

class FoliaBridgeWebViewClientRoutingTest {

    private class InMemoryKeyValueStorage : KeyValueStorage {
        private val backing = LinkedHashMap<String, String>()
        override fun getString(key: String): String? = backing[key]
        override fun putString(key: String, value: String) {
            backing[key] = value
        }
        override fun remove(key: String) {
            backing.remove(key)
        }
    }

    private class FakeWebResourceRequest(
        private val requestUrl: Uri,
        private val requestMethod: String = "GET",
        private val headers: Map<String, String> = emptyMap(),
    ) : WebResourceRequest {
        override fun getUrl(): Uri = requestUrl
        override fun isForMainFrame(): Boolean = false
        override fun isRedirect(): Boolean = false
        override fun hasGesture(): Boolean = false
        override fun getMethod(): String = requestMethod
        override fun getRequestHeaders(): Map<String, String> = headers
    }

    @Suppress("UNCHECKED_CAST")
    private fun <T> allocateJvmStub(clazz: Class<T>): T {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val field = unsafeClass.getDeclaredField("theUnsafe")
        field.isAccessible = true
        val unsafe = field.get(null)
        val allocateInstance = unsafeClass.getMethod("allocateInstance", Class::class.java)
        return allocateInstance.invoke(unsafe, clazz) as T
    }

    private fun createSourceHttpProxy(interceptor: Interceptor): AndroidSourceHttpProxy {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val store = AndroidSourceSecretStore(InMemoryKeyValueStorage(), InMemoryAesGcmCipher(keyGen.generateKey()))
        val client = OkHttpClient.Builder().addInterceptor(interceptor).build()
        return AndroidSourceHttpProxy(store, SourceProxyRegistry(), client)
    }

    private fun createLocalMediaProxy(
        treeUri: String = "content://com.android.externalstorage.documents/tree/primary%3AMusic",
        docUri: String = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Fsong.mp3",
        audioBytes: ByteArray = "local-audio-bytes".toByteArray(StandardCharsets.UTF_8),
        throwOnMeta: Boolean = false,
    ): AndroidLocalMediaProxy {
        val dataSource = object : LocalMediaDataSource {
            override fun getAuthorizedTreeUris(): Set<String> = setOf(treeUri)
            override fun queryFileMeta(documentUri: String): LocalMediaFileMeta? {
                if (throwOnMeta) error("local media exploded")
                return if (documentUri == docUri) {
                    LocalMediaFileMeta(size = audioBytes.size.toLong(), mimeType = "audio/mpeg", displayName = "song.mp3")
                } else {
                    null
                }
            }
            override fun openStream(documentUri: String, startOffset: Long): OpenedLocalMediaStream? =
                if (documentUri == docUri) OpenedLocalMediaStream(ByteArrayInputStream(audioBytes)) else null
            override fun extractEmbeddedCover(documentUri: String): ByteArray? = null
        }
        return AndroidLocalMediaProxy(dataSource)
    }

    private fun createRecordingClient(
        neteaseBridge: NeteaseBridge = NeteaseBridge(OkHttpClient()),
        sourceHttpProxy: AndroidSourceHttpProxy? = null,
        localMediaProxy: AndroidLocalMediaProxy? = null,
        localCoverStore: AndroidLocalCoverStore? = null,
        convertedResponses: MutableList<LocalInterceptResponse>,
        superCalls: MutableList<String>,
        superReturnValue: WebResourceResponse? = null,
    ): FoliaBridgeWebViewClient {
        val capacitorBridge = allocateJvmStub(Bridge::class.java)
        return object : FoliaBridgeWebViewClient(
            bridge = capacitorBridge,
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = sourceHttpProxy,
            localMediaProxy = localMediaProxy,
            localCoverStore = localCoverStore,
        ) {
            override fun convertToWebResourceResponse(response: LocalInterceptResponse): WebResourceResponse {
                convertedResponses.add(response)
                return allocateJvmStub(WebResourceResponse::class.java)
            }

            override fun callSuperShouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? {
                superCalls.add(request.url.toString())
                return superReturnValue
            }
        }
    }

    private fun encodeUrlParam(url: String): String =
        URLEncoder.encode(url, StandardCharsets.UTF_8.name())

    private fun createOfflineMediaSourceProxy(
        audioPayload: ByteArray,
        playlistBody: String,
    ): AndroidSourceHttpProxy = createSourceHttpProxy { chain ->
        val req = chain.request()
        val path = req.url.encodedPath
        when {
            path.endsWith(".m3u8") -> Response.Builder()
                .request(req)
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .header("Content-Type", "application/vnd.apple.mpegurl")
                .body(playlistBody.toResponseBody("application/vnd.apple.mpegurl".toMediaType()))
                .build()
            req.header("Range") == "bytes=0-3" -> Response.Builder()
                .request(req)
                .protocol(Protocol.HTTP_1_1)
                .code(206)
                .message("Partial Content")
                .header("Content-Type", "audio/mpeg")
                .header("Content-Range", "bytes 0-3/16")
                .header("Accept-Ranges", "bytes")
                .header("Content-Length", "4")
                .body(audioPayload.copyOfRange(0, 4).toResponseBody("audio/mpeg".toMediaType()))
                .build()
            req.method == "HEAD" -> Response.Builder()
                .request(req)
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .header("Content-Type", "audio/mpeg")
                .header("Content-Length", audioPayload.size.toString())
                .header("Accept-Ranges", "bytes")
                .body(ByteArray(0).toResponseBody("audio/mpeg".toMediaType()))
                .build()
            else -> Response.Builder()
                .request(req)
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .header("Content-Type", "audio/mpeg")
                .header("Content-Length", audioPayload.size.toString())
                .header("Accept-Ranges", "bytes")
                .body(audioPayload.toResponseBody("audio/mpeg".toMediaType()))
                .build()
        }
    }

    private fun createOfflineNeteaseBridge(
        upstreamMode: AtomicReference<String>,
        capturedCookies: CopyOnWriteArrayList<String>,
    ): NeteaseBridge {
        val okHttp = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                capturedCookies.add(req.header("Cookie").orEmpty())
                when (upstreamMode.get()) {
                    "502" -> throw IOException("simulated upstream network failure")
                    "503" -> Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(503)
                        .message("Service Unavailable")
                        .body("""{"code":503,"msg":"busy"}""".toResponseBody("application/json".toMediaType()))
                        .build()
                    else -> Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body("""{"code":200,"account":{"id":42}}""".toResponseBody("application/json".toMediaType()))
                        .build()
                }
            })
            .build()
        return NeteaseBridge(okHttp)
    }

    @Test
    fun testUriSeparatesPathQueryFragmentAndParsesQueryParameters() {
        val uri = TestUri("https://localhost/__folia_source_api/media?url=https%3A%2F%2Fp1.music.126.net%2Ftrack%2B1.mp3&bg=1#section")
        assertEquals("https", uri.scheme)
        assertEquals("localhost", uri.host)
        assertEquals("/__folia_source_api/media", uri.path)
        assertEquals("url=https%3A%2F%2Fp1.music.126.net%2Ftrack%2B1.mp3&bg=1", uri.encodedQuery)
        assertEquals("https://p1.music.126.net/track+1.mp3", uri.getQueryParameter("url"))
        assertEquals("1", uri.getQueryParameter("bg"))
        assertNull(uri.getQueryParameter("missing"))
        assertEquals("section", uri.fragment)

        val noQueryUri = TestUri("content://com.android.externalstorage.documents/tree/primary%3AMusic")
        assertEquals("content", noQueryUri.scheme)
        assertEquals("com.android.externalstorage.documents", noQueryUri.host)
        assertEquals("/tree/primary%3AMusic", noQueryUri.path)
        assertNull(noQueryUri.encodedQuery)
        assertNull(noQueryUri.getQueryParameter("url"))
    }

    @Test
    fun shouldInterceptRequestRoutesAllFourLocalRoutesAndPassesThroughWhenUnmatchedOrDisabled() {
        val tempDir = File(System.getProperty("java.io.tmpdir"), "folia-webview-route-test-${UUID.randomUUID()}")
        tempDir.mkdirs()
        try {
            val webViewStub = allocateJvmStub(WebView::class.java)
            val assetId = "sha256:${"a".repeat(64)}"
            val coverStore = AndroidLocalCoverStore(rootDir = tempDir).apply {
                write(assetId, "cover-bytes".toByteArray(StandardCharsets.UTF_8), "image/jpeg")
            }
            val treeUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
            val docUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Fsong.mp3"
            val sourceHttpProxy = createSourceHttpProxy { chain ->
                val req = chain.request()
                val isCover = req.url.encodedPath.endsWith(".jpg")
                val bodyBytes = if (isCover) byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte()) else "audio".toByteArray()
                val mime = if (isCover) "image/jpeg" else "audio/mpeg"
                Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                    .header("Content-Type", mime).body(bodyBytes.toResponseBody(mime.toMediaType())).build()
            }
            val converted = mutableListOf<LocalInterceptResponse>()
            val superCalls = mutableListOf<String>()
            val superResponse = allocateJvmStub(WebResourceResponse::class.java)
            val client = createRecordingClient(
                sourceHttpProxy = sourceHttpProxy,
                localMediaProxy = createLocalMediaProxy(treeUri = treeUri, docUri = docUri),
                localCoverStore = coverStore,
                convertedResponses = converted,
                superCalls = superCalls,
                superReturnValue = superResponse,
            )

            val localMediaQuery = "${AndroidLocalLibraryHelper.QUERY_PARAM_TREE_URI}=${encodeUrlParam(treeUri)}" +
                "&${AndroidLocalLibraryHelper.QUERY_PARAM_DOCUMENT_URI}=${encodeUrlParam(docUri)}"
            val localMediaUrl = "https://localhost/__folia_local_media?$localMediaQuery"
            val coverTarget = encodeUrlParam("https://p1.music.126.net/cover.jpg")
            val mediaTarget = encodeUrlParam("https://t4.bcbits.com/stream/song.mp3")
            val interceptedUrls = listOf(
                "https://localhost/__folia_cover/$assetId",
                localMediaUrl,
                "https://127.0.0.1/__folia_source_api/netease/scrobble/v1",
                "https://localhost/api/lyric-proxy?url=$coverTarget",
                "https://localhost/__folia_source_media?url=$mediaTarget",
                "https://localhost/__folia_source_api/media?url=$mediaTarget",
            )
            interceptedUrls.forEach { url ->
                assertNotNull(client.shouldInterceptRequest(webViewStub, FakeWebResourceRequest(TestUri(url))))
            }
            assertEquals(List(6) { 200 }, converted.map { it.statusCode })
            converted.forEach { it.stream?.close() }
            assertTrue(superCalls.isEmpty())

            val passThroughUrls = listOf(
                "https://localhost/assets/app.js",
                "https://localhost/__folia_source_api/media?url=${encodeUrlParam("https://evil.example.com/x.mp3")}",
                "https://example.com/__folia_source_api/netease/scrobble/v1",
            )
            passThroughUrls.forEach { url ->
                assertSame(superResponse, client.shouldInterceptRequest(webViewStub, FakeWebResourceRequest(TestUri(url))))
            }
            assertEquals(3, superCalls.size)

            val minimalSuperCalls = mutableListOf<String>()
            val minimalClient = createRecordingClient(
                convertedResponses = mutableListOf(),
                superCalls = minimalSuperCalls,
                superReturnValue = superResponse,
            )
            listOf(
                "https://localhost/__folia_cover/$assetId",
                localMediaUrl,
                "https://localhost/__folia_source_api/media?url=$mediaTarget",
            ).forEach { url ->
                assertSame(superResponse, minimalClient.shouldInterceptRequest(webViewStub, FakeWebResourceRequest(TestUri(url))))
            }
            assertEquals(3, minimalSuperCalls.size)
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun shouldInterceptRequestUsesGetQueryParameterFallbackAndMapsUnhandledErrorTo502() {
        val webViewStub = allocateJvmStub(WebView::class.java)
        val requestedUrls = CopyOnWriteArrayList<String>()
        val sourceHttpProxy = createSourceHttpProxy { chain ->
            val req = chain.request()
            requestedUrls.add(req.url.toString())
            Response.Builder()
                .request(req)
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .header("Content-Type", "audio/mpeg")
                .body("ok-audio".toByteArray().toResponseBody("audio/mpeg".toMediaType()))
                .build()
        }
        val converted = mutableListOf<LocalInterceptResponse>()
        val superCalls = mutableListOf<String>()
        val client = createRecordingClient(
            sourceHttpProxy = sourceHttpProxy,
            localMediaProxy = createLocalMediaProxy(throwOnMeta = true),
            convertedResponses = converted,
            superCalls = superCalls,
        )

        val fallbackUri = object : TestUri("https://localhost/__folia_source_api/media") {
            override fun getEncodedQuery(): String? = null
            override fun getQueryParameter(key: String): String? =
                if (key == "url") "https://t4.bcbits.com/stream/fallback.mp3" else null
        }
        assertNotNull(client.shouldInterceptRequest(webViewStub, FakeWebResourceRequest(fallbackUri)))
        assertEquals(listOf("https://t4.bcbits.com/stream/fallback.mp3"), requestedUrls)
        assertEquals(1, converted.size)
        assertEquals(200, converted[0].statusCode)
        converted[0].stream?.close()

        val treeUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
        val docUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Fsong.mp3"
        val errorQuery = "${AndroidLocalLibraryHelper.QUERY_PARAM_TREE_URI}=${encodeUrlParam(treeUri)}" +
            "&${AndroidLocalLibraryHelper.QUERY_PARAM_DOCUMENT_URI}=${encodeUrlParam(docUri)}"
        val errorReq = FakeWebResourceRequest(TestUri("https://localhost/__folia_local_media?$errorQuery"))
        assertNotNull(client.shouldInterceptRequest(webViewStub, errorReq))
        assertEquals(2, converted.size)
        assertEquals(502, converted[1].statusCode)
        assertEquals("Bad Gateway", converted[1].reasonPhrase)
        assertEquals("IllegalStateException", JSONObject(String(converted[1].body, StandardCharsets.UTF_8)).getString("msg"))
        assertTrue(superCalls.isEmpty())
    }

    @Test
    fun optionsPreflightAndOriginAllowlistEchoTrustedOriginsAndFallbackUntrustedToLocalhost() {
        val neteaseBridge = NeteaseBridge(OkHttpClient())
        val sourceHttpProxy = createSourceHttpProxy { chain ->
            throw AssertionError("OPTIONS preflight must not hit upstream: ${chain.request().url}")
        }

        val cases = listOf(
            mapOf("Origin" to "https://localhost") to "https://localhost",
            mapOf("origin" to "http://localhost") to "http://localhost",
            mapOf("Origin" to "https://127.0.0.1") to "https://127.0.0.1",
            mapOf("Origin" to "https://evil.example.com") to "https://localhost",
            mapOf("Origin" to "   ") to "https://localhost",
            null to "https://localhost",
        )

        for ((headers, expectedOrigin) in cases) {
            val preflight = FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = FoliaBridgeWebViewClient.SOURCE_API_MEDIA_PROXY_PATH,
                method = "OPTIONS",
                encodedQuery = null,
                targetUrlParam = null,
                requestHeaders = headers,
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = sourceHttpProxy,
            )
            assertNotNull("Expected 204 preflight response for $headers", preflight)
            val response = preflight ?: continue
            assertEquals(204, response.statusCode)
            assertEquals("No Content", response.reasonPhrase)
            assertEquals(0, response.body.size)
            assertEquals(expectedOrigin, response.headers["Access-Control-Allow-Origin"])
            assertEquals("true", response.headers["Access-Control-Allow-Credentials"])
            assertEquals("GET, HEAD, OPTIONS", response.headers["Access-Control-Allow-Methods"])
            assertEquals("Origin", response.headers["Vary"])
            assertEquals("3600", response.headers["Access-Control-Max-Age"])
            assertTrue(
                "Preflight allow-headers must include X-Folia-Cover-Priority",
                response.headers["Access-Control-Allow-Headers"]?.contains("X-Folia-Cover-Priority") == true,
            )
        }
    }

    @Test
    fun sourceApiMediaProxySupportsGetHeadAndRangeRequests() {
        val neteaseBridge = NeteaseBridge(OkHttpClient())
        val audioPayload = "0123456789abcdef".toByteArray(StandardCharsets.UTF_8)
        val sourceHttpProxy = createOfflineMediaSourceProxy(audioPayload, "#EXTM3U\n")
        val audioQuery = "url=${encodeUrlParam("https://t4.bcbits.com/stream/track.mp3")}"

        val getRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.SOURCE_API_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = audioQuery,
            targetUrlParam = null,
            requestHeaders = mapOf("Origin" to "http://localhost"),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = sourceHttpProxy,
        )
        assertEquals(200, getRes?.statusCode)
        assertEquals("OK", getRes?.reasonPhrase)
        assertNull(getRes?.encoding)
        assertEquals("public, max-age=3600", getRes?.headers?.get("Cache-Control"))
        assertEquals("http://localhost", getRes?.headers?.get("Access-Control-Allow-Origin"))
        assertArrayEquals(audioPayload, getRes?.stream?.use { it.readBytes() })

        val headRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.SOURCE_API_MEDIA_PROXY_PATH,
            method = "HEAD",
            encodedQuery = audioQuery,
            targetUrlParam = null,
            requestHeaders = null,
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = sourceHttpProxy,
        )
        assertEquals(200, headRes?.statusCode)
        assertEquals(audioPayload.size.toString(), headRes?.headers?.get("Content-Length"))
        assertEquals(0, headRes?.stream?.use { it.readBytes() }?.size)

        val rangeRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.SOURCE_API_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = audioQuery,
            targetUrlParam = null,
            requestHeaders = mapOf("Range" to "bytes=0-3"),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = sourceHttpProxy,
        )
        assertEquals(206, rangeRes?.statusCode)
        assertEquals("Partial Content", rangeRes?.reasonPhrase)
        assertEquals("bytes 0-3/16", rangeRes?.headers?.get("Content-Range"))
        assertArrayEquals(audioPayload.copyOfRange(0, 4), rangeRes?.stream?.use { it.readBytes() })
    }

    @Test
    fun sourceApiMediaProxyMarksM3u8NoStoreAndReturnsNullForPolicyRejectedUrl() {
        val neteaseBridge = NeteaseBridge(OkHttpClient())
        val playlistBody = "#EXTM3U\n#EXT-X-VERSION:3\nsegment0.ts\n"
        val sourceHttpProxy = createOfflineMediaSourceProxy(ByteArray(0), playlistBody)

        val m3u8Res = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.SOURCE_API_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = "url=${encodeUrlParam("https://cf-hls-media.sndcdn.com/live/index.m3u8?token=abc")}",
            targetUrlParam = null,
            requestHeaders = null,
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = sourceHttpProxy,
        )
        assertEquals(200, m3u8Res?.statusCode)
        assertEquals("utf-8", m3u8Res?.encoding)
        assertEquals("no-store", m3u8Res?.headers?.get("Cache-Control"))
        assertEquals(playlistBody, String(m3u8Res?.stream?.use { it.readBytes() } ?: ByteArray(0), StandardCharsets.UTF_8))

        val rejected = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.SOURCE_API_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = "url=${encodeUrlParam("https://evil.example.com/secret.mp3")}",
            targetUrlParam = null,
            requestHeaders = null,
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = sourceHttpProxy,
        )
        assertNull(rejected)
    }

    @Test
    fun extractEncodedQueryParamPreservesSignedPlusUtf8AndMalformedPercentSequences() {
        val signedQuery = "foo=1&url=https%3A%2F%2Fcdn.example.com%2Fsig%3Da+b%2Bc%26name%3D%E4%B8%AD%E6%96%87&tail=2"
        assertEquals(
            "https://cdn.example.com/sig=a+b+c&name=中文",
            FoliaBridgeWebViewClient.extractEncodedQueryParam(signedQuery, "url"),
        )
        assertEquals("abc%ZZdef%2", FoliaBridgeWebViewClient.extractEncodedQueryParam("k=abc%ZZdef%2", "k"))
        assertEquals("tail%", FoliaBridgeWebViewClient.extractEncodedQueryParam("k=tail%", "k"))
        assertNull(FoliaBridgeWebViewClient.extractEncodedQueryParam(null, "url"))
        assertNull(FoliaBridgeWebViewClient.extractEncodedQueryParam("   ", "url"))
        assertNull(FoliaBridgeWebViewClient.extractEncodedQueryParam("url=abc", ""))
        assertNull(FoliaBridgeWebViewClient.extractEncodedQueryParam("other=abc", "url"))
    }

    @Test
    fun neteaseApiPrefixExtractsCaseInsensitiveCookiesAndSetsLocalCorsHeaders() {
        val capturedCookies = CopyOnWriteArrayList<String>()
        val neteaseBridge = createOfflineNeteaseBridge(AtomicReference("200"), capturedCookies)

        val upperRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = "${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}/login/status",
            method = "GET",
            encodedQuery = "cookie=${encodeUrlParam("MUSIC_U=token_query_1")}",
            targetUrlParam = null,
            requestHeaders = mapOf("Cookie" to "__csrf=csrf_upper_1"),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
        )
        assertEquals(200, upperRes?.statusCode)
        assertEquals("OK", upperRes?.reasonPhrase)
        assertEquals("no-store", upperRes?.headers?.get("Cache-Control"))
        assertEquals("https://localhost", upperRes?.headers?.get("Access-Control-Allow-Origin"))
        assertEquals("true", upperRes?.headers?.get("Access-Control-Allow-Credentials"))
        assertTrue(capturedCookies.last().contains("__csrf=csrf_upper_1"))
        assertTrue(capturedCookies.last().contains("MUSIC_U=token_query_1"))

        val lowerRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "127.0.0.1",
            path = "${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}/login/status",
            method = "GET",
            encodedQuery = "cookie=${encodeUrlParam("MUSIC_U=token_query_2")}",
            targetUrlParam = null,
            requestHeaders = mapOf("cookie" to "__csrf=csrf_lower_2"),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
        )
        assertEquals(200, lowerRes?.statusCode)
        assertTrue(capturedCookies.last().contains("__csrf=csrf_lower_2"))
        assertTrue(capturedCookies.last().contains("MUSIC_U=token_query_2"))
    }

    @Test
    fun neteaseApiPrefixMapsStatusPhrasesNormalizesEmptySuffixAndRejectsNonLocalHost() {
        val upstreamMode = AtomicReference("200")
        val neteaseBridge = createOfflineNeteaseBridge(upstreamMode, CopyOnWriteArrayList())

        val badReq = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = "${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}/login/qr/create",
            method = "GET",
            encodedQuery = null,
            targetUrlParam = null,
            requestHeaders = null,
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
        )
        assertEquals(400, badReq?.statusCode)
        assertEquals("Bad Request", badReq?.reasonPhrase)

        val emptySuffix = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.NETEASE_API_PREFIX,
            method = "GET",
            encodedQuery = null,
            targetUrlParam = null,
            requestHeaders = null,
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
        )
        assertEquals(404, emptySuffix?.statusCode)
        assertEquals("Not Found", emptySuffix?.reasonPhrase)

        upstreamMode.set("502")
        val badGateway = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = "${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}/login/status",
            method = "GET",
            encodedQuery = null,
            targetUrlParam = null,
            requestHeaders = null,
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
        )
        assertEquals(502, badGateway?.statusCode)
        assertEquals("Bad Gateway", badGateway?.reasonPhrase)

        upstreamMode.set("503")
        val otherStatus = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = "${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}/login/status",
            method = "GET",
            encodedQuery = null,
            targetUrlParam = null,
            requestHeaders = null,
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
        )
        assertEquals(503, otherStatus?.statusCode)
        assertEquals("Response", otherStatus?.reasonPhrase)

        val nonLocal = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "music.163.com",
            path = "${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}/login/status",
            method = "GET",
            encodedQuery = null,
            targetUrlParam = null,
            requestHeaders = null,
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
        )
        assertNull(nonLocal)
    }
}
