package top.izuna.foliamajor.android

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
}
