package top.izuna.foliamajor.android.media

import android.graphics.Bitmap
import android.net.ConnectivityManager
import android.os.Build
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Timeout
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.local.AndroidLocalCoverStore
import top.izuna.foliamajor.android.local.LocalCoverThumbnailResult
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.FutureTask
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

// MediaArtworkLoader 的独立轻量 JVM 单元测试，覆盖白名单、内联解码、有界读取、网络策略、缓存回退与邻近队列预取。

class MediaArtworkLoaderTest {

    private class FakeCall(
        private val req: Request,
        private val onEnqueue: (FakeCall, Callback) -> Unit,
    ) : Call {
        private val canceled = AtomicBoolean(false)
        private val executed = AtomicBoolean(false)

        override fun request(): Request = req
        override fun execute(): Response = throw UnsupportedOperationException()
        override fun enqueue(responseCallback: Callback) {
            executed.set(true)
            onEnqueue(this, responseCallback)
        }

        override fun cancel() {
            canceled.set(true)
        }

        override fun isExecuted(): Boolean = executed.get()
        override fun isCanceled(): Boolean = canceled.get()
        override fun timeout(): Timeout = Timeout.NONE
        override fun clone(): Call = FakeCall(req, onEnqueue)
    }

    @Test
    fun hostAllowlistAndRefererResolutionEnforceKnownHttpsCdns() {
        assertTrue(MediaArtworkLoader.isAllowedArtworkUrl("https://p1.music.126.net/cover.jpg"))
        assertTrue(MediaArtworkLoader.isAllowedArtworkUrl("https://f4.bcbits.com/img/a123_10.jpg"))
        assertTrue(MediaArtworkLoader.isAllowedArtworkUrl("https://i1.sndcdn.com/artworks-1-t500x500.jpg"))
        assertFalse(MediaArtworkLoader.isAllowedArtworkUrl("http://p1.music.126.net/cover.jpg"))
        assertFalse(MediaArtworkLoader.isAllowedArtworkUrl("https://evil.example.com/cover.jpg"))
        assertFalse(MediaArtworkLoader.isAllowedArtworkUrl(""))
        assertFalse(MediaArtworkLoader.isAllowedArtworkUrl(null))

        assertEquals("https://bandcamp.com/", MediaArtworkLoader.resolveArtworkReferer("https://f4.bcbits.com/img/a1.jpg"))
        assertEquals("https://soundcloud.com/", MediaArtworkLoader.resolveArtworkReferer("https://i1.sndcdn.com/a.jpg"))
        assertNull(MediaArtworkLoader.resolveArtworkReferer("https://p1.music.126.net/cover.jpg"))
    }

    @Test
    fun inlineArtworkDataUrlDecodingValidatesMimeAndBounds() {
        val raw = byteArrayOf(1, 2, 3, 4, 5)
        val b64 = Base64.getEncoder().encodeToString(raw)
        val validPng = "data:image/png;base64,$b64"
        assertTrue(MediaArtworkLoader.isInlineArtworkDataUrl(validPng))
        assertArrayEquals(raw, MediaArtworkLoader.decodeInlineArtworkDataUrl(validPng))

        // Unsupported MIME type rejected
        assertNull(MediaArtworkLoader.decodeInlineArtworkDataUrl("data:image/svg+xml;base64,$b64"))
        // Oversized base64 rejected
        val oversized = "data:image/jpeg;base64," + "A".repeat(MediaArtworkLoader.MAX_INLINE_ARTWORK_BASE64_CHARS + 4)
        assertNull(MediaArtworkLoader.decodeInlineArtworkDataUrl(oversized))
        // Empty payload rejected
        assertNull(MediaArtworkLoader.decodeInlineArtworkDataUrl("data:image/png;base64,"))
    }

    @Test
    fun readBoundedBytesEnforcesMaxBytesAndAbortSignal() {
        val data = ByteArray(128) { it.toByte() }
        assertArrayEquals(data, MediaArtworkLoader.readBoundedBytes(ByteArrayInputStream(data), maxBytes = 128))
        assertNull(MediaArtworkLoader.readBoundedBytes(ByteArrayInputStream(data), maxBytes = 127))
        assertNull(MediaArtworkLoader.readBoundedBytes(ByteArrayInputStream(data), maxBytes = 128, shouldAbort = { true }))
    }

    @Test
    fun resolveNetworkPolicyReflectsOfflineDataSaverAndMeteredStates() {
        val meteredOnline = MediaArtworkLoader.resolveNetworkPolicy(
            ArtworkConnectivitySnapshot(
                hasInternetCapability = true,
                restrictBackgroundStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED,
                isMetered = true,
            ),
            sdkIntProvider = { Build.VERSION_CODES.N },
        )
        assertFalse(meteredOnline.shouldPreferCacheOnly())
        assertFalse(meteredOnline.shouldAllowBackgroundPrefetch())

        val dataSaver = MediaArtworkLoader.resolveNetworkPolicy(
            ArtworkConnectivitySnapshot(
                hasInternetCapability = true,
                restrictBackgroundStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED,
                isMetered = false,
            ),
            sdkIntProvider = { Build.VERSION_CODES.N },
        )
        assertTrue(dataSaver.shouldPreferCacheOnly())
        assertFalse(dataSaver.shouldPreferCacheOnly(forceRefresh = true))
        assertFalse(dataSaver.shouldAllowBackgroundPrefetch())

        val offline = MediaArtworkLoader.resolveNetworkPolicy(
            ArtworkConnectivitySnapshot(hasInternetCapability = false),
            sdkIntProvider = { Build.VERSION_CODES.N },
        )
        assertTrue(offline.shouldPreferCacheOnly())
        assertFalse(offline.shouldAllowBackgroundPrefetch())
    }

    private fun allocateTestBitmap(): Bitmap {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val theUnsafeField = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }
        val unsafe = theUnsafeField.get(null)
        val allocateInstance = unsafeClass.getMethod("allocateInstance", Class::class.java)
        return allocateInstance.invoke(unsafe, Bitmap::class.java) as Bitmap
    }

    @Test
    fun fetchArtworkFallsBackToForceCacheOnNetworkFailureAndCachesBytes() {
        val tempDir = Files.createTempDirectory("media_artwork_loader_test").toFile()
        try {
            val cache = MediaArtworkCache(tempDir)
            val coverUrl = "https://f4.bcbits.com/img/a999_10.jpg"
            val seenCacheControls = CopyOnWriteArrayList<String>()
            val seenReferers = CopyOnWriteArrayList<String?>()
            val payload = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte())
            val attempt = AtomicInteger(0)
            val deliveredUrl = CopyOnWriteArrayList<String>()
            val stubBitmap = allocateTestBitmap()

            val factory = Call.Factory { request ->
                FakeCall(request) { call, callback ->
                    seenCacheControls.add(request.cacheControl.toString())
                    seenReferers.add(request.header("Referer"))
                    if (attempt.getAndIncrement() == 0) {
                        callback.onFailure(call, IOException("offline"))
                    } else {
                        val response = Response.Builder()
                            .request(request)
                            .protocol(Protocol.HTTP_1_1)
                            .code(200)
                            .message("OK")
                            .header("Content-Type", "image/jpeg")
                            .body(payload.toResponseBody("image/jpeg".toMediaType()))
                            .build()
                        callback.onResponse(call, response)
                    }
                }
            }

            val loader = MediaArtworkLoader(
                isAlive = { true },
                currentCoverUrl = { coverUrl },
                callFactory = { factory },
                networkPolicy = { ArtworkNetworkPolicy(online = true, dataSaverRestricted = false, metered = false) },
                artworkCache = { cache },
                submitInlineDecodeTask = { task -> FutureTask(task, null).also { it.run() } },
                decodeBitmap = { stubBitmap },
                postToMain = { it.run() },
                onArtworkLoaded = { url, _ -> deliveredUrl.add(url) },
                onQueueArtworkCached = {},
            )

            loader.fetchArtworkAsync(coverUrl)

            assertEquals(2, seenCacheControls.size)
            assertEquals("", seenCacheControls[0])
            assertTrue(seenCacheControls[1].contains("only-if-cached"))
            assertEquals("https://bandcamp.com/", seenReferers[0])
            assertEquals(listOf(coverUrl), deliveredUrl)
            assertNotNull(cache.resolveCachedFile(coverUrl))
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun prefetchAdjacentQueueArtworkRespectsMeteredPolicyAndConcurrencyCap() {
        val tempDir = Files.createTempDirectory("media_artwork_prefetch_test").toFile()
        try {
            val cache = MediaArtworkCache(tempDir)
            val activeCalls = CopyOnWriteArrayList<FakeCall>()
            var policy = ArtworkNetworkPolicy(online = true, dataSaverRestricted = false, metered = true)
            val queue = (1..5).map { idx ->
                RecentPlaybackTrack(
                    mediaId = "track-$idx",
                    title = "Track $idx",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = "https://p1.music.126.net/cover-$idx.jpg",
                )
            }

            val factory = Call.Factory { request ->
                FakeCall(request) { call, _ ->
                    // Hold call in-flight to verify concurrency cap and cancellation.
                    activeCalls.add(call)
                }
            }

            val loader = MediaArtworkLoader(
                isAlive = { true },
                currentCoverUrl = { queue[0].coverUrl },
                callFactory = { factory },
                networkPolicy = { policy },
                artworkCache = { cache },
                submitInlineDecodeTask = { null },
                decodeBitmap = { null },
                postToMain = { it.run() },
                onArtworkLoaded = { _, _ -> },
                onQueueArtworkCached = {},
            )

            // Metered network blocks background prefetch.
            loader.prefetchAdjacentQueueArtwork(queue, activeMediaId = "track-1")
            assertTrue(activeCalls.isEmpty())

            // Unmetered network prefetches up to MAX_CONCURRENT_QUEUE_PREFETCH_CALLS (excluding currentCoverUrl).
            policy = ArtworkNetworkPolicy(online = true, dataSaverRestricted = false, metered = false)
            loader.prefetchAdjacentQueueArtwork(queue, activeMediaId = "track-1")
            assertEquals(MediaArtworkLoader.MAX_CONCURRENT_QUEUE_PREFETCH_CALLS, activeCalls.size)
            assertEquals("https://p1.music.126.net/cover-2.jpg", activeCalls[0].request().url.toString())
            assertEquals("https://p1.music.126.net/cover-3.jpg", activeCalls[1].request().url.toString())

            // Cancelling prefetches cancels all in-flight calls.
            loader.cancelQueueArtworkPrefetches()
            assertTrue(activeCalls.all { it.isCanceled() })
            assertEquals(0, loader.activeQueuePrefetchCountForTest())
        } finally {
            tempDir.deleteRecursively()
        }
    }

    private fun buildResponse(
        request: Request,
        code: Int,
        location: String? = null,
        bodyBytes: ByteArray = ByteArray(0),
        contentType: String = "image/jpeg",
    ): Response = Response.Builder()
        .request(request)
        .protocol(Protocol.HTTP_1_1)
        .code(code)
        .message(if (code == 200) "OK" else "Redirect")
        .apply {
            if (location != null) {
                header("Location", location)
            }
            if (code == 200) {
                header("Content-Type", contentType)
                body(bodyBytes.toResponseBody(contentType.toMediaType()))
            } else {
                body(ByteArray(0).toResponseBody("text/plain".toMediaType()))
            }
        }
        .build()

    @Test
    fun fetchArtworkRejectsHttpAndDisallowedRedirectsWithoutCaching() {
        val tempDir = Files.createTempDirectory("media_artwork_redirect_reject_test").toFile()
        try {
            val cache = MediaArtworkCache(tempDir)
            val stubBitmap = allocateTestBitmap()
            val disallowedTargets = listOf(
                "http://p1.music.126.net/downgrade.jpg",
                "https://evil.example.com/ssrf.jpg",
                "http://127.0.0.1/internal.jpg",
                null,
            )

            for ((index, targetLocation) in disallowedTargets.withIndex()) {
                val coverUrl = "https://p1.music.126.net/cover-reject-$index.jpg"
                val seenRequests = CopyOnWriteArrayList<Request>()
                val deliveredUrls = CopyOnWriteArrayList<String>()

                val factory = Call.Factory { request ->
                    FakeCall(request) { call, callback ->
                        seenRequests.add(request)
                        if (request.cacheControl.onlyIfCached) {
                            callback.onResponse(call, buildResponse(request, code = 504))
                        } else {
                            callback.onResponse(call, buildResponse(request, code = 302, location = targetLocation))
                        }
                    }
                }

                val loader = MediaArtworkLoader(
                    isAlive = { true },
                    currentCoverUrl = { coverUrl },
                    callFactory = { factory },
                    networkPolicy = { ArtworkNetworkPolicy(online = true, dataSaverRestricted = false, metered = false) },
                    artworkCache = { cache },
                    submitInlineDecodeTask = { null },
                    decodeBitmap = { stubBitmap },
                    postToMain = { it.run() },
                    onArtworkLoaded = { url, _ -> deliveredUrls.add(url) },
                    onQueueArtworkCached = {},
                )

                loader.fetchArtworkAsync(coverUrl)

                // Initial network request + FORCE_CACHE fallback only; redirect target is never requested.
                assertEquals(2, seenRequests.size)
                assertEquals(coverUrl, seenRequests[0].url.toString())
                assertEquals(coverUrl, seenRequests[1].url.toString())
                assertTrue(seenRequests[1].cacheControl.onlyIfCached)
                assertTrue(deliveredUrls.isEmpty())
                assertNull(cache.resolveCachedFile(coverUrl))
            }
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun fetchArtworkFollowsAllowlistedHttpsRedirectsWithinHopLimitAndPreservesOriginalCacheKey() {
        val tempDir = Files.createTempDirectory("media_artwork_redirect_ok_test").toFile()
        try {
            val cache = MediaArtworkCache(tempDir)
            val originalUrl = "https://p1.music.126.net/start.jpg"
            val hop1Url = "https://p1.music.126.net/cdn/hop1.jpg"
            val hop2Url = "https://f4.bcbits.com/img/hop2.jpg"
            val hop3Url = "https://i1.sndcdn.com/artworks-final.jpg"
            val payload = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte())
            val seenRequests = CopyOnWriteArrayList<Request>()
            val deliveredUrls = CopyOnWriteArrayList<String>()
            val stubBitmap = allocateTestBitmap()

            val factory = Call.Factory { request ->
                FakeCall(request) { call, callback ->
                    seenRequests.add(request)
                    val response = when (request.url.toString()) {
                        originalUrl -> buildResponse(request, code = 302, location = "/cdn/hop1.jpg")
                        hop1Url -> buildResponse(request, code = 307, location = hop2Url)
                        hop2Url -> buildResponse(request, code = 301, location = hop3Url)
                        hop3Url -> buildResponse(request, code = 200, bodyBytes = payload)
                        else -> buildResponse(request, code = 404)
                    }
                    callback.onResponse(call, response)
                }
            }

            val loader = MediaArtworkLoader(
                isAlive = { true },
                currentCoverUrl = { originalUrl },
                callFactory = { factory },
                networkPolicy = { ArtworkNetworkPolicy(online = true, dataSaverRestricted = false, metered = false) },
                artworkCache = { cache },
                submitInlineDecodeTask = { null },
                decodeBitmap = { stubBitmap },
                postToMain = { it.run() },
                onArtworkLoaded = { url, _ -> deliveredUrls.add(url) },
                onQueueArtworkCached = {},
            )

            loader.fetchArtworkAsync(originalUrl)

            assertEquals(listOf(originalUrl, hop1Url, hop2Url, hop3Url), seenRequests.map { it.url.toString() })
            assertNull(seenRequests[0].header("Referer"))
            assertNull(seenRequests[1].header("Referer"))
            assertEquals("https://bandcamp.com/", seenRequests[2].header("Referer"))
            assertEquals("https://soundcloud.com/", seenRequests[3].header("Referer"))
            assertEquals(listOf(originalUrl), deliveredUrls)
            assertNotNull(cache.resolveCachedFile(originalUrl))
            assertNull(cache.resolveCachedFile(hop3Url))
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun fetchArtworkRejectsRedirectsExceedingMaxHops() {
        val tempDir = Files.createTempDirectory("media_artwork_redirect_hops_test").toFile()
        try {
            val cache = MediaArtworkCache(tempDir)
            val originalUrl = "https://p1.music.126.net/hop-0.jpg"
            val seenNetworkUrls = CopyOnWriteArrayList<String>()
            val deliveredUrls = CopyOnWriteArrayList<String>()
            val stubBitmap = allocateTestBitmap()

            val factory = Call.Factory { request ->
                FakeCall(request) { call, callback ->
                    if (request.cacheControl.onlyIfCached) {
                        callback.onResponse(call, buildResponse(request, code = 504))
                        return@FakeCall
                    }
                    val currentUrl = request.url.toString()
                    seenNetworkUrls.add(currentUrl)
                    val nextHop = seenNetworkUrls.size
                    callback.onResponse(
                        call,
                        buildResponse(request, code = 302, location = "https://p1.music.126.net/hop-$nextHop.jpg"),
                    )
                }
            }

            val loader = MediaArtworkLoader(
                isAlive = { true },
                currentCoverUrl = { originalUrl },
                callFactory = { factory },
                networkPolicy = { ArtworkNetworkPolicy(online = true, dataSaverRestricted = false, metered = false) },
                artworkCache = { cache },
                submitInlineDecodeTask = { null },
                decodeBitmap = { stubBitmap },
                postToMain = { it.run() },
                onArtworkLoaded = { url, _ -> deliveredUrls.add(url) },
                onQueueArtworkCached = {},
            )

            loader.fetchArtworkAsync(originalUrl)

            // Initial request + 3 followed redirects = 4 network requests; 4th redirect is rejected.
            assertEquals(MediaArtworkLoader.MAX_ARTWORK_REDIRECT_HOPS + 1, seenNetworkUrls.size)
            assertEquals(
                listOf(
                    "https://p1.music.126.net/hop-0.jpg",
                    "https://p1.music.126.net/hop-1.jpg",
                    "https://p1.music.126.net/hop-2.jpg",
                    "https://p1.music.126.net/hop-3.jpg",
                ),
                seenNetworkUrls,
            )
            assertTrue(deliveredUrls.isEmpty())
            assertNull(cache.resolveCachedFile(originalUrl))
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun prefetchAdjacentQueueArtworkValidatesRedirectsAndReusesConcurrencySlot() {
        val tempDir = Files.createTempDirectory("media_artwork_prefetch_redirect_test").toFile()
        try {
            val cache = MediaArtworkCache(tempDir)
            val payload = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47)
            val cachedNotifications = CopyOnWriteArrayList<String>()
            val seenUrls = CopyOnWriteArrayList<String>()
            val maxObservedActiveSlots = AtomicInteger(0)
            lateinit var loader: MediaArtworkLoader

            val queue = listOf(
                RecentPlaybackTrack("track-1", "T1", "A", "Al", "https://p1.music.126.net/active.jpg"),
                RecentPlaybackTrack("track-2", "T2", "A", "Al", "https://p1.music.126.net/blocked.jpg"),
                RecentPlaybackTrack("track-3", "T3", "A", "Al", "https://p1.music.126.net/allowed-start.jpg"),
            )

            val factory = Call.Factory { request ->
                FakeCall(request) { call, callback ->
                    val currentSlots = loader.activeQueuePrefetchCountForTest()
                    maxObservedActiveSlots.accumulateAndGet(currentSlots, ::maxOf)
                    val url = request.url.toString()
                    seenUrls.add(url)
                    val response = when (url) {
                        "https://p1.music.126.net/blocked.jpg" ->
                            buildResponse(request, code = 302, location = "http://evil.example.com/cover.jpg")
                        "https://p1.music.126.net/allowed-start.jpg" ->
                            buildResponse(request, code = 302, location = "/relative/step1.jpg")
                        "https://p1.music.126.net/relative/step1.jpg" ->
                            buildResponse(request, code = 302, location = "https://f4.bcbits.com/img/final.jpg")
                        "https://f4.bcbits.com/img/final.jpg" ->
                            buildResponse(request, code = 200, bodyBytes = payload, contentType = "image/png")
                        else -> buildResponse(request, code = 404)
                    }
                    callback.onResponse(call, response)
                }
            }

            loader = MediaArtworkLoader(
                isAlive = { true },
                currentCoverUrl = { queue[0].coverUrl },
                callFactory = { factory },
                networkPolicy = { ArtworkNetworkPolicy(online = true, dataSaverRestricted = false, metered = false) },
                artworkCache = { cache },
                submitInlineDecodeTask = { null },
                decodeBitmap = { null },
                postToMain = { it.run() },
                onArtworkLoaded = { _, _ -> },
                onQueueArtworkCached = { cachedNotifications.add(it) },
            )

            loader.prefetchAdjacentQueueArtwork(queue, activeMediaId = "track-1")

            assertFalse(seenUrls.contains("http://evil.example.com/cover.jpg"))
            assertNull(cache.resolveCachedFile("https://p1.music.126.net/blocked.jpg"))
            assertNotNull(cache.resolveCachedFile("https://p1.music.126.net/allowed-start.jpg"))
            assertNull(cache.resolveCachedFile("https://f4.bcbits.com/img/final.jpg"))
            assertEquals(listOf("https://p1.music.126.net/allowed-start.jpg"), cachedNotifications)
            assertEquals(0, loader.activeQueuePrefetchCountForTest())
            assertTrue(maxObservedActiveSlots.get() <= MediaArtworkLoader.MAX_CONCURRENT_QUEUE_PREFETCH_CALLS)
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun cancelQueueArtworkPrefetchesIsIdempotentAcrossAsyncCallbacksAndPreservesConcurrencyCap() {
        val tempDir = Files.createTempDirectory("media_artwork_prefetch_cancel_race_test").toFile()
        try {
            val cache = MediaArtworkCache(tempDir)
            val pendingCalls = CopyOnWriteArrayList<Pair<FakeCall, Callback>>()
            val cachedNotifications = CopyOnWriteArrayList<String>()
            val queue = (1..6).map { idx ->
                RecentPlaybackTrack(
                    mediaId = "track-$idx",
                    title = "Track $idx",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = "https://p1.music.126.net/race-cover-$idx.jpg",
                )
            }

            val factory = Call.Factory { request ->
                FakeCall(request) { call, callback ->
                    pendingCalls.add(call to callback)
                }
            }

            val loader = MediaArtworkLoader(
                isAlive = { true },
                currentCoverUrl = { queue[0].coverUrl },
                callFactory = { factory },
                networkPolicy = { ArtworkNetworkPolicy(online = true, dataSaverRestricted = false, metered = false) },
                artworkCache = { cache },
                submitInlineDecodeTask = { null },
                decodeBitmap = { null },
                postToMain = { it.run() },
                onArtworkLoaded = { _, _ -> },
                onQueueArtworkCached = { cachedNotifications.add(it) },
            )

            loader.prefetchAdjacentQueueArtwork(queue, activeMediaId = "track-1")
            assertEquals(MediaArtworkLoader.MAX_CONCURRENT_QUEUE_PREFETCH_CALLS, pendingCalls.size)
            assertEquals(MediaArtworkLoader.MAX_CONCURRENT_QUEUE_PREFETCH_CALLS, loader.activeQueuePrefetchCountForTest())

            // Cancel while both calls are still in flight.
            loader.cancelQueueArtworkPrefetches()
            assertEquals(0, loader.activeQueuePrefetchCountForTest())
            assertTrue(pendingCalls.all { (call, _) -> call.isCanceled() })

            // Simulate late asynchronous OkHttp callbacks firing after cancellation.
            val (firstCall, firstCallback) = pendingCalls[0]
            val (secondCall, secondCallback) = pendingCalls[1]
            firstCallback.onFailure(firstCall, IOException("Canceled"))
            secondCallback.onResponse(
                secondCall,
                buildResponse(secondCall.request(), code = 200, bodyBytes = byteArrayOf(1, 2, 3, 4)),
            )

            // Active count must stay at 0 (never negative) and canceled response must not be cached.
            assertEquals(0, loader.activeQueuePrefetchCountForTest())
            assertTrue(cachedNotifications.isEmpty())
            assertNull(cache.resolveCachedFile(secondCall.request().url.toString()))

            // Subsequent prefetch must still strictly respect MAX_CONCURRENT_QUEUE_PREFETCH_CALLS (2).
            pendingCalls.clear()
            loader.prefetchAdjacentQueueArtwork(queue, activeMediaId = "track-1")
            assertEquals(MediaArtworkLoader.MAX_CONCURRENT_QUEUE_PREFETCH_CALLS, pendingCalls.size)
            assertEquals(MediaArtworkLoader.MAX_CONCURRENT_QUEUE_PREFETCH_CALLS, loader.activeQueuePrefetchCountForTest())
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun prefetchAdjacentQueueArtworkReleasesSlotOnEnqueueException() {
        val tempDir = Files.createTempDirectory("media_artwork_prefetch_exception_test").toFile()
        try {
            val cache = MediaArtworkCache(tempDir)
            val queue = listOf(
                RecentPlaybackTrack("track-1", "T1", "A", "Al", "https://p1.music.126.net/a.jpg"),
                RecentPlaybackTrack("track-2", "T2", "A", "Al", "https://p1.music.126.net/b.jpg"),
            )
            val factory = Call.Factory { request ->
                FakeCall(request) { _, _ ->
                    throw IllegalStateException("dispatcher shutdown")
                }
            }
            val loader = MediaArtworkLoader(
                isAlive = { true },
                currentCoverUrl = { queue[0].coverUrl },
                callFactory = { factory },
                networkPolicy = { ArtworkNetworkPolicy(online = true, dataSaverRestricted = false, metered = false) },
                artworkCache = { cache },
                submitInlineDecodeTask = { null },
                decodeBitmap = { null },
                postToMain = { it.run() },
                onArtworkLoaded = { _, _ -> },
                onQueueArtworkCached = {},
            )

            loader.prefetchAdjacentQueueArtwork(queue, activeMediaId = "track-1")
            assertEquals(0, loader.activeQueuePrefetchCountForTest())
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun loadLocalCoverAsyncReadsFromStoreDirectlyAndCancelsStaleTaskOnRapidTrackSwitch() {
        val tempDir = Files.createTempDirectory("media_artwork_local_cover_test").toFile()
        try {
            val assetIdA = "sha256:${"a".repeat(64)}"
            val assetIdB = "sha256:${"b".repeat(64)}"
            val pathA = "/__folia_cover/$assetIdA"
            val pathB = "/__folia_cover/$assetIdB"
            val payloadA = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xD9.toByte())
            val payloadB = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47)
            val thumbB = "webp-512-b".toByteArray()

            AndroidLocalCoverStore(
                rootDir = tempDir,
                thumbnailGenerator = { _, size ->
                    if (size == 512) LocalCoverThumbnailResult(thumbB, "image/webp") else null
                },
            ).use { store ->
                val storedA = store.write(assetIdA, payloadA, "image/jpeg")
                store.write(assetIdB, payloadB, "image/png")
                store.handleRequest(pathB, "GET", "size=512", null).stream?.close()
                assertTrue(store.awaitPendingThumbnails(5_000L))

                var activeCover = pathA
                val decodedFiles = CopyOnWriteArrayList<File>()
                val delivered = CopyOnWriteArrayList<String>()
                val queuedTasks = CopyOnWriteArrayList<FutureTask<Unit>>()
                val stubBitmap = allocateTestBitmap()

                val loader = MediaArtworkLoader(
                    isAlive = { true },
                    currentCoverUrl = { activeCover },
                    callFactory = { throw AssertionError("Network callFactory must not be invoked for local covers") },
                    networkPolicy = { ArtworkNetworkPolicy(online = false, dataSaverRestricted = true, metered = true) },
                    artworkCache = { null },
                    submitInlineDecodeTask = { task ->
                        val ft = FutureTask(task, Unit)
                        queuedTasks.add(ft)
                        ft
                    },
                    decodeBitmap = { throw AssertionError("ByteArray decodeBitmap should not be called when decodeBitmapFile is provided") },
                    postToMain = { it.run() },
                    onArtworkLoaded = { url, _ -> delivered.add(url) },
                    onQueueArtworkCached = {},
                    localCoverStore = { store },
                    decodeBitmapFile = { file ->
                        decodedFiles.add(file)
                        stubBitmap
                    },
                )

                // Invalid path is ignored before submitting any task.
                activeCover = "/__folia_cover/../escape"
                loader.loadLocalCoverAsync(activeCover)
                assertTrue(queuedTasks.isEmpty())

                // Enqueue track A, then rapidly switch to track B before task A runs.
                activeCover = pathA
                loader.loadLocalCoverAsync(pathA)
                assertEquals(1, queuedTasks.size)
                val taskA = queuedTasks[0]

                activeCover = pathB
                loader.loadLocalCoverAsync(pathB)
                assertEquals(2, queuedTasks.size)
                assertTrue("Previous local cover task should be cancelled on rapid switch", taskA.isCancelled)

                // Running cancelled task A must not deliver stale artwork; running task B delivers B's 512 thumbnail.
                taskA.run()
                queuedTasks[1].run()

                assertEquals(listOf(pathB), delivered)
                assertEquals(1, decodedFiles.size)
                assertEquals(File(tempDir, "${"b".repeat(64)}.bin.512.webp").canonicalPath, decodedFiles[0].canonicalPath)

                // Verify fallback to original file when no 512 thumbnail exists (track A).
                decodedFiles.clear()
                delivered.clear()
                activeCover = pathA
                loader.loadLocalCoverAsync(pathA)
                queuedTasks.last().run()
                assertEquals(listOf(pathA), delivered)
                assertEquals(storedA.dataFile.canonicalPath, decodedFiles[0].canonicalPath)
            }
        } finally {
            tempDir.deleteRecursively()
        }
    }
}
