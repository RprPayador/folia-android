package top.izuna.foliamajor.android

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import top.izuna.foliamajor.android.local.AndroidLocalCoverStore
import java.io.File
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

// FoliaAndroidPlugin 与 PluginLocalCoverHandler 的纯 JVM 单元测试：覆盖单删入口、参数拒绝、销毁态拒绝与存储异常分支。

class PluginLocalCoverHandlerTest {

    private data class PluginCallOutcome(
        val resolved: JSObject?,
        val rejectedMessage: String?,
        val callbackThreadName: String?,
    )

    private lateinit var tempDir: File
    private val validAssetIdA = "sha256:${"a".repeat(64)}"
    private val validAssetIdB = "sha256:${"b".repeat(64)}"
    private val sampleBytes = "cover-binary-payload".toByteArray(StandardCharsets.UTF_8)

    @Before
    fun setUp() {
        tempDir = File(System.getProperty("java.io.tmpdir"), "folia-plugin-cover-handler-test-${UUID.randomUUID()}")
        tempDir.mkdirs()
    }

    @After
    fun tearDown() {
        tempDir.deleteRecursively()
    }

    @Test
    fun foliaAndroidPluginRemoveLocalCoverAssetDeletesValidAndIgnoresInvalidId() {
        val store = AndroidLocalCoverStore(rootDir = tempDir)
        store.write(validAssetIdA, sampleBytes, "image/png")
        assertTrue(store.has(validAssetIdA))

        val plugin = FoliaAndroidPlugin().apply {
            localCoverStoreOverride = store
            mainThreadPosterOverride = { it.run() }
            mainThreadClearOverride = {}
            isOnMainThreadOverride = { true }
        }
        try {
            val validOutcome = invokePluginCall(
                JSObject().apply { put("assetId", validAssetIdA) },
            ) { call -> plugin.removeLocalCoverAsset(call) }
            assertNull(validOutcome.rejectedMessage)
            assertNotNull(validOutcome.resolved)
            assertEquals(true, validOutcome.resolved!!.getBoolean("removed"))
            assertFalse(store.has(validAssetIdA))

            val invalidOutcome = invokePluginCall(
                JSObject().apply { put("assetId", "sha256:../invalid") },
            ) { call -> plugin.removeLocalCoverAsset(call) }
            assertNull(invalidOutcome.rejectedMessage)
            assertNotNull(invalidOutcome.resolved)
            assertEquals(false, invalidOutcome.resolved!!.getBoolean("removed"))
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun hasLocalCoverAssetHandlesInvalidIdDestroyedStateAndStorageException() {
        // 1) 非法或空白 assetId 直接返回 exists: false
        val runtime = PluginBridgeRuntime()
        val store = AndroidLocalCoverStore(rootDir = tempDir)
        val handler = PluginLocalCoverHandler(runtime = runtime, localCoverStoreOverride = store)
        try {
            val blankOutcome = invokePluginCall(
                JSObject().apply { put("assetId", "   ") },
            ) { call -> handler.hasLocalCoverAsset(call) }
            assertNull(blankOutcome.rejectedMessage)
            assertEquals(false, blankOutcome.resolved!!.getBoolean("exists"))

            val invalidOutcome = invokePluginCall(
                JSObject().apply { put("assetId", "not-sha256") },
            ) { call -> handler.hasLocalCoverAsset(call) }
            assertNull(invalidOutcome.rejectedMessage)
            assertEquals(false, invalidOutcome.resolved!!.getBoolean("exists"))

            // 2) 销毁态拒绝并返回 "Plugin is destroyed"
            runtime.markDestroyed()
            val destroyedOutcome = invokePluginCall(
                JSObject().apply { put("assetId", validAssetIdA) },
            ) { call -> handler.hasLocalCoverAsset(call) }
            assertNull(destroyedOutcome.resolved)
            assertEquals("Plugin is destroyed", destroyedOutcome.rejectedMessage)
        } finally {
            runtime.shutdownExecutors()
        }

        // 3) 底层存储解析抛异常时拒绝并返回包含 "Failed to check local cover asset:" 的错误消息
        val failingRuntime = PluginBridgeRuntime()
        val failingHandler = PluginLocalCoverHandler(runtime = failingRuntime, localCoverStoreOverride = null)
        try {
            val errorOutcome = invokePluginCall(
                JSObject().apply { put("assetId", validAssetIdA) },
            ) { call -> failingHandler.hasLocalCoverAsset(call) }
            assertNull(errorOutcome.resolved)
            assertNotNull(errorOutcome.rejectedMessage)
            assertTrue(
                "Expected error prefix, got: ${errorOutcome.rejectedMessage}",
                errorOutcome.rejectedMessage!!.startsWith("Failed to check local cover asset:"),
            )
        } finally {
            failingRuntime.shutdownExecutors()
        }
    }

    @Test
    fun saveLocalCoverAssetRejectsInvalidParamsCorruptBase64DestroyedAndStorageFailure() {
        val validBase64 = Base64Compat.encodeToString(sampleBytes)

        val runtime = PluginBridgeRuntime()
        val store = AndroidLocalCoverStore(rootDir = tempDir)
        val handler = PluginLocalCoverHandler(runtime = runtime, localCoverStoreOverride = store)
        try {
            // 非法 assetId
            val invalidIdOutcome = invokePluginCall(
                JSObject().apply {
                    put("assetId", "bad-id")
                    put("mimeType", "image/png")
                    put("dataBase64", validBase64)
                },
            ) { call -> handler.saveLocalCoverAsset(call) }
            assertNull(invalidIdOutcome.resolved)
            assertEquals("Invalid local cover asset id", invalidIdOutcome.rejectedMessage)

            // 不支持的 mimeType
            val invalidMimeOutcome = invokePluginCall(
                JSObject().apply {
                    put("assetId", validAssetIdA)
                    put("mimeType", "image/svg+xml")
                    put("dataBase64", validBase64)
                },
            ) { call -> handler.saveLocalCoverAsset(call) }
            assertNull(invalidMimeOutcome.resolved)
            assertEquals("Unsupported local cover MIME type", invalidMimeOutcome.rejectedMessage)

            // 空 dataBase64
            val emptyPayloadOutcome = invokePluginCall(
                JSObject().apply {
                    put("assetId", validAssetIdA)
                    put("mimeType", "image/png")
                    put("dataBase64", "   ")
                },
            ) { call -> handler.saveLocalCoverAsset(call) }
            assertNull(emptyPayloadOutcome.resolved)
            assertEquals("Local cover payload is empty", emptyPayloadOutcome.rejectedMessage)

            // 损坏的 Base64 载荷触发 IllegalArgumentException 并拒绝
            val corruptBase64Outcome = invokePluginCall(
                JSObject().apply {
                    put("assetId", validAssetIdA)
                    put("mimeType", "image/png")
                    put("dataBase64", "!!!not-valid-base64!!!")
                },
            ) { call -> handler.saveLocalCoverAsset(call) }
            assertNull(corruptBase64Outcome.resolved)
            assertNotNull(corruptBase64Outcome.rejectedMessage)
            assertTrue(
                "Expected IllegalArgumentException message, got: ${corruptBase64Outcome.rejectedMessage}",
                corruptBase64Outcome.rejectedMessage!!.contains("Base64"),
            )

            // 销毁态拒绝 "Plugin is destroyed"
            runtime.markDestroyed()
            val destroyedOutcome = invokePluginCall(
                JSObject().apply {
                    put("assetId", validAssetIdA)
                    put("mimeType", "image/png")
                    put("dataBase64", validBase64)
                },
            ) { call -> handler.saveLocalCoverAsset(call) }
            assertNull(destroyedOutcome.resolved)
            assertEquals("Plugin is destroyed", destroyedOutcome.rejectedMessage)
        } finally {
            runtime.shutdownExecutors()
        }

        // 存储目录被普通文件占用触发 IllegalStateException
        val blockingFile = File(tempDir, "occupied-file").apply { writeText("not-a-directory") }
        val blockedStore = AndroidLocalCoverStore(rootDir = File(blockingFile, "nested-covers"))
        val blockedRuntime = PluginBridgeRuntime()
        val blockedHandler = PluginLocalCoverHandler(runtime = blockedRuntime, localCoverStoreOverride = blockedStore)
        try {
            val blockedOutcome = invokePluginCall(
                JSObject().apply {
                    put("assetId", validAssetIdA)
                    put("mimeType", "image/png")
                    put("dataBase64", validBase64)
                },
            ) { call -> blockedHandler.saveLocalCoverAsset(call) }
            assertNull(blockedOutcome.resolved)
            assertEquals("Failed to save local cover asset: IllegalStateException", blockedOutcome.rejectedMessage)
        } finally {
            blockedRuntime.shutdownExecutors()
        }
    }

    @Test
    fun removeLocalCoverAssetHandlesInvalidIdBackgroundIoRemovalAndDestroyedState() {
        val callerThreadName = Thread.currentThread().name
        val runtime = PluginBridgeRuntime()
        val store = AndroidLocalCoverStore(rootDir = tempDir)
        store.write(validAssetIdA, sampleBytes, "image/jpeg")
        val handler = PluginLocalCoverHandler(runtime = runtime, localCoverStoreOverride = store)
        try {
            // 非法 assetId 直接返回 removed: false
            val invalidOutcome = invokePluginCall(
                JSObject().apply { put("assetId", "invalid") },
            ) { call -> handler.removeLocalCoverAsset(call) }
            assertNull(invalidOutcome.rejectedMessage)
            assertEquals(false, invalidOutcome.resolved!!.getBoolean("removed"))

            // 有效 assetId 在 folia-plugin-io- 后台线程执行删除并返回 removed: true
            val validOutcome = invokePluginCall(
                JSObject().apply { put("assetId", validAssetIdA) },
            ) { call -> handler.removeLocalCoverAsset(call) }
            assertNull(validOutcome.rejectedMessage)
            assertEquals(true, validOutcome.resolved!!.getBoolean("removed"))
            assertFalse(store.has(validAssetIdA))
            assertTrue(
                "Expected folia-plugin-io- thread, got ${validOutcome.callbackThreadName}",
                validOutcome.callbackThreadName != null &&
                    validOutcome.callbackThreadName != callerThreadName &&
                    validOutcome.callbackThreadName.startsWith("folia-plugin-io-"),
            )

            // 销毁态拒绝 "Plugin is destroyed"
            runtime.markDestroyed()
            val destroyedOutcome = invokePluginCall(
                JSObject().apply { put("assetId", validAssetIdB) },
            ) { call -> handler.removeLocalCoverAsset(call) }
            assertNull(destroyedOutcome.resolved)
            assertEquals("Plugin is destroyed", destroyedOutcome.rejectedMessage)
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun removeLocalCoverAssetsAndClearLocalCoverAssetsHandleEmptyInputsAndDestroyedState() {
        val runtime = PluginBridgeRuntime()
        val store = AndroidLocalCoverStore(rootDir = tempDir)
        val handler = PluginLocalCoverHandler(runtime = runtime, localCoverStoreOverride = store)
        try {
            // 缺失 assetIds
            val missingOutcome = invokePluginCall(JSObject()) { call ->
                handler.removeLocalCoverAssets(call)
            }
            assertNull(missingOutcome.rejectedMessage)
            assertEquals(0, missingOutcome.resolved!!.getInt("removedCount"))

            // 空数组
            val emptyOutcome = invokePluginCall(
                JSObject().apply { put("assetIds", JSArray()) },
            ) { call -> handler.removeLocalCoverAssets(call) }
            assertNull(emptyOutcome.rejectedMessage)
            assertEquals(0, emptyOutcome.resolved!!.getInt("removedCount"))

            // 全空白数组
            val blankOutcome = invokePluginCall(
                JSObject().apply {
                    put(
                        "assetIds",
                        JSArray().apply {
                            put("")
                            put("   ")
                        },
                    )
                },
            ) { call -> handler.removeLocalCoverAssets(call) }
            assertNull(blankOutcome.rejectedMessage)
            assertEquals(0, blankOutcome.resolved!!.getInt("removedCount"))

            // 销毁态拒绝 removeLocalCoverAssets 与 clearLocalCoverAssets
            runtime.markDestroyed()
            val removeManyDestroyed = invokePluginCall(
                JSObject().apply {
                    put("assetIds", JSArray().apply { put(validAssetIdA) })
                },
            ) { call -> handler.removeLocalCoverAssets(call) }
            assertNull(removeManyDestroyed.resolved)
            assertEquals("Plugin is destroyed", removeManyDestroyed.rejectedMessage)

            val clearDestroyed = invokePluginCall(JSObject()) { call ->
                handler.clearLocalCoverAssets(call)
            }
            assertNull(clearDestroyed.resolved)
            assertEquals("Plugin is destroyed", clearDestroyed.rejectedMessage)
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun saveLocalCoverAssetRejectsOversizedBase64BeforeDecoding() {
        val decoderCalls = AtomicInteger(0)
        val runtime = PluginBridgeRuntime()
        val store = AndroidLocalCoverStore(rootDir = tempDir)
        val handler = PluginLocalCoverHandler(
            runtime = runtime,
            localCoverStoreOverride = store,
            base64Decoder = { raw ->
                decoderCalls.incrementAndGet()
                Base64Compat.decode(raw)
            },
        )
        try {
            // MAX_COVER_BYTES = 26_214_400 = 8_738_133 * 3 + 1
            // MAX_COVER_BYTES + 1 对应的标准带填充 Base64 长度为 34_952_536（末尾单个 '='）
            val oversizedBase64 = "A".repeat(34_952_535) + "="
            assertEquals(
                AndroidLocalCoverStore.MAX_COVER_BYTES.toLong() + 1L,
                PluginLocalCoverHandler.estimateBase64DecodedBytes(oversizedBase64),
            )

            val outcome = invokePluginCall(
                JSObject().apply {
                    put("assetId", validAssetIdA)
                    put("mimeType", "image/png")
                    put("dataBase64", oversizedBase64)
                },
            ) { call -> handler.saveLocalCoverAsset(call) }

            assertNull(outcome.resolved)
            assertEquals("Local cover asset exceeds maximum allowed size", outcome.rejectedMessage)
            assertEquals(0, decoderCalls.get())
            assertFalse(store.has(validAssetIdA))
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun saveLocalCoverAssetAllowsExactMaxCoverBytesBoundary() {
        // 验证带首尾空白、带填充及无填充的精确 25 MiB 边界估算
        val exactPaddedBase64 = "A".repeat(34_952_534) + "=="
        val exactUnpaddedBase64 = "A".repeat(34_952_534)
        val overByOneUnpaddedBase64 = "A".repeat(34_952_535)
        val overByTwoBase64 = "A".repeat(34_952_536)

        assertEquals(
            AndroidLocalCoverStore.MAX_COVER_BYTES.toLong(),
            PluginLocalCoverHandler.estimateBase64DecodedBytes("  $exactPaddedBase64  "),
        )
        assertEquals(
            AndroidLocalCoverStore.MAX_COVER_BYTES.toLong(),
            PluginLocalCoverHandler.estimateBase64DecodedBytes(exactUnpaddedBase64),
        )
        assertEquals(
            AndroidLocalCoverStore.MAX_COVER_BYTES.toLong() + 1L,
            PluginLocalCoverHandler.estimateBase64DecodedBytes(overByOneUnpaddedBase64),
        )
        assertEquals(
            AndroidLocalCoverStore.MAX_COVER_BYTES.toLong() + 2L,
            PluginLocalCoverHandler.estimateBase64DecodedBytes(overByTwoBase64),
        )

        val decoderCalls = AtomicInteger(0)
        val runtime = PluginBridgeRuntime()
        val store = AndroidLocalCoverStore(rootDir = tempDir)
        val handler = PluginLocalCoverHandler(
            runtime = runtime,
            localCoverStoreOverride = store,
            base64Decoder = {
                decoderCalls.incrementAndGet()
                ByteArray(AndroidLocalCoverStore.MAX_COVER_BYTES) { 1 }
            },
        )
        try {
            val outcome = invokePluginCall(
                JSObject().apply {
                    put("assetId", validAssetIdA)
                    put("mimeType", "image/png")
                    put("dataBase64", "  $exactPaddedBase64\n")
                },
            ) { call -> handler.saveLocalCoverAsset(call) }

            assertNull(outcome.rejectedMessage)
            assertNotNull(outcome.resolved)
            assertEquals(true, outcome.resolved!!.getBoolean("saved"))
            assertEquals("image/png", outcome.resolved.getString("mimeType"))
            assertEquals(AndroidLocalCoverStore.MAX_COVER_BYTES.toLong(), outcome.resolved.getLong("size"))
            assertEquals(1, decoderCalls.get())
            assertTrue(store.has(validAssetIdA))
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun saveLocalCoverAssetRejectsGracefullyOnOutOfMemoryError() {
        val runtime = PluginBridgeRuntime()
        val store = AndroidLocalCoverStore(rootDir = tempDir)
        val handler = PluginLocalCoverHandler(
            runtime = runtime,
            localCoverStoreOverride = store,
            base64Decoder = { throw OutOfMemoryError("simulated cover decode OOM") },
        )
        try {
            val outcome = invokePluginCall(
                JSObject().apply {
                    put("assetId", validAssetIdA)
                    put("mimeType", "image/png")
                    put("dataBase64", Base64Compat.encodeToString(sampleBytes))
                },
            ) { call -> handler.saveLocalCoverAsset(call) }

            assertNull(outcome.resolved)
            assertEquals("Failed to save local cover asset: OutOfMemoryError", outcome.rejectedMessage)
            assertFalse(store.has(validAssetIdA))
        } finally {
            runtime.shutdownExecutors()
        }
    }

    private fun invokePluginCall(
        data: JSObject,
        block: (PluginCall) -> Unit,
    ): PluginCallOutcome {
        val latch = CountDownLatch(1)
        val resolvedRef = AtomicReference<JSObject?>(null)
        val rejectedRef = AtomicReference<String?>(null)
        val threadRef = AtomicReference<String?>(null)
        val call = object : PluginCall(null, "FoliaAndroid", "test-callback", "testMethod", data) {
            override fun resolve(result: JSObject?) {
                threadRef.set(Thread.currentThread().name)
                resolvedRef.set(result)
                latch.countDown()
            }

            override fun resolve() {
                threadRef.set(Thread.currentThread().name)
                resolvedRef.set(JSObject())
                latch.countDown()
            }

            override fun reject(msg: String?, code: String?, ex: Exception?, data: JSObject?) {
                threadRef.set(Thread.currentThread().name)
                rejectedRef.set(msg ?: code ?: "rejected")
                latch.countDown()
            }
        }
        block(call)
        assertTrue("Plugin call timed out", latch.await(5, TimeUnit.SECONDS))
        return PluginCallOutcome(
            resolved = resolvedRef.get(),
            rejectedMessage = rejectedRef.get(),
            callbackThreadName = threadRef.get(),
        )
    }
}
