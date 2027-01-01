package top.izuna.foliamajor.android

import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.local.AndroidLocalCoverStore
import top.izuna.foliamajor.android.local.AndroidLocalMediaProxy
import top.izuna.foliamajor.android.local.LocalMediaDataSource
import top.izuna.foliamajor.android.local.LocalMediaFileMeta
import top.izuna.foliamajor.android.local.OpenedLocalMediaStream
import top.izuna.foliamajor.android.netease.NeteaseBridge
import java.io.ByteArrayInputStream
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.ceil

// 原生插件线程池弹性扩容、网络/I/O 舱壁隔离、生命周期销毁拒绝与并发基准回归测试。
class PluginExecutorBulkheadTest {

    private class CapturingCall(
        methodName: String,
        data: JSObject = JSObject(),
    ) : PluginCall(null, "FoliaAndroid", "cb-$methodName", methodName, data) {
        val resolvedLatch = CountDownLatch(1)
        val resolveCount = AtomicInteger(0)
        val resolvedData = AtomicReference<JSObject?>()
        val resolvedThreadName = AtomicReference<String?>()
        val rejectCount = AtomicInteger(0)
        val rejectedMessage = AtomicReference<String?>()

        override fun resolve() {
            resolveCount.incrementAndGet()
            resolvedThreadName.set(Thread.currentThread().name)
            resolvedLatch.countDown()
        }

        override fun resolve(data: JSObject?) {
            resolveCount.incrementAndGet()
            resolvedData.set(data)
            resolvedThreadName.set(Thread.currentThread().name)
            resolvedLatch.countDown()
        }

        override fun reject(msg: String?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
        }

        override fun reject(msg: String?, code: String?) = reject(msg)
        override fun reject(msg: String?, ex: Exception?) = reject(msg)
        override fun reject(msg: String?, code: String?, ex: Exception?) = reject(msg)
    }

    private fun percentile(sorted: List<Double>, p: Double): Double {
        if (sorted.isEmpty()) return 0.0
        val index = (ceil(p * sorted.size).toInt() - 1).coerceIn(0, sorted.lastIndex)
        return sorted[index]
    }

    private fun assertExecutorScalesImmediatelyToMax(
        name: String,
        executor: ThreadPoolExecutor,
        expectedMaxPoolSize: Int,
        expectedQueueCapacity: Int,
    ) {
        val allEntered = CountDownLatch(expectedMaxPoolSize)
        val release = CountDownLatch(1)
        val done = CountDownLatch(expectedMaxPoolSize)
        try {
            repeat(expectedMaxPoolSize) {
                executor.execute {
                    allEntered.countDown()
                    release.await(5, TimeUnit.SECONDS)
                    done.countDown()
                }
            }
            assertTrue(
                "$name must immediately scale to $expectedMaxPoolSize concurrent workers without filling queue",
                allEntered.await(2, TimeUnit.SECONDS),
            )
            assertEquals(expectedMaxPoolSize, executor.activeCount)
            assertEquals(expectedQueueCapacity, executor.queue.remainingCapacity() + executor.queue.size)
        } finally {
            release.countDown()
            assertTrue("$name tasks did not finish", done.await(5, TimeUnit.SECONDS))
        }
    }

    @Test
    fun allPluginExecutorsScaleImmediatelyToMaxPoolSizeWithBoundedQueues() {
        val plugin = FoliaAndroidPlugin()
        try {
            assertExecutorScalesImmediatelyToMax("aiExecutor", plugin.aiExecutor, 4, 64)
            assertExecutorScalesImmediatelyToMax("sourceNetworkExecutor", plugin.sourceNetworkExecutor, 4, 64)
            assertExecutorScalesImmediatelyToMax("neteaseApiExecutor", plugin.neteaseApiExecutor, 6, 64)
            assertExecutorScalesImmediatelyToMax("pluginIoExecutor", plugin.pluginIoExecutor, 4, 64)
            assertExecutorScalesImmediatelyToMax("heavyIoExecutor", plugin.heavyIoExecutor, 2, 32)
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun createBoundedExecutorRespectsConcurrencyCapsAndBoundedQueueBackpressure() {
        val stagingLike = FoliaAndroidPlugin.createBoundedExecutor(
            namePrefix = "test-staging",
            corePoolSize = 1,
            maxPoolSize = 2,
            queueCapacity = 2,
        )
        val cleanupLike = FoliaAndroidPlugin.createBoundedExecutor(
            namePrefix = "test-cleanup",
            corePoolSize = 1,
            maxPoolSize = 1,
            queueCapacity = 1,
        )
        val release = CountDownLatch(1)
        try {
            // stagingLike: max 2 concurrent workers + 2 queued; 5th task must be rejected.
            val stagingEntered = CountDownLatch(2)
            repeat(4) {
                stagingLike.execute {
                    stagingEntered.countDown()
                    release.await(5, TimeUnit.SECONDS)
                }
            }
            assertTrue(stagingEntered.await(2, TimeUnit.SECONDS))
            assertEquals(2, stagingLike.activeCount)
            var stagingRejected = false
            try {
                stagingLike.execute {}
            } catch (_: RejectedExecutionException) {
                stagingRejected = true
            }
            assertTrue("Expected bounded queue backpressure on stagingLike executor", stagingRejected)

            // cleanupLike: max 1 concurrent worker + 1 queued; 3rd task must be rejected.
            val cleanupEntered = CountDownLatch(1)
            repeat(2) {
                cleanupLike.execute {
                    cleanupEntered.countDown()
                    release.await(5, TimeUnit.SECONDS)
                }
            }
            assertTrue(cleanupEntered.await(2, TimeUnit.SECONDS))
            assertEquals(1, cleanupLike.activeCount)
            var cleanupRejected = false
            try {
                cleanupLike.execute {}
            } catch (_: RejectedExecutionException) {
                cleanupRejected = true
            }
            assertTrue("Expected bounded queue backpressure on cleanupLike executor", cleanupRejected)
        } finally {
            release.countDown()
            stagingLike.shutdownNow()
            cleanupLike.shutdownNow()
        }
    }

    @Test
    fun saturatedAiExecutorDoesNotBlockSourceNetworkTasks() {
        val plugin = FoliaAndroidPlugin()
        val aiEntered = CountDownLatch(4)
        val aiDone = CountDownLatch(4)
        try {
            repeat(4) {
                assertTrue(
                    plugin.submitNetworkTask {
                        aiEntered.countDown()
                        Thread.sleep(500L)
                        aiDone.countDown()
                    },
                )
            }
            assertTrue("All 4 AI slots must be occupied concurrently", aiEntered.await(2, TimeUnit.SECONDS))

            val sourceThreads = CopyOnWriteArrayList<String>()
            val sourceDone = CountDownLatch(4)
            val startNs = System.nanoTime()
            repeat(4) {
                assertTrue(
                    plugin.submitSourceNetworkTask {
                        sourceThreads.add(Thread.currentThread().name)
                        Thread.sleep(10L)
                        sourceDone.countDown()
                    },
                )
            }
            assertTrue("All 4 source network tasks must finish promptly", sourceDone.await(1, TimeUnit.SECONDS))
            val elapsedMs = (System.nanoTime() - startNs) / 1_000_000.0
            assertTrue("Expected source network batch to finish within 100ms, was ${elapsedMs}ms", elapsedMs < 100.0)
            assertEquals(4, sourceThreads.size)
            assertTrue(
                "All source tasks must run on folia-plugin-source-net- threads (was $sourceThreads)",
                sourceThreads.all { it.startsWith("folia-plugin-source-net-") },
            )
            assertTrue(aiDone.await(5, TimeUnit.SECONDS))
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun saturatedHeavyIoExecutorDoesNotBlockLightweightPluginIoTasks() {
        val plugin = FoliaAndroidPlugin()
        val heavyEntered = CountDownLatch(2)
        val heavyDone = CountDownLatch(2)
        try {
            repeat(2) {
                assertTrue(
                    plugin.submitHeavyIoTask {
                        heavyEntered.countDown()
                        Thread.sleep(500L)
                        heavyDone.countDown()
                    },
                )
            }
            assertTrue("Both heavy IO slots must be occupied concurrently", heavyEntered.await(2, TimeUnit.SECONDS))

            val lightThreads = CopyOnWriteArrayList<String>()
            val lightDone = CountDownLatch(4)
            val startNs = System.nanoTime()
            repeat(4) {
                assertTrue(
                    plugin.submitIoTask {
                        lightThreads.add(Thread.currentThread().name)
                        Thread.sleep(10L)
                        lightDone.countDown()
                    },
                )
            }
            assertTrue("All 4 lightweight IO tasks must finish promptly", lightDone.await(1, TimeUnit.SECONDS))
            val elapsedMs = (System.nanoTime() - startNs) / 1_000_000.0
            assertTrue("Expected lightweight IO batch to finish within 100ms, was ${elapsedMs}ms", elapsedMs < 100.0)
            assertEquals(4, lightThreads.size)
            assertTrue(
                "All light IO tasks must run on folia-plugin-io- threads (was $lightThreads)",
                lightThreads.all { it.startsWith("folia-plugin-io-") },
            )
            assertTrue(heavyDone.await(5, TimeUnit.SECONDS))
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun handleOnDestroyShutsDownAllBulkheadExecutorsAndSafelyRejectsSubmissions() {
        val plugin = FoliaAndroidPlugin()
        plugin.handleOnDestroy()

        assertTrue(plugin.aiExecutor.isShutdown)
        assertTrue(plugin.sourceNetworkExecutor.isShutdown)
        assertTrue(plugin.neteaseApiExecutor.isShutdown)
        assertTrue(plugin.pluginIoExecutor.isShutdown)
        assertTrue(plugin.heavyIoExecutor.isShutdown)
        assertTrue(plugin.stagedExportExecutor.isShutdown)

        val aiCall = CapturingCall("aiHttpRequest")
        assertFalse(plugin.submitNetworkTask(aiCall, "AI destroyed") {})
        assertEquals(1, aiCall.rejectCount.get())
        assertEquals("AI destroyed", aiCall.rejectedMessage.get())

        val sourceCall = CapturingCall("sourceHttpRequest")
        assertFalse(plugin.submitSourceNetworkTask(sourceCall, "Source destroyed") {})
        assertEquals(1, sourceCall.rejectCount.get())
        assertEquals("Source destroyed", sourceCall.rejectedMessage.get())

        val neteaseCall = CapturingCall("neteaseApiRequest")
        assertFalse(plugin.submitNeteaseApiTask(neteaseCall, "NetEase destroyed") {})
        assertEquals(1, neteaseCall.rejectCount.get())
        assertEquals("NetEase destroyed", neteaseCall.rejectedMessage.get())

        val ioCall = CapturingCall("getAppInfo")
        assertFalse(plugin.submitIoTask(ioCall, "IO destroyed") {})
        assertEquals(1, ioCall.rejectCount.get())
        assertEquals("IO destroyed", ioCall.rejectedMessage.get())

        val heavyCall = CapturingCall("scanLocalDirectory")
        assertFalse(plugin.submitHeavyIoTask(heavyCall, "Heavy IO destroyed") {})
        assertEquals(1, heavyCall.rejectCount.get())
        assertEquals("Heavy IO destroyed", heavyCall.rejectedMessage.get())

        val bgRejected = AtomicInteger(0)
        assertFalse(plugin.submitBackgroundTask(onRejected = { bgRejected.incrementAndGet() }) {})
        assertEquals(1, bgRejected.get())

        val exportRejected = AtomicInteger(0)
        assertFalse(plugin.submitStagedExportTask(onRejected = { exportRejected.incrementAndGet() }) {})
        assertEquals(1, exportRejected.get())
    }

    @Test
    fun benchmarkScenarioASlowAiDoesNotQueueSourceNetworkRequests() {
        val plugin = FoliaAndroidPlugin()
        try {
            val aiStarted = CountDownLatch(2)
            val aiDone = CountDownLatch(2)
            repeat(2) {
                assertTrue(
                    plugin.submitNetworkTask {
                        aiStarted.countDown()
                        Thread.sleep(600L)
                        aiDone.countDown()
                    },
                )
            }
            assertTrue(aiStarted.await(5, TimeUnit.SECONDS))

            val sourceWaitsMs = CopyOnWriteArrayList<Double>()
            val sourceDone = CountDownLatch(4)
            repeat(4) {
                val submittedNs = System.nanoTime()
                assertTrue(
                    plugin.submitSourceNetworkTask {
                        sourceWaitsMs.add((System.nanoTime() - submittedNs) / 1_000_000.0)
                        Thread.sleep(20L)
                        sourceDone.countDown()
                    },
                )
            }
            assertTrue(sourceDone.await(5, TimeUnit.SECONDS))
            val sortedA = sourceWaitsMs.sorted()
            val p95A = percentile(sortedA, 0.95)
            val maxA = sortedA.maxOrNull() ?: 0.0
            println(
                String.format(
                    Locale.US,
                    "POST_FIX_SCENARIO_A waitsMs=%s p95=%.2fms max=%.2fms",
                    sortedA.map { String.format(Locale.US, "%.2f", it) },
                    p95A,
                    maxA,
                ),
            )
            assertTrue("Scenario A source queue wait max must stay far below slow AI duration (was ${maxA}ms)", maxA < 100.0)
            assertTrue(aiDone.await(5, TimeUnit.SECONDS))
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun benchmarkScenarioBHeavyIoDoesNotQueueLightweightIoRequests() {
        val plugin = FoliaAndroidPlugin()
        try {
            val heavyStarted = CountDownLatch(2)
            val heavyDone = CountDownLatch(2)
            repeat(2) {
                assertTrue(
                    plugin.submitBackgroundTask {
                        heavyStarted.countDown()
                        Thread.sleep(600L)
                        heavyDone.countDown()
                    },
                )
            }
            assertTrue(heavyStarted.await(5, TimeUnit.SECONDS))

            val lightWaitsMs = CopyOnWriteArrayList<Double>()
            val lightDone = CountDownLatch(4)
            repeat(4) {
                val submittedNs = System.nanoTime()
                assertTrue(
                    plugin.submitIoTask {
                        lightWaitsMs.add((System.nanoTime() - submittedNs) / 1_000_000.0)
                        Thread.sleep(10L)
                        lightDone.countDown()
                    },
                )
            }
            assertTrue(lightDone.await(5, TimeUnit.SECONDS))
            val sortedB = lightWaitsMs.sorted()
            val p95B = percentile(sortedB, 0.95)
            val maxB = sortedB.maxOrNull() ?: 0.0
            println(
                String.format(
                    Locale.US,
                    "POST_FIX_SCENARIO_B waitsMs=%s p95=%.2fms max=%.2fms",
                    sortedB.map { String.format(Locale.US, "%.2f", it) },
                    p95B,
                    maxB,
                ),
            )
            assertTrue("Scenario B light IO queue wait max must stay far below heavy task duration (was ${maxB}ms)", maxB < 100.0)
            assertTrue(heavyDone.await(5, TimeUnit.SECONDS))
        } finally {
            plugin.handleOnDestroy()
        }
    }

    private fun createLocalMediaProxyFixture(treeUri: String, docUri: String): AndroidLocalMediaProxy {
        val audioBytes = "local-audio-stream-payload".toByteArray(StandardCharsets.UTF_8)
        return AndroidLocalMediaProxy(
            object : LocalMediaDataSource {
                override fun getAuthorizedTreeUris(): Set<String> = setOf(treeUri)
                override fun queryFileMeta(documentUri: String): LocalMediaFileMeta? =
                    if (documentUri == docUri) {
                        LocalMediaFileMeta(size = audioBytes.size.toLong(), mimeType = "audio/mpeg", displayName = "track.mp3")
                    } else {
                        null
                    }
                override fun openStream(documentUri: String, startOffset: Long): OpenedLocalMediaStream? =
                    if (documentUri == docUri) OpenedLocalMediaStream(ByteArrayInputStream(audioBytes)) else null
                override fun extractEmbeddedCover(documentUri: String): ByteArray? = null
            },
        )
    }

    private fun createLocalCoverStoreFixture(): Triple<java.io.File, AndroidLocalCoverStore, String> {
        val coverDir = Files.createTempDirectory("folia-cover-hol-bench").toFile()
        val localCoverStore = AndroidLocalCoverStore(coverDir)
        val pngBytes = byteArrayOf(
            0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
            0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
            0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
            0x08, 0x02, 0x00, 0x00, 0x00, 0x90.toByte(), 0x77, 0x53,
            0xDE.toByte(), 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41,
            0x54, 0x08, 0xD7.toByte(), 0x63, 0xF8.toByte(), 0xCF.toByte(), 0xC0.toByte(), 0x00,
            0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD.toByte(), 0x8D.toByte(),
            0xB0.toByte(), 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E,
            0x44, 0xAE.toByte(), 0x42, 0x60, 0x82.toByte(),
        )
        val coverAssetId = "sha256:" + "a".repeat(64)
        localCoverStore.write(coverAssetId, pngBytes, "image/png")
        return Triple(coverDir, localCoverStore, coverAssetId)
    }

    private fun createSlowNeteaseClient(
        slowDelayMs: Long,
        activeEnterLatch: AtomicReference<CountDownLatch>,
    ): OkHttpClient = OkHttpClient.Builder()
        .addInterceptor { chain ->
            val req = chain.request()
            activeEnterLatch.get().countDown()
            Thread.sleep(slowDelayMs)
            val body = if (req.url.encodedPath.contains("playlist")) {
                """{"code":200,"playlist":{"id":1001,"trackIds":[]}}"""
            } else {
                """{"code":200,"data":[{"id":2001,"url":"https://m7.music.126.net/song.mp3","code":200,"level":"exhigh"}]}"""
            }
            Response.Builder()
                .request(req)
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .header("Content-Type", "application/json")
                .body(body.toResponseBody("application/json".toMediaType()))
                .build()
        }
        .build()

    private fun measureLocalRequestsOnWebViewIo(
        webViewIoPool: ThreadPoolExecutor,
        neteaseBridge: NeteaseBridge,
        localMediaProxy: AndroidLocalMediaProxy,
        localCoverStore: AndroidLocalCoverStore,
        localMediaQuery: String,
        coverAssetId: String,
        awaitTimeoutSec: Long,
    ): List<Double> {
        val latenciesMs = CopyOnWriteArrayList<Double>()
        val done = CountDownLatch(2)
        val startNs = System.nanoTime()
        val requests = listOf(
            FoliaBridgeWebViewClient.LOCAL_MEDIA_PROXY_PATH to localMediaQuery,
            "${FoliaBridgeWebViewClient.LOCAL_COVER_PATH_PREFIX}$coverAssetId" to null,
        )
        for ((path, query) in requests) {
            webViewIoPool.execute {
                val res = FoliaBridgeWebViewClient.interceptLocalRequest(
                    host = "localhost",
                    path = path,
                    method = "GET",
                    encodedQuery = query,
                    targetUrlParam = null,
                    requestHeaders = emptyMap(),
                    neteaseBridge = neteaseBridge,
                    sourceHttpProxy = null,
                    localMediaProxy = localMediaProxy,
                    localCoverStore = localCoverStore,
                )
                assertEquals(200, res?.statusCode)
                latenciesMs.add((System.nanoTime() - startNs) / 1_000_000.0)
                done.countDown()
            }
        }
        assertTrue(done.await(awaitTimeoutSec, TimeUnit.SECONDS))
        return latenciesMs.toList()
    }

    private fun dispatchBaselineNeteaseOnWebViewIo(
        webViewIoPool: ThreadPoolExecutor,
        slowRoutes: List<Pair<String, String>>,
        baselineBridge: NeteaseBridge,
        localMediaProxy: AndroidLocalMediaProxy,
        localCoverStore: AndroidLocalCoverStore,
    ): CountDownLatch {
        val done = CountDownLatch(slowRoutes.size)
        for ((route, query) in slowRoutes) {
            webViewIoPool.execute {
                FoliaBridgeWebViewClient.interceptLocalRequest(
                    host = "localhost",
                    path = "${FoliaBridgeWebViewClient.NETEASE_API_PREFIX}$route",
                    method = "GET",
                    encodedQuery = query,
                    targetUrlParam = null,
                    requestHeaders = emptyMap(),
                    neteaseBridge = baselineBridge,
                    sourceHttpProxy = null,
                    localMediaProxy = localMediaProxy,
                    localCoverStore = localCoverStore,
                )
                done.countDown()
            }
        }
        return done
    }

    @Test
    fun benchmarkNeteaseAsyncPluginEliminatesWebViewIoHeadOfLineBlockingForLocalMediaAndCovers() {
        val treeUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
        val docUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Ftrack.mp3"
        val localMediaProxy = createLocalMediaProxyFixture(treeUri, docUri)
        val (coverDir, localCoverStore, coverAssetId) = createLocalCoverStoreFixture()

        val baselineSlowEntered = CountDownLatch(4)
        val postFixSlowEntered = CountDownLatch(6)
        val activeEnterLatch = AtomicReference(baselineSlowEntered)
        val slowClient = createSlowNeteaseClient(2_000L, activeEnterLatch)

        val slowRoutes = listOf(
            "/playlist/track/all" to "id=1001&limit=100&offset=0&cookie=MUSIC_U%3Dbench",
            "/song/url/v1" to "id=2001&level=exhigh&cookie=MUSIC_U%3Dbench",
            "/playlist/track/all" to "id=1002&limit=100&offset=0&cookie=MUSIC_U%3Dbench",
            "/song/url/v1" to "id=2002&level=exhigh&cookie=MUSIC_U%3Dbench",
            "/playlist/track/all" to "id=1003&limit=100&offset=0&cookie=MUSIC_U%3Dbench",
            "/song/url/v1" to "id=2003&level=exhigh&cookie=MUSIC_U%3Dbench",
        )
        val localMediaQuery = "treeUri=${java.net.URLEncoder.encode(treeUri, "UTF-8")}&documentUri=${java.net.URLEncoder.encode(docUri, "UTF-8")}"

        val baselineBridge = NeteaseBridge(httpClient = slowClient)
        val postFixBridge = NeteaseBridge(httpClient = slowClient)
        val webViewIoPool = Executors.newFixedThreadPool(4) as ThreadPoolExecutor
        val plugin = FoliaAndroidPlugin().apply { neteaseBridgeOverride = postFixBridge }

        try {
            // 1) Baseline: 6 slow NetEase calls dispatched synchronously on the 4-thread WebView IO pool.
            val baselineNeteaseDone = dispatchBaselineNeteaseOnWebViewIo(
                webViewIoPool, slowRoutes, baselineBridge, localMediaProxy, localCoverStore,
            )
            assertTrue("Expected all 4 WebView IO threads saturated in baseline", baselineSlowEntered.await(5, TimeUnit.SECONDS))
            val baselineLocalLatenciesMs = measureLocalRequestsOnWebViewIo(
                webViewIoPool, baselineBridge, localMediaProxy, localCoverStore, localMediaQuery, coverAssetId, 15L,
            )
            assertTrue(baselineNeteaseDone.await(15, TimeUnit.SECONDS))
            val baselineMinLocalMs = baselineLocalLatenciesMs.minOrNull() ?: 0.0

            // 2) Post-fix: 6 slow NetEase calls dispatched asynchronously via FoliaAndroidPlugin.neteaseApiRequest.
            activeEnterLatch.set(postFixSlowEntered)
            val pluginCalls = slowRoutes.map { (route, query) ->
                CapturingCall("neteaseApiRequest", JSObject().apply { put("route", route); put("query", query) })
            }
            pluginCalls.forEach { plugin.neteaseApiRequest(it) }
            assertTrue("Expected all 6 slow NetEase calls running concurrently on neteaseApiExecutor", postFixSlowEntered.await(5, TimeUnit.SECONDS))
            assertEquals(0, webViewIoPool.activeCount)

            val postFixLocalLatenciesMs = measureLocalRequestsOnWebViewIo(
                webViewIoPool, postFixBridge, localMediaProxy, localCoverStore, localMediaQuery, coverAssetId, 2L,
            )
            val postFixMaxLocalMs = postFixLocalLatenciesMs.maxOrNull() ?: 0.0

            for (call in pluginCalls) {
                assertTrue("Expected NetEase plugin call to resolve", call.resolvedLatch.await(10, TimeUnit.SECONDS))
                assertTrue(call.resolvedThreadName.get().orEmpty().startsWith("folia-plugin-netease-api-"))
            }

            println(
                String.format(
                    Locale.US,
                    "NETEASE_HOL_BENCHMARK baselineLocalMs=%s (min=%.2fms) postFixLocalMs=%s (max=%.2fms)",
                    baselineLocalLatenciesMs.map { String.format(Locale.US, "%.2f", it) },
                    baselineMinLocalMs,
                    postFixLocalLatenciesMs.map { String.format(Locale.US, "%.2f", it) },
                    postFixMaxLocalMs,
                ),
            )
            assertTrue("Baseline must show HOL blocking (was ${baselineMinLocalMs}ms)", baselineMinLocalMs >= 1_500.0)
            assertTrue("Post-fix must keep local latency near 0ms (was ${postFixMaxLocalMs}ms)", postFixMaxLocalMs < 100.0)
        } finally {
            plugin.handleOnDestroy()
            webViewIoPool.shutdownNow()
            baselineBridge.close()
            postFixBridge.close()
            localCoverStore.close()
            coverDir.deleteRecursively()
        }
    }
}
