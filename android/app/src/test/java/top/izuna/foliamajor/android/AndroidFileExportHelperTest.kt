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
    fun stageCacheExportFileWritesInsideDedicatedExportsSubdirectory() {
        val tempRoot = File(System.getProperty("java.io.tmpdir"), "folia-export-test-${System.nanoTime()}")
        try {
            val bytes = "hello".toByteArray(StandardCharsets.UTF_8)
            val staged = AndroidFileExportHelper.stageCacheExportFile(tempRoot, "../lyrics.lrc", bytes)
            assertEquals("exports", staged.parentFile?.name)
            assertEquals("lyrics.lrc", staged.name)
            assertArrayEquals(bytes, staged.readBytes())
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
