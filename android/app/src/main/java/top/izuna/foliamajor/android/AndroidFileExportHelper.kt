package top.izuna.foliamajor.android

import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.nio.charset.StandardCharsets
import java.security.SecureRandom

/**
 * Pure Kotlin helpers for validating, sanitizing, decoding, staging, streaming, and cleaning
 * exported files on Android. Kept free of Android framework dependencies so every rule is
 * unit-tested on the JVM.
 */
object AndroidFileExportHelper {

    /**
     * Safe decoded payload ceiling (24 MiB) for WebView -> native file exports.
     * Prevents OOM crashes while accommodating large Tempera ZIP archives and sync backups.
     */
    const val MAX_EXPORT_PAYLOAD_BYTES: Long = 24L * 1024L * 1024L

    const val EXPORT_CACHE_SUBDIR = "exports"
    const val PENDING_EXPORT_SUBDIR = "pending"
    const val SHARE_EXPORT_SUBDIR = "share"

    const val PENDING_EXPORT_TTL_MS: Long = 10L * 60L * 1000L
    const val SHARE_EXPORT_TTL_MS: Long = 24L * 60L * 60L * 1000L
    const val SHARE_PROTECTION_WINDOW_MS: Long = 15L * 60L * 1000L
    const val SHARE_CACHE_MAX_BYTES: Long = 64L * 1024L * 1024L

    const val STREAM_CHUNK_BYTES = 64 * 1024
    private const val MAX_FILENAME_CHARS = 180
    private val EXPORT_ID_REGEX = Regex("""^[A-Za-z0-9_-]{8,64}$""")
    private val SECURE_RANDOM = SecureRandom()

    private val ILLEGAL_FILENAME_CHARS = Regex("""[<>:"/\\|?*\u0000-\u001F\u007F]""")
    private val WHITESPACE_RUN = Regex("""\s+""")
    private val TRAILING_DOTS_OR_SPACES = Regex("""[. ]+$""")
    private val LEADING_DOTS = Regex("""^\.+""")

    /** Generates a cryptographically random URL-safe identifier for pending/share staging. */
    fun generateExportId(byteLength: Int = 16): String {
        val bytes = ByteArray(byteLength.coerceAtLeast(8))
        SECURE_RANDOM.nextBytes(bytes)
        return Base64Compat.encodeUrlSafeToString(bytes, padding = false)
    }

    /** Validates that a staged export ID is safe for path construction (no traversal). */
    fun isValidExportId(exportId: String?): Boolean =
        !exportId.isNullOrBlank() && EXPORT_ID_REGEX.matches(exportId)

    /** Returns `<cacheDir>/exports`. */
    fun exportRootDir(cacheDir: File): File = File(cacheDir, EXPORT_CACHE_SUBDIR)

    /** Returns `<cacheDir>/exports/pending`. */
    fun pendingExportDir(cacheDir: File): File = File(exportRootDir(cacheDir), PENDING_EXPORT_SUBDIR)

    /** Returns `<cacheDir>/exports/share`. */
    fun shareExportDir(cacheDir: File): File = File(exportRootDir(cacheDir), SHARE_EXPORT_SUBDIR)

    /** Resolves `<cacheDir>/exports/pending/<exportId>.bin` after validating [exportId]. */
    fun pendingExportFile(cacheDir: File, exportId: String): File {
        require(isValidExportId(exportId)) { "Invalid staged export ID" }
        return File(pendingExportDir(cacheDir), "$exportId.bin")
    }

    /** Resolves `<cacheDir>/exports/pending/<exportId>.bin.tmp` after validating [exportId]. */
    fun pendingExportTempFile(cacheDir: File, exportId: String): File {
        require(isValidExportId(exportId)) { "Invalid staged export ID" }
        return File(pendingExportDir(cacheDir), "$exportId.bin.tmp")
    }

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

    /** Streams [inputStream] in 64 KiB chunks into [outputStream], optionally enforcing [maxBytes]. */
    fun copyStreamWithLimit(
        inputStream: InputStream,
        outputStream: OutputStream,
        maxBytes: Long = MAX_EXPORT_PAYLOAD_BYTES,
    ): Long {
        val buffer = ByteArray(STREAM_CHUNK_BYTES)
        var total = 0L
        while (true) {
            val read = inputStream.read(buffer)
            if (read < 0) break
            if (read == 0) continue
            total += read.toLong()
            if (maxBytes >= 0L && total > maxBytes) {
                throw PayloadTooLargeException(total, maxBytes)
            }
            outputStream.write(buffer, 0, read)
        }
        outputStream.flush()
        return total
    }

    /** Streams [sourceFile] in 64 KiB chunks into [outputStream] and flushes. Returns total bytes written. */
    fun copyFileToStream(sourceFile: File, outputStream: OutputStream): Long {
        return sourceFile.inputStream().use { input ->
            copyStreamWithLimit(input, outputStream, maxBytes = -1L)
        }
    }

    /** Atomically replaces [targetFile] with [tempFile], falling back to copy+delete across filesystems. */
    fun atomicReplaceFile(tempFile: File, targetFile: File): File {
        targetFile.parentFile?.mkdirs()
        if (targetFile.exists() && !targetFile.delete()) {
            // Rename may still succeed on POSIX; continue and verify below.
        }
        if (tempFile.renameTo(targetFile)) {
            return targetFile
        }
        tempFile.inputStream().use { input ->
            targetFile.outputStream().use { output ->
                copyStreamWithLimit(input, output, maxBytes = -1L)
            }
        }
        tempFile.delete()
        return targetFile
    }

    /**
     * Decodes a UTF-8 or Base64 payload and atomically writes it to
     * `<cacheDir>/exports/pending/<exportId>.bin` via a sibling `.tmp` file.
     */
    fun stagePendingExportPayload(
        cacheDir: File,
        exportId: String,
        data: String,
        encoding: String,
    ): File {
        val bytes = decodePayload(data, encoding)
        return stagePendingExportBytes(cacheDir, exportId, bytes)
    }

    /** Atomically writes [bytes] to `<cacheDir>/exports/pending/<exportId>.bin`. */
    fun stagePendingExportBytes(cacheDir: File, exportId: String, bytes: ByteArray): File {
        if (bytes.size.toLong() > MAX_EXPORT_PAYLOAD_BYTES) {
            throw PayloadTooLargeException(bytes.size.toLong(), MAX_EXPORT_PAYLOAD_BYTES)
        }
        val pendingDir = pendingExportDir(cacheDir)
        if (!pendingDir.exists()) {
            pendingDir.mkdirs()
        }
        val tempFile = pendingExportTempFile(cacheDir, exportId)
        val finalFile = pendingExportFile(cacheDir, exportId)
        try {
            tempFile.outputStream().use { out ->
                writeBytesToStream(bytes, out)
            }
            return atomicReplaceFile(tempFile, finalFile)
        } catch (err: Throwable) {
            tempFile.delete()
            throw err
        }
    }

    /** Deletes both `<exportId>.bin` and `<exportId>.bin.tmp` under `<cacheDir>/exports/pending/`. */
    fun deletePendingExportFile(cacheDir: File?, exportId: String?) {
        if (cacheDir == null || !isValidExportId(exportId)) return
        val id = exportId!!
        runCatching { pendingExportTempFile(cacheDir, id).delete() }
        runCatching { pendingExportFile(cacheDir, id).delete() }
    }

    /**
     * Atomically writes a share-fallback file to `<cacheDir>/exports/share/<exportId>/<safeName>`
     * so the Android share sheet shows [fileName] while concurrent same-name exports stay isolated.
     */
    fun stageCacheExportFile(
        cacheDir: File,
        fileName: String,
        bytes: ByteArray,
        exportId: String = generateExportId(),
    ): File {
        require(isValidExportId(exportId)) { "Invalid share export ID" }
        val shareSessionDir = File(shareExportDir(cacheDir), exportId)
        if (!shareSessionDir.exists()) {
            shareSessionDir.mkdirs()
        }
        val safeName = sanitizeExportFileName(fileName)
        val tempFile = File(shareSessionDir, "$safeName.tmp")
        val target = File(shareSessionDir, safeName)
        try {
            tempFile.outputStream().use { out ->
                writeBytesToStream(bytes, out)
            }
            return atomicReplaceFile(tempFile, target)
        } catch (err: Throwable) {
            tempFile.delete()
            throw err
        }
    }

    /**
     * Moves (or copies if across filesystems) an already-staged pending file into
     * `<cacheDir>/exports/share/<exportId>/<safeName>` without re-decoding the payload.
     */
    fun movePendingToShareExportFile(
        cacheDir: File,
        pendingFile: File,
        fileName: String,
        exportId: String = generateExportId(),
    ): File {
        require(isValidExportId(exportId)) { "Invalid share export ID" }
        require(pendingFile.isFile) { "Staged export file is missing" }
        val shareSessionDir = File(shareExportDir(cacheDir), exportId)
        if (!shareSessionDir.exists()) {
            shareSessionDir.mkdirs()
        }
        val safeName = sanitizeExportFileName(fileName)
        val target = File(shareSessionDir, safeName)
        if (pendingFile.renameTo(target)) {
            target.setLastModified(System.currentTimeMillis())
            return target
        }
        val tempFile = File(shareSessionDir, "$safeName.tmp")
        try {
            pendingFile.inputStream().use { input ->
                tempFile.outputStream().use { output ->
                    copyStreamWithLimit(input, output, maxBytes = -1L)
                }
            }
            val replaced = atomicReplaceFile(tempFile, target)
            pendingFile.delete()
            return replaced
        } catch (err: Throwable) {
            tempFile.delete()
            throw err
        }
    }

    /**
     * Cleans expired inactive pending files and expired/over-budget share directories under
     * `<cacheDir>/exports/`. Safe to run on plugin load, before new exports, and on destroy.
     */
    fun cleanupStaleExportFiles(
        cacheDir: File?,
        activePendingExportIds: Set<String> = emptySet(),
        nowMs: Long = System.currentTimeMillis(),
        pendingTtlMs: Long = PENDING_EXPORT_TTL_MS,
        shareTtlMs: Long = SHARE_EXPORT_TTL_MS,
        shareMaxBytes: Long = SHARE_CACHE_MAX_BYTES,
    ) {
        if (cacheDir == null) return
        val root = exportRootDir(cacheDir)
        if (!root.exists()) return

        // 1. Clean expired inactive files in exports/pending/
        val pendingDir = pendingExportDir(cacheDir)
        pendingDir.listFiles()?.forEach { child ->
            val exportId = extractPendingExportId(child.name)
            if (exportId != null && exportId in activePendingExportIds) {
                return@forEach
            }
            val ageMs = nowMs - child.lastModified()
            if (ageMs >= pendingTtlMs) {
                child.deleteRecursively()
            }
        }

        // 2. Clean expired entries in exports/share/, then enforce total share size budget (oldest first)
        val shareDir = shareExportDir(cacheDir)
        val survivingShares = mutableListOf<Pair<File, Long>>()
        shareDir.listFiles()?.forEach { child ->
            val mtime = newestModifiedTime(child)
            val ageMs = nowMs - mtime
            if (ageMs >= shareTtlMs) {
                child.deleteRecursively()
            } else {
                survivingShares.add(child to mtime)
            }
        }
        if (shareMaxBytes >= 0L && survivingShares.isNotEmpty()) {
            survivingShares.sortBy { it.second } // oldest first
            var totalBytes = survivingShares.sumOf { entrySizeBytes(it.first) }
            for ((entry, _) in survivingShares) {
                if (totalBytes <= shareMaxBytes) break
                val size = entrySizeBytes(entry)
                if (entry.deleteRecursively()) {
                    totalBytes = (totalBytes - size).coerceAtLeast(0L)
                }
            }
        }

        // 3. Clean legacy loose files placed directly inside exports/ by older versions
        root.listFiles()?.forEach { child ->
            if (child.name == PENDING_EXPORT_SUBDIR || child.name == SHARE_EXPORT_SUBDIR) {
                return@forEach
            }
            val ageMs = nowMs - newestModifiedTime(child)
            if (ageMs >= shareTtlMs) {
                child.deleteRecursively()
            }
        }
    }

    /**
     * Coordinated cleanup invoked during `clearNativeCache`: removes all non-active pending files
     * and expired share files, while preserving currently active pending exports and share files
     * within [shareProtectionWindowMs] (default 15 minutes) so external apps reading via FileProvider
     * are never truncated.
     */
    fun cleanExportCacheForNativeClear(
        cacheDir: File?,
        activePendingExportIds: Set<String> = emptySet(),
        nowMs: Long = System.currentTimeMillis(),
        shareProtectionWindowMs: Long = SHARE_PROTECTION_WINDOW_MS,
    ) {
        if (cacheDir == null) return
        val root = exportRootDir(cacheDir)
        if (!root.exists()) return

        val pendingDir = pendingExportDir(cacheDir)
        pendingDir.listFiles()?.forEach { child ->
            val exportId = extractPendingExportId(child.name)
            if (exportId != null && exportId in activePendingExportIds) {
                return@forEach
            }
            child.deleteRecursively()
        }

        val shareDir = shareExportDir(cacheDir)
        shareDir.listFiles()?.forEach { child ->
            val ageMs = nowMs - newestModifiedTime(child)
            if (ageMs >= shareProtectionWindowMs) {
                child.deleteRecursively()
            }
        }

        root.listFiles()?.forEach { child ->
            if (child.name == PENDING_EXPORT_SUBDIR || child.name == SHARE_EXPORT_SUBDIR) {
                return@forEach
            }
            val ageMs = nowMs - newestModifiedTime(child)
            if (ageMs >= shareProtectionWindowMs) {
                child.deleteRecursively()
            }
        }
    }

    private fun extractPendingExportId(fileName: String): String? {
        return when {
            fileName.endsWith(".bin.tmp") -> fileName.removeSuffix(".bin.tmp")
            fileName.endsWith(".bin") -> fileName.removeSuffix(".bin")
            else -> null
        }?.takeIf { isValidExportId(it) }
    }

    private fun newestModifiedTime(entry: File): Long {
        var newest = entry.lastModified()
        if (entry.isDirectory) {
            entry.listFiles()?.forEach { child ->
                val childTime = newestModifiedTime(child)
                if (childTime > newest) {
                    newest = childTime
                }
            }
        }
        return newest
    }

    private fun entrySizeBytes(entry: File): Long {
        if (!entry.exists()) return 0L
        if (!entry.isDirectory) return entry.length()
        var total = 0L
        entry.listFiles()?.forEach { child ->
            total += entrySizeBytes(child)
        }
        return total
    }

    class PayloadTooLargeException(
        val actualBytes: Long,
        val maxBytes: Long,
    ) : IllegalArgumentException("Export payload ($actualBytes bytes) exceeds limit ($maxBytes bytes)")
}
