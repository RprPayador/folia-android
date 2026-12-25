package top.izuna.foliamajor.android

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class NativeCacheCleanupTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun skipsChromiumWebViewDirectoriesAndDeletesAppOwnedEntries() {
        val cacheDir = tempFolder.newFolder("app-cache")
        val chromiumDirs = listOf(
            "WebView",
            "org.chromium.android_webview",
            "Cache",
            "Code Cache",
            "GPUCache",
            "GrShaderCache",
            "GraphiteDawnCache",
            "ShaderCache",
        )

        val preservedFiles = chromiumDirs.map { name ->
            val dir = File(cacheDir, name).apply { mkdirs() }
            File(dir, "live_entry.bin").apply { writeText("chromium-live-data") }
        }

        val appTempFile = File(cacheDir, "temp_cover.jpg").apply { writeText("temp-image") }
        val appSubDir = File(cacheDir, "folia_exports").apply { mkdirs() }
        val appSubFile = File(appSubDir, "export.json").apply { writeText("{}") }
        // A regular file named like a Chromium dir is app-owned (not a Chromium cache directory).
        val appFileNamedCache = File(cacheDir, "Cache.tmp").apply { writeText("tmp") }

        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(cacheDir)

        for (file in preservedFiles) {
            assertTrue("Expected Chromium cache file to be preserved: ${file.path}", file.exists())
            assertTrue(
                "Expected Chromium directory to be recognized: ${file.parentFile?.name}",
                FoliaAndroidPlugin.isChromiumWebViewCacheDirectory(file.parentFile!!),
            )
        }
        assertFalse("Expected app temp file to be deleted", appTempFile.exists())
        assertFalse("Expected app subdirectory to be deleted", appSubDir.exists())
        assertFalse("Expected nested app file to be deleted", appSubFile.exists())
        assertFalse("Expected app temp file Cache.tmp to be deleted", appFileNamedCache.exists())
        assertTrue("Expected root cacheDir to remain", cacheDir.exists())
    }

    @Test
    fun handlesNullMissingAndEmptyCacheDirectoriesWithoutThrowing() {
        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(null)

        val missingDir = File(tempFolder.root, "does-not-exist")
        assertFalse(missingDir.exists())
        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(missingDir)

        val emptyDir = tempFolder.newFolder("empty-cache")
        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(emptyDir)
        assertTrue(emptyDir.exists())
    }

    @Test
    fun preservesActivePendingAndRecentShareExportsWhileCleaningExpiredExports() {
        val cacheDir = tempFolder.newFolder("export-aware-cache")
        val nowMs = 20_000_000_000L
        val activePendingId = "activePending123"
        val inactivePendingId = "inactivePend456"

        val activePending = AndroidFileExportHelper.stagePendingExportBytes(cacheDir, activePendingId, byteArrayOf(1, 2, 3))
        val inactivePending = AndroidFileExportHelper.stagePendingExportBytes(cacheDir, inactivePendingId, byteArrayOf(4, 5, 6))

        val recentShare = AndroidFileExportHelper.stageCacheExportFile(cacheDir, "recent.zip", byteArrayOf(7, 8), "recentShareId01")
        recentShare.setLastModified(nowMs - 5L * 60L * 1000L) // 5 min ago (< 15 min window)
        recentShare.parentFile?.setLastModified(nowMs - 5L * 60L * 1000L)

        val expiredShare = AndroidFileExportHelper.stageCacheExportFile(cacheDir, "expired.zip", byteArrayOf(9, 10), "expiredShareId2")
        expiredShare.setLastModified(nowMs - 20L * 60L * 1000L) // 20 min ago (> 15 min window)
        expiredShare.parentFile?.setLastModified(nowMs - 20L * 60L * 1000L)

        FoliaAndroidPlugin.clearAppOwnedCacheDirectory(
            cacheDir = cacheDir,
            activePendingExportIds = setOf(activePendingId),
            nowMs = nowMs,
        )

        assertTrue("Active pending export file must be preserved", activePending.exists())
        assertFalse("Inactive pending export file must be deleted", inactivePending.exists())
        assertTrue("Share file within 15-minute protection window must be preserved", recentShare.exists())
        assertFalse("Share file past 15-minute protection window must be deleted", expiredShare.exists())
    }
}
