package top.izuna.foliamajor.android

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import top.izuna.foliamajor.android.local.AndroidLocalCoverStore
import top.izuna.foliamajor.android.local.LocalCoverThumbnailResult
import java.io.File
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

// AndroidLocalCoverStore 异步缩略图队列有界丢弃、过期写回防护与低优先级后台线程关闭契约单元测试。

class AndroidLocalCoverStoreAsyncTest {

    private lateinit var tempDir: File
    private val validAssetIdA = "sha256:${"a".repeat(64)}"
    private val validAssetIdB = "sha256:${"b".repeat(64)}"
    private val sampleBytes = "fake-png-binary-payload".toByteArray(StandardCharsets.UTF_8)

    @Before
    fun setUp() {
        tempDir = File(System.getProperty("java.io.tmpdir"), "folia-cover-store-async-test-${UUID.randomUUID()}")
        tempDir.mkdirs()
    }

    @After
    fun tearDown() {
        tempDir.deleteRecursively()
    }

    @Test
    fun boundedQueueDropsExcessWarmupWithoutBlockingOrThrowing() {
        val enteredWorkers = CountDownLatch(2)
        val releaseWorkers = CountDownLatch(1)
        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailQueueCapacity = 2,
            thumbnailGenerator = { _, _ ->
                enteredWorkers.countDown()
                releaseWorkers.await(5, TimeUnit.SECONDS)
                LocalCoverThumbnailResult("webp-ok".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        ).use { store ->
            val digests = (0 until 10).map { it.toString(16).padStart(64, '0') }
            for (digest in digests) {
                store.write("sha256:$digest", sampleBytes, "image/jpeg")
            }

            try {
                // First 2 occupy both worker threads; next 2 fill the bounded queue; remaining 6 must drop safely.
                for (digest in digests.take(2)) {
                    val resp = store.handleRequest("/__folia_cover/sha256%3A$digest", "GET", "size=512", null)
                    assertEquals(200, resp.statusCode)
                    assertEquals("no-store", resp.headers["Cache-Control"])
                    resp.stream?.close()
                }
                assertTrue("Expected 2 worker threads to become busy", enteredWorkers.await(5, TimeUnit.SECONDS))

                for (digest in digests.drop(2)) {
                    val resp = store.handleRequest("/__folia_cover/sha256%3A$digest", "GET", "size=512", null)
                    assertEquals(200, resp.statusCode)
                    assertEquals("image/jpeg", resp.mimeType)
                    assertEquals("no-store", resp.headers["Cache-Control"])
                    assertArrayEquals(sampleBytes, resp.stream?.use { it.readBytes() })
                }
            } finally {
                releaseWorkers.countDown()
            }
            assertTrue("Expected queued tasks to drain cleanly", store.awaitPendingThumbnails(5_000L))
        }
    }

    @Test
    fun inFlightThumbnailDoesNotWriteStaleFileAfterOverwriteRemoveOrClear() {
        val digestA = "a".repeat(64)
        val digestB = "b".repeat(64)

        // Case 1: write overwrite invalidates in-flight thumbnail
        val overwriteEntered = CountDownLatch(1)
        val overwriteRelease = CountDownLatch(1)
        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                overwriteEntered.countDown()
                overwriteRelease.await(5, TimeUnit.SECONDS)
                LocalCoverThumbnailResult("stale-v1-thumb".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        ).use { store ->
            store.write(validAssetIdA, sampleBytes, "image/jpeg")
            store.handleRequest("/__folia_cover/sha256%3A$digestA", "GET", "size=512", null).stream?.close()
            assertTrue(overwriteEntered.await(5, TimeUnit.SECONDS))

            store.write(validAssetIdA, "new-v2-original".toByteArray(StandardCharsets.UTF_8), "image/png")
            overwriteRelease.countDown()
            assertTrue(store.awaitPendingThumbnails(5_000L))
            assertFalse("Stale thumbnail must not be written after overwrite", File(tempDir, "$digestA.bin.512.webp").exists())
        }

        // Case 2: remove & removeMany invalidate in-flight thumbnail
        val removeEntered = CountDownLatch(1)
        val removeRelease = CountDownLatch(1)
        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                removeEntered.countDown()
                removeRelease.await(5, TimeUnit.SECONDS)
                LocalCoverThumbnailResult("stale-removed-thumb".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        ).use { store ->
            store.write(validAssetIdB, sampleBytes, "image/jpeg")
            store.handleRequest("/__folia_cover/sha256%3A$digestB", "GET", "size=512", null).stream?.close()
            assertTrue(removeEntered.await(5, TimeUnit.SECONDS))

            assertEquals(1, store.removeMany(listOf(validAssetIdB)))
            removeRelease.countDown()
            assertTrue(store.awaitPendingThumbnails(5_000L))
            assertFalse("Stale thumbnail must not be written after remove", File(tempDir, "$digestB.bin.512.webp").exists())
        }

        // Case 3: clear invalidates in-flight thumbnail
        val clearEntered = CountDownLatch(1)
        val clearRelease = CountDownLatch(1)
        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                clearEntered.countDown()
                clearRelease.await(5, TimeUnit.SECONDS)
                LocalCoverThumbnailResult("stale-cleared-thumb".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        ).use { store ->
            store.write(validAssetIdA, sampleBytes, "image/jpeg")
            store.handleRequest("/__folia_cover/sha256%3A$digestA", "GET", "size=512", null).stream?.close()
            assertTrue(clearEntered.await(5, TimeUnit.SECONDS))

            assertTrue(store.clear())
            clearRelease.countDown()
            assertTrue(store.awaitPendingThumbnails(5_000L))
            assertFalse("Stale thumbnail must not be written after clear", File(tempDir, "$digestA.bin.512.webp").exists())
        }
    }

    @Test
    fun backgroundThumbnailWorkersAreDaemonLowPriorityAndCloseable() {
        val workerName = AtomicReference<String>()
        val workerDaemon = AtomicReference<Boolean>()
        val workerPriority = AtomicReference<Int>()
        val calls = AtomicInteger(0)

        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                val current = Thread.currentThread()
                workerName.set(current.name)
                workerDaemon.set(current.isDaemon)
                workerPriority.set(current.priority)
                calls.incrementAndGet()
                LocalCoverThumbnailResult("worker-webp".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        )
        store.write(validAssetIdA, sampleBytes, "image/jpeg")
        store.write(validAssetIdB, sampleBytes, "image/jpeg")

        store.handleRequest("/__folia_cover/sha256%3A${"a".repeat(64)}", "GET", "size=512", null).stream?.close()
        assertTrue(store.awaitPendingThumbnails(5_000L))
        assertTrue(
            "Expected thumbnail worker name prefix, got ${workerName.get()}",
            workerName.get()?.startsWith("folia-local-cover-thumb-") == true,
        )
        assertEquals(true, workerDaemon.get())
        assertTrue("Expected lower thread priority, got ${workerPriority.get()}", (workerPriority.get() ?: Int.MAX_VALUE) < Thread.NORM_PRIORITY)
        assertEquals(1, calls.get())

        // After close(), requests still safely fall back to original without scheduling new background jobs.
        store.close()
        val afterClose = store.handleRequest("/__folia_cover/sha256%3A${"b".repeat(64)}", "GET", "size=512", null)
        assertEquals(200, afterClose.statusCode)
        assertEquals("image/jpeg", afterClose.mimeType)
        assertEquals("no-store", afterClose.headers["Cache-Control"])
        assertArrayEquals(sampleBytes, afterClose.stream?.use { it.readBytes() })
        assertEquals(1, calls.get())
    }

    @Test
    fun coldStartCoverBurstDoesNotStarveSimulatedWebViewIoPoolOrProbes() {
        val coverCount = 20
        val probeCount = 4
        val assetIds = (0 until coverCount).map { idx ->
            val hex = idx.toString(16).padStart(64, '0')
            "sha256:$hex" to hex
        }
        val warmupDigest = "f".repeat(64)
        val generatedCount = AtomicInteger(0)
        val burstWorkersEntered = CountDownLatch(2)
        val releaseThumbnails = CountDownLatch(1)

        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { sourceFile, size ->
                if (sourceFile.name.startsWith(warmupDigest)) {
                    LocalCoverThumbnailResult("webp-warmup-$size".toByteArray(StandardCharsets.UTF_8), "image/webp")
                } else {
                    burstWorkersEntered.countDown()
                    assertTrue(
                        "Timed out waiting to release blocked thumbnail workers",
                        releaseThumbnails.await(10, TimeUnit.SECONDS),
                    )
                    generatedCount.incrementAndGet()
                    LocalCoverThumbnailResult("webp-${sourceFile.name}-$size".toByteArray(StandardCharsets.UTF_8), "image/webp")
                }
            },
        ).use { store ->
            store.write("sha256:$warmupDigest", sampleBytes, "image/jpeg")
            assetIds.forEach { (assetId, _) -> store.write(assetId, sampleBytes, "image/jpeg") }
            // Warm up handleRequest and lazy background thumbnail executor with size=512 before the burst.
            store.handleRequest("/__folia_cover/sha256%3A$warmupDigest", "GET", "size=512", null).stream?.close()
            assertTrue("Warmup thumbnail did not finish in time", store.awaitPendingThumbnails(5_000L))

            val webViewIoPool = Executors.newFixedThreadPool(4)
            try {
                (0 until 4).map { webViewIoPool.submit { } }.forEach { it.get(5, TimeUnit.SECONDS) }

                val coverInterceptLatenciesMs = ArrayList<Long>(coverCount)
                val probeCompleted = AtomicInteger(0)
                val futures = ArrayList<java.util.concurrent.Future<*>>(coverCount + probeCount)

                for (i in 0 until coverCount) {
                    val (_, digest) = assetIds[i]
                    futures.add(
                        webViewIoPool.submit(
                            Callable {
                                val interceptMs = measureColdCoverInterceptMs(store, digest)
                                synchronized(coverInterceptLatenciesMs) { coverInterceptLatenciesMs.add(interceptMs) }
                            },
                        ),
                    )
                    if (i % 5 == 4) {
                        futures.add(webViewIoPool.submit(Callable { probeCompleted.incrementAndGet() }))
                    }
                }

                // All 20 cover intercepts and 4 interleaved probes must finish on the 4-thread WebView IO pool
                // while background thumbnail encoding is still completely blocked on releaseThumbnails.
                futures.forEach { it.get(5, TimeUnit.SECONDS) }
                assertEquals(coverCount, coverInterceptLatenciesMs.size)
                assertEquals(probeCount, probeCompleted.get())
                assertEquals("Cover intercepts and probes must finish before blocked thumbnails", 0, generatedCount.get())
                assertTrue("Expected both background workers to start", burstWorkersEntered.await(5, TimeUnit.SECONDS))
                val maxInterceptMs = coverInterceptLatenciesMs.maxOrNull() ?: Long.MAX_VALUE
                assertTrue("Expected per-call handleRequest < 1000ms, got max=${maxInterceptMs}ms", maxInterceptMs < 1_000L)

                releaseThumbnails.countDown()
                assertTrue("Background thumbnails did not finish in time", store.awaitPendingThumbnails(10_000L))
                assertEquals(coverCount, generatedCount.get())
                assertPersistedThumbnailsWarmHit(store, assetIds)
            } finally {
                releaseThumbnails.countDown()
                webViewIoPool.shutdownNow()
            }
        }
    }

    private fun measureColdCoverInterceptMs(store: AndroidLocalCoverStore, digest: String): Long {
        val startNanos = System.nanoTime()
        val resp = store.handleRequest("/__folia_cover/sha256%3A$digest", "GET", "size=512", null)
        val interceptMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNanos)
        assertEquals(200, resp.statusCode)
        assertEquals("image/jpeg", resp.mimeType)
        assertEquals("no-store", resp.headers["Cache-Control"])
        assertArrayEquals(sampleBytes, resp.stream?.use { it.readBytes() })
        return interceptMs
    }

    private fun assertPersistedThumbnailsWarmHit(store: AndroidLocalCoverStore, assetIds: List<Pair<String, String>>) {
        for ((_, digest) in assetIds) {
            val thumbFile = File(tempDir, "$digest.bin.512.webp")
            assertTrue("Expected persisted thumbnail $thumbFile", thumbFile.isFile && thumbFile.length() > 0L)
            val warm = store.handleRequest("/__folia_cover/sha256%3A$digest", "GET", "size=512", null)
            assertEquals(200, warm.statusCode)
            assertEquals("image/webp", warm.mimeType)
            assertEquals("public, max-age=31536000, immutable", warm.headers["Cache-Control"])
            warm.stream?.close()
        }
    }

    @Test
    fun multiInstanceConcurrentReadWriteRemoveAndClearNeverReturns502() {
        val thumbPayload = "concurrent-thumb-512".toByteArray(StandardCharsets.UTF_8)
        val writerStore = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ -> LocalCoverThumbnailResult(thumbPayload, "image/webp") },
        )
        // 使用非规范路径指向同一目录，验证按规范化目录路径共享同一把读写锁
        val readerStore = AndroidLocalCoverStore(
            rootDir = File(tempDir, "."),
            thumbnailGenerator = { _, _ -> LocalCoverThumbnailResult(thumbPayload, "image/webp") },
        )

        val digestA = "a".repeat(64)
        val digestB = "b".repeat(64)
        val pathA = "/__folia_cover/sha256%3A$digestA"
        val pathB = "/__folia_cover/sha256%3A$digestB"
        val payload1 = "cover-v1-payload".toByteArray(StandardCharsets.UTF_8)
        val payload2 = "cover-v2-longer-payload-bytes".toByteArray(StandardCharsets.UTF_8)

        writerStore.write(validAssetIdA, payload1, "image/png")
        writerStore.write(validAssetIdB, payload2, "image/jpeg")

        val workerCount = 6
        val iterations = 80
        val startLatch = CountDownLatch(1)
        val executor = Executors.newFixedThreadPool(workerCount)
        try {
            val futures = ArrayList<java.util.concurrent.Future<Unit>>()
            // 2 个写/删/清并发线程
            repeat(2) { workerIdx ->
                futures.add(
                    executor.submit(
                        Callable {
                            assertTrue(startLatch.await(5, TimeUnit.SECONDS))
                            for (i in 0 until iterations) {
                                when ((i + workerIdx) % 5) {
                                    0 -> writerStore.write(validAssetIdA, payload1, "image/png")
                                    1 -> writerStore.write(validAssetIdB, payload2, "image/jpeg")
                                    2 -> writerStore.remove(validAssetIdA)
                                    3 -> writerStore.removeMany(listOf(validAssetIdA, validAssetIdB))
                                    else -> writerStore.clear()
                                }
                            }
                        },
                    ),
                )
            }
            // 4 个并发读线程（混合原图 GET、缩略图 GET、HEAD），通过 runLocalInterceptSafely 验证不会产生 502
            repeat(4) { workerIdx ->
                futures.add(
                    executor.submit(
                        Callable {
                            assertTrue(startLatch.await(5, TimeUnit.SECONDS))
                            for (i in 0 until iterations) {
                                val path = if ((i + workerIdx) % 2 == 0) pathA else pathB
                                val method = if (i % 7 == 0) "HEAD" else "GET"
                                val query = if (i % 3 == 0) "size=512" else null
                                verifyConcurrentCoverRequest(readerStore, path, method, query)
                            }
                        },
                    ),
                )
            }

            startLatch.countDown()
            for (future in futures) {
                future.get(15, TimeUnit.SECONDS)
            }
            assertTrue(writerStore.clear())
            assertTrue(readerStore.awaitPendingThumbnails(5_000L))
            assertTrue(writerStore.awaitPendingThumbnails(5_000L))
            assertEquals(0, readerStore.activeInFlightThumbnailCountForTesting())
            assertEquals(0, writerStore.activeInFlightThumbnailCountForTesting())
        } finally {
            executor.shutdownNow()
            readerStore.close()
            writerStore.close()
        }
    }

    private fun verifyConcurrentCoverRequest(
        readerStore: AndroidLocalCoverStore,
        path: String,
        method: String,
        query: String?,
    ) {
        val response = FoliaBridgeWebViewClient.runLocalInterceptSafely("local-cover") {
            readerStore.handleRequest(path, method, query, null)
        }
        assertNotNull(response)
        val statusCode = response!!.statusCode
        assertTrue(
            "Expected 200 or 404 under concurrent mutations, got $statusCode",
            statusCode == 200 || statusCode == 404,
        )
        if (statusCode == 200 && method == "GET") {
            val expectedLen = response.headers["Content-Length"]?.toInt()
            val actualBytes = response.stream?.use { it.readBytes() } ?: ByteArray(0)
            assertEquals(expectedLen, actualBytes.size)
        } else {
            response.stream?.close()
        }
    }

    @Test
    fun handleRequestReturns404WhenAssetDisappearsDuringThumbnailGeneration() {
        val digestA = "a".repeat(64)
        val encodedPath = "/__folia_cover/sha256%3A$digestA"
        val removerStore = AndroidLocalCoverStore(rootDir = tempDir)
        val readerStore = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                // 模拟后台缩略图生成期间资产被另一实例并发删除
                removerStore.remove(validAssetIdA)
                LocalCoverThumbnailResult("orphan-thumb".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        )
        try {
            removerStore.write(validAssetIdA, sampleBytes, "image/png")

            // 首次冷未命中立即回退原图并异步触发后台缩略图任务
            val coldResponse = FoliaBridgeWebViewClient.runLocalInterceptSafely("local-cover") {
                readerStore.handleRequest(encodedPath, "GET", "size=512", null)
            }
            assertNotNull(coldResponse)
            assertEquals(200, coldResponse!!.statusCode)
            assertEquals("no-store", coldResponse.headers["Cache-Control"])
            coldResponse.stream?.close()

            assertTrue(readerStore.awaitPendingThumbnails(5_000L))
            assertFalse(File(tempDir, "$digestA.bin.512.webp").exists())
            assertEquals(0, readerStore.activeInFlightThumbnailCountForTesting())

            // 资产被删除后的后续请求安全返回 404 而非 502
            val afterRemove = FoliaBridgeWebViewClient.runLocalInterceptSafely("local-cover") {
                readerStore.handleRequest(encodedPath, "GET", "size=512", null)
            }
            assertNotNull(afterRemove)
            assertEquals(404, afterRemove!!.statusCode)
        } finally {
            readerStore.close()
            removerStore.close()
        }
    }

    @Test
    fun thumbnailLocksAreCleanedOnEarlyReturnFailureRemoveAndClear() {
        val digestA = "a".repeat(64)
        val digestB = "b".repeat(64)
        val pathA = "/__folia_cover/sha256%3A$digestA"
        val pathB = "/__folia_cover/sha256%3A$digestB"
        val enteredRemoveLatch = CountDownLatch(1)
        val releaseRemoveLatch = CountDownLatch(1)
        val enteredClearLatch = CountDownLatch(1)
        val releaseClearLatch = CountDownLatch(1)

        val mutatorStore = AndroidLocalCoverStore(rootDir = tempDir)
        val readerStore = AndroidLocalCoverStore(
            rootDir = File(tempDir, "."),
            thumbnailGenerator = { sourceFile, _ ->
                when {
                    sourceFile.name.startsWith(digestA) -> {
                        enteredRemoveLatch.countDown()
                        assertTrue(releaseRemoveLatch.await(5, TimeUnit.SECONDS))
                        LocalCoverThumbnailResult("thumb-a".toByteArray(StandardCharsets.UTF_8), "image/webp")
                    }
                    sourceFile.name.startsWith(digestB) -> {
                        enteredClearLatch.countDown()
                        assertTrue(releaseClearLatch.await(5, TimeUnit.SECONDS))
                        LocalCoverThumbnailResult("thumb-b".toByteArray(StandardCharsets.UTF_8), "image/webp")
                    }
                    else -> error("unexpected digest")
                }
            },
        )

        mutatorStore.write(validAssetIdA, sampleBytes, "image/png")
        mutatorStore.write(validAssetIdB, sampleBytes, "image/jpeg")

        try {
            // 1) 后台缩略图生成中跨实例调用 remove：恢复后不残留孤立缩略图，且在途集合归零、后续请求返回 404
            readerStore.handleRequest(pathA, "GET", "size=512", null).also { it.stream?.close() }
            assertTrue(enteredRemoveLatch.await(5, TimeUnit.SECONDS))
            assertEquals(1, readerStore.activeInFlightThumbnailCountForTesting())
            assertTrue(mutatorStore.remove(validAssetIdA))
            releaseRemoveLatch.countDown()
            assertTrue(readerStore.awaitPendingThumbnails(5_000L))
            assertFalse(File(tempDir, "$digestA.bin.512.webp").exists())
            assertEquals(0, readerStore.activeInFlightThumbnailCountForTesting())
            assertEquals(404, readerStore.handleRequest(pathA, "GET", "size=512", null).statusCode)

            // 2) 后台缩略图生成中跨实例调用 clear：恢复后不残留孤立缩略图，且在途集合归零、后续请求返回 404
            readerStore.handleRequest(pathB, "GET", "size=512", null).also { it.stream?.close() }
            assertTrue(enteredClearLatch.await(5, TimeUnit.SECONDS))
            assertEquals(1, readerStore.activeInFlightThumbnailCountForTesting())
            assertTrue(mutatorStore.clear())
            releaseClearLatch.countDown()
            assertTrue(readerStore.awaitPendingThumbnails(5_000L))
            assertFalse(File(tempDir, "$digestB.bin.512.webp").exists())
            assertEquals(0, readerStore.activeInFlightThumbnailCountForTesting())
            assertEquals(404, readerStore.handleRequest(pathB, "GET", "size=512", null).statusCode)
        } finally {
            releaseRemoveLatch.countDown()
            releaseClearLatch.countDown()
            readerStore.close()
            mutatorStore.close()
        }
    }

    @Test
    fun slowWriteDoesNotBlockConcurrentReadsForOtherDigest() {
        val digestA = "a".repeat(64)
        val digestB = "b".repeat(64)
        val pathA = "/__folia_cover/sha256%3A$digestA"
        val pathB = "/__folia_cover/sha256%3A$digestB"
        val payloadA = "slow-write-cover-a".toByteArray(StandardCharsets.UTF_8)
        val payloadB = "fast-read-cover-b".toByteArray(StandardCharsets.UTF_8)

        val writeEnteredLatch = CountDownLatch(1)
        val releaseWriteLatch = CountDownLatch(1)
        val writerStore = AndroidLocalCoverStore(
            rootDir = tempDir,
            fileWriter = { target, bytes ->
                if (target.name.startsWith("$digestA.bin.")) {
                    writeEnteredLatch.countDown()
                    assertTrue("Timed out waiting to release slow write", releaseWriteLatch.await(5, TimeUnit.SECONDS))
                }
                target.writeBytes(bytes)
            },
        )
        val readerStore = AndroidLocalCoverStore(rootDir = File(tempDir, "."))
        val executor = Executors.newSingleThreadExecutor()
        try {
            writerStore.write(validAssetIdB, payloadB, "image/jpeg")

            val writeFuture = executor.submit(Callable { writerStore.write(validAssetIdA, payloadA, "image/png") })
            assertTrue("Expected slow write to enter temp-file flush", writeEnteredLatch.await(5, TimeUnit.SECONDS))

            // While cover A is blocked flushing temp files, cover B reads across instances must not block.
            assertTrue(readerStore.has(validAssetIdB))
            val resolvedB = readerStore.resolveCoverFileForPath(pathB)
            assertNotNull(resolvedB)
            assertArrayEquals(payloadB, resolvedB?.readBytes())

            val respB = readerStore.handleRequest(pathB, "GET", null, null)
            assertEquals(200, respB.statusCode)
            assertEquals("image/jpeg", respB.mimeType)
            assertArrayEquals(payloadB, respB.stream?.use { it.readBytes() })
            assertFalse("Cover A should still be blocked in temp flush", writeFuture.isDone)

            releaseWriteLatch.countDown()
            val descriptorA = writeFuture.get(5, TimeUnit.SECONDS)
            assertEquals(validAssetIdA, descriptorA.id)
            val respA = readerStore.handleRequest(pathA, "GET", null, null)
            assertEquals(200, respA.statusCode)
            assertArrayEquals(payloadA, respA.stream?.use { it.readBytes() })
        } finally {
            releaseWriteLatch.countDown()
            executor.shutdownNow()
            readerStore.close()
            writerStore.close()
        }
    }

    @Test
    fun clearOffLockDeletionDoesNotBlockConcurrentReadsAndWritesForOtherDigest() {
        val storeRoot = File(tempDir, "cover-store")
        val digestA = "a".repeat(64)
        val digestB = "b".repeat(64)
        val pathA = "/__folia_cover/sha256%3A$digestA"
        val pathB = "/__folia_cover/sha256%3A$digestB"
        val payloadB = "written-during-clear-delete".toByteArray(StandardCharsets.UTF_8)

        val clearDeletingLatch = CountDownLatch(1)
        val releaseClearDeleteLatch = CountDownLatch(1)
        val detachedDirRef = AtomicReference<File?>()
        val clearingStore = AndroidLocalCoverStore(
            rootDir = storeRoot,
            detachedDirDeleter = { detachedDir ->
                detachedDirRef.set(detachedDir)
                clearDeletingLatch.countDown()
                assertTrue("Timed out waiting to release clear deletion", releaseClearDeleteLatch.await(5, TimeUnit.SECONDS))
                detachedDir.deleteRecursively()
            },
        )
        val concurrentStore = AndroidLocalCoverStore(rootDir = File(storeRoot, "."))
        val executor = Executors.newSingleThreadExecutor()
        try {
            clearingStore.write(validAssetIdA, sampleBytes, "image/png")
            assertTrue(concurrentStore.has(validAssetIdA))

            val clearFuture = executor.submit(Callable { clearingStore.clear() })
            assertTrue("Expected clear() to enter off-lock recursive deletion", clearDeletingLatch.await(5, TimeUnit.SECONDS))
            assertFalse("clear() should still be deleting detached directory", clearFuture.isDone)

            // Old cover A is immediately invisible and new cover B reads/writes do not block on detached deletion.
            assertFalse(concurrentStore.has(validAssetIdA))
            assertEquals(404, concurrentStore.handleRequest(pathA, "GET", null, null).statusCode)

            concurrentStore.write(validAssetIdB, payloadB, "image/jpeg")
            assertTrue(concurrentStore.has(validAssetIdB))
            val resolvedB = concurrentStore.resolveCoverFileForPath(pathB)
            assertNotNull(resolvedB)
            assertArrayEquals(payloadB, resolvedB?.readBytes())
            val respB = concurrentStore.handleRequest(pathB, "GET", null, null)
            assertEquals(200, respB.statusCode)
            assertArrayEquals(payloadB, respB.stream?.use { it.readBytes() })

            releaseClearDeleteLatch.countDown()
            assertTrue("Expected clear() to succeed", clearFuture.get(5, TimeUnit.SECONDS))
            val detachedDir = detachedDirRef.get()
            assertNotNull("Expected clear() to rename rootDir to a detached directory", detachedDir)
            assertFalse("Expected detached clearing directory to be removed", detachedDir?.exists() == true)
            assertTrue("Cover B written during off-lock clear must remain readable", concurrentStore.has(validAssetIdB))
        } finally {
            releaseClearDeleteLatch.countDown()
            executor.shutdownNow()
            concurrentStore.close()
            clearingStore.close()
        }
    }
}
