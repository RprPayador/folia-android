package top.izuna.foliamajor.android

import android.content.Intent
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class FoliaAndroidPluginExportTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun stripPayloadAndBindStagedIdRemovesLargeDataFieldBelowBinderLimit() {
        val plugin = FoliaAndroidPlugin()
        val largeBase64 = "A".repeat(2 * 1024 * 1024) // 2 MiB payload (> 1 MiB Binder limit)
        val callData = JSObject().apply {
            put("fileName", "tempera-backup.zip")
            put("mimeType", "application/zip")
            put("encoding", "base64")
            put("data", largeBase64)
        }
        val exportId = AndroidFileExportHelper.generateExportId()

        plugin.stripPayloadAndBindStagedId(
            callData = callData,
            stagedExportId = exportId,
            safeFileName = "tempera-backup.zip",
            mimeType = "application/zip",
        )

        assertFalse("PluginCall.data must not retain raw data payload", callData.has("data"))
        assertFalse("PluginCall.data must not retain encoding", callData.has("encoding"))
        assertEquals(exportId, callData.getString("stagedExportId"))
        assertEquals("tempera-backup.zip", callData.getString("fileName"))
        assertEquals("application/zip", callData.getString("mimeType"))
        assertTrue(
            "Serialized PluginCall.data must stay far below 1 KiB (was ${callData.toString().length})",
            callData.toString().length < 1024,
        )
    }

    @Test
    fun singleFlightExportSlotRejectsConcurrentExportsUntilReleased() {
        val plugin = FoliaAndroidPlugin()
        val firstId = AndroidFileExportHelper.generateExportId()
        val secondId = AndroidFileExportHelper.generateExportId()

        assertTrue(plugin.tryAcquireExportSlot(firstId))
        assertEquals(setOf(firstId), plugin.activePendingExportIdsSnapshot())
        assertFalse("Second concurrent export must be rejected", plugin.tryAcquireExportSlot(secondId))

        // Releasing with wrong ID must not clear active slot.
        plugin.releaseExportSlot(secondId)
        assertEquals(setOf(firstId), plugin.activePendingExportIdsSnapshot())

        plugin.releaseExportSlot(firstId)
        assertTrue(plugin.activePendingExportIdsSnapshot().isEmpty())
        assertTrue("Subsequent export should succeed after release", plugin.tryAcquireExportSlot(secondId))
        plugin.releaseExportSlot(secondId)
    }

    @Test
    fun handleOnDestroyGuardsExecutorAgainstRejectedExecutionException() {
        val plugin = FoliaAndroidPlugin()
        val cacheDir = tempFolder.newFolder("destroy-cache")
        val exportId = AndroidFileExportHelper.generateExportId()
        val pendingFile = AndroidFileExportHelper.stagePendingExportBytes(cacheDir, exportId, byteArrayOf(1, 2, 3))
        assertTrue(plugin.tryAcquireExportSlot(exportId))

        // Invoking handleOnDestroy shuts down aiExecutor and marks plugin destroyed.
        plugin.handleOnDestroy()

        val rejectedInvoked = AtomicBoolean(false)
        val taskInvoked = AtomicBoolean(false)
        val accepted = plugin.submitBackgroundTask(
            onRejected = {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                plugin.releaseExportSlot(exportId)
                rejectedInvoked.set(true)
            },
        ) {
            taskInvoked.set(true)
        }

        assertFalse("Destroyed plugin must reject background submission cleanly", accepted)
        assertTrue("onRejected callback must run without throwing RejectedExecutionException", rejectedInvoked.get())
        assertFalse("Task body must not execute after destroy", taskInvoked.get())
        assertFalse("Pending temp file must be cleaned up on rejection", pendingFile.exists())
        assertTrue("Export lock must be released on rejection", plugin.activePendingExportIdsSnapshot().isEmpty())
        assertTrue("heavyIoExecutor must be shut down on destroy", plugin.heavyIoExecutor.isShutdown)
        assertTrue("stagedExportExecutor must be shut down on destroy", plugin.stagedExportExecutor.isShutdown)
    }

    @Test
    fun backgroundAndStagedExportTasksRunOffAiNetworkExecutor() {
        val plugin = FoliaAndroidPlugin()
        try {
            val bgThread = java.util.concurrent.atomic.AtomicReference<String?>()
            val bgLatch = java.util.concurrent.CountDownLatch(1)
            assertTrue(
                plugin.submitBackgroundTask {
                    bgThread.set(Thread.currentThread().name)
                    bgLatch.countDown()
                },
            )
            assertTrue(bgLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(
                "submitBackgroundTask must run on heavyIoExecutor (was ${bgThread.get()})",
                bgThread.get().orEmpty().startsWith("folia-plugin-heavy-io-"),
            )

            val exportThread = java.util.concurrent.atomic.AtomicReference<String?>()
            val exportLatch = java.util.concurrent.CountDownLatch(1)
            assertTrue(
                plugin.submitStagedExportTask {
                    exportThread.set(Thread.currentThread().name)
                    exportLatch.countDown()
                },
            )
            assertTrue(exportLatch.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(
                "submitStagedExportTask must run on stagedExportExecutor (was ${exportThread.get()})",
                exportThread.get().orEmpty().startsWith("folia-plugin-export-"),
            )
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun resolveShareExportLaunchSpecSetsClipDataReadGrantAndPrefersActiveHostActivity() {
        val fileName = "folia-playlist-backup.json"
        val mimeType = "application/json"
        val contentUri = "content://top.izuna.foliamajor.android.fileprovider/exports/folia-playlist-backup.json"

        val spec = FoliaAndroidPlugin.resolveShareExportLaunchSpec(
            fileName = fileName,
            mimeType = mimeType,
            contentUriString = contentUri,
            hasActivity = true,
            activityIsFinishing = false,
            activityIsDestroyed = false,
        )

        assertEquals(fileName, spec.fileName)
        assertEquals(mimeType, spec.mimeType)
        assertEquals(contentUri, spec.contentUriString)
        assertEquals("ClipData label must match exported fileName", fileName, spec.clipDataLabel)
        assertEquals("ClipData URI must match FileProvider contentUri", contentUri, spec.clipDataUriString)
        assertTrue(
            "sendIntent must grant temporary URI read permission",
            (spec.sendIntentFlags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0,
        )
        assertTrue(
            "chooser Intent must grant temporary URI read permission",
            (spec.chooserFlags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0,
        )
        assertFalse(
            "Active host Activity launch must not add FLAG_ACTIVITY_NEW_TASK",
            (spec.chooserFlags and Intent.FLAG_ACTIVITY_NEW_TASK) != 0,
        )
        assertTrue("Active host Activity should be selected as launch context", spec.useHostActivityContext)
    }

    @Test
    fun resolveShareExportLaunchSpecFallsBackToAppContextWithNewTaskWhenHostActivityUnavailable() {
        val fileName = "folia-library.zip"
        val mimeType = "application/zip"
        val contentUri = "content://top.izuna.foliamajor.android.fileprovider/exports/folia-library.zip"

        val unavailableCases = listOf(
            Triple(false, false, false),
            Triple(true, true, false),
            Triple(true, false, true),
            Triple(true, true, true),
        )

        for ((hasActivity, isFinishing, isDestroyed) in unavailableCases) {
            val spec = FoliaAndroidPlugin.resolveShareExportLaunchSpec(
                fileName = fileName,
                mimeType = mimeType,
                contentUriString = contentUri,
                hasActivity = hasActivity,
                activityIsFinishing = isFinishing,
                activityIsDestroyed = isDestroyed,
            )
            assertFalse(
                "Unavailable host Activity ($hasActivity/$isFinishing/$isDestroyed) must fall back to application Context",
                spec.useHostActivityContext,
            )
            assertEquals(fileName, spec.clipDataLabel)
            assertEquals(contentUri, spec.clipDataUriString)
            assertTrue(
                "sendIntent must retain FLAG_GRANT_READ_URI_PERMISSION on fallback",
                (spec.sendIntentFlags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0,
            )
            assertTrue(
                "chooser Intent must retain FLAG_GRANT_READ_URI_PERMISSION on fallback",
                (spec.chooserFlags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0,
            )
            assertTrue(
                "Application Context fallback must add FLAG_ACTIVITY_NEW_TASK",
                (spec.chooserFlags and Intent.FLAG_ACTIVITY_NEW_TASK) != 0,
            )
        }
    }

    @Test
    fun stagedExportTimeoutCallbackReleasesExportSlotAutomatically() {
        val plugin = FoliaAndroidPlugin()
        val cacheDir = tempFolder.newFolder("plugin-timeout")
        val executor = Executors.newSingleThreadExecutor()
        val sessionId = AndroidFileExportHelper.generateExportId(16)
        val nextExportId = AndroidFileExportHelper.generateExportId(16)
        val closedLatch = CountDownLatch(1)
        val server = AndroidStagedExportServer(
            cacheDir = cacheDir,
            sessionId = sessionId,
            sessionTimeoutMs = 80L,
            onSessionClosed = { closedSessionId, completed ->
                plugin.handleStagedExportServerClosed(closedSessionId, completed)
                closedLatch.countDown()
            },
        )
        try {
            assertTrue(plugin.tryAcquireExportSlot(sessionId))
            assertTrue(plugin.attachStagedExportServer(sessionId, server))
            server.start(executor)

            assertTrue("Expected staged export server timeout callback", closedLatch.await(5, TimeUnit.SECONDS))
            assertTrue("Slot must be released after timeout", plugin.activePendingExportIdsSnapshot().isEmpty())
            assertTrue("New export must acquire slot after timeout", plugin.tryAcquireExportSlot(nextExportId))
            plugin.releaseExportSlot(nextExportId)
        } finally {
            server.abort()
            executor.shutdownNow()
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun tryAcquireExportSlotReclaimsClosedIncompleteServerButRejectsActiveOrCompletedUpload() {
        val plugin = FoliaAndroidPlugin()
        val cacheDir = tempFolder.newFolder("plugin-liveness")
        val executor = Executors.newSingleThreadExecutor()
        val activeId = AndroidFileExportHelper.generateExportId(16)
        val completedId = AndroidFileExportHelper.generateExportId(16)
        val nextId = AndroidFileExportHelper.generateExportId(16)

        val activeServer = AndroidStagedExportServer(cacheDir = cacheDir, sessionId = activeId)
        val completedLatch = CountDownLatch(1)
        val completedServer = AndroidStagedExportServer(
            cacheDir = cacheDir,
            sessionId = completedId,
            onSessionClosed = { closedSessionId, completed ->
                plugin.handleStagedExportServerClosed(closedSessionId, completed)
                completedLatch.countDown()
            },
        )
        try {
            // 1. Live listening server rejects concurrent export.
            assertTrue(plugin.tryAcquireExportSlot(activeId))
            assertTrue(plugin.attachStagedExportServer(activeId, activeServer))
            assertFalse("Active open server must reject concurrent export", plugin.tryAcquireExportSlot(nextId))

            // 2. Closed + incomplete server is treated as stale and reclaimed by next export.
            activeServer.close()
            assertTrue(activeServer.isClosed)
            assertFalse(activeServer.isUploadComplete)
            assertTrue("Closed incomplete server slot must be reclaimed", plugin.tryAcquireExportSlot(completedId))
            assertEquals(setOf(completedId), plugin.activePendingExportIdsSnapshot())

            // 3. Completed upload server keeps slot reserved until commitStagedExport or page reload.
            assertTrue(plugin.attachStagedExportServer(completedId, completedServer))
            completedServer.start(executor)
            val payload = "done".toByteArray(StandardCharsets.UTF_8)
            val conn = (URL(completedServer.uploadUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "PUT"
                doOutput = true
                setFixedLengthStreamingMode(payload.size)
                setRequestProperty("Origin", "https://localhost")
                setRequestProperty("X-Folia-Export-Token", completedServer.token)
            }
            conn.outputStream.use { it.write(payload) }
            assertEquals(200, conn.responseCode)
            conn.disconnect()

            assertTrue(completedLatch.await(5, TimeUnit.SECONDS))
            assertTrue(completedServer.isClosed)
            assertTrue(completedServer.isUploadComplete)
            assertEquals(setOf(completedId), plugin.activePendingExportIdsSnapshot())
            assertFalse("Completed upload awaiting commit must still block concurrent export", plugin.tryAcquireExportSlot(nextId))
        } finally {
            activeServer.abort()
            completedServer.abort()
            executor.shutdownNow()
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun resetStagedExportForPageReloadAbortsActiveUploadWithoutDisturbingSafPhase() {
        val plugin = FoliaAndroidPlugin()
        val cacheDir = tempFolder.newFolder("plugin-reload")
        val uploadId = AndroidFileExportHelper.generateExportId(16)
        val safExportId = AndroidFileExportHelper.generateExportId(16)
        val uploadServer = AndroidStagedExportServer(cacheDir = cacheDir, sessionId = uploadId)
        try {
            // 1. Active upload server is aborted and its slot is released on page reload.
            val stagedFile = AndroidFileExportHelper.stagePendingExportBytes(cacheDir, uploadId, byteArrayOf(7, 8, 9))
            assertTrue(stagedFile.isFile)
            assertTrue(plugin.tryAcquireExportSlot(uploadId))
            assertTrue(plugin.attachStagedExportServer(uploadId, uploadServer))

            plugin.resetStagedExportForPageReload()

            assertTrue(uploadServer.isClosed)
            assertFalse("Pending file for aborted upload must be deleted", stagedFile.exists())
            assertTrue("Upload slot must be cleared on page reload", plugin.activePendingExportIdsSnapshot().isEmpty())

            // 2. SAF phase (activeExportId set, activeStagedServer == null) must NOT be disturbed by page reload.
            assertTrue(plugin.tryAcquireExportSlot(safExportId))
            plugin.resetStagedExportForPageReload()
            assertEquals(setOf(safExportId), plugin.activePendingExportIdsSnapshot())
            plugin.releaseExportSlot(safExportId)
        } finally {
            uploadServer.abort()
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun commitStagedExportDeletesTempFileAndSettlesCallWhenDestroyedBeforeSafLaunch() {
        val cacheDir = tempFolder.newFolder("commit-pre-saf-destroy")
        val posted = CopyOnWriteArrayList<Runnable>()
        val runtime = PluginBridgeRuntime().apply {
            cacheDirOverride = { cacheDir }
            isOnMainThreadOverride = { false }
            mainThreadPosterOverride = { posted.add(it) }
            mainThreadClearOverride = {}
        }
        val coordinator = PluginExportCacheCoordinator(runtime = runtime).apply {
            exportCleanupSubmitOverride = { it.run() }
        }
        try {
            val sessionId = AndroidFileExportHelper.generateExportId(16)
            val pendingFile = AndroidFileExportHelper.stagePendingExportBytes(
                cacheDir,
                sessionId,
                "staged-payload".toByteArray(StandardCharsets.UTF_8),
            )
            assertTrue(coordinator.tryAcquireExportSlot(sessionId))

            val resolvedCount = AtomicInteger(0)
            val resolvedPayload = AtomicReference<JSObject?>()
            val call = object : PluginCall(
                null,
                "FoliaAndroid",
                "cb-commit-destroy",
                "commitStagedExport",
                JSObject().apply {
                    put("sessionId", sessionId)
                    put("fileName", "playlist.json")
                    put("mimeType", "application/json")
                },
            ) {
                override fun resolve(data: JSObject?) {
                    resolvedCount.incrementAndGet()
                    resolvedPayload.set(data)
                }
            }

            coordinator.commitStagedExport(call)
            assertEquals(1, posted.size)
            assertEquals(PluginExportCacheCoordinator.ExportPhase.PENDING_SAF_LAUNCH, coordinator.activeExportPhaseSnapshot())
            assertTrue(pendingFile.isFile)

            // Destroy before the posted SAF launch runnable executes on the main thread.
            runtime.markDestroyed()
            coordinator.handleOnDestroy()
            runtime.clearMainHandlerCallbacks()

            assertFalse("Pending file must be removed when destroyed before SAF launch", pendingFile.exists())
            assertTrue("Export slot must be cleared when destroyed before SAF launch", coordinator.activePendingExportIdsSnapshot().isEmpty())
            assertEquals(1, resolvedCount.get())
            assertEquals("failed", resolvedPayload.get()?.getString("status"))
            assertEquals("picker-failed", resolvedPayload.get()?.getString("reason"))
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun handleOnDestroyPreservesPendingFileOnlyAfterSafIsActuallyLaunched() {
        val cacheDir = tempFolder.newFolder("post-saf-destroy")
        val launchedCount = AtomicInteger(0)
        val runtime = PluginBridgeRuntime().apply {
            cacheDirOverride = { cacheDir }
            isOnMainThreadOverride = { true }
            mainThreadPosterOverride = { it.run() }
            mainThreadClearOverride = {}
            startActivityForResultOverride = { _, _, _ -> launchedCount.incrementAndGet() }
        }
        val coordinator = PluginExportCacheCoordinator(runtime = runtime).apply {
            exportCleanupSubmitOverride = { it.run() }
        }
        try {
            val sessionId = AndroidFileExportHelper.generateExportId(16)
            val pendingFile = AndroidFileExportHelper.stagePendingExportBytes(
                cacheDir,
                sessionId,
                "saf-active-payload".toByteArray(StandardCharsets.UTF_8),
            )
            assertTrue(coordinator.tryAcquireExportSlot(sessionId))

            val call = object : PluginCall(
                null,
                "FoliaAndroid",
                "cb-commit-saf",
                "commitStagedExport",
                JSObject().apply {
                    put("sessionId", sessionId)
                    put("fileName", "backup.zip")
                    put("mimeType", "application/zip")
                },
            ) {
                override fun resolve(data: JSObject?) = Unit
            }

            coordinator.commitStagedExport(call)
            assertEquals(1, launchedCount.get())
            assertEquals(PluginExportCacheCoordinator.ExportPhase.SAF_LAUNCHED, coordinator.activeExportPhaseSnapshot())

            // Destroy after SAF picker has launched (e.g. configuration change / Activity recreation).
            runtime.markDestroyed()
            coordinator.handleOnDestroy()
            runtime.clearMainHandlerCallbacks()

            assertTrue("Pending file must be preserved after SAF launch", pendingFile.isFile)
            assertEquals(setOf(sessionId), coordinator.activePendingExportIdsSnapshot())
        } finally {
            runtime.shutdownExecutors()
        }
    }
}
