package top.izuna.foliamajor.android

import android.app.Activity
import android.content.Intent
import android.net.Uri
import androidx.activity.result.ActivityResult
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.local.AndroidLocalMediaProxy
import top.izuna.foliamajor.android.local.LocalMediaDataSource
import top.izuna.foliamajor.android.local.LocalMediaFileMeta
import top.izuna.foliamajor.android.local.LocalMediaProxyCacheConfig
import top.izuna.foliamajor.android.local.OpenedLocalMediaStream
import top.izuna.foliamajor.android.local.SafDirectoryInfo
import top.izuna.foliamajor.android.local.SafLocalLibraryClient
import top.izuna.foliamajor.android.local.SafScanResult
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.nio.charset.StandardCharsets
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

class AndroidLocalMediaProxyCacheAndBulkheadTest {

    private companion object {
        const val TREE_A = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
        const val TREE_B = "content://com.android.externalstorage.documents/tree/primary%3ANewMusic"
        const val DOC_A = "$TREE_A/document/primary%3AMusic%2Ftrack.flac"
        const val DOC_B = "$TREE_B/document/primary%3ANewMusic%2Ffresh.flac"
        val PNG_HEADER = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
    }

    private class CountingLocalMediaDataSource(
        @Volatile var authorizedTrees: Set<String> = setOf(TREE_A),
        private val files: MutableMap<String, Pair<LocalMediaFileMeta, ByteArray>> = mutableMapOf(),
        private val embeddedCovers: MutableMap<String, ByteArray?> = mutableMapOf(),
        private val openStreamOverride: ((String, Long) -> OpenedLocalMediaStream?)? = null,
        private val coverExtractorOverride: ((String) -> ByteArray?)? = null,
        private val authDelayMs: Long = 0L,
        private val metaDelayMs: Long = 0L,
    ) : LocalMediaDataSource {
        val getAuthorizedTreeUrisCalls = AtomicInteger(0)
        val queryFileMetaCalls = AtomicInteger(0)
        val openStreamCalls = AtomicInteger(0)
        val extractEmbeddedCoverCalls = AtomicInteger(0)

        override fun getAuthorizedTreeUris(): Set<String> {
            getAuthorizedTreeUrisCalls.incrementAndGet()
            if (authDelayMs > 0L) Thread.sleep(authDelayMs)
            return authorizedTrees
        }

        override fun queryFileMeta(documentUri: String): LocalMediaFileMeta? {
            queryFileMetaCalls.incrementAndGet()
            if (metaDelayMs > 0L) Thread.sleep(metaDelayMs)
            return files[documentUri]?.first
        }

        override fun openStream(documentUri: String, startOffset: Long): OpenedLocalMediaStream? {
            openStreamCalls.incrementAndGet()
            openStreamOverride?.let { return it(documentUri, startOffset) }
            val bytes = files[documentUri]?.second ?: return null
            return OpenedLocalMediaStream(
                stream = ByteArrayInputStream(bytes),
                alreadyPositioned = false,
            )
        }

        override fun extractEmbeddedCover(documentUri: String): ByteArray? {
            extractEmbeddedCoverCalls.incrementAndGet()
            coverExtractorOverride?.let { return it(documentUri) }
            return embeddedCovers[documentUri]
        }
    }

    @Test
    fun rangeRequestsHitAuthorizedTreeAndFileMetaCachesUntilTtlExpiryOrInvalidation() {
        val now = AtomicLong(1_000L)
        val audioBytes = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".toByteArray(StandardCharsets.UTF_8)
        val dataSource = CountingLocalMediaDataSource(
            authorizedTrees = setOf(TREE_A),
            files = mutableMapOf(
                DOC_A to (LocalMediaFileMeta(audioBytes.size.toLong(), "audio/flac", "track.flac") to audioBytes),
            ),
        )
        val proxy = AndroidLocalMediaProxy(
            dataSource = dataSource,
            clockMs = { now.get() },
            cacheConfig = LocalMediaProxyCacheConfig(
                authorizedTreesTtlMs = 5_000L,
                fileMetaTtlMs = 30_000L,
            ),
        )
        val query = AndroidLocalLibraryHelper.buildLocalMediaUrl(TREE_A, DOC_A, "audio").substringAfter('?')

        repeat(10) { idx ->
            val start = idx * 2
            val end = start + 1
            val res = proxy.handleRequest("GET", query, mapOf("Range" to "bytes=$start-$end"))
            assertEquals(206, res.statusCode)
            assertEquals("bytes $start-$end/${audioBytes.size}", res.headers["Content-Range"])
            val chunk = res.stream!!.use { it.readBytes() }
            assertArrayEquals(audioBytes.copyOfRange(start, end + 1), chunk)
        }
        assertEquals(1, dataSource.getAuthorizedTreeUrisCalls.get())
        assertEquals(1, dataSource.queryFileMetaCalls.get())
        assertEquals(10, dataSource.openStreamCalls.get())

        // After 5s TTL, authorized trees refresh once; file meta (30s TTL) still hits cache.
        now.addAndGet(5_000L)
        val afterTreeTtl = proxy.handleRequest("GET", query, mapOf("Range" to "bytes=0-3"))
        assertEquals(206, afterTreeTtl.statusCode)
        afterTreeTtl.stream!!.use { it.readBytes() }
        assertEquals(2, dataSource.getAuthorizedTreeUrisCalls.get())
        assertEquals(1, dataSource.queryFileMetaCalls.get())

        // Manual invalidation forces immediate refresh of authorized trees.
        proxy.invalidateAuthorizedTreesCache()
        val afterManualInvalidate = proxy.handleRequest("GET", query, mapOf("Range" to "bytes=0-3"))
        assertEquals(206, afterManualInvalidate.statusCode)
        afterManualInvalidate.stream!!.use { it.readBytes() }
        assertEquals(3, dataSource.getAuthorizedTreeUrisCalls.get())

        // Global invalidation hook (used by PluginSafLibraryHandler) also invalidates instance cache.
        AndroidLocalMediaProxy.invalidateAllAuthorizedTreesCaches()
        val afterGlobalInvalidate = proxy.handleRequest("GET", query, mapOf("Range" to "bytes=0-3"))
        assertEquals(206, afterGlobalInvalidate.statusCode)
        afterGlobalInvalidate.stream!!.use { it.readBytes() }
        assertEquals(4, dataSource.getAuthorizedTreeUrisCalls.get())

        // After 30s TTL from initial meta fetch, queryFileMeta refreshes once.
        now.addAndGet(30_000L)
        val afterMetaTtl = proxy.handleRequest("GET", query, mapOf("Range" to "bytes=0-3"))
        assertEquals(206, afterMetaTtl.statusCode)
        afterMetaTtl.stream!!.use { it.readBytes() }
        assertEquals(2, dataSource.queryFileMetaCalls.get())
    }

    @Test
    fun newlyAuthorizedTreeMissRefreshesBeforeReturning403AndTraversalDoesNotBypassSecurity() {
        val now = AtomicLong(1_000L)
        val audioBytes = "FRESH_TRACK_BYTES".toByteArray(StandardCharsets.UTF_8)
        val dataSource = CountingLocalMediaDataSource(
            authorizedTrees = setOf(TREE_A),
            files = mutableMapOf(
                DOC_A to (LocalMediaFileMeta(audioBytes.size.toLong(), "audio/flac", "track.flac") to audioBytes),
                DOC_B to (LocalMediaFileMeta(audioBytes.size.toLong(), "audio/flac", "fresh.flac") to audioBytes),
            ),
        )
        val proxy = AndroidLocalMediaProxy(
            dataSource = dataSource,
            clockMs = { now.get() },
            cacheConfig = LocalMediaProxyCacheConfig(authorizedTreesTtlMs = 5_000L),
        )

        // Prime cache with TREE_A only.
        val queryA = AndroidLocalLibraryHelper.buildLocalMediaUrl(TREE_A, DOC_A, "audio").substringAfter('?')
        assertEquals(200, proxy.handleRequest("HEAD", queryA, emptyMap()).statusCode)
        assertEquals(1, dataSource.getAuthorizedTreeUrisCalls.get())

        // Traversal attempt inside TREE_A must return 403 immediately without extra Binder IPC.
        val traversalDoc = "$TREE_A/document/primary%3AMusic%2F..%2Fsecret.flac"
        val traversalQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(TREE_A, traversalDoc, "audio").substringAfter('?')
        assertEquals(403, proxy.handleRequest("GET", traversalQuery, emptyMap()).statusCode)
        assertEquals(1, dataSource.getAuthorizedTreeUrisCalls.get())

        // User grants TREE_B externally; even before TTL expires, miss on TREE_B triggers refresh and succeeds.
        dataSource.authorizedTrees = setOf(TREE_A, TREE_B)
        val queryB = AndroidLocalLibraryHelper.buildLocalMediaUrl(TREE_B, DOC_B, "audio").substringAfter('?')
        val resB = proxy.handleRequest("HEAD", queryB, emptyMap())
        assertEquals(200, resB.statusCode)
        assertEquals(2, dataSource.getAuthorizedTreeUrisCalls.get())

        // Unauthorized tree still triggers refresh once and returns 403.
        val unauthTree = "content://com.android.externalstorage.documents/tree/primary%3ASecret"
        val unauthDoc = "$unauthTree/document/primary%3ASecret%2Fhidden.flac"
        val unauthQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(unauthTree, unauthDoc, "audio").substringAfter('?')
        assertEquals(403, proxy.handleRequest("GET", unauthQuery, emptyMap()).statusCode)
        assertEquals(3, dataSource.getAuthorizedTreeUrisCalls.get())
    }

    @Test
    fun openStreamFailureAndReadErrorImmediatelyEvictCachedFileMeta() {
        val now = AtomicLong(1_000L)
        val audioBytes = "INITIAL_BYTES_123456".toByteArray(StandardCharsets.UTF_8)
        var openBehavior = "ok"
        val dataSource = CountingLocalMediaDataSource(
            authorizedTrees = setOf(TREE_A),
            files = mutableMapOf(
                DOC_A to (LocalMediaFileMeta(audioBytes.size.toLong(), "audio/flac", "track.flac") to audioBytes),
            ),
            openStreamOverride = { _, _ ->
                when (openBehavior) {
                    "null" -> null
                    "read-fail" -> OpenedLocalMediaStream(
                        stream = object : InputStream() {
                            override fun read(): Int = throw IOException("file modified externally")
                        },
                        alreadyPositioned = true,
                    )
                    else -> OpenedLocalMediaStream(ByteArrayInputStream(audioBytes), alreadyPositioned = false)
                }
            },
        )
        val proxy = AndroidLocalMediaProxy(
            dataSource = dataSource,
            clockMs = { now.get() },
            cacheConfig = LocalMediaProxyCacheConfig(fileMetaTtlMs = 30_000L),
        )
        val query = AndroidLocalLibraryHelper.buildLocalMediaUrl(TREE_A, DOC_A, "audio").substringAfter('?')

        // 1. Prime meta cache.
        val okRes = proxy.handleRequest("GET", query, mapOf("Range" to "bytes=0-3"))
        assertEquals(206, okRes.statusCode)
        okRes.stream!!.use { it.readBytes() }
        assertEquals(1, dataSource.queryFileMetaCalls.get())

        // 2. openStream returns null -> 404 and evicts meta cache.
        openBehavior = "null"
        assertEquals(404, proxy.handleRequest("GET", query, mapOf("Range" to "bytes=0-3")).statusCode)
        assertEquals(1, dataSource.queryFileMetaCalls.get())

        // Next request must re-query meta because cache entry was evicted.
        openBehavior = "read-fail"
        val readFailRes = proxy.handleRequest("GET", query, mapOf("Range" to "bytes=0-3"))
        assertEquals(206, readFailRes.statusCode)
        assertEquals(2, dataSource.queryFileMetaCalls.get())

        // 3. Stream throws IOException during read -> evicts meta cache.
        var threwIo = false
        try {
            readFailRes.stream!!.use { it.readBytes() }
        } catch (_: IOException) {
            threwIo = true
        }
        assertTrue("Expected IOException from failing stream", threwIo)

        // Next request re-queries meta again.
        openBehavior = "ok"
        val recovered = proxy.handleRequest("GET", query, mapOf("Range" to "bytes=0-3"))
        assertEquals(206, recovered.statusCode)
        recovered.stream!!.use { it.readBytes() }
        assertEquals(3, dataSource.queryFileMetaCalls.get())
    }

    @Test
    fun embeddedCoverCoalescesSameDocUriAndHitsPositiveAndNegativeCaches() {
        val now = AtomicLong(1_000L)
        val coverA = PNG_HEADER + "COVER_A".toByteArray(StandardCharsets.UTF_8)
        val sameUriStarted = CountDownLatch(1)
        val releaseSameUri = CountDownLatch(1)
        val missingDoc = "$TREE_A/document/primary%3AMusic%2Fmissing.flac"

        val dataSource = CountingLocalMediaDataSource(
            authorizedTrees = setOf(TREE_A),
            coverExtractorOverride = { docUri ->
                if (docUri == DOC_A) {
                    sameUriStarted.countDown()
                    releaseSameUri.await(3, TimeUnit.SECONDS)
                    coverA
                } else {
                    null
                }
            },
        )
        val proxy = AndroidLocalMediaProxy(
            dataSource = dataSource,
            clockMs = { now.get() },
            cacheConfig = LocalMediaProxyCacheConfig(embeddedCoverNegativeTtlMs = 60_000L),
        )

        val pool = Executors.newFixedThreadPool(4)
        try {
            val queryA = AndroidLocalLibraryHelper.buildLocalMediaUrl(TREE_A, DOC_A, "embeddedCover").substringAfter('?')
            val sameUriFutures = (1..4).map {
                pool.submit(Callable { proxy.handleRequest("GET", queryA, emptyMap()) })
            }
            assertTrue(sameUriStarted.await(2, TimeUnit.SECONDS))
            Thread.sleep(50L)
            releaseSameUri.countDown()
            val sameUriResponses = sameUriFutures.map { it.get(5, TimeUnit.SECONDS) }
            assertTrue(sameUriResponses.all { it.statusCode == 200 && it.body.contentEquals(coverA) })
            assertEquals(1, dataSource.extractEmbeddedCoverCalls.get())

            // Positive cache hit -> 0 extra extraction calls.
            val cachedHit = proxy.handleRequest("GET", queryA, emptyMap())
            assertEquals(200, cachedHit.statusCode)
            assertArrayEquals(coverA, cachedHit.body)
            assertEquals(1, dataSource.extractEmbeddedCoverCalls.get())

            // Negative cache: missing cover returns 404 and caches for 60s (0 extra calls until TTL expiry).
            val missingQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(TREE_A, missingDoc, "embeddedCover").substringAfter('?')
            assertEquals(404, proxy.handleRequest("GET", missingQuery, emptyMap()).statusCode)
            assertEquals(2, dataSource.extractEmbeddedCoverCalls.get())
            assertEquals(404, proxy.handleRequest("GET", missingQuery, emptyMap()).statusCode)
            assertEquals(2, dataSource.extractEmbeddedCoverCalls.get())

            now.addAndGet(60_000L)
            assertEquals(404, proxy.handleRequest("GET", missingQuery, emptyMap()).statusCode)
            assertEquals(3, dataSource.extractEmbeddedCoverCalls.get())
        } finally {
            pool.shutdownNow()
        }
    }

    @Test
    fun embeddedCoverEnforcesBulkheadWith503WithoutPollutingNegativeCache() {
        val activeCount = AtomicInteger(0)
        val maxObservedActive = AtomicInteger(0)
        val dataSource = CountingLocalMediaDataSource(
            authorizedTrees = setOf(TREE_A),
            coverExtractorOverride = { docUri ->
                val current = activeCount.incrementAndGet()
                maxObservedActive.accumulateAndGet(current, Math::max)
                try {
                    Thread.sleep(220L)
                    PNG_HEADER + docUri.toByteArray(StandardCharsets.UTF_8)
                } finally {
                    activeCount.decrementAndGet()
                }
            },
        )
        val proxy = AndroidLocalMediaProxy(
            dataSource = dataSource,
            cacheConfig = LocalMediaProxyCacheConfig(
                embeddedCoverMaxConcurrency = 2,
                embeddedCoverAcquireTimeoutMs = 120L,
            ),
        )

        val pool = Executors.newFixedThreadPool(6)
        try {
            val distinctDocs = (1..6).map { idx -> "$TREE_A/document/primary%3AMusic%2Ftrack_$idx.flac" }
            val startGate = CountDownLatch(1)
            val distinctFutures = distinctDocs.map { doc ->
                val q = AndroidLocalLibraryHelper.buildLocalMediaUrl(TREE_A, doc, "embeddedCover").substringAfter('?')
                pool.submit(Callable {
                    startGate.await(2, TimeUnit.SECONDS)
                    doc to proxy.handleRequest("GET", q, emptyMap())
                })
            }
            startGate.countDown()
            val distinctResults = distinctFutures.map { it.get(5, TimeUnit.SECONDS) }

            assertTrue("Expected max concurrent extractors <= 2, got ${maxObservedActive.get()}", maxObservedActive.get() <= 2)
            val busyResults = distinctResults.filter { (_, res) -> res.statusCode == 503 }
            assertTrue("Expected at least one 503 under bulkhead saturation", busyResults.isNotEmpty())
            busyResults.forEach { (_, res) -> assertEquals("1", res.headers["Retry-After"]) }

            // Retrying a previously-503 docUri succeeds with 200 (not cached as negative).
            val busyDoc = busyResults.first().first
            val retryQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(TREE_A, busyDoc, "embeddedCover").substringAfter('?')
            assertEquals(200, proxy.handleRequest("GET", retryQuery, emptyMap()).statusCode)
        } finally {
            pool.shutdownNow()
        }
    }

    @Test
    fun embeddedCoverPositiveCacheEnforcesByteCapacityLruEviction() {
        val now = AtomicLong(1_000L)
        val doc1 = "$TREE_A/document/primary%3AMusic%2Fc1.flac"
        val doc2 = "$TREE_A/document/primary%3AMusic%2Fc2.flac"
        val doc3 = "$TREE_A/document/primary%3AMusic%2Fc3.flac"
        val bytes60 = PNG_HEADER + ByteArray(52) { 1 }
        val dataSource = CountingLocalMediaDataSource(
            authorizedTrees = setOf(TREE_A),
            embeddedCovers = mutableMapOf(
                doc1 to bytes60,
                doc2 to bytes60,
                doc3 to bytes60,
            ),
        )
        // Capacity 120 bytes holds at most 2 covers (60 bytes each).
        val proxy = AndroidLocalMediaProxy(
            dataSource = dataSource,
            clockMs = { now.get() },
            cacheConfig = LocalMediaProxyCacheConfig(embeddedCoverPositiveMaxBytes = 120L),
        )
        val q1 = AndroidLocalLibraryHelper.buildLocalMediaUrl(TREE_A, doc1, "embeddedCover").substringAfter('?')
        val q2 = AndroidLocalLibraryHelper.buildLocalMediaUrl(TREE_A, doc2, "embeddedCover").substringAfter('?')
        val q3 = AndroidLocalLibraryHelper.buildLocalMediaUrl(TREE_A, doc3, "embeddedCover").substringAfter('?')

        assertEquals(200, proxy.handleRequest("GET", q1, emptyMap()).statusCode)
        assertEquals(200, proxy.handleRequest("GET", q2, emptyMap()).statusCode)
        assertEquals(2, dataSource.extractEmbeddedCoverCalls.get())

        // Touch doc1 so doc2 becomes least-recently-used.
        assertEquals(200, proxy.handleRequest("GET", q1, emptyMap()).statusCode)
        assertEquals(2, dataSource.extractEmbeddedCoverCalls.get())

        // Insert doc3 -> evicts doc2.
        assertEquals(200, proxy.handleRequest("GET", q3, emptyMap()).statusCode)
        assertEquals(3, dataSource.extractEmbeddedCoverCalls.get())

        // doc1 still cached; doc2 requires re-extraction.
        assertEquals(200, proxy.handleRequest("GET", q1, emptyMap()).statusCode)
        assertEquals(3, dataSource.extractEmbeddedCoverCalls.get())
        assertEquals(200, proxy.handleRequest("GET", q2, emptyMap()).statusCode)
        assertEquals(4, dataSource.extractEmbeddedCoverCalls.get())
    }

    @Test
    fun pluginSafLibraryHandlerInvokesInvalidationHookOnGrantAndRelease() {
        val runtime = PluginBridgeRuntime(
            bridgeProvider = { null },
            contextProvider = { null },
            activityProvider = { null },
            startActivityForResultInvoker = { _, _, _ -> },
            notifyListenersInvoker = { _, _, _ -> },
        )
        val invalidations = AtomicInteger(0)
        val fakeLibrary = object : SafLocalLibraryClient {
            override fun persistTreePermission(treeUri: Uri): Boolean = true
            override fun resolveTreeDisplayName(treeUri: Uri): String = "Music"
            override fun listAuthorizedDirectories(): List<SafDirectoryInfo> = emptyList()
            override fun checkTreePermission(treeUriString: String): SafDirectoryInfo =
                SafDirectoryInfo(treeUriString, "Music", true)
            override fun releaseTreePermission(treeUriString: String): Boolean = true
            override fun scanTree(
                treeUriString: String,
                rootFolderNameOverride: String?,
                ignoredFolderPaths: Set<String>,
                knownSignatures: Map<String, String>,
                isCancelled: () -> Boolean,
                onProgress: (completed: Int, total: Int, folderName: String) -> Unit,
            ): SafScanResult = SafScanResult(
                treeUri = treeUriString,
                rootFolderName = "Music",
                relevantFileCount = 0,
                ignoreRuleCount = 0,
                unreadablePaths = emptyList(),
                audioTracks = emptyList(),
                lyrics = emptyList(),
                covers = emptyList(),
            )
        }
        val handler = PluginSafLibraryHandler(
            runtime = runtime,
            safLocalLibraryOverride = fakeLibrary,
            onSafPermissionsChanged = { invalidations.incrementAndGet() },
        )
        try {
            val releaseLatch = CountDownLatch(1)
            val releaseCall = object : com.getcapacitor.PluginCall(
                null,
                "FoliaAndroid",
                "cb-release",
                "releaseLocalDirectory",
                com.getcapacitor.JSObject().apply { put("treeUri", TREE_A) },
            ) {
                override fun resolve(data: com.getcapacitor.JSObject?) {
                    releaseLatch.countDown()
                }
            }
            handler.releaseLocalDirectory(releaseCall)
            assertTrue(releaseLatch.await(3, TimeUnit.SECONDS))
            assertEquals(1, invalidations.get())

            // Test grant path via ActivityResult with stubbed Intent returning a non-null Uri.
            val grantLatch = CountDownLatch(1)
            val grantCall = object : com.getcapacitor.PluginCall(
                null,
                "FoliaAndroid",
                "cb-grant",
                "pickLocalDirectory",
                com.getcapacitor.JSObject(),
            ) {
                override fun resolve(data: com.getcapacitor.JSObject?) {
                    grantLatch.countDown()
                }
            }
            val fakeUri: Uri = android.net.TestUri(TREE_A)
            val fakeIntent = object : Intent() {
                override fun getData(): Uri = fakeUri
            }
            handler.handlePickLocalDirectoryResult(grantCall, ActivityResult(Activity.RESULT_OK, fakeIntent))
            assertTrue(grantLatch.await(3, TimeUnit.SECONDS))
            assertEquals(2, invalidations.get())
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun benchmarkRangeAndMixedAudioCoverLatencyBeforeAndAfterOptimization() {
        val audioBytes = ByteArray(16 * 1024) { (it % 127).toByte() }
        val coverBytes = PNG_HEADER + ByteArray(2048) { 7 }
        val docs = (1..4).map { idx -> "$TREE_A/document/primary%3AMusic%2Fbench_$idx.flac" }
        val files = docs.associateWith {
            LocalMediaFileMeta(audioBytes.size.toLong(), "audio/flac", "bench.flac") to audioBytes
        }.toMutableMap()

        fun createSimulatedDataSource(): CountingLocalMediaDataSource = CountingLocalMediaDataSource(
            authorizedTrees = setOf(TREE_A),
            files = files,
            authDelayMs = 2L,
            metaDelayMs = 4L, // Simulates getType (2ms) + query (2ms) SAF Binder IPC
            coverExtractorOverride = {
                Thread.sleep(150L)
                coverBytes
            },
        )

        val baselineDs = createSimulatedDataSource()
        val baselineProxy = AndroidLocalMediaProxy(
            dataSource = baselineDs,
            cacheConfig = LocalMediaProxyCacheConfig(
                authorizedTreesTtlMs = 0L,
                fileMetaTtlMs = 0L,
                fileMetaCacheMaxEntries = 0,
                embeddedCoverPositiveMaxBytes = 0L,
                embeddedCoverNegativeMaxEntries = 0,
                embeddedCoverNegativeTtlMs = 0L,
                embeddedCoverMaxConcurrency = 8,
                embeddedCoverAcquireTimeoutMs = 5_000L,
            ),
        )

        val optimizedDs = createSimulatedDataSource()
        val optimizedProxy = AndroidLocalMediaProxy(
            dataSource = optimizedDs,
            cacheConfig = LocalMediaProxyCacheConfig(),
        )

        val audioQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(TREE_A, docs[0], "audio").substringAfter('?')

        fun measure20RangeReadsMs(proxy: AndroidLocalMediaProxy): Long {
            val startNs = System.nanoTime()
            repeat(20) { idx ->
                val offset = idx * 512
                val res = proxy.handleRequest("GET", audioQuery, mapOf("Range" to "bytes=$offset-${offset + 511}"))
                assertEquals(206, res.statusCode)
                res.stream!!.use { it.readBytes() }
            }
            return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNs)
        }

        val baselineRangeMs = measure20RangeReadsMs(baselineProxy)
        val optimizedRangeMs = measure20RangeReadsMs(optimizedProxy)

        assertEquals(20, baselineDs.getAuthorizedTreeUrisCalls.get())
        assertEquals(20, baselineDs.queryFileMetaCalls.get())
        assertEquals(1, optimizedDs.getAuthorizedTreeUrisCalls.get())
        assertEquals(1, optimizedDs.queryFileMetaCalls.get())
        assertTrue(
            "Expected optimized 20x Range ($optimizedRangeMs ms) to be significantly faster than baseline ($baselineRangeMs ms)",
            optimizedRangeMs < baselineRangeMs / 2,
        )

        // Simulate shared WebView IO thread pool (4 threads) under 4 concurrent cover + 20 audio mixed requests.
        // Submit 4 cover requests first, then submit 20 audio Range requests and measure end-to-end latency.
        fun measureMixedAudioP95Ms(proxy: AndroidLocalMediaProxy): Long {
            val sharedWebViewIoPool = Executors.newFixedThreadPool(4)
            try {
                val coverQueries = docs.map { doc ->
                    AndroidLocalLibraryHelper.buildLocalMediaUrl(TREE_A, doc, "embeddedCover").substringAfter('?')
                }
                val coverFutures = coverQueries.map { q ->
                    sharedWebViewIoPool.submit(Callable {
                        proxy.handleRequest("GET", q, emptyMap()).statusCode
                    })
                }
                // Let the 4 cover requests enter the shared IO pool before audio Range chunks arrive.
                Thread.sleep(15L)
                val audioLatenciesMs = mutableListOf<Long>()
                val audioFutures = (0 until 20).map { idx ->
                    val submittedNs = System.nanoTime()
                    sharedWebViewIoPool.submit(Callable {
                        val offset = idx * 256
                        val res = proxy.handleRequest("GET", audioQuery, mapOf("Range" to "bytes=$offset-${offset + 255}"))
                        assertEquals(206, res.statusCode)
                        res.stream!!.use { it.readBytes() }
                        TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - submittedNs)
                    })
                }
                coverFutures.forEach { assertNotNull(it.get(10, TimeUnit.SECONDS)) }
                audioFutures.forEach { audioLatenciesMs.add(it.get(10, TimeUnit.SECONDS)) }
                audioLatenciesMs.sort()
                val p95Index = ((audioLatenciesMs.size * 95) / 100).coerceIn(0, audioLatenciesMs.lastIndex)
                return audioLatenciesMs[p95Index]
            } finally {
                sharedWebViewIoPool.shutdownNow()
            }
        }

        // Prime cover cache on optimized proxy? No — measure cold mixed concurrency directly.
        val baselineMixedP95Ms = measureMixedAudioP95Ms(baselineProxy)
        val optimizedMixedP95Ms = measureMixedAudioP95Ms(optimizedProxy)

        println(
            "[BENCHMARK] 20xRange: baseline=${baselineRangeMs}ms, optimized=${optimizedRangeMs}ms | " +
                "4-cover+20-audio mixed p95: baseline=${baselineMixedP95Ms}ms, optimized=${optimizedMixedP95Ms}ms",
        )
        assertTrue(
            "Expected optimized mixed audio p95 ($optimizedMixedP95Ms ms) <= baseline ($baselineMixedP95Ms ms)",
            optimizedMixedP95Ms <= baselineMixedP95Ms,
        )
    }
}
