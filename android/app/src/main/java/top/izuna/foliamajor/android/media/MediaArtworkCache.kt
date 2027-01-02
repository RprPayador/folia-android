package top.izuna.foliamajor.android.media

import top.izuna.foliamajor.android.FoliaNativeLogger
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.lang.ref.WeakReference
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger

/**
 * 受控本地封面磁盘缓存，隔离存放于 `cacheDir/media_artwork/`，供 `FileProvider` 以 `content://` URI
 * 向已授权的 `MediaBrowserServiceCompat` 客户端（SystemUI / Android Auto / Bluetooth）提供专辑封面。
 */
internal class MediaArtworkCache(
    private val rootCacheDir: File,
    private val maxTotalBytes: Long = DEFAULT_MAX_TOTAL_BYTES,
    private val maxEntries: Int = DEFAULT_MAX_ENTRIES,
    private val touchThrottleMs: Long = DEFAULT_TOUCH_THROTTLE_MS,
    private val nowWallMs: () -> Long = { System.currentTimeMillis() },
    private val logger: FoliaNativeLogger = FoliaNativeLogger.NOOP,
) {
    private val lock: Any = directoryLockFor(rootCacheDir, logger)
    internal val lruEvictionScanCount = AtomicInteger(0)
    internal val lastModifiedTouchCount = AtomicInteger(0)

    internal val artworkDir: File
        get() = File(rootCacheDir, ARTWORK_CACHE_SUBDIR)

    /**
     * 解码并受控落盘 `data:image/...` 内联封面，遵守 `MAX_INLINE_ARTWORK_BYTES` 限制与 LRU 清理，
     * 返回稳定的 `artwork-cache://<filename>` 持久化键。
     */
    fun storeInlineDataUrl(dataUrl: String?): String? {
        val bytes = MediaPlaybackService.decodeInlineArtworkDataUrl(dataUrl) ?: return null
        val ext = resolveExtensionFromDataUrl(dataUrl) ?: "jpg"
        val fileName = buildInlineCacheFileName(bytes, ext)
        return if (writeBytesAtomically(fileName, bytes)) {
            "$CACHE_KEY_PREFIX$fileName"
        } else {
            null
        }
    }

    /**
     * 将已通过白名单校验与体积上限校验的远程封面字节落盘，返回对应的缓存文件。
     */
    fun storeRemoteArtwork(
        url: String,
        bytes: ByteArray,
        contentType: String? = null,
    ): File? {
        if (!MediaPlaybackService.isAllowedArtworkUrl(url)) return null
        if (bytes.isEmpty() || bytes.size > MediaPlaybackService.MAX_ARTWORK_BYTES) return null
        val ext = resolveExtensionFromContentType(contentType) ?: resolveExtensionFromUrl(url) ?: "jpg"
        val fileName = buildRemoteCacheFileName(url, ext)
        return if (writeBytesAtomically(fileName, bytes)) {
            File(artworkDir, fileName)
        } else {
            null
        }
    }

    /**
     * 根据持久化封面键（`artwork-cache://...`）或已缓存的白名单远程 URL 解析本地缓存文件。
     * 严禁返回目录外路径，防止路径穿越。
     */
    fun resolveCachedFile(coverKeyOrUrl: String?): File? {
        val trimmed = coverKeyOrUrl?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        synchronized(lock) {
            val dir = artworkDir
            if (!dir.isDirectory) return null
            if (trimmed.startsWith(CACHE_KEY_PREFIX)) {
                val fileName = trimmed.removePrefix(CACHE_KEY_PREFIX)
                if (!isValidCacheFileName(fileName)) return null
                val candidate = File(dir, fileName)
                return if (candidate.isFile && candidate.length() > 0L && isInsideArtworkDir(dir, candidate)) {
                    touchIfThrottledLocked(candidate)
                    candidate
                } else {
                    null
                }
            }
            if (MediaPlaybackService.isAllowedArtworkUrl(trimmed)) {
                val hash = sha256Hex(trimmed.toByteArray(StandardCharsets.UTF_8))
                for (ext in SUPPORTED_EXTENSIONS) {
                    val candidate = File(dir, "remote_${hash}.$ext")
                    if (candidate.isFile && candidate.length() > 0L && isInsideArtworkDir(dir, candidate)) {
                        touchIfThrottledLocked(candidate)
                        return candidate
                    }
                }
            }
            return null
        }
    }

    private fun touchIfThrottledLocked(file: File) {
        val now = nowWallMs()
        val lastMod = file.lastModified()
        if (lastMod <= 0L || lastMod > now || (now - lastMod) >= touchThrottleMs) {
            file.setLastModified(now)
            lastModifiedTouchCount.incrementAndGet()
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private fun writeBytesAtomically(fileName: String, bytes: ByteArray): Boolean {
        if (!isValidCacheFileName(fileName)) return false
        synchronized(lock) {
            val dir = artworkDir
            if (!dir.exists() && !dir.mkdirs()) return false
            val target = File(dir, fileName)
            if (!isInsideArtworkDir(dir, target)) return false
            if (target.isFile && target.length() == bytes.size.toLong()) {
                touchIfThrottledLocked(target)
                return true
            }
            val temp = File(dir, ".tmp_${fileName}_${System.nanoTime()}")
            return try {
                FileOutputStream(temp).use { out ->
                    out.write(bytes)
                    out.flush()
                }
                if (target.exists() && !target.delete()) {
                    temp.delete()
                    return false
                }
                if (!temp.renameTo(target)) {
                    temp.delete()
                    return false
                }
                target.setLastModified(nowWallMs())
                lastModifiedTouchCount.incrementAndGet()
                evictLruIfNeededLocked(dir)
                true
            } catch (err: Exception) {
                logger.warn("writeBytesAtomically", "Failed to write artwork cache file atomically", err)
                temp.delete()
                false
            }
        }
    }

    private fun evictLruIfNeededLocked(dir: File) {
        lruEvictionScanCount.incrementAndGet()
        val files = dir.listFiles()
            ?.filter { it.isFile && !it.name.startsWith(".tmp_") }
            ?.sortedBy { it.lastModified() }
            ?: return
        var totalBytes = files.sumOf { it.length() }
        var remaining = files.size
        for (file in files) {
            if (remaining <= maxEntries && totalBytes <= maxTotalBytes) break
            val size = file.length()
            if (file.delete()) {
                totalBytes -= size
                remaining -= 1
            }
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private fun isInsideArtworkDir(dir: File, candidate: File): Boolean = try {
        val dirCanonical = dir.canonicalPath
        val fileCanonical = candidate.canonicalPath
        fileCanonical.startsWith(dirCanonical + File.separator)
    } catch (err: Exception) {
        logger.debug("isInsideArtworkDir", "Failed to canonicalize artwork path during containment check", err)
        false
    }

    companion object {
        const val ARTWORK_CACHE_SUBDIR = "media_artwork"
        const val CACHE_KEY_PREFIX = "artwork-cache://"
        const val DEFAULT_MAX_TOTAL_BYTES = 16L * 1024L * 1024L
        const val DEFAULT_MAX_ENTRIES = 64
        const val DEFAULT_TOUCH_THROTTLE_MS = 60_000L

        private val SUPPORTED_EXTENSIONS = listOf("jpg", "png", "webp")
        private val SAFE_CACHE_FILE_NAME = Regex("^(inline|remote)_[0-9a-f]{64}\\.(jpg|png|webp)$")

        private val directoryLocksLock = Any()
        private val directoryLocks = HashMap<String, WeakReference<Any>>()

        private fun canonicalArtworkDirKey(
            cacheDir: File,
            logger: FoliaNativeLogger = FoliaNativeLogger.NOOP,
        ): String {
            val canonicalCacheDir = try {
                cacheDir.canonicalFile
            } catch (err: IOException) {
                logger.debug("canonicalArtworkDirKey", "Failed to canonicalize artwork cache root directory; falling back to absolute path", err)
                cacheDir.absoluteFile
            }
            return File(canonicalCacheDir, ARTWORK_CACHE_SUBDIR).path
        }

        internal fun directoryLockFor(
            cacheDir: File,
            logger: FoliaNativeLogger = FoliaNativeLogger.NOOP,
        ): Any {
            val key = canonicalArtworkDirKey(cacheDir, logger)
            synchronized(directoryLocksLock) {
                val existing = directoryLocks[key]?.get()
                if (existing != null) {
                    return existing
                }
                val iterator = directoryLocks.entries.iterator()
                while (iterator.hasNext()) {
                    if (iterator.next().value.get() == null) {
                        iterator.remove()
                    }
                }
                val created = Any()
                directoryLocks[key] = WeakReference(created)
                return created
            }
        }

        /**
         * 原生缓存清理期间受控清理 `<cacheDir>/media_artwork/`：
         * 持有目录级共享锁，无条件保留不可再生的 `inline_*` 本地内嵌封面、正在原子写入的 `.tmp_*` 临时文件
         * 以及 `protectedFileNames` 指定文件，仅清理可再生的 `remote_*` 远程封面缓存。
         */
        internal fun cleanArtworkCacheForNativeClear(
            cacheDir: File,
            protectedFileNames: Set<String> = emptySet(),
            logger: FoliaNativeLogger = FoliaNativeLogger.NOOP,
        ) {
            val dirLock = directoryLockFor(cacheDir, logger)
            synchronized(dirLock) {
                val dir = File(cacheDir, ARTWORK_CACHE_SUBDIR)
                if (!dir.exists() || !dir.isDirectory) return
                val entries = dir.listFiles() ?: return
                for (entry in entries) {
                    val name = entry.name
                    if (name in protectedFileNames) continue
                    if (name.startsWith("inline_") || name.startsWith(".tmp_")) continue
                    if (entry.isFile && name.startsWith("remote_")) {
                        entry.delete()
                    }
                }
            }
        }

        internal fun isValidCacheKey(key: String?): Boolean {
            if (key.isNullOrBlank() || !key.startsWith(CACHE_KEY_PREFIX)) return false
            return isValidCacheFileName(key.removePrefix(CACHE_KEY_PREFIX))
        }

        internal fun isValidCacheFileName(fileName: String): Boolean =
            SAFE_CACHE_FILE_NAME.matches(fileName)

        internal fun buildInlineCacheKeyFromDataUrl(dataUrl: String?): String? {
            val bytes = MediaPlaybackService.decodeInlineArtworkDataUrl(dataUrl) ?: return null
            val ext = resolveExtensionFromDataUrl(dataUrl) ?: "jpg"
            return "$CACHE_KEY_PREFIX${buildInlineCacheFileName(bytes, ext)}"
        }

        internal fun buildInlineCacheFileName(bytes: ByteArray, ext: String): String {
            val safeExt = if (ext in SUPPORTED_EXTENSIONS) ext else "jpg"
            return "inline_${sha256Hex(bytes)}.$safeExt"
        }

        internal fun buildRemoteCacheFileName(url: String, ext: String): String {
            val safeExt = if (ext in SUPPORTED_EXTENSIONS) ext else "jpg"
            return "remote_${sha256Hex(url.toByteArray(StandardCharsets.UTF_8))}.$safeExt"
        }

        private fun resolveExtensionFromDataUrl(dataUrl: String?): String? {
            val header = dataUrl?.substringBefore(',')?.lowercase(Locale.US) ?: return null
            return when {
                header.contains("image/png") -> "png"
                header.contains("image/webp") -> "webp"
                header.contains("image/jpeg") || header.contains("image/jpg") -> "jpg"
                else -> null
            }
        }

        private fun resolveExtensionFromContentType(contentType: String?): String? {
            val lower = contentType?.lowercase(Locale.US) ?: return null
            return when {
                lower.contains("image/png") -> "png"
                lower.contains("image/webp") -> "webp"
                lower.contains("image/jpeg") || lower.contains("image/jpg") -> "jpg"
                else -> null
            }
        }

        private fun resolveExtensionFromUrl(url: String): String? {
            val path = url.substringBefore('?').substringBefore('#').lowercase(Locale.US)
            return when {
                path.endsWith(".png") -> "png"
                path.endsWith(".webp") -> "webp"
                path.endsWith(".jpg") || path.endsWith(".jpeg") -> "jpg"
                else -> null
            }
        }

        internal fun sha256Hex(bytes: ByteArray): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            val sb = StringBuilder(digest.size * 2)
            for (b in digest) {
                val v = b.toInt() and 0xff
                sb.append(HEX_CHARS[v ushr 4])
                sb.append(HEX_CHARS[v and 0x0f])
            }
            return sb.toString()
        }

        private val HEX_CHARS = charArrayOf(
            '0', '1', '2', '3', '4', '5', '6', '7',
            '8', '9', 'a', 'b', 'c', 'd', 'e', 'f',
        )
    }
}
