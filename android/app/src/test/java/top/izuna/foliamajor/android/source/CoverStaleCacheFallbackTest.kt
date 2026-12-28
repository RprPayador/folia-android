package top.izuna.foliamajor.android.source

import okhttp3.Cache
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.ai.SecretCipher
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class CoverStaleCacheFallbackTest {

    private lateinit var cacheDir: File
    private lateinit var coverClient: OkHttpClient
    private val staleDiskCache = ConcurrentHashMap<String, ByteArray>()
    private val networkCalls = AtomicInteger(0)
    private val forceCacheCalls = AtomicInteger(0)
    private val throwIoException = AtomicBoolean(false)
    private val coverBytes = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 1, 2, 3, 4)

    private class FakeStorage : KeyValueStorage {
        private val map = mutableMapOf<String, String>()
        override fun getString(key: String): String? = map[key]
        override fun putString(key: String, value: String) { map[key] = value }
        override fun remove(key: String) { map.remove(key) }
    }

    private class FakeCipher : SecretCipher {
        override fun encrypt(plaintext: String): String = plaintext
        override fun decrypt(ciphertext: String): String = ciphertext
    }

    @Before
    fun setUp() {
        staleDiskCache.clear()
        networkCalls.set(0)
        forceCacheCalls.set(0)
        throwIoException.set(false)
        cacheDir = Files.createTempDirectory("folia-cover-stale-cache-test").toFile()
        coverClient = OkHttpClient.Builder()
            .cache(Cache(cacheDir, 4L * 1024L * 1024L))
            .followRedirects(false)
            .followSslRedirects(false)
            .addInterceptor(Interceptor { chain ->
                val req = chain.request()
                val url = req.url.toString()
                if (req.cacheControl.onlyIfCached) {
                    forceCacheCalls.incrementAndGet()
                    assertTrue(
                        "Offline/IO fallback should allow stale cache via FORCE_CACHE",
                        req.cacheControl.maxStaleSeconds > 0,
                    )
                    val cached = staleDiskCache[url]
                    if (cached != null) {
                        return@Interceptor Response.Builder()
                            .request(req)
                            .protocol(Protocol.HTTP_1_1)
                            .code(200)
                            .message("OK (stale cache)")
                            .addHeader("Content-Type", "image/png")
                            .body(cached.toResponseBody("image/png".toMediaType()))
                            .build()
                    }
                    return@Interceptor Response.Builder()
                        .request(req)
                        .protocol(Protocol.HTTP_1_1)
                        .code(504)
                        .message("Unsatisfiable Request (only-if-cached)")
                        .body(ByteArray(0).toResponseBody("text/plain".toMediaType()))
                        .build()
                }

                networkCalls.incrementAndGet()
                if (throwIoException.get()) {
                    throw IOException("Simulated network drop")
                }
                staleDiskCache[url] = coverBytes
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .addHeader("Content-Type", "image/png")
                    .addHeader("Cache-Control", "public, max-age=0")
                    .body(coverBytes.toResponseBody("image/png".toMediaType()))
                    .build()
            })
            .build()
    }

    @After
    fun tearDown() {
        try {
            coverClient.cache?.close()
        } catch (_: Exception) {
        }
        cacheDir.deleteRecursively()
    }

    private fun buildProxy(
        onlineFlag: AtomicBoolean,
        dataSaverFlag: AtomicBoolean = AtomicBoolean(false),
        foregroundFlag: AtomicBoolean = AtomicBoolean(true),
    ): AndroidSourceHttpProxy =
        AndroidSourceHttpProxy(
            secretStore = AndroidSourceSecretStore(FakeStorage(), FakeCipher()),
            baseClient = coverClient,
            coverClient = coverClient,
            isNetworkOnline = { onlineFlag.get() },
            isDataSaverEnabled = { dataSaverFlag.get() },
            isAppInForeground = { foregroundFlag.get() },
        )

    @Test
    fun servesExpiredCachedCoverWhenOfflineOrOnUpstreamIoException() {
        val onlineFlag = AtomicBoolean(true)
        val proxy = buildProxy(onlineFlag)
        val coverUrl = "https://f4.bcbits.com/img/a1234567890_10.jpg"

        val first = proxy.openCoverMedia(coverUrl)
        assertTrue(first.ok)
        assertEquals(200, first.status)
        assertArrayEquals(coverBytes, first.stream.use { it.readBytes() })
        assertEquals(1, networkCalls.get())
        assertEquals(0, forceCacheCalls.get())

        // 1) Offline: openCoverMedia serves expired disk cache via FORCE_CACHE without hitting network.
        onlineFlag.set(false)
        val offlineRes = proxy.openCoverMedia(coverUrl)
        assertTrue(offlineRes.ok)
        assertEquals(200, offlineRes.status)
        assertArrayEquals(coverBytes, offlineRes.stream.use { it.readBytes() })
        assertEquals(1, networkCalls.get())
        assertEquals(1, forceCacheCalls.get())

        // 2) Online but upstream throws IOException: falls back to expired disk cache via FORCE_CACHE.
        onlineFlag.set(true)
        throwIoException.set(true)
        val ioFallbackRes = proxy.openCoverMedia(coverUrl)
        assertTrue(ioFallbackRes.ok)
        assertEquals(200, ioFallbackRes.status)
        assertArrayEquals(coverBytes, ioFallbackRes.stream.use { it.readBytes() })
        assertEquals(2, networkCalls.get())
        assertEquals(2, forceCacheCalls.get())
    }

    @Test
    fun returns504WhenOfflineAndCoverNotInCache() {
        val onlineFlag = AtomicBoolean(false)
        val proxy = buildProxy(onlineFlag)
        val missingUrl = "https://f4.bcbits.com/img/uncached_10.jpg"

        val res = proxy.openCoverMedia(missingUrl)
        assertFalse(res.ok)
        assertEquals(504, res.status)
        res.stream.close()
        assertEquals(0, networkCalls.get())
        assertEquals(1, forceCacheCalls.get())
    }

    @Test
    fun dataSaverAllowsForegroundFetchButKeepsBackgroundAndPrefetchCacheOnly() {
        val onlineFlag = AtomicBoolean(true)
        val dataSaverFlag = AtomicBoolean(true)
        val foregroundFlag = AtomicBoolean(true)
        val proxy = buildProxy(onlineFlag, dataSaverFlag, foregroundFlag)
        val fgUrl = "https://f4.bcbits.com/img/fg_datasaver_10.jpg"
        val bgUrl = "https://f4.bcbits.com/img/bg_datasaver_10.jpg"
        val prefetchUrl = "https://f4.bcbits.com/img/prefetch_datasaver_10.jpg"

        // Foreground active display fetches upstream even under Data Saver.
        val fgRes = proxy.openCoverMedia(fgUrl, isBackgroundPrefetch = false)
        assertTrue(fgRes.ok)
        assertEquals(200, fgRes.status)
        assertArrayEquals(coverBytes, fgRes.stream.use { it.readBytes() })
        assertEquals(1, networkCalls.get())
        assertEquals(0, forceCacheCalls.get())

        // Low-priority prefetch under Data Saver stays cache-only -> 504 on miss, 0 network calls.
        val prefetchRes = proxy.openCoverMedia(prefetchUrl, isBackgroundPrefetch = true)
        assertFalse(prefetchRes.ok)
        assertEquals(504, prefetchRes.status)
        prefetchRes.stream.close()
        assertEquals(1, networkCalls.get())
        assertEquals(1, forceCacheCalls.get())

        // Background app under Data Saver stays cache-only -> 504 on miss, 0 network calls.
        foregroundFlag.set(false)
        val bgRes = proxy.openCoverMedia(bgUrl)
        assertFalse(bgRes.ok)
        assertEquals(504, bgRes.status)
        bgRes.stream.close()
        assertEquals(1, networkCalls.get())
        assertEquals(2, forceCacheCalls.get())
    }
}
