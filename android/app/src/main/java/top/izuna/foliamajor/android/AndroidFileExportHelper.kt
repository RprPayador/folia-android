package top.izuna.foliamajor.android

import java.io.File
import java.io.OutputStream
import java.nio.charset.StandardCharsets

/**
 * Pure Kotlin helpers for validating, sanitizing, decoding, and streaming exported files on Android.
 * Kept free of Android framework dependencies so every rule is unit-tested on the JVM.
 */
object AndroidFileExportHelper {

    /**
     * Safe decoded payload ceiling (24 MiB) for WebView -> Capacitor bridge file exports.
     * Prevents Binder/JSON bridge OOM crashes while accommodating large Tempera ZIP archives.
     */
    const val MAX_EXPORT_PAYLOAD_BYTES: Long = 24L * 1024L * 1024L

    const val EXPORT_CACHE_SUBDIR = "exports"
    private const val STREAM_CHUNK_BYTES = 64 * 1024
    private const val MAX_FILENAME_CHARS = 180

    private val ILLEGAL_FILENAME_CHARS = Regex("""[<>:"/\\|?*\u0000-\u001F\u007F]""")
    private val WHITESPACE_RUN = Regex("""\s+""")
    private val TRAILING_DOTS_OR_SPACES = Regex("""[. ]+$""")
    private val LEADING_DOTS = Regex("""^\.+""")

    /** Sanitizes a user-facing filename before passing it to `Intent.EXTRA_TITLE` or staging in cache. */
    fun sanitizeExportFileName(rawName: String?, fallback: String = "export"): String {
        val safeFallback = fallback.ifBlank { "export" }
        if (rawName.isNullOrBlank()) return safeFallback
        // Strip any directory prefix first, then replace remaining illegal characters.
        val baseName = rawName.substringAfterLast('/').substringAfterLast('\\')
        var cleaned = ILLEGAL_FILENAME_CHARS.replace(baseName, "_")
            .replace(WHITESPACE_RUN, " ")
            .trim()
            .replace(TRAILING_DOTS_OR_SPACES, "")
            .replace(LEADING_DOTS, "")
            .trim()
        if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") {
            return safeFallback
        }
        if (cleaned.length > MAX_FILENAME_CHARS) {
            val dotIdx = cleaned.lastIndexOf('.')
            cleaned = if (dotIdx in 1 until cleaned.length - 1 && cleaned.length - dotIdx <= 16) {
                val ext = cleaned.substring(dotIdx)
                val stemMax = (MAX_FILENAME_CHARS - ext.length).coerceAtLeast(1)
                cleaned.substring(0, stemMax).trimEnd('.', ' ') + ext
            } else {
                cleaned.substring(0, MAX_FILENAME_CHARS).trimEnd('.', ' ')
            }
        }
        return cleaned.ifBlank { safeFallback }
    }

    /** Strips optional MIME parameters (e.g. `;charset=utf-8`) so SAF `Intent.type` matches properly. */
    fun normalizeMimeType(rawMimeType: String?): String {
        val base = rawMimeType
            ?.substringBefore(';')
            ?.trim()
            ?.lowercase()
            .orEmpty()
        if (base.isEmpty() || !base.contains('/')) {
            return "application/octet-stream"
        }
        return base
    }

    /** Estimates decoded byte size before allocating a ByteArray so oversized payloads fail fast. */
    fun estimateDecodedByteLength(data: String, encoding: String): Long {
        return when (encoding.lowercase()) {
            "base64" -> {
                val len = data.length.toLong()
                if (len == 0L) 0L else (len / 4L) * 3L + 3L
            }
            "utf8" -> data.length.toLong() * 3L
            else -> -1L
        }
    }

    /** Decodes a UTF-8 or Base64 payload string and enforces [MAX_EXPORT_PAYLOAD_BYTES]. */
    fun decodePayload(data: String, encoding: String): ByteArray {
        val normalizedEncoding = encoding.trim().lowercase()
        val bytes = when (normalizedEncoding) {
            "utf8" -> data.toByteArray(StandardCharsets.UTF_8)
            "base64" -> Base64Compat.decode(data.trim())
            else -> throw IllegalArgumentException("Unsupported export encoding: $encoding")
        }
        if (bytes.size.toLong() > MAX_EXPORT_PAYLOAD_BYTES) {
            throw PayloadTooLargeException(bytes.size.toLong(), MAX_EXPORT_PAYLOAD_BYTES)
        }
        return bytes
    }

    /** Streams bytes in 64 KiB chunks into [outputStream] and flushes. Returns total bytes written. */
    fun writeBytesToStream(bytes: ByteArray, outputStream: OutputStream): Int {
        var offset = 0
        while (offset < bytes.size) {
            val count = minOf(STREAM_CHUNK_BYTES, bytes.size - offset)
            outputStream.write(bytes, offset, count)
            offset += count
        }
        outputStream.flush()
        return bytes.size
    }

    /** Writes a temporary export file inside `<cacheDir>/exports/` for FileProvider share fallback. */
    fun stageCacheExportFile(cacheDir: File, fileName: String, bytes: ByteArray): File {
        val exportDir = File(cacheDir, EXPORT_CACHE_SUBDIR)
        if (!exportDir.exists()) {
            exportDir.mkdirs()
        }
        val safeName = sanitizeExportFileName(fileName)
        val target = File(exportDir, safeName)
        target.outputStream().use { out ->
            writeBytesToStream(bytes, out)
        }
        return target
    }

    class PayloadTooLargeException(
        val actualBytes: Long,
        val maxBytes: Long,
    ) : IllegalArgumentException("Export payload ($actualBytes bytes) exceeds limit ($maxBytes bytes)")
}
