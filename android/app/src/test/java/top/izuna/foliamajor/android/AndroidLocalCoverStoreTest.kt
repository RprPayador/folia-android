package top.izuna.foliamajor.android

// AndroidLocalCoverStore 与 PluginLocalCoverHandler 的内容寻址存储、严格校验、路径穿越防护与缩略图派生 JVM 单元测试。
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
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

class AndroidLocalCoverStoreTest {

    private lateinit var tempDir: File
    private val validAssetIdA = "sha256:${"a".repeat(64)}"
    private val validAssetIdB = "sha256:${"b".repeat(64)}"
    private val sampleBytes = "fake-png-binary-payload".toByteArray(StandardCharsets.UTF_8)

    @Before
    fun setUp() {
        tempDir = File(System.getProperty("java.io.tmpdir"), "folia-cover-store-test-${UUID.randomUUID()}")
        tempDir.mkdirs()
    }

    @After
    fun tearDown() {
        tempDir.deleteRecursively()
    }

    @Test
    fun writeHasReadRemoveAndClearLifecycleWorksAndRejectsInvalidInputs() {
        val store = AndroidLocalCoverStore(rootDir = tempDir)

        assertFalse(store.has(validAssetIdA))
        val stored = store.write(validAssetIdA, sampleBytes, "IMAGE/PNG")
        assertEquals(validAssetIdA, stored.id)
        assertEquals("image/png", stored.mimeType)
        assertEquals(sampleBytes.size.toLong(), stored.size)
        assertTrue(store.has(validAssetIdA))
        assertArrayEquals(sampleBytes, stored.dataFile.readBytes())

        // Invalid asset IDs and disallowed MIME types must be rejected.
        assertNull(AndroidLocalCoverStore.parseAssetId("sha256:short"))
        assertNull(AndroidLocalCoverStore.parseAssetId("sha256:${"A".repeat(64)}"))
        assertNull(AndroidLocalCoverStore.parseAssetId("sha256:../etc/passwd"))
        assertNull(AndroidLocalCoverStore.normalizeMimeType("image/svg+xml"))
        assertNull(AndroidLocalCoverStore.normalizeMimeType("text/html"))

        var threwInvalidId = false
        try {
            store.write("sha256:../escape", sampleBytes, "image/png")
        } catch (_: IllegalArgumentException) {
            threwInvalidId = true
        }
        assertTrue(threwInvalidId)

        var threwInvalidMime = false
        try {
            store.write(validAssetIdB, sampleBytes, "image/svg+xml")
        } catch (_: IllegalArgumentException) {
            threwInvalidMime = true
        }
        assertTrue(threwInvalidMime)

        store.write(validAssetIdB, "second-cover".toByteArray(StandardCharsets.UTF_8), "image/jpeg")
        assertEquals(2, store.removeMany(listOf(validAssetIdA, validAssetIdB, validAssetIdA, "invalid-id")))
        assertFalse(store.has(validAssetIdA))
        assertFalse(store.has(validAssetIdB))

        store.write(validAssetIdA, sampleBytes, "image/webp")
        assertTrue(store.has(validAssetIdA))
        assertTrue(store.clear())
        assertFalse(store.has(validAssetIdA))
    }

    @Test
    fun corruptedOrMismatchedDescriptorIsTreatedAsMissing() {
        val store = AndroidLocalCoverStore(rootDir = tempDir)
        val stored = store.write(validAssetIdA, sampleBytes, "image/jpeg")
        assertTrue(store.has(validAssetIdA))

        // Corrupt the binary size so it no longer matches the descriptor.
        stored.dataFile.writeBytes("x".toByteArray(StandardCharsets.UTF_8))
        assertFalse(store.has(validAssetIdA))
        assertNull(store.readDescriptor(validAssetIdA))
    }

    @Test
    fun thumbnailGenerationIsLazyCachedAndCleanedOnRemove() {
        val generationCalls = AtomicInteger(0)
        val noScaleCheckDone = CountDownLatch(1)
        val thumbPayload = "derived-webp-512".toByteArray(StandardCharsets.UTF_8)
        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, size ->
                generationCalls.incrementAndGet()
                if (size == 512) {
                    LocalCoverThumbnailResult(thumbPayload, "image/webp")
                } else {
                    noScaleCheckDone.countDown()
                    null
                }
            },
        )
        try {
            store.write(validAssetIdA, sampleBytes, "image/jpeg")

            val digestA = "a".repeat(64)
            val encodedPath = "/__folia_cover/sha256%3A$digestA"
            val thumb512File = File(tempDir, "$digestA.bin.512.webp")

            // Cold miss must fall back immediately to original with Cache-Control: no-store.
            val first = store.handleRequest(encodedPath, "GET", "size=512", null)
            assertEquals(200, first.statusCode)
            assertEquals("image/jpeg", first.mimeType)
            assertEquals("no-store", first.headers["Cache-Control"])
            assertEquals("nosniff", first.headers["X-Content-Type-Options"])
            assertArrayEquals(sampleBytes, first.stream?.use { it.readBytes() })

            awaitCondition("512 thumbnail file should be persisted asynchronously") {
                thumb512File.isFile && thumb512File.length() == thumbPayload.size.toLong()
            }
            assertEquals(1, generationCalls.get())

            // Second request must hit the persisted WebP thumbnail with immutable cache headers.
            val second = store.handleRequest(encodedPath, "GET", "size=512", null)
            assertEquals(200, second.statusCode)
            assertEquals("image/webp", second.mimeType)
            assertEquals("public, max-age=31536000, immutable", second.headers["Cache-Control"])
            assertEquals("nosniff", second.headers["X-Content-Type-Options"])
            assertArrayEquals(thumbPayload, second.stream?.use { it.readBytes() })
            assertEquals(1, generationCalls.get())

            // When thumbnail generator returns null (e.g. original already <= 1024),
            // cold miss serves original with no-store, and after background verification completes,
            // subsequent requests serve original with immutable cache without re-running generator.
            val coldNoScale = store.handleRequest(encodedPath, "GET", "size=1024", null)
            assertEquals(200, coldNoScale.statusCode)
            assertEquals("image/jpeg", coldNoScale.mimeType)
            assertEquals("no-store", coldNoScale.headers["Cache-Control"])
            assertArrayEquals(sampleBytes, coldNoScale.stream?.use { it.readBytes() })

            assertTrue("Timed out waiting for size=1024 generator", noScaleCheckDone.await(5, TimeUnit.SECONDS))
            awaitCondition("size=1024 should transition to immutable original cache") {
                val resp = store.handleRequest(encodedPath, "GET", "size=1024", null)
                resp.stream?.close()
                resp.headers["Cache-Control"] == "public, max-age=31536000, immutable"
            }
            val warmNoScale = store.handleRequest(encodedPath, "GET", "size=1024", null)
            assertEquals(200, warmNoScale.statusCode)
            assertEquals("image/jpeg", warmNoScale.mimeType)
            assertEquals("public, max-age=31536000, immutable", warmNoScale.headers["Cache-Control"])
            assertArrayEquals(sampleBytes, warmNoScale.stream?.use { it.readBytes() })
            assertEquals(2, generationCalls.get())

            // Removing the asset must also delete derived thumbnails.
            assertTrue(store.remove(validAssetIdA))
            assertFalse(thumb512File.exists())
        } finally {
            store.close()
        }
    }

    @Test
    fun writeRejectsEmptyAndOversizedPayloadsAndCleansDerivedThumbnailsOnOverwrite() {
        val generationCalls = AtomicInteger(0)
        val generatedVersion = AtomicReference("v1")
        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, size ->
                generationCalls.incrementAndGet()
                LocalCoverThumbnailResult(
                    bytes = "thumb-${generatedVersion.get()}-$size".toByteArray(StandardCharsets.UTF_8),
                    mimeType = "image/webp",
                )
            },
        )
        try {
            // 空字节数组写入应抛出 IllegalArgumentException
            var threwEmpty = false
            try {
                store.write(validAssetIdA, ByteArray(0), "image/png")
            } catch (_: IllegalArgumentException) {
                threwEmpty = true
            }
            assertTrue("Expected IllegalArgumentException for empty payload", threwEmpty)

            // 超过 MAX_COVER_BYTES（25 MiB + 1）应抛出 IllegalArgumentException
            var threwOversized = false
            try {
                store.write(validAssetIdA, ByteArray(AndroidLocalCoverStore.MAX_COVER_BYTES + 1), "image/png")
            } catch (_: IllegalArgumentException) {
                threwOversized = true
            }
            assertTrue("Expected IllegalArgumentException for oversized payload", threwOversized)

            // 先写入并异步派生 512 与 1024 缩略图
            val digestA = "a".repeat(64)
            val encodedPath = "/__folia_cover/sha256%3A$digestA"
            val thumb512File = File(tempDir, "$digestA.bin.512.webp")
            val thumb1024File = File(tempDir, "$digestA.bin.1024.webp")
            store.write(validAssetIdA, sampleBytes, "image/jpeg")

            val cold512V1 = store.handleRequest(encodedPath, "GET", "size=512", null)
            assertEquals(200, cold512V1.statusCode)
            assertEquals("no-store", cold512V1.headers["Cache-Control"])
            assertArrayEquals(sampleBytes, cold512V1.stream?.use { it.readBytes() })

            val cold1024V1 = store.handleRequest(encodedPath, "GET", "size=1024", null)
            assertEquals(200, cold1024V1.statusCode)
            assertEquals("no-store", cold1024V1.headers["Cache-Control"])
            assertArrayEquals(sampleBytes, cold1024V1.stream?.use { it.readBytes() })

            awaitCondition("v1 thumbnails should be persisted") {
                thumb512File.isFile && thumb512File.length() > 0L &&
                    thumb1024File.isFile && thumb1024File.length() > 0L
            }

            val thumb512V1 = store.handleRequest(encodedPath, "GET", "size=512", null)
            assertEquals(200, thumb512V1.statusCode)
            assertEquals("image/webp", thumb512V1.mimeType)
            assertArrayEquals("thumb-v1-512".toByteArray(StandardCharsets.UTF_8), thumb512V1.stream?.use { it.readBytes() })

            val thumb1024V1 = store.handleRequest(encodedPath, "GET", "size=1024", null)
            assertEquals(200, thumb1024V1.statusCode)
            assertEquals("image/webp", thumb1024V1.mimeType)
            assertArrayEquals("thumb-v1-1024".toByteArray(StandardCharsets.UTF_8), thumb1024V1.stream?.use { it.readBytes() })
            assertEquals(2, generationCalls.get())

            // 覆盖写入同一 assetId 后，旧缩略图应立即被清理，且后续请求重新触发异步生成
            generatedVersion.set("v2")
            val updatedPayload = "updated-cover-payload".toByteArray(StandardCharsets.UTF_8)
            store.write(validAssetIdA, updatedPayload, "image/png")
            assertFalse(thumb512File.exists())
            assertFalse(thumb1024File.exists())

            val cold512V2 = store.handleRequest(encodedPath, "GET", "size=512", null)
            assertEquals(200, cold512V2.statusCode)
            assertEquals("image/png", cold512V2.mimeType)
            assertEquals("no-store", cold512V2.headers["Cache-Control"])
            assertArrayEquals(updatedPayload, cold512V2.stream?.use { it.readBytes() })

            awaitCondition("v2 512 thumbnail should be persisted") {
                thumb512File.isFile && thumb512File.length() > 0L
            }

            val thumb512V2 = store.handleRequest(encodedPath, "GET", "size=512", null)
            assertEquals(200, thumb512V2.statusCode)
            assertEquals("image/webp", thumb512V2.mimeType)
            assertArrayEquals("thumb-v2-512".toByteArray(StandardCharsets.UTF_8), thumb512V2.stream?.use { it.readBytes() })
            assertEquals(3, generationCalls.get())
        } finally {
            store.close()
        }
    }

    @Test
    fun concurrentThumbnailRequestsDeduplicateSingleFlightDeterministically() {
        val generationCalls = AtomicInteger(0)
        val enteredLatch = CountDownLatch(1)
        val releaseLatch = CountDownLatch(1)
        val workerThreadInfo = AtomicReference<Triple<String, Boolean, Int>>()
        val thumbPayload = "single-flight-webp-512".toByteArray(StandardCharsets.UTF_8)
        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                val current = Thread.currentThread()
                workerThreadInfo.set(Triple(current.name, current.isDaemon, current.priority))
                generationCalls.incrementAndGet()
                enteredLatch.countDown()
                assertTrue("Timed out waiting for releaseLatch", releaseLatch.await(5, TimeUnit.SECONDS))
                LocalCoverThumbnailResult(thumbPayload, "image/webp")
            },
        )
        store.write(validAssetIdA, sampleBytes, "image/jpeg")

        val digestA = "a".repeat(64)
        val encodedPath = "/__folia_cover/sha256%3A$digestA"
        val thumb512File = File(tempDir, "$digestA.bin.512.webp")
        val workerCount = 4
        val readyLatch = CountDownLatch(workerCount)
        val startLatch = CountDownLatch(1)
        val executor = Executors.newFixedThreadPool(workerCount)
        try {
            val futures = (0 until workerCount).map {
                executor.submit(
                    Callable {
                        readyLatch.countDown()
                        assertTrue("Timed out waiting for startLatch", startLatch.await(5, TimeUnit.SECONDS))
                        val response = store.handleRequest(encodedPath, "GET", "size=512", null)
                        val bytes = response.stream?.use { it.readBytes() } ?: ByteArray(0)
                        listOf(response.statusCode, response.mimeType, response.headers["Cache-Control"], bytes)
                    },
                )
            }

            assertTrue("Workers did not become ready", readyLatch.await(5, TimeUnit.SECONDS))
            startLatch.countDown()

            // All 4 cold requests must finish immediately without waiting for releaseLatch!
            for (future in futures) {
                val result = future.get(5, TimeUnit.SECONDS)
                assertEquals(200, result[0])
                assertEquals("image/jpeg", result[1])
                assertEquals("no-store", result[2])
                assertArrayEquals(sampleBytes, result[3] as ByteArray)
            }

            assertTrue("Generator did not enter", enteredLatch.await(5, TimeUnit.SECONDS))
            val threadInfo = workerThreadInfo.get()
            assertNotNull(threadInfo)
            assertTrue("Expected folia-cover-thumb-* worker, got ${threadInfo.first}", threadInfo.first.startsWith("folia-cover-thumb-"))
            assertTrue("Background thumbnail worker must be daemon", threadInfo.second)
            assertTrue("Background thumbnail worker priority (${threadInfo.third}) must be below NORM_PRIORITY", threadInfo.third < Thread.NORM_PRIORITY)

            releaseLatch.countDown()
            awaitCondition("512 thumbnail should persist after release") {
                thumb512File.isFile && thumb512File.length() == thumbPayload.size.toLong()
            }
            assertEquals(1, generationCalls.get())

            val warm = store.handleRequest(encodedPath, "GET", "size=512", null)
            assertEquals(200, warm.statusCode)
            assertEquals("image/webp", warm.mimeType)
            assertEquals("public, max-age=31536000, immutable", warm.headers["Cache-Control"])
            assertArrayEquals(thumbPayload, warm.stream?.use { it.readBytes() })
            assertEquals(1, generationCalls.get())
        } finally {
            releaseLatch.countDown()
            executor.shutdownNow()
            store.close()
        }
    }

    @Test
    fun thumbnailGeneratorExceptionsReleaseSemaphoreAndFallbackToOriginal() {
        val assetId1 = "sha256:${"1".repeat(64)}"
        val assetId2 = "sha256:${"2".repeat(64)}"
        val assetId3 = "sha256:${"3".repeat(64)}"
        val assetIdOk = "sha256:${"4".repeat(64)}"
        val okDigest = "4".repeat(64)
        val okThumbPayload = "recovered-webp-512".toByteArray(StandardCharsets.UTF_8)
        val failedCallsLatch = CountDownLatch(3)

        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { sourceFile, _ ->
                if (sourceFile.name.startsWith(okDigest)) {
                    LocalCoverThumbnailResult(okThumbPayload, "image/webp")
                } else {
                    failedCallsLatch.countDown()
                    error("simulated decoder failure")
                }
            },
        )
        try {
            for (assetId in listOf(assetId1, assetId2, assetId3, assetIdOk)) {
                store.write(assetId, sampleBytes, "image/jpeg")
            }

            // 连续 3 个不同 assetId 抛出异常（超过 MAX_CONCURRENT_THUMBNAIL_JOBS = 2），均立即回退原图且不阻塞工作线程
            for (hex in listOf("1", "2", "3")) {
                val response = store.handleRequest("/__folia_cover/sha256%3A${hex.repeat(64)}", "GET", "size=512", null)
                assertEquals(200, response.statusCode)
                assertEquals("image/jpeg", response.mimeType)
                assertEquals("no-store", response.headers["Cache-Control"])
                assertArrayEquals(sampleBytes, response.stream?.use { it.readBytes() })
            }
            assertTrue("Timed out waiting for failing jobs", failedCallsLatch.await(5, TimeUnit.SECONDS))

            // 后续正常缩略图请求先快速回退原图，随后后台派生落盘并命中 WebP 缓存
            val coldOk = store.handleRequest("/__folia_cover/sha256%3A$okDigest", "GET", "size=512", null)
            assertEquals(200, coldOk.statusCode)
            assertEquals("image/jpeg", coldOk.mimeType)
            assertEquals("no-store", coldOk.headers["Cache-Control"])
            assertArrayEquals(sampleBytes, coldOk.stream?.use { it.readBytes() })

            val okThumbFile = File(tempDir, "$okDigest.bin.512.webp")
            awaitCondition("Recovered thumbnail should be persisted") {
                okThumbFile.isFile && okThumbFile.length() == okThumbPayload.size.toLong()
            }

            val warmOk = store.handleRequest("/__folia_cover/sha256%3A$okDigest", "GET", "size=512", null)
            assertEquals(200, warmOk.statusCode)
            assertEquals("image/webp", warmOk.mimeType)
            assertEquals("public, max-age=31536000, immutable", warmOk.headers["Cache-Control"])
            assertArrayEquals(okThumbPayload, warmOk.stream?.use { it.readBytes() })
        } finally {
            store.close()
        }
    }

    @Test
    fun staleInFlightThumbnailIsNotWrittenAfterOverwriteRemoveOrClear() {
        val digestOverwrite = "5".repeat(64)
        val digestRemove = "6".repeat(64)
        val digestClear = "7".repeat(64)
        val assetOverwrite = "sha256:$digestOverwrite"
        val assetRemove = "sha256:$digestRemove"
        val assetClear = "sha256:$digestClear"

        // 1. Overwrite with same timestamp & same payload size
        runStaleInFlightCase(tempDir, digestOverwrite, assetOverwrite, sampleBytes) { store ->
            store.write(assetOverwrite, sampleBytes, "image/jpeg")
        }
        // 2. Remove asset while thumbnail generation is in flight
        runStaleInFlightCase(tempDir, digestRemove, assetRemove, sampleBytes) { store ->
            store.remove(assetRemove)
        }
        // 3. Clear store while thumbnail generation is in flight
        runStaleInFlightCase(tempDir, digestClear, assetClear, sampleBytes) { store ->
            store.clear()
        }
    }

    @Test
    fun boundedQueueDropsExcessSubmissionsSafelyWithoutBlocking() {
        val release = CountDownLatch(1)
        val started = CountDownLatch(2)
        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailQueueCapacity = 2,
            thumbnailGenerator = { _, _ ->
                started.countDown()
                release.await(5, TimeUnit.SECONDS)
                LocalCoverThumbnailResult("bounded-thumb".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        )
        try {
            val digests = (0 until 10).map { it.toString(16).repeat(64) }
            digests.forEach { store.write("sha256:$it", sampleBytes, "image/jpeg") }

            // First 2 occupy workers, next 2 fill queue, remaining 6 overflow and must be dropped safely.
            for (digest in digests) {
                assertColdFallbackResponse(
                    store.handleRequest("/__folia_cover/sha256%3A$digest", "GET", "size=512", null),
                    "image/jpeg",
                    sampleBytes,
                )
            }
            assertTrue("Expected both background workers to start", started.await(5, TimeUnit.SECONDS))
        } finally {
            release.countDown()
            store.close()
        }
    }

    @Test
    fun coldCoverBurstDoesNotStarveSimulatedWebViewIoPoolAndPersistsThumbnails() {
        val coverCount = 20
        val probeCount = 4
        val generatedCount = CountDownLatch(coverCount)
        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { sourceFile, size ->
                Thread.sleep(150)
                generatedCount.countDown()
                LocalCoverThumbnailResult(
                    bytes = "webp-${sourceFile.name}-$size".toByteArray(StandardCharsets.UTF_8),
                    mimeType = "image/webp",
                )
            },
        )
        val webViewIoPool = Executors.newFixedThreadPool(4)
        try {
            val digests = (0 until coverCount).map { it.toString(16).padStart(2, '0').repeat(32) }
            digests.forEach { store.write("sha256:$it", sampleBytes, "image/jpeg") }
            (0 until 4).map { webViewIoPool.submit { Thread.yield() } }.forEach { it.get(5, TimeUnit.SECONDS) }

            val futures = submitInterleavedCoverAndProbeBurst(webViewIoPool, store, digests, probeCount, sampleBytes)
            val coverLatenciesMs = mutableListOf<Long>()
            val probeLatenciesMs = mutableListOf<Long>()
            for (future in futures) {
                val (isCover, elapsedMs) = future.get(5, TimeUnit.SECONDS)
                if (isCover) coverLatenciesMs.add(elapsedMs) else probeLatenciesMs.add(elapsedMs)
            }

            assertEquals(coverCount, coverLatenciesMs.size)
            assertEquals(probeCount, probeLatenciesMs.size)
            assertTrue(
                "Expected all cover intercepts < 20ms, got max=${coverLatenciesMs.maxOrNull()}ms ($coverLatenciesMs)",
                coverLatenciesMs.all { it < 20L },
            )
            assertTrue(
                "Expected all interleaved probe requests < 20ms, got max=${probeLatenciesMs.maxOrNull()}ms ($probeLatenciesMs)",
                probeLatenciesMs.all { it < 20L },
            )

            assertTrue("Timed out waiting for background thumbnail generation", generatedCount.await(15, TimeUnit.SECONDS))
            for (digest in digests) {
                val thumbFile = File(tempDir, "$digest.bin.512.webp")
                awaitCondition("Thumbnail $digest should be persisted") { thumbFile.isFile && thumbFile.length() > 0L }
                val warm = store.handleRequest("/__folia_cover/sha256%3A$digest", "GET", "size=512", null)
                assertWarmThumbnailResponse(warm, "webp-$digest.bin-512".toByteArray(StandardCharsets.UTF_8))
            }
        } finally {
            webViewIoPool.shutdownNow()
            store.close()
        }
    }

    @Test
    fun handleRequestEnforcesHttpMethodsAndCorsOriginAllowlist() {
        val thumbPayload = "head-thumb-512".toByteArray(StandardCharsets.UTF_8)
        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ -> LocalCoverThumbnailResult(thumbPayload, "image/webp") },
        )
        try {
            store.write(validAssetIdA, sampleBytes, "image/png")
            val digestA = "a".repeat(64)
            val encodedPath = "/__folia_cover/sha256%3A$digestA"

            // OPTIONS 预检返回 204、空响应体及完整 CORS 响应头
            val optionsResponse = store.handleRequest(encodedPath, "OPTIONS", null, mapOf("Origin" to "http://localhost"))
            assertEquals(204, optionsResponse.statusCode)
            assertEquals(0, optionsResponse.body.size)
            assertNull(optionsResponse.stream)
            assertEquals("http://localhost", optionsResponse.headers["Access-Control-Allow-Origin"])
            assertEquals("true", optionsResponse.headers["Access-Control-Allow-Credentials"])
            assertEquals("GET, HEAD, OPTIONS", optionsResponse.headers["Access-Control-Allow-Methods"])
            assertEquals("Accept, Content-Type", optionsResponse.headers["Access-Control-Allow-Headers"])
            assertEquals("3600", optionsResponse.headers["Access-Control-Max-Age"])
            assertEquals("Origin", optionsResponse.headers["Vary"])

            // HEAD 返回 200、空流空响应体、Content-Type 与 Content-Length 匹配原图与缩略图
            assertHeadResponse(
                store.handleRequest(encodedPath, "HEAD", null, null),
                "image/png",
                sampleBytes.size,
                "public, max-age=31536000, immutable",
            )
            assertHeadResponse(
                store.handleRequest(encodedPath, "HEAD", "size=512", null),
                "image/png",
                sampleBytes.size,
                "no-store",
            )
            val thumbFile = File(tempDir, "$digestA.bin.512.webp")
            awaitCondition("HEAD cold miss should trigger async thumbnail persistence") {
                thumbFile.isFile && thumbFile.length() == thumbPayload.size.toLong()
            }
            assertHeadResponse(
                store.handleRequest(encodedPath, "HEAD", "size=512", null),
                "image/webp",
                thumbPayload.size,
                "public, max-age=31536000, immutable",
            )

            // POST / DELETE 等非法方法返回 405 及 Allow / Cache-Control / X-Content-Type-Options
            for (disallowedMethod in listOf("POST", "DELETE", "PUT")) {
                val methodNotAllowed = store.handleRequest(encodedPath, disallowedMethod, null, null)
                assertEquals("Expected 405 for $disallowedMethod", 405, methodNotAllowed.statusCode)
                assertEquals("GET, HEAD, OPTIONS", methodNotAllowed.headers["Allow"])
                assertEquals("no-store", methodNotAllowed.headers["Cache-Control"])
                assertEquals("nosniff", methodNotAllowed.headers["X-Content-Type-Options"])
                assertEquals(0, methodNotAllowed.body.size)
                assertNull(methodNotAllowed.stream)
            }

            // Origin 白名单（含大小写不敏感请求头 origin）原样回显，非法来源或缺失回退 https://localhost
            val allowedOrigins = listOf(
                mapOf("Origin" to "https://localhost") to "https://localhost",
                mapOf("Origin" to "http://localhost") to "http://localhost",
                mapOf("origin" to "https://127.0.0.1") to "https://127.0.0.1",
                mapOf("Origin" to "https://evil.example") to "https://localhost",
                emptyMap<String, String>() to "https://localhost",
                null to "https://localhost",
            )
            for ((headers, expectedOrigin) in allowedOrigins) {
                val resp = store.handleRequest(encodedPath, "HEAD", null, headers)
                assertEquals(200, resp.statusCode)
                assertEquals(
                    "Unexpected Access-Control-Allow-Origin for headers=$headers",
                    expectedOrigin,
                    resp.headers["Access-Control-Allow-Origin"],
                )
            }
        } finally {
            store.close()
        }
    }

    @Test
    fun pathTraversalAndMalformedPathsReturn400() {
        val store = AndroidLocalCoverStore(rootDir = tempDir)
        val invalidPaths = listOf(
            "/__folia_cover/",
            "/__folia_cover/..",
            "/__folia_cover/../secret.bin",
            "/__folia_cover/..%2F..%2Fetc%2Fpasswd",
            "/__folia_cover/sha256%3A..%2F${"a".repeat(60)}",
            "/__folia_cover/sha256%253A${"a".repeat(64)}",
            "/__folia_cover/sha256%ZZ${"a".repeat(64)}",
            "/__folia_cover/not-a-sha256",
        )
        for (path in invalidPaths) {
            val response = store.handleRequest(path, "GET", null, null)
            assertEquals("Expected 400 for $path", 400, response.statusCode)
            assertEquals("nosniff", response.headers["X-Content-Type-Options"])
        }
    }

    @Test
    fun pluginLocalCoverHandlerExecutesCrudOnBackgroundIoExecutor() {
        val runtime = PluginBridgeRuntime()
        val store = AndroidLocalCoverStore(rootDir = tempDir)
        val handler = PluginLocalCoverHandler(runtime = runtime, localCoverStoreOverride = store)
        val callerThreadName = Thread.currentThread().name

        try {
            // Save
            val saveThread = AtomicReference<String>()
            val saveResult = invokePluginCall(
                JSObject().apply {
                    put("assetId", validAssetIdA)
                    put("mimeType", "image/png")
                    put("dataBase64", Base64Compat.encodeToString(sampleBytes))
                },
                onResolved = { saveThread.set(Thread.currentThread().name) },
            ) { call -> handler.saveLocalCoverAsset(call) }

            assertNotNull(saveResult)
            assertEquals(true, saveResult!!.getBoolean("saved"))
            assertEquals("image/png", saveResult.getString("mimeType"))
            assertEquals(sampleBytes.size.toLong(), saveResult.getLong("size"))
            assertTrue(
                "Expected background IO thread, got ${saveThread.get()}",
                saveThread.get() != callerThreadName && saveThread.get().startsWith("folia-plugin-io-"),
            )

            // Has
            val hasResult = invokePluginCall(
                JSObject().apply { put("assetId", validAssetIdA) },
            ) { call -> handler.hasLocalCoverAsset(call) }
            assertEquals(true, hasResult!!.getBoolean("exists"))

            // RemoveMany
            val removeManyResult = invokePluginCall(
                JSObject().apply { put("assetIds", JSArray().apply { put(validAssetIdA) }) },
            ) { call -> handler.removeLocalCoverAssets(call) }
            assertEquals(1, removeManyResult!!.getInt("removedCount"))
            assertFalse(store.has(validAssetIdA))

            // Clear
            store.write(validAssetIdB, sampleBytes, "image/webp")
            val clearResult = invokePluginCall(JSObject()) { call -> handler.clearLocalCoverAssets(call) }
            assertEquals(true, clearResult!!.getBoolean("cleared"))
            assertFalse(store.has(validAssetIdB))
        } finally {
            runtime.shutdownExecutors()
            store.close()
        }
    }
}

private fun assertColdFallbackResponse(response: LocalInterceptResponse, expectedMimeType: String, expectedBytes: ByteArray) {
    assertEquals(200, response.statusCode)
    assertEquals(expectedMimeType, response.mimeType)
    assertEquals("no-store", response.headers["Cache-Control"])
    assertArrayEquals(expectedBytes, response.stream?.use { it.readBytes() })
}

private fun assertWarmThumbnailResponse(response: LocalInterceptResponse, expectedBytes: ByteArray) {
    assertEquals(200, response.statusCode)
    assertEquals("image/webp", response.mimeType)
    assertEquals("public, max-age=31536000, immutable", response.headers["Cache-Control"])
    assertArrayEquals(expectedBytes, response.stream?.use { it.readBytes() })
}

private fun assertHeadResponse(
    response: LocalInterceptResponse,
    expectedMimeType: String,
    expectedLength: Int,
    expectedCacheControl: String,
) {
    assertEquals(200, response.statusCode)
    assertEquals(expectedMimeType, response.mimeType)
    assertEquals(expectedMimeType, response.headers["Content-Type"])
    assertEquals(expectedLength.toString(), response.headers["Content-Length"])
    assertEquals(expectedCacheControl, response.headers["Cache-Control"])
    assertNull(response.stream)
    assertEquals(0, response.body.size)
}

private fun awaitCondition(message: String, timeoutMs: Long = 5_000L, condition: () -> Boolean) {
    val deadlineNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
    while (!condition()) {
        if (System.nanoTime() >= deadlineNs) {
            throw AssertionError("Timed out after ${timeoutMs}ms: $message")
        }
        Thread.sleep(5)
    }
}

private fun runStaleInFlightCase(
    tempDir: File,
    digest: String,
    assetId: String,
    sampleBytes: ByteArray,
    mutateWhileInFlight: (AndroidLocalCoverStore) -> Unit,
) {
    val entered = CountDownLatch(1)
    val release = CountDownLatch(1)
    val finished = CountDownLatch(1)
    val caseDir = File(tempDir, "stale-$digest")
    caseDir.mkdirs()
    val store = AndroidLocalCoverStore(
        rootDir = caseDir,
        clockMs = { 1_700_000_000_000L },
        thumbnailGenerator = { _, _ ->
            entered.countDown()
            assertTrue("Timed out waiting for release", release.await(5, TimeUnit.SECONDS))
            try {
                LocalCoverThumbnailResult("stale-thumb".toByteArray(StandardCharsets.UTF_8), "image/webp")
            } finally {
                finished.countDown()
            }
        },
    )
    try {
        store.write(assetId, sampleBytes, "image/jpeg")
        val cold = store.handleRequest("/__folia_cover/sha256%3A$digest", "GET", "size=512", null)
        assertEquals(200, cold.statusCode)
        cold.stream?.close()

        assertTrue("Generator did not enter", entered.await(5, TimeUnit.SECONDS))
        mutateWhileInFlight(store)
        release.countDown()
        assertTrue("Generator did not finish", finished.await(5, TimeUnit.SECONDS))

        Thread.sleep(50)
        assertFalse("Stale thumbnail must not be persisted for $digest", File(caseDir, "$digest.bin.512.webp").exists())
    } finally {
        release.countDown()
        store.close()
    }
}

private fun submitInterleavedCoverAndProbeBurst(
    webViewIoPool: java.util.concurrent.ExecutorService,
    store: AndroidLocalCoverStore,
    digests: List<String>,
    probeCount: Int,
    sampleBytes: ByteArray,
): List<java.util.concurrent.Future<Pair<Boolean, Long>>> {
    val futures = mutableListOf<java.util.concurrent.Future<Pair<Boolean, Long>>>()
    for (i in digests.indices) {
        val digest = digests[i]
        val submitNs = System.nanoTime()
        futures.add(
            webViewIoPool.submit(
                Callable {
                    assertColdFallbackResponse(
                        store.handleRequest("/__folia_cover/sha256%3A$digest", "GET", "size=512", null),
                        "image/jpeg",
                        sampleBytes,
                    )
                    true to TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - submitNs)
                },
            ),
        )
        if (i % 5 == 0 && (i / 5) < probeCount) {
            val probeSubmitNs = System.nanoTime()
            futures.add(
                webViewIoPool.submit(
                    Callable {
                        false to TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - probeSubmitNs)
                    },
                ),
            )
        }
    }
    return futures
}

private fun invokePluginCall(
    data: JSObject,
    onResolved: (() -> Unit)? = null,
    block: (PluginCall) -> Unit,
): JSObject? {
    val latch = CountDownLatch(1)
    val resolvedRef = AtomicReference<JSObject?>(null)
    val rejectedRef = AtomicReference<String?>(null)
    val call = object : PluginCall(null, "FoliaAndroid", "test-callback", "testMethod", data) {
        override fun resolve(result: JSObject?) {
            onResolved?.invoke()
            resolvedRef.set(result)
            latch.countDown()
        }

        override fun resolve() {
            onResolved?.invoke()
            resolvedRef.set(JSObject())
            latch.countDown()
        }

        override fun reject(msg: String?, code: String?, ex: Exception?, data: JSObject?) {
            rejectedRef.set(msg ?: code ?: "rejected")
            latch.countDown()
        }
    }
    block(call)
    assertTrue("Plugin call timed out", latch.await(5, TimeUnit.SECONDS))
    assertNull("Unexpected plugin rejection: ${rejectedRef.get()}", rejectedRef.get())
    return resolvedRef.get()
}
