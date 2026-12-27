package top.izuna.foliamajor.android

import android.content.Intent
import com.getcapacitor.JSObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.util.concurrent.atomic.AtomicBoolean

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
                "submitBackgroundTask must run on pluginIoExecutor (was ${bgThread.get()})",
                bgThread.get().orEmpty().startsWith("folia-plugin-io-"),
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
}
