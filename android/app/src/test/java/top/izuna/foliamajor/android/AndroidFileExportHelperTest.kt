package top.izuna.foliamajor.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.charset.StandardCharsets

class AndroidFileExportHelperTest {

    @Test
    fun sanitizeExportFileNameStripsPathTraversalAndIllegalChars() {
        assertEquals("backup.json", AndroidFileExportHelper.sanitizeExportFileName("../../backup.json"))
        assertEquals("song_notes_2026.json", AndroidFileExportHelper.sanitizeExportFileName("song:notes*2026.json"))
        assertEquals("export", AndroidFileExportHelper.sanitizeExportFileName("   ...   "))
        assertEquals("playlist", AndroidFileExportHelper.sanitizeExportFileName("", "playlist"))
        assertEquals("hidden.txt", AndroidFileExportHelper.sanitizeExportFileName("...hidden.txt"))
    }

    @Test
    fun normalizeMimeTypeStripsCharsetParameters() {
        assertEquals("application/json", AndroidFileExportHelper.normalizeMimeType("application/json;charset=utf-8"))
        assertEquals("application/vnd.apple.mpegurl", AndroidFileExportHelper.normalizeMimeType("application/vnd.apple.mpegurl; charset=UTF-8"))
        assertEquals("application/zip", AndroidFileExportHelper.normalizeMimeType("application/zip"))
        assertEquals("application/octet-stream", AndroidFileExportHelper.normalizeMimeType(""))
        assertEquals("application/octet-stream", AndroidFileExportHelper.normalizeMimeType("invalid"))
    }

    @Test
    fun decodePayloadAndStreamSupportsUtf8AndBinaryBase64RoundTrip() {
        val text = """{"title":"凝彩","count":3}"""
        val utf8Bytes = AndroidFileExportHelper.decodePayload(text, "utf8")
        assertEquals(text, String(utf8Bytes, StandardCharsets.UTF_8))

        // Binary ZIP header + 150 KiB payload exercises multi-chunk streaming (> 64 KiB).
        val binary = ByteArray(150_000) { idx -> (idx * 31).toByte() }
        binary[0] = 0x50
        binary[1] = 0x4b
        binary[2] = 0x03
        binary[3] = 0x04
        val encoded = Base64Compat.encodeToString(binary)
        val decoded = AndroidFileExportHelper.decodePayload(encoded, "base64")
        assertArrayEquals(binary, decoded)

        val out = ByteArrayOutputStream()
        val written = AndroidFileExportHelper.writeBytesToStream(decoded, out)
        assertEquals(binary.size, written)
        assertArrayEquals(binary, out.toByteArray())
    }

    @Test
    fun decodePayloadRejectsUnsupportedEncoding() {
        try {
            AndroidFileExportHelper.decodePayload("abc", "hex")
            fail("Expected IllegalArgumentException for unsupported encoding")
        } catch (_: IllegalArgumentException) {
            // Expected
        }
    }

    @Test
    fun stageCacheExportFileWritesInsideUniqueShareSubdirectoryAtomically() {
        val tempRoot = File(System.getProperty("java.io.tmpdir"), "folia-export-test-${System.nanoTime()}")
        try {
            val bytesA = "hello-a".toByteArray(StandardCharsets.UTF_8)
            val bytesB = "hello-b-longer".toByteArray(StandardCharsets.UTF_8)
            val stagedA = AndroidFileExportHelper.stageCacheExportFile(tempRoot, "../lyrics.lrc", bytesA)
            val stagedB = AndroidFileExportHelper.stageCacheExportFile(tempRoot, "../lyrics.lrc", bytesB)

            assertEquals("lyrics.lrc", stagedA.name)
            assertEquals("lyrics.lrc", stagedB.name)
            assertEquals("share", stagedA.parentFile?.parentFile?.name)
            assertEquals("exports", stagedA.parentFile?.parentFile?.parentFile?.name)
            assertFalse("Concurrent same-name shares must use distinct directories", stagedA.parentFile == stagedB.parentFile)
            assertArrayEquals(bytesA, stagedA.readBytes())
            assertArrayEquals(bytesB, stagedB.readBytes())
            assertFalse("Temporary .tmp file must not remain", File(stagedA.parentFile, "lyrics.lrc.tmp").exists())
        } finally {
            tempRoot.deleteRecursively()
        }
    }

    @Test
    fun stagePendingExportAndCopyFileToStreamRoundTripsMultiChunkBinary() {
        val tempRoot = File(System.getProperty("java.io.tmpdir"), "folia-pending-test-${System.nanoTime()}")
        try {
            val binary = ByteArray(150_000) { idx -> (idx * 17).toByte() }
            val encoded = Base64Compat.encodeToString(binary)
            val exportId = AndroidFileExportHelper.generateExportId()

            val pending = AndroidFileExportHelper.stagePendingExportPayload(tempRoot, exportId, encoded, "base64")
            assertTrue(pending.isFile)
            assertEquals("pending", pending.parentFile?.name)
            assertFalse(AndroidFileExportHelper.pendingExportTempFile(tempRoot, exportId).exists())

            val out = ByteArrayOutputStream()
            val copied = AndroidFileExportHelper.copyFileToStream(pending, out)
            assertEquals(binary.size.toLong(), copied)
            assertArrayEquals(binary, out.toByteArray())

            AndroidFileExportHelper.deletePendingExportFile(tempRoot, exportId)
            assertFalse(pending.exists())
        } finally {
            tempRoot.deleteRecursively()
        }
    }

    @Test
    fun movePendingToShareExportFileReusesPendingPayloadWithoutReDecoding() {
        val tempRoot = File(System.getProperty("java.io.tmpdir"), "folia-move-share-test-${System.nanoTime()}")
        try {
            val payload = "sync-backup-bytes".toByteArray(StandardCharsets.UTF_8)
            val exportId = AndroidFileExportHelper.generateExportId()
            val pending = AndroidFileExportHelper.stagePendingExportBytes(tempRoot, exportId, payload)

            val shared = AndroidFileExportHelper.movePendingToShareExportFile(
                cacheDir = tempRoot,
                pendingFile = pending,
                fileName = "folia-sync.zip",
                exportId = exportId,
            )

            assertFalse("Pending file should be moved away", pending.exists())
            assertTrue(shared.isFile)
            assertEquals("folia-sync.zip", shared.name)
            assertEquals(exportId, shared.parentFile?.name)
            assertEquals("share", shared.parentFile?.parentFile?.name)
            assertArrayEquals(payload, shared.readBytes())
        } finally {
            tempRoot.deleteRecursively()
        }
    }

    @Test
    fun cleanupStaleExportFilesRespectsTtlCapacityAndActivePendingProtection() {
        val tempRoot = File(System.getProperty("java.io.tmpdir"), "folia-cleanup-test-${System.nanoTime()}")
        try {
            val nowMs = 10_000_000_000L
            val activeId = "activeExportId01"
            val stalePendingId = "stalePendingId02"
            val freshPendingId = "freshPendingId03"

            val activePending = AndroidFileExportHelper.stagePendingExportBytes(tempRoot, activeId, byteArrayOf(1, 2, 3))
            activePending.setLastModified(nowMs - AndroidFileExportHelper.PENDING_EXPORT_TTL_MS - 60_000L)

            val stalePending = AndroidFileExportHelper.stagePendingExportBytes(tempRoot, stalePendingId, byteArrayOf(4, 5))
            stalePending.setLastModified(nowMs - AndroidFileExportHelper.PENDING_EXPORT_TTL_MS - 1_000L)

            val freshPending = AndroidFileExportHelper.stagePendingExportBytes(tempRoot, freshPendingId, byteArrayOf(6, 7))
            freshPending.setLastModified(nowMs - 1_000L)

            val expiredShare = AndroidFileExportHelper.stageCacheExportFile(tempRoot, "old.zip", ByteArray(64), "expiredShareId01")
            expiredShare.setLastModified(nowMs - AndroidFileExportHelper.SHARE_EXPORT_TTL_MS - 1_000L)
            expiredShare.parentFile?.setLastModified(nowMs - AndroidFileExportHelper.SHARE_EXPORT_TTL_MS - 1_000L)

            val olderShare = AndroidFileExportHelper.stageCacheExportFile(tempRoot, "older.zip", ByteArray(100), "olderShareId0002")
            olderShare.setLastModified(nowMs - 60_000L)
            olderShare.parentFile?.setLastModified(nowMs - 60_000L)

            val newerShare = AndroidFileExportHelper.stageCacheExportFile(tempRoot, "newer.zip", ByteArray(100), "newerShareId0003")
            newerShare.setLastModified(nowMs - 10_000L)
            newerShare.parentFile?.setLastModified(nowMs - 10_000L)

            AndroidFileExportHelper.cleanupStaleExportFiles(
                cacheDir = tempRoot,
                activePendingExportIds = setOf(activeId),
                nowMs = nowMs,
                shareMaxBytes = 120L,
            )

            assertTrue("Active pending file must be protected even if old", activePending.exists())
            assertFalse("Expired inactive pending file must be deleted", stalePending.exists())
            assertTrue("Fresh pending file within TTL must remain", freshPending.exists())
            assertFalse("Expired share file (> 24h) must be deleted", expiredShare.exists())
            assertFalse("Oldest share over byte budget must be evicted", olderShare.exists())
            assertTrue("Newest share within byte budget must remain", newerShare.exists())
        } finally {
            tempRoot.deleteRecursively()
        }
    }

    @Test
    fun filePathsXmlRestrictsFileProviderToExportsCacheSubdirectory() {
        val cwd = File(System.getProperty("user.dir") ?: ".")
        val candidates = listOf(
            File(cwd, "src/main/res/xml/file_paths.xml"),
            File(cwd, "app/src/main/res/xml/file_paths.xml"),
            File(cwd, "android/app/src/main/res/xml/file_paths.xml"),
        )
        val filePathsXml = candidates.firstOrNull { it.isFile }
            ?: error("Could not locate file_paths.xml from ${cwd.absolutePath}")
        val content = filePathsXml.readText(StandardCharsets.UTF_8)

        assertFalse("file_paths.xml must not expose external-path", content.contains("<external-path"))
        assertFalse("file_paths.xml must not expose root path '.'", content.contains("""path=".""""))
        assertTrue("file_paths.xml must restrict cache-path to exports/", content.contains("""path="exports/""""))
    }
}
