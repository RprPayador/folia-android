package top.izuna.foliamajor.android

// PluginExportCacheCoordinator SAF 写盘回调、分享回退主路径、失败暂存文件清理与 buildShareExportChooserIntent 的纯 JVM 单元测试。
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.TestUri
import android.net.Uri
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.nio.charset.StandardCharsets
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class PluginExportCacheCoordinatorTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private class CapturingPluginCall(
        methodName: String,
        data: JSObject = JSObject(),
    ) : PluginCall(null, "FoliaAndroid", "cb-$methodName", methodName, data) {
        val resolvedData = AtomicReference<JSObject?>()
        val resolveCount = AtomicInteger(0)
        val rejectCount = AtomicInteger(0)
        val resolvedLatch = CountDownLatch(1)

        override fun resolve(data: JSObject) {
            resolvedData.set(data)
            resolveCount.incrementAndGet()
            resolvedLatch.countDown()
        }

        override fun reject(msg: String?, code: String?, ex: Exception?, data: JSObject?) {
            rejectCount.incrementAndGet()
            resolvedLatch.countDown()
        }
    }

    private fun fakeResultIntent(uri: Uri?): Intent = object : Intent() {
        override fun getData(): Uri? = uri
    }

    private fun newRuntime(
        cacheDir: File?,
        logs: CopyOnWriteArrayList<String> = CopyOnWriteArrayList(),
        startActivityForResult: ((PluginCall, Intent, String) -> Unit)? = null,
        startActivity: ((Intent) -> Unit)? = null,
    ): PluginBridgeRuntime = PluginBridgeRuntime(
        warnLogger = { _, message -> logs.add("W:$message") },
        errorLogger = { _, message -> logs.add("E:$message") },
    ).apply {
        cacheDirOverride = { cacheDir }
        isOnMainThreadOverride = { true }
        mainThreadPosterOverride = { it.run() }
        mainThreadClearOverride = {}
        startActivityForResultOverride = startActivityForResult
        startActivityOverride = startActivity
    }

    private fun stagePendingExport(
        coordinator: PluginExportCacheCoordinator,
        cacheDir: File,
        payload: String = """{"playlist":"folia"}""",
    ): Pair<String, File> {
        val exportId = AndroidFileExportHelper.generateExportId(16)
        assertTrue(coordinator.tryAcquireExportSlot(exportId))
        val pendingFile = AndroidFileExportHelper.stagePendingExportPayload(cacheDir, exportId, payload, "utf8")
        assertTrue(pendingFile.isFile)
        return exportId to pendingFile
    }

    private fun assertNormalizeNativeResultContract(
        payload: JSObject?,
        expectedStatus: String,
        expectedReason: String? = null,
    ) {
        assertNotNull("Expected non-null JSObject payload", payload)
        val resolved = payload ?: return
        assertEquals(expectedStatus, resolved.getString("status"))
        when (expectedStatus) {
            "saved" -> {
                assertFalse(resolved.optString("uri").isBlank())
                assertTrue(resolved.has("bytesWritten"))
                assertTrue(resolved.getLong("bytesWritten") >= 0L)
            }
            "cancelled" -> {
                assertFalse(resolved.has("reason"))
            }
            "failed" -> {
                assertEquals(expectedReason, resolved.getString("reason"))
                assertFalse(resolved.optString("message").isBlank())
            }
        }
    }

    private fun awaitBackgroundIoDrained(runtime: PluginBridgeRuntime) {
        runtime.heavyIoExecutor.shutdown()
        runtime.pluginIoExecutor.shutdown()
        assertTrue(
            "Heavy IO executor did not finish finally cleanup in time",
            runtime.heavyIoExecutor.awaitTermination(5, TimeUnit.SECONDS),
        )
        assertTrue(
            "Background IO executor did not finish finally cleanup in time",
            runtime.pluginIoExecutor.awaitTermination(5, TimeUnit.SECONDS),
        )
    }

    private fun assertSlotReusable(coordinator: PluginExportCacheCoordinator) {
        assertTrue("Active export slot must be empty", coordinator.activePendingExportIdsSnapshot().isEmpty())
        val nextId = AndroidFileExportHelper.generateExportId(16)
        assertTrue("Next export must acquire single-active slot", coordinator.tryAcquireExportSlot(nextId))
        coordinator.releaseExportSlot(nextId)
    }

    @Test
    fun handleExportFileResultIgnoresNullCallAndHandlesSafCancellation() {
        val cacheDir = tempFolder.newFolder("export-saf-cancel")
        val runtime = newRuntime(cacheDir)
        val coordinator = PluginExportCacheCoordinator(runtime = runtime)
        try {
            // 1. call == null is a safe no-op.
            coordinator.handleExportFileResult(null, ActivityResult(Activity.RESULT_CANCELED, null))
            assertTrue(coordinator.activePendingExportIdsSnapshot().isEmpty())

            // 2. RESULT_CANCELED deletes pending file and releases slot.
            val (exportId1, pendingFile1) = stagePendingExport(coordinator, cacheDir)
            val cancelCall = CapturingPluginCall(
                "exportFile",
                JSObject().apply { put("stagedExportId", exportId1) },
            )
            coordinator.handleExportFileResult(
                cancelCall,
                ActivityResult(Activity.RESULT_CANCELED, fakeResultIntent(TestUri("content://doc/1"))),
            )
            assertEquals(1, cancelCall.resolveCount.get())
            assertNormalizeNativeResultContract(cancelCall.resolvedData.get(), "cancelled")
            assertFalse(pendingFile1.exists())
            assertSlotReusable(coordinator)

            // 3. RESULT_OK with null targetUri also cancels cleanly.
            val (exportId2, pendingFile2) = stagePendingExport(coordinator, cacheDir)
            val nullUriCall = CapturingPluginCall(
                "exportFile",
                JSObject().apply { put("stagedExportId", exportId2) },
            )
            coordinator.handleExportFileResult(
                nullUriCall,
                ActivityResult(Activity.RESULT_OK, fakeResultIntent(null)),
            )
            assertEquals(1, nullUriCall.resolveCount.get())
            assertNormalizeNativeResultContract(nullUriCall.resolvedData.get(), "cancelled")
            assertFalse(pendingFile2.exists())
            assertSlotReusable(coordinator)
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun handleExportFileResultHandlesMissingCacheDirInvalidIdAndMissingPendingFile() {
        val cacheDir = tempFolder.newFolder("export-missing-payload")
        val targetUri = TestUri("content://com.android.externalstorage.documents/document/primary%3Aout.json")

        // 1. cacheDir == null
        val nullCacheRuntime = newRuntime(cacheDir = null)
        val nullCacheCoordinator = PluginExportCacheCoordinator(runtime = nullCacheRuntime)
        try {
            val exportId = AndroidFileExportHelper.generateExportId(16)
            assertTrue(nullCacheCoordinator.tryAcquireExportSlot(exportId))
            val call = CapturingPluginCall("exportFile", JSObject().apply { put("stagedExportId", exportId) })
            nullCacheCoordinator.handleExportFileResult(call, ActivityResult(Activity.RESULT_OK, fakeResultIntent(targetUri)))
            assertNormalizeNativeResultContract(call.resolvedData.get(), "failed", "missing-payload")
            assertSlotReusable(nullCacheCoordinator)
        } finally {
            nullCacheRuntime.shutdownExecutors()
        }

        // 2. Invalid exportId & 3. Missing pending file
        val runtime = newRuntime(cacheDir = cacheDir)
        val coordinator = PluginExportCacheCoordinator(runtime = runtime)
        try {
            val invalidCall = CapturingPluginCall("exportFile", JSObject().apply { put("stagedExportId", "../escape") })
            coordinator.handleExportFileResult(invalidCall, ActivityResult(Activity.RESULT_OK, fakeResultIntent(targetUri)))
            assertNormalizeNativeResultContract(invalidCall.resolvedData.get(), "failed", "missing-payload")
            assertSlotReusable(coordinator)

            val missingId = AndroidFileExportHelper.generateExportId(16)
            assertTrue(coordinator.tryAcquireExportSlot(missingId))
            val missingCall = CapturingPluginCall("exportFile", JSObject().apply { put("stagedExportId", missingId) })
            coordinator.handleExportFileResult(missingCall, ActivityResult(Activity.RESULT_OK, fakeResultIntent(targetUri)))
            assertTrue(missingCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            awaitBackgroundIoDrained(runtime)
            assertNormalizeNativeResultContract(missingCall.resolvedData.get(), "failed", "missing-payload")
            assertSlotReusable(coordinator)
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun handleExportFileResultRejectsWhenBackgroundExecutorUnavailable() {
        val cacheDir = tempFolder.newFolder("export-executor-rejected")
        val runtime = newRuntime(cacheDir)
        val coordinator = PluginExportCacheCoordinator(runtime = runtime)
        val (exportId, pendingFile) = stagePendingExport(coordinator, cacheDir)
        runtime.shutdownExecutors()

        val targetUri = TestUri("content://doc/export.json")
        val call = CapturingPluginCall("exportFile", JSObject().apply { put("stagedExportId", exportId) })
        coordinator.handleExportFileResult(call, ActivityResult(Activity.RESULT_OK, fakeResultIntent(targetUri)))

        assertEquals(1, call.resolveCount.get())
        assertNormalizeNativeResultContract(call.resolvedData.get(), "failed", "write-failed")
        assertFalse(pendingFile.exists())
        assertSlotReusable(coordinator)
    }

    @Test
    fun handleExportFileResultRetriesDefaultModeAfterWtFailureAndHandlesNullStream() {
        val cacheDir = tempFolder.newFolder("export-wt-retry")
        val logs = CopyOnWriteArrayList<String>()
        val runtime = newRuntime(cacheDir, logs = logs)
        val capturedBytes = ByteArrayOutputStream()
        val openedModes = CopyOnWriteArrayList<String>()
        val coordinator = PluginExportCacheCoordinator(
            runtime = runtime,
            openOutputStreamOverride = { _, mode ->
                openedModes.add(mode ?: "<default>")
                if (mode == "wt") {
                    throw IOException("Provider does not support wt mode")
                }
                capturedBytes
            },
        )
        try {
            val payloadText = """{"tracks":[1,2,3],"title":"中文歌单"}"""
            val (exportId, pendingFile) = stagePendingExport(coordinator, cacheDir, payloadText)
            val targetUri = TestUri("content://doc/playlist.json")
            val call = CapturingPluginCall("exportFile", JSObject().apply { put("stagedExportId", exportId) })

            coordinator.handleExportFileResult(call, ActivityResult(Activity.RESULT_OK, fakeResultIntent(targetUri)))
            assertTrue(call.resolvedLatch.await(5, TimeUnit.SECONDS))
            awaitBackgroundIoDrained(runtime)

            val resolved = call.resolvedData.get()
            assertNormalizeNativeResultContract(resolved, "saved")
            assertEquals(targetUri.toString(), resolved?.getString("uri"))
            assertEquals(payloadText.toByteArray(StandardCharsets.UTF_8).size.toLong(), resolved?.getLong("bytesWritten"))
            assertEquals(payloadText, String(capturedBytes.toByteArray(), StandardCharsets.UTF_8))
            assertEquals(listOf("wt", "<default>"), openedModes)
            assertTrue(logs.any { it.contains("openOutputStream(wt) failed; retrying default mode") })
            assertFalse(pendingFile.exists())
            assertSlotReusable(coordinator)
        } finally {
            runtime.shutdownExecutors()
        }

        // Both wt and default mode returning null yields open-stream-failed.
        val nullStreamRuntime = newRuntime(cacheDir)
        val nullStreamCoordinator = PluginExportCacheCoordinator(
            runtime = nullStreamRuntime,
            openOutputStreamOverride = { _, _ -> null },
        )
        try {
            val targetUri = TestUri("content://doc/playlist.json")
            val (nullId, nullPending) = stagePendingExport(nullStreamCoordinator, cacheDir)
            val nullStreamCall = CapturingPluginCall("exportFile", JSObject().apply { put("stagedExportId", nullId) })
            nullStreamCoordinator.handleExportFileResult(nullStreamCall, ActivityResult(Activity.RESULT_OK, fakeResultIntent(targetUri)))
            assertTrue(nullStreamCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            awaitBackgroundIoDrained(nullStreamRuntime)
            assertNormalizeNativeResultContract(nullStreamCall.resolvedData.get(), "failed", "open-stream-failed")
            assertFalse(nullPending.exists())
            assertSlotReusable(nullStreamCoordinator)
        } finally {
            nullStreamRuntime.shutdownExecutors()
        }
    }

    @Test
    fun handleExportFileResultMapsCopyExceptionsAndCleansUpFinally() {
        val cacheDir = tempFolder.newFolder("export-copy-errors")
        val targetUri = TestUri("content://doc/fail.json")
        val cases = listOf(
            AndroidFileExportHelper.PayloadTooLargeException(25L * 1024L * 1024L, AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES) to "payload-too-large",
            IllegalArgumentException("bad stream state") to "invalid-payload",
            IOException("disk full") to "write-failed",
        )
        for ((exceptionToThrow, expectedReason) in cases) {
            val runtime = newRuntime(cacheDir)
            val coordinator = PluginExportCacheCoordinator(
                runtime = runtime,
                openOutputStreamOverride = { _, _ ->
                    object : OutputStream() {
                        override fun write(b: Int) {
                            throw exceptionToThrow
                        }

                        override fun write(b: ByteArray, off: Int, len: Int) {
                            throw exceptionToThrow
                        }
                    }
                },
            )
            try {
                val (exportId, pendingFile) = stagePendingExport(coordinator, cacheDir)
                val call = CapturingPluginCall("exportFile", JSObject().apply { put("stagedExportId", exportId) })
                coordinator.handleExportFileResult(call, ActivityResult(Activity.RESULT_OK, fakeResultIntent(targetUri)))
                assertTrue("Expected callback for $expectedReason", call.resolvedLatch.await(5, TimeUnit.SECONDS))
                awaitBackgroundIoDrained(runtime)
                assertNormalizeNativeResultContract(call.resolvedData.get(), "failed", expectedReason)
                assertFalse("Pending file must be deleted on $expectedReason", pendingFile.exists())
                assertSlotReusable(coordinator)
            } finally {
                runtime.shutdownExecutors()
            }
        }
    }

    @Test
    fun shareFallbackSucceedsPreservesStagedFileAndInvokesStartActivity() {
        val cacheDir = tempFolder.newFolder("export-share-success")
        val launchedIntentRef = AtomicReference<Intent?>()
        val stagedFileRef = AtomicReference<File?>()
        val shareUri = TestUri("content://top.izuna.foliamajor.android.fileprovider/share/backup.json")
        val runtime = newRuntime(
            cacheDir = cacheDir,
            startActivityForResult = { _, _, _ -> throw ActivityNotFoundException("No SAF handler") },
            startActivity = { intent -> launchedIntentRef.set(intent) },
        )
        val coordinator = PluginExportCacheCoordinator(
            runtime = runtime,
            shareUriProviderOverride = { file ->
                stagedFileRef.set(file)
                shareUri
            },
        )
        try {
            val payloadText = """{"share":"ok"}"""
            val call = CapturingPluginCall(
                "exportFile",
                JSObject().apply {
                    put("fileName", "backup.json")
                    put("mimeType", "application/json")
                    put("encoding", "utf8")
                    put("data", payloadText)
                },
            )
            coordinator.exportFile(call)
            assertTrue(call.resolvedLatch.await(5, TimeUnit.SECONDS))
            awaitBackgroundIoDrained(runtime)

            val resolved = call.resolvedData.get()
            assertNormalizeNativeResultContract(resolved, "saved")
            assertEquals(shareUri.toString(), resolved?.getString("uri"))
            assertEquals(payloadText.toByteArray(StandardCharsets.UTF_8).size.toLong(), resolved?.getLong("bytesWritten"))

            val exportId = call.data.getString("stagedExportId")
            assertNotNull(exportId)
            val stagedFile = stagedFileRef.get()
            assertNotNull(stagedFile)
            val expectedShareSubpath = "exports${File.separator}share${File.separator}$exportId"
            assertTrue("Staged share file must reside under exports/share/<exportId>/", stagedFile?.path?.contains(expectedShareSubpath) == true)
            assertTrue("Staged share file must remain on disk after successful share", stagedFile?.isFile == true)
            assertNotNull("Chooser intent must be passed to startActivityOverride", launchedIntentRef.get())
            assertFalse(AndroidFileExportHelper.pendingExportFile(cacheDir, exportId ?: "").exists())
            assertSlotReusable(coordinator)
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun shareFallbackDeletesStagedFileWhenShareUriIsNull() {
        val cacheDir = tempFolder.newFolder("export-share-null-uri")
        val stagedNullUriRef = AtomicReference<File?>()
        val runtime = newRuntime(
            cacheDir = cacheDir,
            startActivityForResult = { _, _, _ -> throw ActivityNotFoundException("No SAF") },
        )
        val coordinator = PluginExportCacheCoordinator(
            runtime = runtime,
            shareUriProviderOverride = { file ->
                stagedNullUriRef.set(file)
                null
            },
        )
        try {
            val call = CapturingPluginCall(
                "exportFile",
                JSObject().apply {
                    put("fileName", "null-uri.json")
                    put("mimeType", "application/json")
                    put("encoding", "utf8")
                    put("data", """{"a":1}""")
                },
            )
            coordinator.exportFile(call)
            assertTrue(call.resolvedLatch.await(5, TimeUnit.SECONDS))
            awaitBackgroundIoDrained(runtime)
            assertNormalizeNativeResultContract(call.resolvedData.get(), "failed", "share-failed")
            val staged = stagedNullUriRef.get()
            assertNotNull(staged)
            assertFalse("Staged file must be deleted when share URI is null", staged?.exists() == true)
            assertFalse("Empty share session dir must be deleted", staged?.parentFile?.exists() == true)
            assertSlotReusable(coordinator)
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun shareFallbackDeletesStagedFileWhenStartActivityThrows() {
        val cacheDir = tempFolder.newFolder("export-share-throw")
        val stagedThrowRef = AtomicReference<File?>()
        val runtime = newRuntime(
            cacheDir = cacheDir,
            startActivityForResult = { _, _, _ -> throw ActivityNotFoundException("No SAF") },
            startActivity = { throw ActivityNotFoundException("No share target") },
        )
        val coordinator = PluginExportCacheCoordinator(
            runtime = runtime,
            shareUriProviderOverride = { file ->
                stagedThrowRef.set(file)
                TestUri("content://top.izuna.foliamajor.android.fileprovider/share/throw.json")
            },
        )
        try {
            val call = CapturingPluginCall(
                "exportFile",
                JSObject().apply {
                    put("fileName", "throw-share.json")
                    put("mimeType", "application/json")
                    put("encoding", "utf8")
                    put("data", """{"b":2}""")
                },
            )
            coordinator.exportFile(call)
            assertTrue(call.resolvedLatch.await(5, TimeUnit.SECONDS))
            awaitBackgroundIoDrained(runtime)
            assertNormalizeNativeResultContract(call.resolvedData.get(), "failed", "share-failed")
            val staged = stagedThrowRef.get()
            assertNotNull(staged)
            assertFalse("Staged file must be deleted when startActivity throws", staged?.exists() == true)
            assertFalse("Empty share session dir must be deleted", staged?.parentFile?.exists() == true)
            assertSlotReusable(coordinator)
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun shareFallbackHandlesNullCacheDirAndExecutorRejection() {
        val cacheDir = tempFolder.newFolder("export-share-null-cache")
        val cacheDirRef = AtomicReference<File?>(cacheDir)
        val nullCacheRuntime = newRuntime(
            cacheDir = cacheDir,
            startActivityForResult = { _, _, _ ->
                cacheDirRef.set(null)
                throw ActivityNotFoundException("No SAF")
            },
        ).apply {
            cacheDirOverride = { cacheDirRef.get() }
        }
        val nullCacheCoordinator = PluginExportCacheCoordinator(runtime = nullCacheRuntime)
        try {
            val call = CapturingPluginCall(
                "exportFile",
                JSObject().apply {
                    put("fileName", "nocache.json")
                    put("mimeType", "application/json")
                    put("encoding", "utf8")
                    put("data", "{}")
                },
            )
            nullCacheCoordinator.exportFile(call)
            assertTrue(call.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertNormalizeNativeResultContract(call.resolvedData.get(), "failed", "write-failed")
            assertSlotReusable(nullCacheCoordinator)
        } finally {
            nullCacheRuntime.shutdownExecutors()
        }

        lateinit var rejectedRuntime: PluginBridgeRuntime
        rejectedRuntime = newRuntime(
            cacheDir = cacheDir,
            startActivityForResult = { _, _, _ ->
                rejectedRuntime.shutdownExecutors()
                throw ActivityNotFoundException("No SAF")
            },
        )
        val rejectedCoordinator = PluginExportCacheCoordinator(runtime = rejectedRuntime)
        val rejectedCall = CapturingPluginCall(
            "exportFile",
            JSObject().apply {
                put("fileName", "rejected.json")
                put("mimeType", "application/json")
                put("encoding", "utf8")
                put("data", "{}")
            },
        )
        rejectedCoordinator.exportFile(rejectedCall)
        assertTrue(rejectedCall.resolvedLatch.await(5, TimeUnit.SECONDS))
        assertNormalizeNativeResultContract(rejectedCall.resolvedData.get(), "failed", "write-failed")
        val rejectedExportId = rejectedCall.data.getString("stagedExportId") ?: ""
        assertFalse(AndroidFileExportHelper.pendingExportFile(cacheDir, rejectedExportId).exists())
        assertSlotReusable(rejectedCoordinator)
    }

    @Test
    fun shareFallbackMapsStagingExceptionsAndCleansUpTempFiles() {
        val cacheDir = tempFolder.newFolder("export-share-staging-errors")
        val exceptionCases = listOf(
            AndroidFileExportHelper.PayloadTooLargeException(30L * 1024L * 1024L, AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES) to "payload-too-large",
            IllegalStateException("fileprovider crashed") to "write-failed",
        )
        for ((errToThrow, expectedReason) in exceptionCases) {
            val stagedRef = AtomicReference<File?>()
            val runtime = newRuntime(
                cacheDir = cacheDir,
                startActivityForResult = { _, _, _ -> throw ActivityNotFoundException("No SAF") },
            )
            val coordinator = PluginExportCacheCoordinator(
                runtime = runtime,
                shareUriProviderOverride = { file ->
                    stagedRef.set(file)
                    throw errToThrow
                },
            )
            try {
                val call = CapturingPluginCall(
                    "exportFile",
                    JSObject().apply {
                        put("fileName", "err.json")
                        put("mimeType", "application/json")
                        put("encoding", "utf8")
                        put("data", "{}")
                    },
                )
                coordinator.exportFile(call)
                assertTrue(call.resolvedLatch.await(5, TimeUnit.SECONDS))
                assertNormalizeNativeResultContract(call.resolvedData.get(), "failed", expectedReason)
                assertFalse("Staged file must be cleaned up on $expectedReason", stagedRef.get()?.exists() == true)
                val id = call.data.getString("stagedExportId") ?: ""
                assertFalse(AndroidFileExportHelper.pendingExportFile(cacheDir, id).exists())
                assertSlotReusable(coordinator)
            } finally {
                runtime.shutdownExecutors()
            }
        }
    }

    @Test
    fun buildShareExportChooserIntentAndLaunchSpecCoverLiveAndDegradedHostActivity() {
        val contentUri = TestUri("content://top.izuna.foliamajor.android.fileprovider/share/playlist.json")

        val liveSpec = PluginExportCacheCoordinator.resolveShareExportLaunchSpec(
            fileName = "playlist.json",
            mimeType = "application/json",
            contentUriString = contentUri.toString(),
            hasActivity = true,
            activityIsFinishing = false,
            activityIsDestroyed = false,
        )
        assertTrue(liveSpec.useHostActivityContext)
        assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, liveSpec.sendIntentFlags)
        assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, liveSpec.chooserFlags)
        assertEquals("playlist.json", liveSpec.clipDataLabel)
        assertEquals(contentUri.toString(), liveSpec.clipDataUriString)

        val liveChooser = PluginExportCacheCoordinator.buildShareExportChooserIntent(contentUri, liveSpec)
        assertNotNull(liveChooser)

        val finishingSpec = PluginExportCacheCoordinator.resolveShareExportLaunchSpec(
            fileName = "playlist.json",
            mimeType = "application/json",
            contentUriString = contentUri.toString(),
            hasActivity = true,
            activityIsFinishing = true,
            activityIsDestroyed = false,
        )
        assertFalse(finishingSpec.useHostActivityContext)
        assertEquals(
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK,
            finishingSpec.chooserFlags,
        )
        assertNotNull(PluginExportCacheCoordinator.buildShareExportChooserIntent(contentUri, finishingSpec))

        val noActivitySpec = PluginExportCacheCoordinator.resolveShareExportLaunchSpec(
            fileName = "playlist.json",
            mimeType = "application/json",
            contentUriString = contentUri.toString(),
            hasActivity = false,
            activityIsFinishing = false,
            activityIsDestroyed = true,
        )
        assertFalse(noActivitySpec.useHostActivityContext)
        assertEquals(
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK,
            noActivitySpec.chooserFlags,
        )
        assertNotNull(PluginExportCacheCoordinator.buildShareExportChooserIntent(contentUri, noActivitySpec))
    }
}
