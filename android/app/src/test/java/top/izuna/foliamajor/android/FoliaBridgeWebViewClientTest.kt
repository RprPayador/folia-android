package top.izuna.foliamajor.android

// FoliaBridgeWebViewClient 页面生命周期回调、shouldInterceptRequest 分发、CORS 路由与网易云代理的 JVM 单元测试。
import android.graphics.Bitmap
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
import top.izuna.foliamajor.android.local.AndroidLocalMediaProxy
import top.izuna.foliamajor.android.local.LocalCoverThumbnailResult
import top.izuna.foliamajor.android.local.LocalMediaDataSource
import top.izuna.foliamajor.android.local.LocalMediaFileMeta
import top.izuna.foliamajor.android.local.OpenedLocalMediaStream
import top.izuna.foliamajor.android.netease.NeteaseBridge
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import java.io.ByteArrayInputStream
import java.io.File
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.UUID
import javax.crypto.KeyGenerator

class FoliaBridgeWebViewClientTest {

    @Suppress("UNCHECKED_CAST")
    private fun <T> allocateJvmStub(clazz: Class<T>): T {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val field = unsafeClass.getDeclaredField("theUnsafe")
        field.isAccessible = true
        val unsafe = field.get(null)
        val allocateInstance = unsafeClass.getMethod("allocateInstance", Class::class.java)
        return allocateInstance.invoke(unsafe, clazz) as T
    }

    @Test
    fun dispatchPageLifecycleCallbackRoutesEachEventToExactCallbackAndIgnoresNulls() {
        val events = mutableListOf<String>()

        FoliaBridgeWebViewClient.dispatchPageLifecycleCallback(
            event = PageLifecycleEvent.PAGE_STARTED,
            onPageReloadStarted = { events.add("started") },
            onPageCommitVisibleCallback = { events.add("commit_visible") },
            onPageReady = { events.add("ready") },
        )
        FoliaBridgeWebViewClient.dispatchPageLifecycleCallback(
            event = PageLifecycleEvent.PAGE_COMMIT_VISIBLE,
            onPageReloadStarted = { events.add("started") },
            onPageCommitVisibleCallback = { events.add("commit_visible") },
            onPageReady = { events.add("ready") },
        )
        FoliaBridgeWebViewClient.dispatchPageLifecycleCallback(
            event = PageLifecycleEvent.PAGE_FINISHED,
            onPageReloadStarted = { events.add("started") },
            onPageCommitVisibleCallback = { events.add("commit_visible") },
            onPageReady = { events.add("ready") },
        )

        assertEquals(listOf("started", "commit_visible", "ready"), events)

        // Null callbacks must be safe no-ops.
        FoliaBridgeWebViewClient.dispatchPageLifecycleCallback(event = PageLifecycleEvent.PAGE_STARTED)
        FoliaBridgeWebViewClient.dispatchPageLifecycleCallback(event = PageLifecycleEvent.PAGE_COMMIT_VISIBLE)
        FoliaBridgeWebViewClient.dispatchPageLifecycleCallback(event = PageLifecycleEvent.PAGE_FINISHED)
        assertEquals(listOf("started", "commit_visible", "ready"), events)
    }

    @Test
    fun pageLifecycleOverridesInvokeSuperThenCorrespondingCallbacksAndTolerateNullCallbacks() {
        val capacitorBridge = allocateJvmStub(Bridge::class.java)
        val webViewStub = allocateJvmStub(WebView::class.java)
        val neteaseBridge = NeteaseBridge(OkHttpClient())
        val events = mutableListOf<String>()

        val client = object : FoliaBridgeWebViewClient(
            bridge = capacitorBridge,
            neteaseBridge = neteaseBridge,
            onPageReloadStarted = { events.add("callback:reload_started") },
            onPageCommitVisibleCallback = { events.add("callback:commit_visible") },
            onPageReady = { events.add("callback:page_ready") },
        ) {
            override fun callSuperOnPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                events.add("super:started:$url")
            }

            override fun callSuperOnPageCommitVisible(view: WebView?, url: String?) {
                events.add("super:commit_visible:$url")
            }

            override fun callSuperOnPageFinished(view: WebView, url: String) {
                events.add("super:finished:$url")
            }
        }

        client.onPageStarted(webViewStub, "https://localhost/", null)
        client.onPageCommitVisible(webViewStub, "https://localhost/")
        client.onPageFinished(webViewStub, "https://localhost/")

        assertEquals(
            listOf(
                "super:started:https://localhost/",
                "callback:reload_started",
                "super:commit_visible:https://localhost/",
                "callback:commit_visible",
                "super:finished:https://localhost/",
                "callback:page_ready",
            ),
            events,
        )

        // Client constructed without optional callbacks must not throw on any page event.
        val silentEvents = mutableListOf<String>()
        val silentClient = object : FoliaBridgeWebViewClient(
            bridge = capacitorBridge,
            neteaseBridge = neteaseBridge,
        ) {
            override fun callSuperOnPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                silentEvents.add("super:started")
            }

            override fun callSuperOnPageCommitVisible(view: WebView?, url: String?) {
                silentEvents.add("super:commit_visible")
            }

            override fun callSuperOnPageFinished(view: WebView, url: String) {
                silentEvents.add("super:finished")
            }
        }

        silentClient.onPageStarted(null, "https://localhost/", null)
        silentClient.onPageCommitVisible(null, "https://localhost/")
        silentClient.onPageFinished(webViewStub, "https://localhost/")

        assertEquals(listOf("super:started", "super:commit_visible", "super:finished"), silentEvents)
    }

    @Test
    fun buildProxyErrorResponseReturns502JsonWithNoStoreAndLocalCorsHeaders() {
        val response = FoliaBridgeWebViewClient.buildProxyErrorResponse(
            IllegalStateException("proxy stream broke"),
        )

        assertEquals(502, response.statusCode)
        assertEquals("Bad Gateway", response.reasonPhrase)
        assertEquals("application/json", response.mimeType)
        assertEquals("utf-8", response.encoding)

        val bodyJson = JSONObject(String(response.body, StandardCharsets.UTF_8))
        assertEquals(502, bodyJson.getInt("code"))
        assertEquals("IllegalStateException", bodyJson.getString("msg"))

        assertEquals(
            mapOf(
                "Cache-Control" to "no-store",
                "Access-Control-Allow-Origin" to "https://localhost",
                "Access-Control-Allow-Credentials" to "true",
            ),
            response.headers,
        )
    }

    @Test
    fun isBackgroundCoverRequestParsesQueryAndHeaderMarkers() {
        assertEquals(false, FoliaBridgeWebViewClient.isBackgroundCoverRequest("url=https%3A%2F%2Fp1.music.126.net%2Fa.jpg", null))
        assertEquals(true, FoliaBridgeWebViewClient.isBackgroundCoverRequest("url=https%3A%2F%2Fp1.music.126.net%2Fa.jpg&bg=1", null))
        assertEquals(true, FoliaBridgeWebViewClient.isBackgroundCoverRequest("url=https%3A%2F%2Fp1.music.126.net%2Fa.jpg&bg=true", null))
        assertEquals(true, FoliaBridgeWebViewClient.isBackgroundCoverRequest("url=https%3A%2F%2Fp1.music.126.net%2Fa.jpg&priority=low", null))
        assertEquals(
            true,
            FoliaBridgeWebViewClient.isBackgroundCoverRequest(
                "url=https%3A%2F%2Fp1.music.126.net%2Fa.jpg",
                mapOf("x-folia-cover-priority" to "low"),
            ),
        )
        assertEquals(
            false,
            FoliaBridgeWebViewClient.isBackgroundCoverRequest(
                "url=https%3A%2F%2Fp1.music.126.net%2Fa.jpg",
                mapOf("X-Folia-Cover-Priority" to "high"),
            ),
        )
    }

    @Test
    fun interceptLocalRequestServesLocalCoverHitsThumbnails400And404() {
        val tempDir = File(System.getProperty("java.io.tmpdir"), "folia-webview-cover-test-${UUID.randomUUID()}")
        tempDir.mkdirs()
        try {
            val assetId = "sha256:${"c".repeat(64)}"
            val missingId = "sha256:${"d".repeat(64)}"
            val originalBytes = "original-cover-jpeg".toByteArray(StandardCharsets.UTF_8)
            val thumb512Bytes = "thumb-512-webp".toByteArray(StandardCharsets.UTF_8)
            val coverStore = AndroidLocalCoverStore(
                rootDir = tempDir,
                thumbnailGenerator = { _, size ->
                    if (size == 512) LocalCoverThumbnailResult(thumb512Bytes, "image/webp") else null
                },
            )
            coverStore.write(assetId, originalBytes, "image/jpeg")
            val neteaseBridge = NeteaseBridge(OkHttpClient())

            // 1. Direct hit returns 200 with immutable cache & nosniff headers.
            val hit = FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = "/__folia_cover/sha256%3A${"c".repeat(64)}",
                method = "GET",
                encodedQuery = null,
                targetUrlParam = null,
                requestHeaders = mapOf("Origin" to "https://localhost"),
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = null,
                localCoverStore = coverStore,
            )
            assertNotNull(hit)
            assertEquals(200, hit!!.statusCode)
            assertEquals("image/jpeg", hit.mimeType)
            assertEquals("public, max-age=31536000, immutable", hit.headers["Cache-Control"])
            assertEquals("nosniff", hit.headers["X-Content-Type-Options"])
            assertArrayEquals(originalBytes, hit.stream?.use { it.readBytes() })

            // 2. Thumbnail query parameter (?size=512) serves derived WebP.
            val thumb = FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = "/__folia_cover/$assetId",
                method = "GET",
                encodedQuery = "size=512",
                targetUrlParam = null,
                requestHeaders = null,
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = null,
                localCoverStore = coverStore,
            )
            assertNotNull(thumb)
            assertEquals(200, thumb!!.statusCode)
            assertEquals("image/webp", thumb.mimeType)
            assertArrayEquals(thumb512Bytes, thumb.stream?.use { it.readBytes() })

            // 3. Invalid ID / path traversal returns 400 Bad Request.
            val badTraversal = FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = "/__folia_cover/..%2F..%2Fsecret",
                method = "GET",
                encodedQuery = null,
                targetUrlParam = null,
                requestHeaders = null,
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = null,
                localCoverStore = coverStore,
            )
            assertNotNull(badTraversal)
            assertEquals(400, badTraversal!!.statusCode)

            // 4. Valid but missing asset returns 404 Not Found.
            val missing = FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "localhost",
                path = "/__folia_cover/$missingId",
                method = "GET",
                encodedQuery = null,
                targetUrlParam = null,
                requestHeaders = null,
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = null,
                localCoverStore = coverStore,
            )
            assertNotNull(missing)
            assertEquals(404, missing!!.statusCode)

            // 5. Non-localhost origin must NOT be intercepted.
            val externalHost = FoliaBridgeWebViewClient.interceptLocalRequest(
                host = "example.com",
                path = "/__folia_cover/$assetId",
                method = "GET",
                encodedQuery = null,
                targetUrlParam = null,
                requestHeaders = null,
                neteaseBridge = neteaseBridge,
                sourceHttpProxy = null,
                localCoverStore = coverStore,
            )
            assertNull(externalHost)
        } finally {
            tempDir.deleteRecursively()
        }
    }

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

    private class FakeWebResourceRequest(
        private val requestUri: Uri,
        private val requestMethod: String = "GET",
        private val headers: Map<String, String> = emptyMap(),
    ) : WebResourceRequest {
        override fun getUrl(): Uri = requestUri
        override fun isForMainFrame(): Boolean = false
        override fun isRedirect(): Boolean = false
        override fun hasGesture(): Boolean = false
        override fun getMethod(): String = requestMethod
        override fun getRequestHeaders(): Map<String, String> = headers
    }

    private open class RecordingWebViewClient(
        bridge: Bridge,
        neteaseBridge: NeteaseBridge,
        sourceHttpProxy: AndroidSourceHttpProxy? = null,
        localMediaProxy: AndroidLocalMediaProxy? = null,
        localCoverStore: AndroidLocalCoverStore? = null,
        val convertedSentinel: WebResourceResponse,
        val superSentinel: WebResourceResponse,
    ) : FoliaBridgeWebViewClient(
        bridge = bridge,
        neteaseBridge = neteaseBridge,
        sourceHttpProxy = sourceHttpProxy,
        localMediaProxy = localMediaProxy,
        localCoverStore = localCoverStore,
    ) {
        val convertedResponses = mutableListOf<LocalInterceptResponse>()
        val superRequests = mutableListOf<WebResourceRequest>()

        override fun convertToWebResourceResponse(localResponse: LocalInterceptResponse): WebResourceResponse {
            convertedResponses.add(localResponse)
            return convertedSentinel
        }

        override fun callSuperShouldInterceptRequest(
            view: WebView,
            request: WebResourceRequest,
        ): WebResourceResponse? {
            superRequests.add(request)
            return superSentinel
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

    private fun createLocalMediaProxy(
        treeUri: String,
        docUri: String,
        audioBytes: ByteArray,
        shouldThrow: Boolean = false,
    ): AndroidLocalMediaProxy {
        val dataSource = object : LocalMediaDataSource {
            override fun getAuthorizedTreeUris(): Set<String> {
                check(!shouldThrow) { "local media storage failed" }
                return setOf(treeUri)
            }

            override fun queryFileMeta(documentUri: String): LocalMediaFileMeta? =
                if (documentUri == docUri) LocalMediaFileMeta(audioBytes.size.toLong(), "audio/flac", "song.flac") else null

            override fun openStream(documentUri: String, startOffset: Long): OpenedLocalMediaStream? =
                if (documentUri == docUri) OpenedLocalMediaStream(ByteArrayInputStream(audioBytes)) else null

            override fun extractEmbeddedCover(documentUri: String): ByteArray? = null
        }
        return AndroidLocalMediaProxy(dataSource = dataSource)
    }

    private fun createRecordingClient(
        neteaseBridge: NeteaseBridge = NeteaseBridge(OkHttpClient()),
        sourceHttpProxy: AndroidSourceHttpProxy? = null,
        localMediaProxy: AndroidLocalMediaProxy? = null,
        localCoverStore: AndroidLocalCoverStore? = null,
    ): RecordingWebViewClient = RecordingWebViewClient(
        bridge = allocateJvmStub(Bridge::class.java),
        neteaseBridge = neteaseBridge,
        sourceHttpProxy = sourceHttpProxy,
        localMediaProxy = localMediaProxy,
        localCoverStore = localCoverStore,
        convertedSentinel = allocateJvmStub(WebResourceResponse::class.java),
        superSentinel = allocateJvmStub(WebResourceResponse::class.java),
    )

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

    @Test
    fun testUriParsesPathEncodedQueryAndQueryParameters() {
        val uri = TestUri("https://localhost/__folia_source_api/media?url=https%3A%2F%2Ft4.bcbits.com%2Fstream%3Fa%3D1&bg=1#frag")
        assertEquals("https", uri.scheme)
        assertEquals("localhost", uri.host)
        assertEquals("/__folia_source_api/media", uri.path)
        assertEquals("url=https%3A%2F%2Ft4.bcbits.com%2Fstream%3Fa%3D1&bg=1", uri.encodedQuery)
        assertEquals("https://t4.bcbits.com/stream?a=1", uri.getQueryParameter("url"))
        assertEquals("1", uri.getQueryParameter("bg"))
        assertNull(uri.getQueryParameter("missing"))
        assertEquals("frag", uri.fragment)

        val noQuery = TestUri("content://com.android.externalstorage.documents/tree/primary%3AAlbums")
        assertEquals("/tree/primary%3AAlbums", noQuery.path)
        assertNull(noQuery.encodedQuery)
        assertNull(noQuery.getQueryParameter("url"))
    }

    @Test
    fun shouldInterceptRequestDispatchesAllFourLocalRoutesAndConvertsResponses() {
        val tempDir = File(System.getProperty("java.io.tmpdir"), "folia-wv-routes-${UUID.randomUUID()}")
        tempDir.mkdirs()
        try {
            val webViewStub = allocateJvmStub(WebView::class.java)
            val assetId = "sha256:${"a".repeat(64)}"
            val coverBytes = "cover-bytes".toByteArray(StandardCharsets.UTF_8)
            val localAudioBytes = "local-flac-bytes".toByteArray(StandardCharsets.UTF_8)
            val coverStore = AndroidLocalCoverStore(rootDir = tempDir).apply { write(assetId, coverBytes, "image/jpeg") }
            val treeUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
            val docUri = "$treeUri/document/primary%3AMusic%2Fsong.flac"
            val localMediaProxy = createLocalMediaProxy(treeUri, docUri, localAudioBytes)
            val jpegPayload = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 0x00, 0x10)
            val audioPayload = "stream-payload".toByteArray(StandardCharsets.UTF_8)
            val sourceProxy = createSourceHttpProxy(Interceptor { chain ->
                val isCover = chain.request().url.encodedPath.endsWith(".jpg")
                val mime = if (isCover) "image/jpeg" else "audio/mpeg"
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", mime)
                    .body((if (isCover) jpegPayload else audioPayload).toResponseBody(mime.toMediaType()))
                    .build()
            })
            val client = createRecordingClient(
                neteaseBridge = NeteaseBridge(OkHttpClient()),
                sourceHttpProxy = sourceProxy,
                localMediaProxy = localMediaProxy,
                localCoverStore = coverStore,
            )

            // 1. Local cover route (127.0.0.1)
            val coverRes = client.shouldInterceptRequest(webViewStub, FakeWebResourceRequest(TestUri("https://127.0.0.1/__folia_cover/$assetId")))
            assertSame(client.convertedSentinel, coverRes)
            assertArrayEquals(coverBytes, requireNotNull(client.convertedResponses.last().stream).use { it.readBytes() })

            // 2. Local media route
            val localMediaUrl = "https://localhost/__folia_local_media?treeUri=${urlEncode(treeUri)}&documentUri=${urlEncode(docUri)}"
            val localMediaRes = client.shouldInterceptRequest(webViewStub, FakeWebResourceRequest(TestUri(localMediaUrl)))
            assertSame(client.convertedSentinel, localMediaRes)
            assertEquals(200, client.convertedResponses.last().statusCode)
            assertArrayEquals(localAudioBytes, requireNotNull(client.convertedResponses.last().stream).use { it.readBytes() })

            // 3. NetEase API route
            val neteaseRes = client.shouldInterceptRequest(
                webViewStub,
                FakeWebResourceRequest(TestUri("https://localhost/__folia_source_api/netease/user/cloud")),
            )
            assertSame(client.convertedSentinel, neteaseRes)
            assertEquals(200, client.convertedResponses.last().statusCode)

            // 4. Source proxy routes: /api/lyric-proxy, /__folia_source_media, /__folia_source_api/media
            val proxyCases = listOf(
                "https://localhost/api/lyric-proxy?url=${urlEncode("https://p1.music.126.net/cover.jpg")}" to jpegPayload,
                "https://localhost/__folia_source_media?url=${urlEncode("https://t4.bcbits.com/stream/1.mp3")}" to audioPayload,
                "https://localhost/__folia_source_api/media?url=${urlEncode("https://t4.bcbits.com/stream/2.mp3")}" to audioPayload,
            )
            for ((url, expectedBytes) in proxyCases) {
                val res = client.shouldInterceptRequest(webViewStub, FakeWebResourceRequest(TestUri(url)))
                assertSame(client.convertedSentinel, res)
                assertEquals(200, client.convertedResponses.last().statusCode)
                assertArrayEquals(expectedBytes, requireNotNull(client.convertedResponses.last().stream).use { it.readBytes() })
            }
            assertTrue("Expected zero super fallbacks for matched local routes", client.superRequests.isEmpty())
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun shouldInterceptRequestUsesGetQueryParameterFallbackWhenEncodedQueryIsNull() {
        val webViewStub = allocateJvmStub(WebView::class.java)
        val capturedUrls = mutableListOf<String>()
        val sourceProxy = createSourceHttpProxy(Interceptor { chain ->
            capturedUrls.add(chain.request().url.toString())
            buildTextResponse(chain, 200, "fallback-audio", "audio/mpeg")
        })
        val client = createRecordingClient(sourceHttpProxy = sourceProxy)
        val uriWithoutEncodedQuery = object : TestUri("https://localhost/__folia_source_api/media") {
            override fun getEncodedQuery(): String? = null
            override fun getQueryParameter(key: String): String? =
                if (key == "url") "https://t4.bcbits.com/stream/fallback.mp3" else null
        }

        val result = client.shouldInterceptRequest(webViewStub, FakeWebResourceRequest(uriWithoutEncodedQuery))
        assertSame(client.convertedSentinel, result)
        assertEquals(listOf("https://t4.bcbits.com/stream/fallback.mp3"), capturedUrls)
        assertEquals(200, client.convertedResponses.single().statusCode)
        requireNotNull(client.convertedResponses.single().stream).use { it.readBytes() }
        assertTrue(client.superRequests.isEmpty())
    }

    @Test
    fun shouldInterceptRequestDelegatesToSuperOnUnmatchedPolicyRejectedNullProxyOrExternalHost() {
        val webViewStub = allocateJvmStub(WebView::class.java)
        val sourceProxy = createSourceHttpProxy(Interceptor { chain -> buildTextResponse(chain, 200, "unused", "audio/mpeg") })
        val clientWithProxy = createRecordingClient(sourceHttpProxy = sourceProxy)

        val fallbackRequests = listOf(
            // Unmatched local path
            FakeWebResourceRequest(TestUri("https://localhost/index.html")),
            // Policy-rejected targetUrl on source proxy route
            FakeWebResourceRequest(TestUri("https://localhost/__folia_source_api/media?url=${urlEncode("https://evil.example.com/a.mp3")}")),
            // Non-local host for NetEase & source routes
            FakeWebResourceRequest(TestUri("https://example.com/__folia_source_api/netease/user/cloud")),
            FakeWebResourceRequest(TestUri("https://example.com/__folia_source_api/media?url=${urlEncode("https://t4.bcbits.com/a.mp3")}")),
        )
        for (req in fallbackRequests) {
            val res = clientWithProxy.shouldInterceptRequest(webViewStub, req)
            assertSame(clientWithProxy.superSentinel, res)
        }
        assertEquals(fallbackRequests.size, clientWithProxy.superRequests.size)
        assertTrue(clientWithProxy.convertedResponses.isEmpty())

        // Null optional proxy dependencies must delegate to super without intercepting
        val clientWithoutOptionalProxies = createRecordingClient(
            sourceHttpProxy = null,
            localMediaProxy = null,
            localCoverStore = null,
        )
        val nullProxyRequests = listOf(
            FakeWebResourceRequest(TestUri("https://localhost/__folia_cover/sha256:${"b".repeat(64)}")),
            FakeWebResourceRequest(TestUri("https://localhost/__folia_local_media?treeUri=a&uri=b")),
            FakeWebResourceRequest(TestUri("https://localhost/__folia_source_api/media?url=${urlEncode("https://t4.bcbits.com/a.mp3")}")),
        )
        for (req in nullProxyRequests) {
            val res = clientWithoutOptionalProxies.shouldInterceptRequest(webViewStub, req)
            assertSame(clientWithoutOptionalProxies.superSentinel, res)
        }
        assertEquals(nullProxyRequests.size, clientWithoutOptionalProxies.superRequests.size)
        assertTrue(clientWithoutOptionalProxies.convertedResponses.isEmpty())
    }

    @Test
    fun shouldInterceptRequestConvertsUnhandledLocalProxyExceptionTo502Response() {
        val webViewStub = allocateJvmStub(WebView::class.java)
        val throwingMediaProxy = createLocalMediaProxy(
            treeUri = "content://tree",
            docUri = "content://doc",
            audioBytes = ByteArray(0),
            shouldThrow = true,
        )
        val client = createRecordingClient(localMediaProxy = throwingMediaProxy)
        val req = FakeWebResourceRequest(TestUri("https://localhost/__folia_local_media?treeUri=a&uri=b"))

        val res = client.shouldInterceptRequest(webViewStub, req)
        assertSame(client.convertedSentinel, res)
        assertTrue(client.superRequests.isEmpty())

        val errorResponse = client.convertedResponses.single()
        assertEquals(502, errorResponse.statusCode)
        assertEquals("Bad Gateway", errorResponse.reasonPhrase)
        assertEquals("application/json", errorResponse.mimeType)
        val json = JSONObject(String(errorResponse.body, StandardCharsets.UTF_8))
        assertEquals(502, json.getInt("code"))
        assertEquals("IllegalStateException", json.getString("msg"))
    }
}
