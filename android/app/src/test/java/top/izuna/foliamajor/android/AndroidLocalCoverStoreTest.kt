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
        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, size ->
                generationCalls.incrementAndGet()
                if (size == 512) LocalCoverThumbnailResult(thumbPayload, "image/webp") else null
            },
        )
        store.write(validAssetIdA, sampleBytes, "image/jpeg")

        val encodedPath = "/__folia_cover/sha256%3A${"a".repeat(64)}"
        val first = store.handleRequest(encodedPath, "GET", "size=512", null)
        assertEquals(200, first.statusCode)
        assertEquals("image/webp", first.mimeType)
        assertEquals("public, max-age=31536000, immutable", first.headers["Cache-Control"])
        assertEquals("nosniff", first.headers["X-Content-Type-Options"])
        assertArrayEquals(thumbPayload, first.stream?.use { it.readBytes() })
        assertEquals(1, generationCalls.get())

        // Second request must hit the persisted thumbnail file without invoking the generator again.
        val second = store.handleRequest(encodedPath, "GET", "size=512", null)
        assertEquals(200, second.statusCode)
        assertEquals("image/webp", second.mimeType)
        assertArrayEquals(thumbPayload, second.stream?.use { it.readBytes() })
        assertEquals(1, generationCalls.get())

        // When thumbnail generator returns null (e.g. original already <= 1024), serve original image.
        val fallbackOriginal = store.handleRequest(encodedPath, "GET", "size=1024", null)
        assertEquals(200, fallbackOriginal.statusCode)
        assertEquals("image/jpeg", fallbackOriginal.mimeType)
        assertArrayEquals(sampleBytes, fallbackOriginal.stream?.use { it.readBytes() })

        // Removing the asset must also delete derived thumbnails.
        assertTrue(store.remove(validAssetIdA))
        assertFalse(File(tempDir, "${"a".repeat(64)}.bin.512.webp").exists())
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

        // 先写入并派生 512 与 1024 缩略图
        val digestA = "a".repeat(64)
        val encodedPath = "/__folia_cover/sha256%3A$digestA"
        store.write(validAssetIdA, sampleBytes, "image/jpeg")

        val thumb512V1 = store.handleRequest(encodedPath, "GET", "size=512", null)
        assertEquals(200, thumb512V1.statusCode)
        assertArrayEquals("thumb-v1-512".toByteArray(StandardCharsets.UTF_8), thumb512V1.stream?.use { it.readBytes() })

        val thumb1024V1 = store.handleRequest(encodedPath, "GET", "size=1024", null)
        assertEquals(200, thumb1024V1.statusCode)
        assertArrayEquals("thumb-v1-1024".toByteArray(StandardCharsets.UTF_8), thumb1024V1.stream?.use { it.readBytes() })
        assertEquals(2, generationCalls.get())

        val thumb512File = File(tempDir, "$digestA.bin.512.webp")
        val thumb1024File = File(tempDir, "$digestA.bin.1024.webp")
        assertTrue(thumb512File.isFile)
        assertTrue(thumb1024File.isFile)

        // 覆盖写入同一 assetId 后，旧缩略图应立即被清理，且后续请求重新触发生成器
        generatedVersion.set("v2")
        store.write(validAssetIdA, "updated-cover-payload".toByteArray(StandardCharsets.UTF_8), "image/png")
        assertFalse(thumb512File.exists())
        assertFalse(thumb1024File.exists())

        val thumb512V2 = store.handleRequest(encodedPath, "GET", "size=512", null)
        assertEquals(200, thumb512V2.statusCode)
        assertArrayEquals("thumb-v2-512".toByteArray(StandardCharsets.UTF_8), thumb512V2.stream?.use { it.readBytes() })
        assertEquals(3, generationCalls.get())
    }

    @Test
    fun concurrentThumbnailRequestsDeduplicateSingleFlightDeterministically() {
        val generationCalls = AtomicInteger(0)
        val enteredLatch = CountDownLatch(1)
        val releaseLatch = CountDownLatch(1)
        val thumbPayload = "single-flight-webp-512".toByteArray(StandardCharsets.UTF_8)
        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                generationCalls.incrementAndGet()
                enteredLatch.countDown()
                assertTrue("Timed out waiting for releaseLatch", releaseLatch.await(5, TimeUnit.SECONDS))
                LocalCoverThumbnailResult(thumbPayload, "image/webp")
            },
        )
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
                        Triple(response.statusCode, response.mimeType, bytes)
                    },
                )
            }

            assertTrue("Workers did not become ready", readyLatch.await(5, TimeUnit.SECONDS))
            startLatch.countDown()
            assertTrue("Generator did not enter", enteredLatch.await(5, TimeUnit.SECONDS))
            releaseLatch.countDown()

            for (future in futures) {
                val (statusCode, mimeType, bytes) = future.get(5, TimeUnit.SECONDS)
                assertEquals(200, statusCode)
                assertEquals("image/webp", mimeType)
                assertArrayEquals(thumbPayload, bytes)
            }
            assertEquals(1, generationCalls.get())
        } finally {
            releaseLatch.countDown()
            executor.shutdownNow()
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

        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { sourceFile, _ ->
                if (sourceFile.name.startsWith(okDigest)) {
                    LocalCoverThumbnailResult(okThumbPayload, "image/webp")
                } else {
                    throw RuntimeException("simulated decoder failure")
                }
            },
        )
        for (assetId in listOf(assetId1, assetId2, assetId3, assetIdOk)) {
            store.write(assetId, sampleBytes, "image/jpeg")
        }

        // 连续 3 个不同 assetId 抛出异常（超过 MAX_CONCURRENT_THUMBNAIL_JOBS = 2），均回退原图且释放信号量
        for (hex in listOf("1", "2", "3")) {
            val response = store.handleRequest("/__folia_cover/sha256%3A${hex.repeat(64)}", "GET", "size=512", null)
            assertEquals(200, response.statusCode)
            assertEquals("image/jpeg", response.mimeType)
            assertArrayEquals(sampleBytes, response.stream?.use { it.readBytes() })
        }

        // 后续正常缩略图请求必须在限定超时内获取 thumbnailSemaphore 并成功派生
        val executor = Executors.newSingleThreadExecutor()
        try {
            val future = executor.submit(
                Callable {
                    val response = store.handleRequest("/__folia_cover/sha256%3A$okDigest", "GET", "size=512", null)
                    val bytes = response.stream?.use { it.readBytes() } ?: ByteArray(0)
                    Triple(response.statusCode, response.mimeType, bytes)
                },
            )
            val (statusCode, mimeType, bytes) = future.get(5, TimeUnit.SECONDS)
            assertEquals(200, statusCode)
            assertEquals("image/webp", mimeType)
            assertArrayEquals(okThumbPayload, bytes)
        } finally {
            executor.shutdownNow()
        }
    }

    @Test
    fun handleRequestEnforcesHttpMethodsAndCorsOriginAllowlist() {
        val thumbPayload = "head-thumb-512".toByteArray(StandardCharsets.UTF_8)
        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ -> LocalCoverThumbnailResult(thumbPayload, "image/webp") },
        )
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
        assertEquals(sampleBytes.size.toString(), headOriginal.headers["Content-Length"])
        assertNull(headOriginal.stream)
        assertEquals(0, headOriginal.body.size)

        val headThumb = store.handleRequest(encodedPath, "HEAD", "size=512", null)
        assertEquals(200, headThumb.statusCode)
        assertEquals("image/webp", headThumb.mimeType)
        assertEquals("image/webp", headThumb.headers["Content-Type"])
        assertEquals(thumbPayload.size.toString(), headThumb.headers["Content-Length"])
        assertNull(headThumb.stream)
        assertEquals(0, headThumb.body.size)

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
