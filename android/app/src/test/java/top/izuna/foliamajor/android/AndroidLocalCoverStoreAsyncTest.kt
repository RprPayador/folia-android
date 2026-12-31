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
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

// AndroidLocalCoverStore 异步缩略图有界队列溢出、在途陈旧写入防护与后台线程生命周期回收单元测试。
class AndroidLocalCoverStoreAsyncTest {

    private lateinit var tempDir: File
    private val validAssetIdA = "sha256:${"a".repeat(64)}"
    private val validAssetIdB = "sha256:${"b".repeat(64)}"
    private val sampleBytes = "fake-png-binary-payload".toByteArray(StandardCharsets.UTF_8)

    @Before
    fun setUp() {
        tempDir = File(System.getProperty("java.io.tmpdir"), "folia-cover-async-test-${UUID.randomUUID()}")
        tempDir.mkdirs()
    }

    @After
    fun tearDown() {
        tempDir.deleteRecursively()
    }

    @Test
    fun boundedQueueOverflowDropsExcessPrewarmSafelyAndAllowsRetry() {
        val workersEntered = CountDownLatch(2)
        val releaseWorkers = CountDownLatch(1)
        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailQueueCapacity = 2,
            thumbnailGenerator = { sourceFile, _ ->
                if (workersEntered.count > 0) {
                    workersEntered.countDown()
                    assertTrue("Timed out waiting for releaseWorkers", releaseWorkers.await(5, TimeUnit.SECONDS))
                }
                LocalCoverThumbnailResult("queued-webp-${sourceFile.name}".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        )
        try {
            val digests = (1..5).map { String.format(Locale.US, "%064x", it) }
            digests.forEach { store.write("sha256:$it", sampleBytes, "image/jpeg") }

            // 先占满 2 个工作线程，再填满容量为 2 的有界队列
            for (index in 0..1) {
                store.handleRequest("/__folia_cover/sha256%3A${digests[index]}", "GET", "size=512", null).stream?.close()
            }
            assertTrue("Expected 2 background workers to enter", workersEntered.await(5, TimeUnit.SECONDS))
            for (index in 2..3) {
                store.handleRequest("/__folia_cover/sha256%3A${digests[index]}", "GET", "size=512", null).stream?.close()
            }

            // 第 5 个请求超出队列容量，应安全丢弃且不抛异常不阻塞，直接返回原图
            val overflowResp = store.handleRequest("/__folia_cover/sha256%3A${digests[4]}", "GET", "size=512", null)
            assertEquals(200, overflowResp.statusCode)
            assertEquals("image/jpeg", overflowResp.mimeType)
            assertEquals("no-store", overflowResp.headers["Cache-Control"])
            assertArrayEquals(sampleBytes, overflowResp.stream?.use { it.readBytes() })

            releaseWorkers.countDown()
            for (index in 0..3) {
                val thumbFile = File(tempDir, "${digests[index]}.bin.512.webp")
                assertTrue("Expected thumbnail for index=$index", awaitCondition { thumbFile.isFile && thumbFile.length() > 0L })
            }

            // 第 5 个被丢弃的资产尚未落盘，再次请求时可重新入队生成（在途集合已清理）
            val fifthThumbFile = File(tempDir, "${digests[4]}.bin.512.webp")
            assertFalse("Overflowed job should have been dropped", fifthThumbFile.exists())
            store.handleRequest("/__folia_cover/sha256%3A${digests[4]}", "GET", "size=512", null).stream?.close()
            assertTrue("Expected retried thumbnail to persist", awaitCondition { fifthThumbFile.isFile && fifthThumbFile.length() > 0L })
        } finally {
            releaseWorkers.countDown()
            store.close()
        }
    }

    @Test
    fun inFlightThumbnailDoesNotWriteStaleFileAfterRemoveOverwriteOrClear() {
        val currentEntered = AtomicReference(CountDownLatch(1))
        val currentRelease = AtomicReference(CountDownLatch(1))
        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                currentEntered.get().countDown()
                assertTrue("Timed out waiting for release", currentRelease.get().await(5, TimeUnit.SECONDS))
                LocalCoverThumbnailResult("stale-webp".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        )
        try {
            // 1. remove 期间在途任务不得写回过期缩略图
            verifyStaleWriteBlocked(store, currentEntered, currentRelease, "e".repeat(64)) { assetId ->
                assertTrue(store.remove(assetId))
            }

            // 2. write 覆盖写入期间，旧版本在途任务不得写回过期缩略图
            verifyStaleWriteBlocked(store, currentEntered, currentRelease, "f".repeat(64)) { assetId ->
                store.write(assetId, "newer-cover-bytes".toByteArray(StandardCharsets.UTF_8), "image/png")
            }

            // 3. removeMany 期间在途任务不得写回过期缩略图
            verifyStaleWriteBlocked(store, currentEntered, currentRelease, "8".repeat(64)) { assetId ->
                assertEquals(1, store.removeMany(listOf(assetId)))
            }

            // 4. clear 清空期间，在途任务不得写回过期缩略图
            verifyStaleWriteBlocked(store, currentEntered, currentRelease, "9".repeat(64)) { _ ->
                assertTrue(store.clear())
            }
        } finally {
            currentRelease.get().countDown()
            store.close()
        }
    }

    @Test
    fun backgroundWorkerThreadsAreLowPriorityDaemonsAndCloseStopsScheduling() {
        val capturedThreadName = AtomicReference<String>()
        val capturedDaemon = AtomicReference<Boolean>()
        val capturedPriority = AtomicReference<Int>()
        val generatorCalls = AtomicInteger(0)
        val enteredLatch = CountDownLatch(1)

        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                val current = Thread.currentThread()
                capturedThreadName.set(current.name)
                capturedDaemon.set(current.isDaemon)
                capturedPriority.set(current.priority)
                generatorCalls.incrementAndGet()
                enteredLatch.countDown()
                LocalCoverThumbnailResult("worker-meta-webp".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        )
        try {
            store.write(validAssetIdA, sampleBytes, "image/jpeg")
            store.write(validAssetIdB, sampleBytes, "image/jpeg")

            val respA = store.handleRequest("/__folia_cover/sha256%3A${"a".repeat(64)}", "GET", "size=512", null)
            assertEquals(200, respA.statusCode)
            respA.stream?.close()

            assertTrue("Worker did not execute", enteredLatch.await(5, TimeUnit.SECONDS))
            assertTrue(
                "Unexpected worker thread name: ${capturedThreadName.get()}",
                capturedThreadName.get().startsWith("folia-local-cover-thumb-"),
            )
            assertEquals(true, capturedDaemon.get())
            assertTrue(
                "Expected worker priority < NORM_PRIORITY, got ${capturedPriority.get()}",
                capturedPriority.get() < Thread.NORM_PRIORITY,
            )

            // 显式关闭后，不再调度新任务且请求仍安全回退原图
            store.close()
            store.close()
            val callsBeforeClosedRequest = generatorCalls.get()
            val respB = store.handleRequest("/__folia_cover/sha256%3A${"b".repeat(64)}", "GET", "size=512", null)
            assertEquals(200, respB.statusCode)
            assertEquals("image/jpeg", respB.mimeType)
            assertEquals("no-store", respB.headers["Cache-Control"])
            assertArrayEquals(sampleBytes, respB.stream?.use { it.readBytes() })
            Thread.sleep(50L)
            assertEquals(callsBeforeClosedRequest, generatorCalls.get())
        } finally {
            store.close()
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
            assertTrue(
                "Timed out waiting for in-flight thumbnail jobs to drain",
                awaitCondition {
                    readerStore.activeInFlightThumbnailJobCountForTesting() == 0 &&
                        writerStore.activeInFlightThumbnailJobCountForTesting() == 0
                },
            )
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
        val generatorFinishedLatch = CountDownLatch(1)
        val removerStore = AndroidLocalCoverStore(rootDir = tempDir)
        val readerStore = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                // 模拟后台缩略图生成期间，另一实例并发删除该资产
                removerStore.remove(validAssetIdA)
                generatorFinishedLatch.countDown()
                LocalCoverThumbnailResult("orphan-thumb".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        )
        try {
            removerStore.write(validAssetIdA, sampleBytes, "image/png")

            // 首次冷启动请求立即回退原图，不阻塞在后台编解码上
            val initialResponse = FoliaBridgeWebViewClient.runLocalInterceptSafely("local-cover") {
                readerStore.handleRequest(encodedPath, "GET", "size=512", null)
            }
            assertNotNull(initialResponse)
            assertEquals(200, initialResponse!!.statusCode)
            assertEquals("no-store", initialResponse.headers["Cache-Control"])
            initialResponse.stream?.close()

            assertTrue("Timed out waiting for background generator", generatorFinishedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(
                "Timed out waiting for in-flight job cleanup",
                awaitCondition { readerStore.activeInFlightThumbnailJobCountForTesting() == 0 },
            )
            // 资产被并发删除后，后台任务不得写回孤立缩略图，且后续请求返回 404
            assertFalse(File(tempDir, "$digestA.bin.512.webp").exists())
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
    fun inFlightJobsAreCleanedAndNoOrphanThumbnailsRemainOnCrossInstanceRemoveAndClear() {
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

        try {
            mutatorStore.write(validAssetIdA, sampleBytes, "image/png")
            mutatorStore.write(validAssetIdB, sampleBytes, "image/jpeg")

            // 1) 后台缩略图生成中另一实例调用 remove：恢复后不残留孤立缩略图，在途集合清零，后续请求 404
            readerStore.handleRequest(pathA, "GET", "size=512", null).also { it.stream?.close() }
            assertTrue(enteredRemoveLatch.await(5, TimeUnit.SECONDS))
            assertEquals(1, readerStore.activeInFlightThumbnailJobCountForTesting())
            assertTrue(mutatorStore.remove(validAssetIdA))
            releaseRemoveLatch.countDown()
            assertTrue(
                "Timed out waiting for remove in-flight cleanup",
                awaitCondition { readerStore.activeInFlightThumbnailJobCountForTesting() == 0 },
            )
            assertFalse(File(tempDir, "$digestA.bin.512.webp").exists())
            assertEquals(404, readerStore.handleRequest(pathA, "GET", "size=512", null).statusCode)

            // 2) 后台缩略图生成中另一实例调用 clear：恢复后不残留孤立缩略图，在途集合清零，后续请求 404
            readerStore.handleRequest(pathB, "GET", "size=512", null).also { it.stream?.close() }
            assertTrue(enteredClearLatch.await(5, TimeUnit.SECONDS))
            assertEquals(1, readerStore.activeInFlightThumbnailJobCountForTesting())
            assertTrue(mutatorStore.clear())
            releaseClearLatch.countDown()
            assertTrue(
                "Timed out waiting for clear in-flight cleanup",
                awaitCondition { readerStore.activeInFlightThumbnailJobCountForTesting() == 0 },
            )
            assertFalse(File(tempDir, "$digestB.bin.512.webp").exists())
            assertEquals(404, readerStore.handleRequest(pathB, "GET", "size=512", null).statusCode)
        } finally {
            releaseRemoveLatch.countDown()
            releaseClearLatch.countDown()
            readerStore.close()
            mutatorStore.close()
        }
    }

    private fun verifyStaleWriteBlocked(
        store: AndroidLocalCoverStore,
        enteredRef: AtomicReference<CountDownLatch>,
        releaseRef: AtomicReference<CountDownLatch>,
        digest: String,
        mutateAction: (String) -> Unit,
    ) {
        enteredRef.set(CountDownLatch(1))
        releaseRef.set(CountDownLatch(1))
        val assetId = "sha256:$digest"
        store.write(assetId, sampleBytes, "image/jpeg")
        store.handleRequest("/__folia_cover/sha256%3A$digest", "GET", "size=512", null).stream?.close()
        assertTrue("Worker did not enter for $digest", enteredRef.get().await(5, TimeUnit.SECONDS))
        mutateAction(assetId)
        releaseRef.get().countDown()
        Thread.sleep(80L)
        assertFalse("Stale thumbnail must not be written for $digest", File(tempDir, "$digest.bin.512.webp").exists())
    }

    private fun awaitCondition(timeoutMs: Long = 5_000L, predicate: () -> Boolean): Boolean {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        while (System.nanoTime() < deadline) {
            if (predicate()) return true
            Thread.sleep(5L)
        }
        return predicate()
    }
}
