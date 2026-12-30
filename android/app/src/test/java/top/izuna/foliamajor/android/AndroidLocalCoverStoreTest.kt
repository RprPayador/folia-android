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
        val thumbPayload = "derived-webp-512".toByteArray(StandardCharsets.UTF_8)
        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, size ->
                generationCalls.incrementAndGet()
                if (size == 512) LocalCoverThumbnailResult(thumbPayload, "image/webp") else null
            },
        ).use { store ->
            store.write(validAssetIdA, sampleBytes, "image/jpeg")

            val encodedPath = "/__folia_cover/sha256%3A${"a".repeat(64)}"
            // Cold miss immediately falls back to original with no-store while warming thumbnail in background.
            val first = store.handleRequest(encodedPath, "GET", "size=512", null)
            assertEquals(200, first.statusCode)
            assertEquals("image/jpeg", first.mimeType)
            assertEquals("no-store", first.headers["Cache-Control"])
            assertEquals("nosniff", first.headers["X-Content-Type-Options"])
            assertArrayEquals(sampleBytes, first.stream?.use { it.readBytes() })

            assertTrue("Background thumbnail task timed out", store.awaitPendingThumbnails(5_000L))
            assertEquals(1, generationCalls.get())

            // Subsequent requests hit the persisted WebP thumbnail with immutable cache without invoking generator again.
            val second = store.handleRequest(encodedPath, "GET", "size=512", null)
            assertEquals(200, second.statusCode)
            assertEquals("image/webp", second.mimeType)
            assertEquals("public, max-age=31536000, immutable", second.headers["Cache-Control"])
            assertArrayEquals(thumbPayload, second.stream?.use { it.readBytes() })
            assertEquals(1, generationCalls.get())

            // When thumbnail generator returns null (e.g. original already <= 1024),
            // cold miss serves original with no-store, and subsequent requests serve original with immutable cache.
            val coldNoScale = store.handleRequest(encodedPath, "GET", "size=1024", null)
            assertEquals(200, coldNoScale.statusCode)
            assertEquals("image/jpeg", coldNoScale.mimeType)
            assertEquals("no-store", coldNoScale.headers["Cache-Control"])
            assertArrayEquals(sampleBytes, coldNoScale.stream?.use { it.readBytes() })

            assertTrue("Background no-scale check timed out", store.awaitPendingThumbnails(5_000L))
            assertEquals(2, generationCalls.get())

            val warmNoScale = store.handleRequest(encodedPath, "GET", "size=1024", null)
            assertEquals(200, warmNoScale.statusCode)
            assertEquals("image/jpeg", warmNoScale.mimeType)
            assertEquals("public, max-age=31536000, immutable", warmNoScale.headers["Cache-Control"])
            assertArrayEquals(sampleBytes, warmNoScale.stream?.use { it.readBytes() })
            assertEquals(2, generationCalls.get())

            // Removing the asset must also delete derived thumbnails.
            assertTrue(store.remove(validAssetIdA))
            assertFalse(File(tempDir, "${"a".repeat(64)}.bin.512.webp").exists())
        }
    }

    @Test
    fun writeRejectsEmptyAndOversizedPayloadsAndCleansDerivedThumbnailsOnOverwrite() {
        val generationCalls = AtomicInteger(0)
        val generatedVersion = AtomicReference("v1")
        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, size ->
                generationCalls.incrementAndGet()
                LocalCoverThumbnailResult(
                    bytes = "thumb-${generatedVersion.get()}-$size".toByteArray(StandardCharsets.UTF_8),
                    mimeType = "image/webp",
                )
            },
        ).use { store ->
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
            store.write(validAssetIdA, sampleBytes, "image/jpeg")

            val cold512V1 = store.handleRequest(encodedPath, "GET", "size=512", null)
            assertEquals(200, cold512V1.statusCode)
            assertEquals("no-store", cold512V1.headers["Cache-Control"])
            assertArrayEquals(sampleBytes, cold512V1.stream?.use { it.readBytes() })

            val cold1024V1 = store.handleRequest(encodedPath, "GET", "size=1024", null)
            assertEquals(200, cold1024V1.statusCode)
            assertEquals("no-store", cold1024V1.headers["Cache-Control"])
            assertArrayEquals(sampleBytes, cold1024V1.stream?.use { it.readBytes() })

            assertTrue("Timed out awaiting v1 thumbnails", store.awaitPendingThumbnails(5_000L))
            assertEquals(2, generationCalls.get())

            val thumb512V1 = store.handleRequest(encodedPath, "GET", "size=512", null)
            assertEquals(200, thumb512V1.statusCode)
            assertEquals("public, max-age=31536000, immutable", thumb512V1.headers["Cache-Control"])
            assertArrayEquals("thumb-v1-512".toByteArray(StandardCharsets.UTF_8), thumb512V1.stream?.use { it.readBytes() })

            val thumb1024V1 = store.handleRequest(encodedPath, "GET", "size=1024", null)
            assertEquals(200, thumb1024V1.statusCode)
            assertArrayEquals("thumb-v1-1024".toByteArray(StandardCharsets.UTF_8), thumb1024V1.stream?.use { it.readBytes() })

            val thumb512File = File(tempDir, "$digestA.bin.512.webp")
            val thumb1024File = File(tempDir, "$digestA.bin.1024.webp")
            assertTrue(thumb512File.isFile)
            assertTrue(thumb1024File.isFile)

            // 覆盖写入同一 assetId 后，旧缩略图应立即被清理，且后续请求重新触发后台生成
            generatedVersion.set("v2")
            val updatedBytes = "updated-cover-payload".toByteArray(StandardCharsets.UTF_8)
            store.write(validAssetIdA, updatedBytes, "image/png")
            assertFalse(thumb512File.exists())
            assertFalse(thumb1024File.exists())

            val cold512V2 = store.handleRequest(encodedPath, "GET", "size=512", null)
            assertEquals(200, cold512V2.statusCode)
            assertEquals("image/png", cold512V2.mimeType)
            assertEquals("no-store", cold512V2.headers["Cache-Control"])
            assertArrayEquals(updatedBytes, cold512V2.stream?.use { it.readBytes() })

            assertTrue("Timed out awaiting v2 thumbnail", store.awaitPendingThumbnails(5_000L))
            val thumb512V2 = store.handleRequest(encodedPath, "GET", "size=512", null)
            assertEquals(200, thumb512V2.statusCode)
            assertEquals("image/webp", thumb512V2.mimeType)
            assertEquals("public, max-age=31536000, immutable", thumb512V2.headers["Cache-Control"])
            assertArrayEquals("thumb-v2-512".toByteArray(StandardCharsets.UTF_8), thumb512V2.stream?.use { it.readBytes() })
            assertEquals(3, generationCalls.get())
        }
    }

    @Test
    fun concurrentThumbnailRequestsDeduplicateSingleFlightDeterministically() {
        val generationCalls = AtomicInteger(0)
        val enteredLatch = CountDownLatch(1)
        val releaseLatch = CountDownLatch(1)
        val thumbPayload = "single-flight-webp-512".toByteArray(StandardCharsets.UTF_8)
        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                generationCalls.incrementAndGet()
                enteredLatch.countDown()
                assertTrue("Timed out waiting for releaseLatch", releaseLatch.await(5, TimeUnit.SECONDS))
                LocalCoverThumbnailResult(thumbPayload, "image/webp")
            },
        ).use { store ->
            store.write(validAssetIdA, sampleBytes, "image/jpeg")

            val encodedPath = "/__folia_cover/sha256%3A${"a".repeat(64)}"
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
                assertTrue("Generator did not enter", enteredLatch.await(5, TimeUnit.SECONDS))

                // All 4 concurrent cold-start requests must complete immediately while generator is still blocked!
                for (future in futures) {
                    val result = future.get(5, TimeUnit.SECONDS)
                    assertEquals(200, result[0])
                    assertEquals("image/jpeg", result[1])
                    assertEquals("no-store", result[2])
                    assertArrayEquals(sampleBytes, result[3] as ByteArray)
                }
                assertEquals(1, generationCalls.get())

                // Release background generator and confirm subsequent request hits persisted WebP thumbnail.
                releaseLatch.countDown()
                assertTrue("Background thumbnail task timed out", store.awaitPendingThumbnails(5_000L))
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
            }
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

        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { sourceFile, _ ->
                if (sourceFile.name.startsWith(okDigest)) {
                    LocalCoverThumbnailResult(okThumbPayload, "image/webp")
                } else {
                    error("simulated decoder failure")
                }
            },
        ).use { store ->
            for (assetId in listOf(assetId1, assetId2, assetId3, assetIdOk)) {
                store.write(assetId, sampleBytes, "image/jpeg")
            }

            // 连续 3 个不同 assetId 抛出异常（超过 MAX_CONCURRENT_THUMBNAIL_JOBS = 2），均立即回退原图且不影响后台池
            for (hex in listOf("1", "2", "3")) {
                val response = store.handleRequest("/__folia_cover/sha256%3A${hex.repeat(64)}", "GET", "size=512", null)
                assertEquals(200, response.statusCode)
                assertEquals("image/jpeg", response.mimeType)
                assertEquals("no-store", response.headers["Cache-Control"])
                assertArrayEquals(sampleBytes, response.stream?.use { it.readBytes() })
            }

            // 后续正常缩略图请求先回退原图，后台生成完成后命中 WebP 缩略图
            val coldOk = store.handleRequest("/__folia_cover/sha256%3A$okDigest", "GET", "size=512", null)
            assertEquals(200, coldOk.statusCode)
            assertEquals("image/jpeg", coldOk.mimeType)
            assertEquals("no-store", coldOk.headers["Cache-Control"])
            assertArrayEquals(sampleBytes, coldOk.stream?.use { it.readBytes() })

            assertTrue("Background tasks timed out", store.awaitPendingThumbnails(5_000L))

            val warmOk = store.handleRequest("/__folia_cover/sha256%3A$okDigest", "GET", "size=512", null)
            assertEquals(200, warmOk.statusCode)
            assertEquals("image/webp", warmOk.mimeType)
            assertEquals("public, max-age=31536000, immutable", warmOk.headers["Cache-Control"])
            assertArrayEquals(okThumbPayload, warmOk.stream?.use { it.readBytes() })
        }
    }

    @Test
    fun handleRequestEnforcesHttpMethodsAndCorsOriginAllowlist() {
        val thumbPayload = "head-thumb-512".toByteArray(StandardCharsets.UTF_8)
        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ -> LocalCoverThumbnailResult(thumbPayload, "image/webp") },
        ).use { store ->
            store.write(validAssetIdA, sampleBytes, "image/png")
            val encodedPath = "/__folia_cover/sha256%3A${"a".repeat(64)}"

            // OPTIONS 预检返回 204、空响应体及完整 CORS 响应头
            val optionsResponse = store.handleRequest(
                encodedPath,
                "OPTIONS",
                null,
                mapOf("Origin" to "http://localhost"),
            )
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
            val headOriginal = store.handleRequest(encodedPath, "HEAD", null, null)
            assertEquals(200, headOriginal.statusCode)
            assertEquals("image/png", headOriginal.mimeType)
            assertEquals("image/png", headOriginal.headers["Content-Type"])
            assertEquals("public, max-age=31536000, immutable", headOriginal.headers["Cache-Control"])
            assertEquals(sampleBytes.size.toString(), headOriginal.headers["Content-Length"])
            assertNull(headOriginal.stream)
            assertEquals(0, headOriginal.body.size)

            // HEAD 冷未命中回退原图与 no-store，后台落盘后命中 WebP 缩略图与 immutable
            val headThumbCold = store.handleRequest(encodedPath, "HEAD", "size=512", null)
            assertEquals(200, headThumbCold.statusCode)
            assertEquals("image/png", headThumbCold.mimeType)
            assertEquals("no-store", headThumbCold.headers["Cache-Control"])
            assertEquals(sampleBytes.size.toString(), headThumbCold.headers["Content-Length"])
            assertNull(headThumbCold.stream)
            assertEquals(0, headThumbCold.body.size)

            assertTrue("Background HEAD thumbnail timed out", store.awaitPendingThumbnails(5_000L))

            val headThumbWarm = store.handleRequest(encodedPath, "HEAD", "size=512", null)
            assertEquals(200, headThumbWarm.statusCode)
            assertEquals("image/webp", headThumbWarm.mimeType)
            assertEquals("image/webp", headThumbWarm.headers["Content-Type"])
            assertEquals("public, max-age=31536000, immutable", headThumbWarm.headers["Cache-Control"])
            assertEquals(thumbPayload.size.toString(), headThumbWarm.headers["Content-Length"])
            assertNull(headThumbWarm.stream)
            assertEquals(0, headThumbWarm.body.size)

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
        }
    }

    @Test
    fun coldStartCoverBurstDoesNotStarveSimulatedWebViewIoPoolOrProbes() {
        val coverCount = 20
        val probeCount = 4
        val assetIds = (0 until coverCount).map { idx ->
            val hex = idx.toString(16).padStart(64, '0')
            "sha256:$hex" to hex
        }
        val warmupAssetId = "sha256:${"f".repeat(64)}"
        val generatedCount = AtomicInteger(0)

        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { sourceFile, size ->
                Thread.sleep(150L)
                generatedCount.incrementAndGet()
                LocalCoverThumbnailResult("webp-${sourceFile.name}-$size".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        ).use { store ->
            store.write(warmupAssetId, sampleBytes, "image/jpeg")
            assetIds.forEach { (assetId, _) -> store.write(assetId, sampleBytes, "image/jpeg") }
            store.handleRequest("/__folia_cover/$warmupAssetId", "GET", null, null).stream?.close()

            val webViewIoPool = Executors.newFixedThreadPool(4)
            try {
                (0 until 4).map { webViewIoPool.submit { } }.forEach { it.get(5, TimeUnit.SECONDS) }

                val coverLatenciesMs = ArrayList<Long>(coverCount)
                val probeLatenciesMs = ArrayList<Long>(probeCount)
                val futures = ArrayList<java.util.concurrent.Future<*>>(coverCount + probeCount)

                for (i in 0 until coverCount) {
                    val (_, digest) = assetIds[i]
                    val submitNanos = System.nanoTime()
                    futures.add(
                        webViewIoPool.submit(
                            Callable {
                                val resp = store.handleRequest("/__folia_cover/sha256%3A$digest", "GET", "size=512", null)
                                val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - submitNanos)
                                assertEquals(200, resp.statusCode)
                                assertEquals("image/jpeg", resp.mimeType)
                                assertEquals("no-store", resp.headers["Cache-Control"])
                                assertArrayEquals(sampleBytes, resp.stream?.use { it.readBytes() })
                                synchronized(coverLatenciesMs) { coverLatenciesMs.add(elapsedMs) }
                            },
                        ),
                    )
                    if (i % 5 == 4) {
                        val probeSubmitNanos = System.nanoTime()
                        futures.add(
                            webViewIoPool.submit(
                                Callable {
                                    val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - probeSubmitNanos)
                                    synchronized(probeLatenciesMs) { probeLatenciesMs.add(elapsedMs) }
                                },
                            ),
                        )
                    }
                }

                futures.forEach { it.get(5, TimeUnit.SECONDS) }
                val maxCoverMs = coverLatenciesMs.maxOrNull() ?: Long.MAX_VALUE
                val maxProbeMs = probeLatenciesMs.maxOrNull() ?: Long.MAX_VALUE
                assertTrue("Expected all cover intercepts < 20ms, got max=${maxCoverMs}ms", maxCoverMs < 20L)
                assertTrue("Expected all probe intercepts < 20ms, got max=${maxProbeMs}ms", maxProbeMs < 20L)

                assertTrue("Background thumbnails did not finish in time", store.awaitPendingThumbnails(10_000L))
                assertEquals(coverCount, generatedCount.get())
                for ((_, digest) in assetIds) {
                    val thumbFile = File(tempDir, "$digest.bin.512.webp")
                    assertTrue("Expected persisted thumbnail $thumbFile", thumbFile.isFile && thumbFile.length() > 0L)
                    val warm = store.handleRequest("/__folia_cover/sha256%3A$digest", "GET", "size=512", null)
                    assertEquals(200, warm.statusCode)
                    assertEquals("image/webp", warm.mimeType)
                    assertEquals("public, max-age=31536000, immutable", warm.headers["Cache-Control"])
                    warm.stream?.close()
                }
            } finally {
                webViewIoPool.shutdownNow()
            }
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
        }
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
}
