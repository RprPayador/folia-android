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
import java.io.ByteArrayInputStream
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
        } finally {
            tempDir.deleteRecursively()
        }
    }
}
