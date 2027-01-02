package top.izuna.foliamajor.android.local

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.util.Log
import androidx.core.graphics.scale
import org.json.JSONObject
import top.izuna.foliamajor.android.DEFAULT_SDK_INT_PROVIDER
import top.izuna.foliamajor.android.FoliaBridgeWebViewClient
import top.izuna.foliamajor.android.LocalInterceptResponse
import top.izuna.foliamajor.android.SdkIntProvider
import top.izuna.foliamajor.android.isAtLeastSdk
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.File
import java.io.FileInputStream
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.locks.ReentrantReadWriteLock

private const val TAG = "FoliaLocalCoverStore"
private const val THUMBNAIL_QUALITY = 82

private data class OpenedCoverTarget(
    val mimeType: String,
    val length: Long,
    val stream: FileInputStream?,
    val cacheControl: String,
    val descriptorToEnqueue: StoredLocalCoverDescriptor? = null,
)

data class ParsedLocalCoverAssetId(
    val assetId: String,
    val digest: String,
)

data class StoredLocalCoverDescriptor(
    val id: String,
    val digest: String,
    val mimeType: String,
    val size: Long,
    val updatedAt: Long,
    val dataFile: File,
    val metaFile: File,
)

data class LocalCoverThumbnailResult(
    val bytes: ByteArray,
    val mimeType: String = "image/webp",
)

private data class ThumbnailSourceSnapshot(
    val clearEpoch: Long,
    val digestVersion: Long,
    val updatedAt: Long,
    val size: Long,
)

private class DirectoryLockState(stripeCount: Int) {
    val directoryLock = ReentrantReadWriteLock()
    private val digestStripes = Array(stripeCount) { ReentrantReadWriteLock() }

    fun digestStripe(digest: String): ReentrantReadWriteLock =
        digestStripes[(digest.hashCode() and Int.MAX_VALUE) % digestStripes.size]

    inline fun <T> withDirectoryReadLock(block: () -> T): T {
        val lock = directoryLock.readLock()
        lock.lock()
        return try {
            block()
        } finally {
            lock.unlock()
        }
    }

    inline fun <T> withDirectoryWriteLock(block: () -> T): T {
        val lock = directoryLock.writeLock()
        lock.lock()
        return try {
            block()
        } finally {
            lock.unlock()
        }
    }

    inline fun <T> withStripeReadLock(digest: String, block: () -> T): T {
        val lock = digestStripe(digest).readLock()
        lock.lock()
        return try {
            block()
        } finally {
            lock.unlock()
        }
    }

    inline fun <T> withStripeWriteLock(digest: String, block: () -> T): T {
        val lock = digestStripe(digest).writeLock()
        lock.lock()
        return try {
            block()
        } finally {
            lock.unlock()
        }
    }

    // Lock acquisition order: directoryLock.readLock() -> digestStripe(digest).{readLock|writeLock}().
    inline fun <T> withDigestReadLock(digest: String, block: () -> T): T =
        withDirectoryReadLock { withStripeReadLock(digest, block) }

    inline fun <T> withDigestWriteLock(digest: String, block: () -> T): T =
        withDirectoryReadLock { withStripeWriteLock(digest, block) }
}

/**
 * Content-addressed local cover binary store on Android backed by app-private `filesDir/local-cover-assets`.
 * Enforces strict `sha256:<64-hex>` IDs, MIME allowlist, canonical path confinement (API 24+),
 * atomic writes, async bounded 512/1024 WebP thumbnail generation with non-blocking original fallback,
 * and `/__folia_cover/` request serving.
 */
class AndroidLocalCoverStore(
    private val rootDir: File,
    private val sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val thumbnailGenerator: ((File, Int) -> LocalCoverThumbnailResult?)? = null,
    private val thumbnailQueueCapacity: Int = DEFAULT_THUMBNAIL_QUEUE_CAPACITY,
    private val fileWriter: (File, ByteArray) -> Unit = ::writeBytesAtomic,
    private val detachedDirDeleter: (File) -> Boolean = { it.deleteRecursively() },
) : Closeable {
    companion object {
        const val LOCAL_COVER_PATH_PREFIX = "/__folia_cover/"
        const val LOCAL_COVER_DIR_NAME = "local-cover-assets"
        const val MAX_COVER_BYTES = 25 * 1024 * 1024

        private const val MAX_CONCURRENT_THUMBNAIL_JOBS = 2
        private const val DEFAULT_THUMBNAIL_QUEUE_CAPACITY = 64
        private const val THUMBNAIL_KEEP_ALIVE_SECONDS = 30L
        private const val MAX_NO_SCALE_CACHE_ENTRIES = 4096
        private const val DIGEST_LOCK_STRIPE_COUNT = 64
        private const val CACHE_CONTROL_IMMUTABLE = "public, max-age=31536000, immutable"
        private const val CACHE_CONTROL_NO_STORE = "no-store"

        val ALLOWED_THUMBNAIL_SIZES: Set<Int> = setOf(512, 1024)
        val ALLOWED_MIME_TYPES: Set<String> = setOf(
            "image/avif",
            "image/bmp",
            "image/gif",
            "image/jpeg",
            "image/png",
            "image/webp",
        )

        private val ASSET_ID_REGEX = Regex("^sha256:([0-9a-f]{64})$")
        private val thumbnailThreadSeq = AtomicInteger(0)
        private val directoryLocks = ConcurrentHashMap<String, DirectoryLockState>()

        fun create(context: Context): AndroidLocalCoverStore = AndroidLocalCoverStore(
            rootDir = File(context.applicationContext.filesDir, LOCAL_COVER_DIR_NAME),
        )

        fun parseAssetId(raw: String?): ParsedLocalCoverAssetId? {
            if (raw.isNullOrEmpty()) return null
            val match = ASSET_ID_REGEX.matchEntire(raw) ?: return null
            return ParsedLocalCoverAssetId(assetId = raw, digest = match.groupValues[1])
        }

        fun normalizeMimeType(raw: String?): String? {
            if (raw.isNullOrBlank()) return null
            val normalized = raw.trim().lowercase(Locale.US)
            return if (normalized in ALLOWED_MIME_TYPES) normalized else null
        }

        fun parseThumbnailSize(raw: String?): Int? {
            if (raw.isNullOrBlank()) return null
            val parsed = raw.trim().toIntOrNull() ?: return null
            return if (parsed in ALLOWED_THUMBNAIL_SIZES) parsed else null
        }

        internal fun decodeAssetIdFromPath(path: String?): ParsedLocalCoverAssetId? {
            if (path == null || !path.startsWith(LOCAL_COVER_PATH_PREFIX)) return null
            val rawSegment = path.substring(LOCAL_COVER_PATH_PREFIX.length)
            if (rawSegment.isEmpty() || rawSegment.contains('/') || rawSegment.contains('\\') || rawSegment.contains("..")) {
                return null
            }
            val decoded = if (rawSegment.contains('%')) {
                decodePercentStrict(rawSegment) ?: return null
            } else {
                rawSegment
            }
            if (decoded.contains('/') || decoded.contains('\\') || decoded.contains("..")) {
                return null
            }
            return parseAssetId(decoded)
        }

        fun isValidLocalCoverPath(path: String?): Boolean =
            decodeAssetIdFromPath(path?.trim()) != null

        fun normalizeLocalCoverPath(path: String?): String? {
            val parsed = decodeAssetIdFromPath(path?.trim()) ?: return null
            return "$LOCAL_COVER_PATH_PREFIX${parsed.assetId}"
        }
    }

    private val closed = AtomicBoolean(false)
    private val thumbnailExecutorRef = AtomicReference<ThreadPoolExecutor?>(null)
    private val inFlightThumbnails = ConcurrentHashMap.newKeySet<String>()
    private val noScaleNeededVersions = ConcurrentHashMap<String, ThumbnailSourceSnapshot>()
    private val clearEpoch = AtomicLong(0L)
    private val digestVersions = ConcurrentHashMap<String, AtomicLong>()
    private val pendingThumbnailTasks = AtomicInteger(0)
    private val thumbnailIdleLock = Object()

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        val executor = thumbnailExecutorRef.getAndSet(null)
        val dropped = executor?.shutdownNow().orEmpty()
        if (dropped.isNotEmpty()) {
            val remaining = pendingThumbnailTasks.addAndGet(-dropped.size)
            if (remaining <= 0) {
                pendingThumbnailTasks.set(0)
                synchronized(thumbnailIdleLock) {
                    thumbnailIdleLock.notifyAll()
                }
            }
        }
        inFlightThumbnails.clear()
        noScaleNeededVersions.clear()
    }

    internal fun awaitPendingThumbnails(timeoutMs: Long = 5_000L): Boolean {
        val deadlineNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        synchronized(thumbnailIdleLock) {
            while (pendingThumbnailTasks.get() > 0) {
                val remainingNanos = deadlineNanos - System.nanoTime()
                if (remainingNanos <= 0L) return false
                val waitMs = remainingNanos / 1_000_000L
                val waitNanos = (remainingNanos % 1_000_000L).toInt()
                thumbnailIdleLock.wait(waitMs, waitNanos)
            }
            return true
        }
    }

    private fun resolveCanonicalRootFile(): File = try {
        rootDir.canonicalFile
    } catch (_: IOException) {
        rootDir.absoluteFile
    }

    private fun resolveCanonicalRootPath(): String = resolveCanonicalRootFile().path

    private fun resolveDirectoryLockState(): DirectoryLockState =
        directoryLocks.computeIfAbsent(resolveCanonicalRootPath()) { DirectoryLockState(DIGEST_LOCK_STRIPE_COUNT) }

    private inline fun <T> withDigestReadLock(digest: String, block: () -> T): T =
        resolveDirectoryLockState().withDigestReadLock(digest, block)

    private inline fun <T> withDigestWriteLock(digest: String, block: () -> T): T =
        resolveDirectoryLockState().withDigestWriteLock(digest, block)

    internal fun activeInFlightThumbnailCountForTesting(): Int = inFlightThumbnails.size
    private fun resolveConfinedFile(fileName: String): File? {
        if (fileName.isEmpty() || fileName.contains('/') || fileName.contains('\\') || fileName.contains("..")) {
            return null
        }
        return try {
            val canonicalRoot = rootDir.canonicalFile
            val candidate = File(canonicalRoot, fileName).canonicalFile
            val rootPath = canonicalRoot.path
            val expectedPrefix = if (rootPath.endsWith(File.separator)) rootPath else "$rootPath${File.separator}"
            if (candidate.path.startsWith(expectedPrefix)) candidate else null
        } catch (_: Exception) {
            null
        }
    }

    private fun dataFileFor(digest: String): File? = resolveConfinedFile("$digest.bin")

    private fun metaFileFor(digest: String): File? = resolveConfinedFile("$digest.json")

    private fun thumbnailFileFor(digest: String, size: Int): File? =
        resolveConfinedFile("$digest.bin.$size.webp")

    fun readDescriptor(assetId: String): StoredLocalCoverDescriptor? {
        val parsed = parseAssetId(assetId) ?: return null
        return withDigestReadLock(parsed.digest) {
            readDescriptorLocked(parsed)
        }
    }

    /**
     * Resolves a strictly validated `/__folia_cover/sha256:<64-hex>` path to a confined read-only
     * binary image file under `rootDir`, preferring an existing WebP thumbnail of
     * [preferredThumbnailSize] and falling back to the original `dataFile`.
     */
    fun resolveCoverFileForPath(path: String, preferredThumbnailSize: Int = 512): File? {
        val parsed = decodeAssetIdFromPath(path.trim()) ?: return null
        val validThumbSize = preferredThumbnailSize.takeIf { it in ALLOWED_THUMBNAIL_SIZES }
        return withDigestReadLock(parsed.digest) {
            val descriptor = readDescriptorLocked(parsed) ?: return@withDigestReadLock null
            if (validThumbSize != null) {
                val thumbFile = thumbnailFileFor(descriptor.digest, validThumbSize)
                if (thumbFile != null && thumbFile.isFile && thumbFile.length() > 0L) {
                    return@withDigestReadLock thumbFile
                }
            }
            val dataFile = descriptor.dataFile
            if (dataFile.isFile && dataFile.length() > 0L) dataFile else null
        }
    }

    private fun readDescriptorLocked(parsed: ParsedLocalCoverAssetId): StoredLocalCoverDescriptor? {
        val dataFile = dataFileFor(parsed.digest) ?: return null
        val metaFile = metaFileFor(parsed.digest) ?: return null
        if (!dataFile.isFile || !metaFile.isFile) return null
        return try {
            val rawJson = metaFile.readText(StandardCharsets.UTF_8)
            val json = JSONObject(rawJson)
            val storedId = json.optString("id", "")
            val mimeType = normalizeMimeType(json.optString("mimeType", "")) ?: return null
            val storedSize = json.optLong("size", -1L)
            val actualSize = dataFile.length()
            if (storedId != parsed.assetId || storedSize <= 0L || actualSize != storedSize) {
                return null
            }
            StoredLocalCoverDescriptor(
                id = parsed.assetId,
                digest = parsed.digest,
                mimeType = mimeType,
                size = actualSize,
                updatedAt = json.optLong("updatedAt", 0L),
                dataFile = dataFile,
                metaFile = metaFile,
            )
        } catch (_: Exception) {
            null
        }
    }

    fun has(assetId: String): Boolean = readDescriptor(assetId) != null

    fun write(assetId: String, bytes: ByteArray, mimeType: String): StoredLocalCoverDescriptor {
        val parsed = parseAssetId(assetId)
            ?: throw IllegalArgumentException("Invalid local cover asset id")
        val normalizedMimeType = normalizeMimeType(mimeType)
            ?: throw IllegalArgumentException("Unsupported local cover MIME type")
        if (bytes.isEmpty()) {
            throw IllegalArgumentException("Cannot persist an empty local cover asset")
        }
        if (bytes.size > MAX_COVER_BYTES) {
            throw IllegalArgumentException("Local cover asset exceeds maximum allowed size")
        }
        val lockState = resolveDirectoryLockState()
        return lockState.withDirectoryReadLock {
            val canonicalRoot = resolveCanonicalRootFile()
            if (!canonicalRoot.exists() && !canonicalRoot.mkdirs() && !canonicalRoot.exists()) {
                throw IllegalStateException("Failed to create local cover store directory")
            }
            val dataFile = dataFileFor(parsed.digest)
                ?: throw IllegalStateException("Failed to resolve confined cover data path")
            val metaFile = metaFileFor(parsed.digest)
                ?: throw IllegalStateException("Failed to resolve confined cover metadata path")

            val nonce = UUID.randomUUID().toString()
            val tempData = resolveConfinedFile("${parsed.digest}.bin.$nonce.tmp")
                ?: throw IllegalStateException("Failed to resolve temporary cover data path")
            val tempMeta = resolveConfinedFile("${parsed.digest}.json.$nonce.tmp")
                ?: throw IllegalStateException("Failed to resolve temporary cover metadata path")
            val now = clockMs()
            val descriptorJson = JSONObject().apply {
                put("id", parsed.assetId)
                put("mimeType", normalizedMimeType)
                put("size", bytes.size.toLong())
                put("updatedAt", now)
            }.toString()

            try {
                fileWriter(tempData, bytes)
                fileWriter(tempMeta, descriptorJson.toByteArray(StandardCharsets.UTF_8))
                lockState.withStripeWriteLock(parsed.digest) {
                    commitPreparedCoverLocked(parsed.digest, tempData, tempMeta, dataFile, metaFile)
                }
            } finally {
                if (tempData.exists()) tempData.delete()
                if (tempMeta.exists()) tempMeta.delete()
            }

            StoredLocalCoverDescriptor(
                id = parsed.assetId,
                digest = parsed.digest,
                mimeType = normalizedMimeType,
                size = bytes.size.toLong(),
                updatedAt = now,
                dataFile = dataFile,
                metaFile = metaFile,
            )
        }
    }

    private fun commitPreparedCoverLocked(
        digest: String,
        tempData: File,
        tempMeta: File,
        dataFile: File,
        metaFile: File,
    ) {
        bumpDigestVersion(digest)
        for (thumbSize in ALLOWED_THUMBNAIL_SIZES) {
            thumbnailFileFor(digest, thumbSize)?.delete()
        }
        replaceFile(tempData, dataFile)
        replaceFile(tempMeta, metaFile)
    }

    fun remove(assetId: String): Boolean {
        val parsed = parseAssetId(assetId) ?: return false
        return withDigestWriteLock(parsed.digest) {
            removeLocked(parsed)
        }
    }

    private fun removeLocked(parsed: ParsedLocalCoverAssetId): Boolean {
        bumpDigestVersion(parsed.digest)
        dataFileFor(parsed.digest)?.delete()
        metaFileFor(parsed.digest)?.delete()
        for (thumbSize in ALLOWED_THUMBNAIL_SIZES) {
            thumbnailFileFor(parsed.digest, thumbSize)?.delete()
        }
        return true
    }

    fun removeMany(assetIds: Collection<String>): Int {
        val uniqueValidParsed = LinkedHashMap<String, ParsedLocalCoverAssetId>()
        for (rawId in assetIds) {
            val parsed = parseAssetId(rawId)
            if (parsed != null && !uniqueValidParsed.containsKey(parsed.assetId)) {
                uniqueValidParsed[parsed.assetId] = parsed
            }
        }
        if (uniqueValidParsed.isEmpty()) return 0
        var removedCount = 0
        for (parsed in uniqueValidParsed.values) {
            val removed = withDigestWriteLock(parsed.digest) {
                removeLocked(parsed)
            }
            if (removed) {
                removedCount += 1
            }
        }
        return removedCount
    }

    fun clear(): Boolean {
        var trashDir: File? = null
        val clearedInLock = resolveDirectoryLockState().withDirectoryWriteLock {
            clearEpoch.incrementAndGet()
            digestVersions.clear()
            noScaleNeededVersions.clear()
            val canonicalRoot = resolveCanonicalRootFile()
            if (!canonicalRoot.exists()) return@withDirectoryWriteLock true
            val parentDir = canonicalRoot.parentFile
            if (parentDir != null) {
                val candidateTrash = File(parentDir, "${canonicalRoot.name}.clearing-${UUID.randomUUID()}")
                if (canonicalRoot.renameTo(candidateTrash)) {
                    trashDir = candidateTrash
                    return@withDirectoryWriteLock true
                }
            }
            val deleted = canonicalRoot.deleteRecursively()
            deleted || !canonicalRoot.exists()
        }
        val detachedDir = trashDir ?: return clearedInLock
        val deleted = detachedDirDeleter(detachedDir)
        return deleted || !detachedDir.exists()
    }

    internal fun handleRequest(
        path: String?,
        method: String?,
        encodedQuery: String?,
        requestHeaders: Map<String, String>?,
    ): LocalInterceptResponse {
        val corsOrigin = resolveCorsOrigin(requestHeaders)
        val upperMethod = method?.trim()?.uppercase(Locale.US) ?: "GET"

        if (upperMethod == "OPTIONS") {
            return LocalInterceptResponse(
                mimeType = "text/plain",
                encoding = "utf-8",
                statusCode = 204,
                reasonPhrase = "No Content",
                headers = mapOf(
                    "Access-Control-Allow-Origin" to corsOrigin,
                    "Access-Control-Allow-Credentials" to "true",
                    "Access-Control-Allow-Methods" to "GET, HEAD, OPTIONS",
                    "Access-Control-Allow-Headers" to "Accept, Content-Type",
                    "Access-Control-Max-Age" to "3600",
                    "Vary" to "Origin",
                ),
                body = ByteArray(0),
            )
        }

        val isHead = upperMethod == "HEAD"
        if (!isHead && upperMethod != "GET") {
            return LocalInterceptResponse(
                mimeType = "text/plain",
                encoding = "utf-8",
                statusCode = 405,
                reasonPhrase = "Method Not Allowed",
                headers = mapOf(
                    "Allow" to "GET, HEAD, OPTIONS",
                    "Cache-Control" to "no-store",
                    "X-Content-Type-Options" to "nosniff",
                    "Access-Control-Allow-Origin" to corsOrigin,
                    "Access-Control-Allow-Credentials" to "true",
                ),
                body = ByteArray(0),
            )
        }

        val parsedId = decodeAssetIdFromPath(path) ?: return LocalInterceptResponse(
            mimeType = "text/plain",
            encoding = "utf-8",
            statusCode = 400,
            reasonPhrase = "Bad Request",
            headers = mapOf(
                "Cache-Control" to "no-store",
                "X-Content-Type-Options" to "nosniff",
                "Access-Control-Allow-Origin" to corsOrigin,
                "Access-Control-Allow-Credentials" to "true",
            ),
            body = "Bad request".toByteArray(StandardCharsets.UTF_8),
        )

        val requestedSize = parseThumbnailSize(FoliaBridgeWebViewClient.extractEncodedQueryParam(encodedQuery, "size"))
        val opened = withDigestReadLock(parsedId.digest) {
            val descriptor = readDescriptorLocked(parsedId) ?: return@withDigestReadLock null
            openResponseTargetLocked(descriptor, requestedSize, isHead)
        } ?: return buildNotFoundResponse(corsOrigin)

        if (requestedSize != null && opened.descriptorToEnqueue != null) {
            enqueueThumbnailGeneration(opened.descriptorToEnqueue, requestedSize)
        }

        val headers = LinkedHashMap<String, String>().apply {
            put("Cache-Control", opened.cacheControl)
            put("Content-Type", opened.mimeType)
            put("Content-Length", opened.length.toString())
            put("X-Content-Type-Options", "nosniff")
            put("Access-Control-Allow-Origin", corsOrigin)
            put("Access-Control-Allow-Credentials", "true")
            put("Cross-Origin-Resource-Policy", "cross-origin")
            put("Vary", "Origin")
        }

        return LocalInterceptResponse(
            mimeType = opened.mimeType,
            encoding = null,
            statusCode = 200,
            reasonPhrase = "OK",
            headers = headers,
            body = ByteArray(0),
            stream = opened.stream,
        )
    }

    private fun openResponseTargetLocked(
        descriptor: StoredLocalCoverDescriptor,
        requestedSize: Int?,
        isHead: Boolean,
    ): OpenedCoverTarget? {
        if (requestedSize != null) {
            val thumbFile = thumbnailFileFor(descriptor.digest, requestedSize)
            if (thumbFile != null) {
                openSingleFileLocked(
                    targetFile = thumbFile,
                    mimeType = "image/webp",
                    isHead = isHead,
                    cacheControl = CACHE_CONTROL_IMMUTABLE,
                )?.let { return it }
            }
            val noScaleNeeded = isNoScaleNeeded(descriptor, requestedSize)
            val cacheControl = if (noScaleNeeded) CACHE_CONTROL_IMMUTABLE else CACHE_CONTROL_NO_STORE
            val descriptorToEnqueue = if (noScaleNeeded) null else descriptor
            return openSingleFileLocked(
                targetFile = descriptor.dataFile,
                mimeType = descriptor.mimeType,
                isHead = isHead,
                cacheControl = cacheControl,
                descriptorToEnqueue = descriptorToEnqueue,
            )
        }
        return openSingleFileLocked(
            targetFile = descriptor.dataFile,
            mimeType = descriptor.mimeType,
            isHead = isHead,
            cacheControl = CACHE_CONTROL_IMMUTABLE,
        )
    }

    private fun openSingleFileLocked(
        targetFile: File,
        mimeType: String,
        isHead: Boolean,
        cacheControl: String,
        descriptorToEnqueue: StoredLocalCoverDescriptor? = null,
    ): OpenedCoverTarget? {
        val targetLength = targetFile.length()
        if (!targetFile.isFile || targetLength <= 0L) {
            return null
        }
        if (isHead) {
            return OpenedCoverTarget(
                mimeType = mimeType,
                length = targetLength,
                stream = null,
                cacheControl = cacheControl,
                descriptorToEnqueue = descriptorToEnqueue,
            )
        }
        return try {
            OpenedCoverTarget(
                mimeType = mimeType,
                length = targetLength,
                stream = FileInputStream(targetFile),
                cacheControl = cacheControl,
                descriptorToEnqueue = descriptorToEnqueue,
            )
        } catch (_: FileNotFoundException) {
            null
        }
    }

    private fun thumbnailTaskKey(digest: String, requestedSize: Int): String =
        "${resolveCanonicalRootPath()}:$digest:$requestedSize"

    private fun currentDigestVersion(digest: String): Long =
        digestVersions[digest]?.get() ?: 0L

    private fun snapshotOf(descriptor: StoredLocalCoverDescriptor): ThumbnailSourceSnapshot =
        ThumbnailSourceSnapshot(
            clearEpoch = clearEpoch.get(),
            digestVersion = currentDigestVersion(descriptor.digest),
            updatedAt = descriptor.updatedAt,
            size = descriptor.size,
        )

    private fun isNoScaleNeeded(descriptor: StoredLocalCoverDescriptor, requestedSize: Int): Boolean {
        val taskKey = thumbnailTaskKey(descriptor.digest, requestedSize)
        val cached = noScaleNeededVersions[taskKey] ?: return false
        return cached == snapshotOf(descriptor)
    }

    private fun markNoScaleNeeded(taskKey: String, snapshot: ThumbnailSourceSnapshot) {
        if (noScaleNeededVersions.size >= MAX_NO_SCALE_CACHE_ENTRIES) {
            noScaleNeededVersions.clear()
        }
        noScaleNeededVersions[taskKey] = snapshot
    }

    private fun bumpDigestVersion(digest: String) {
        digestVersions.computeIfAbsent(digest) { AtomicLong(0L) }.incrementAndGet()
        for (thumbSize in ALLOWED_THUMBNAIL_SIZES) {
            noScaleNeededVersions.remove(thumbnailTaskKey(digest, thumbSize))
        }
    }

    private fun isSnapshotStillCurrentLocked(
        descriptor: StoredLocalCoverDescriptor,
        expected: ThumbnailSourceSnapshot,
    ): Boolean {
        if (closed.get()) return false
        if (clearEpoch.get() != expected.clearEpoch) return false
        if (currentDigestVersion(descriptor.digest) != expected.digestVersion) return false
        val current = readDescriptorLocked(ParsedLocalCoverAssetId(descriptor.id, descriptor.digest)) ?: return false
        return current.updatedAt == expected.updatedAt && current.size == expected.size
    }

    private fun createThumbnailExecutor(): ThreadPoolExecutor {
        val capacity = maxOf(1, thumbnailQueueCapacity)
        val lowPriority = maxOf(Thread.MIN_PRIORITY, Thread.NORM_PRIORITY - 2)
        return ThreadPoolExecutor(
            MAX_CONCURRENT_THUMBNAIL_JOBS,
            MAX_CONCURRENT_THUMBNAIL_JOBS,
            THUMBNAIL_KEEP_ALIVE_SECONDS,
            TimeUnit.SECONDS,
            LinkedBlockingQueue(capacity),
            ThreadFactory { runnable ->
                Thread(runnable, "folia-local-cover-thumb-${thumbnailThreadSeq.incrementAndGet()}").apply {
                    isDaemon = true
                    priority = lowPriority
                }
            },
        ).apply {
            allowCoreThreadTimeOut(true)
        }
    }

    private fun getOrCreateThumbnailExecutor(): ThreadPoolExecutor? {
        if (closed.get()) return null
        thumbnailExecutorRef.get()?.let { return it }
        val created = createThumbnailExecutor()
        return if (thumbnailExecutorRef.compareAndSet(null, created)) {
            if (closed.get()) {
                if (thumbnailExecutorRef.compareAndSet(created, null)) {
                    created.shutdownNow()
                }
                null
            } else {
                created
            }
        } else {
            created.shutdownNow()
            thumbnailExecutorRef.get()
        }
    }

    private fun enqueueThumbnailGeneration(descriptor: StoredLocalCoverDescriptor, requestedSize: Int) {
        if (closed.get()) return
        val executor = getOrCreateThumbnailExecutor() ?: return
        val taskKey = thumbnailTaskKey(descriptor.digest, requestedSize)
        if (!inFlightThumbnails.add(taskKey)) return

        val expectedSnapshot = snapshotOf(descriptor)
        pendingThumbnailTasks.incrementAndGet()
        try {
            executor.execute {
                try {
                    generateAndPersistThumbnail(descriptor, requestedSize, taskKey, expectedSnapshot)
                } finally {
                    inFlightThumbnails.remove(taskKey)
                    if (pendingThumbnailTasks.decrementAndGet() <= 0) {
                        synchronized(thumbnailIdleLock) {
                            thumbnailIdleLock.notifyAll()
                        }
                    }
                }
            }
        } catch (err: RejectedExecutionException) {
            inFlightThumbnails.remove(taskKey)
            if (pendingThumbnailTasks.decrementAndGet() <= 0) {
                synchronized(thumbnailIdleLock) {
                    thumbnailIdleLock.notifyAll()
                }
            }
            Log.d(TAG, "[AndroidLocalCoverStore] Thumbnail warm-up skipped (${err.javaClass.simpleName})")
        }
    }

    private fun generateAndPersistThumbnail(
        descriptor: StoredLocalCoverDescriptor,
        requestedSize: Int,
        taskKey: String,
        expectedSnapshot: ThumbnailSourceSnapshot,
    ) {
        val thumbFile = thumbnailFileFor(descriptor.digest, requestedSize) ?: return
        val shouldSkip = withDigestReadLock(descriptor.digest) {
            !isSnapshotStillCurrentLocked(descriptor, expectedSnapshot) ||
                (thumbFile.isFile && thumbFile.length() > 0L)
        }
        if (shouldSkip) return

        try {
            val generated = if (thumbnailGenerator != null) {
                thumbnailGenerator.invoke(descriptor.dataFile, requestedSize)
            } else {
                generateDefaultWebpThumbnail(descriptor.dataFile, requestedSize, sdkIntProvider)
            }
            if (generated == null) {
                withDigestWriteLock(descriptor.digest) {
                    if (isSnapshotStillCurrentLocked(descriptor, expectedSnapshot)) {
                        markNoScaleNeeded(taskKey, expectedSnapshot)
                    }
                }
                return
            }
            if (generated.bytes.isEmpty()) return

            persistThumbnailIfCurrent(descriptor, requestedSize, thumbFile, generated.bytes, expectedSnapshot)
        } catch (err: Exception) {
            Log.w(TAG, "[AndroidLocalCoverStore] Thumbnail generation failed (${err.javaClass.simpleName})")
        }
    }

    private fun persistThumbnailIfCurrent(
        descriptor: StoredLocalCoverDescriptor,
        requestedSize: Int,
        thumbFile: File,
        bytes: ByteArray,
        expectedSnapshot: ThumbnailSourceSnapshot,
    ) {
        val lockState = resolveDirectoryLockState()
        lockState.withDirectoryReadLock {
            val stillCurrentBeforeWrite = lockState.withStripeReadLock(descriptor.digest) {
                isSnapshotStillCurrentLocked(descriptor, expectedSnapshot)
            }
            if (!stillCurrentBeforeWrite) {
                return@withDirectoryReadLock
            }
            val nonce = UUID.randomUUID().toString()
            val tempThumb = resolveConfinedFile("${descriptor.digest}.bin.$requestedSize.webp.$nonce.tmp")
                ?: return@withDirectoryReadLock
            try {
                fileWriter(tempThumb, bytes)
                lockState.withStripeWriteLock(descriptor.digest) {
                    if (!isSnapshotStillCurrentLocked(descriptor, expectedSnapshot)) {
                        return@withStripeWriteLock
                    }
                    replaceFile(tempThumb, thumbFile)
                }
            } finally {
                if (tempThumb.exists()) tempThumb.delete()
            }
        }
    }
}

private fun decodePercentStrict(encoded: String): String? {
    val out = ByteArrayOutputStream(encoded.length)
    var i = 0
    while (i < encoded.length) {
        val ch = encoded[i]
        if (ch == '%') {
            if (i + 2 >= encoded.length) return null
            val hi = Character.digit(encoded[i + 1], 16)
            val lo = Character.digit(encoded[i + 2], 16)
            if (hi < 0 || lo < 0) return null
            out.write((hi shl 4) or lo)
            i += 3
        } else {
            val bytes = ch.toString().toByteArray(StandardCharsets.UTF_8)
            out.write(bytes)
            i += 1
        }
    }
    return String(out.toByteArray(), StandardCharsets.UTF_8)
}

private fun findHeaderIgnoreCase(headers: Map<String, String>?, name: String): String? =
    headers?.entries?.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value

private fun resolveCorsOrigin(headers: Map<String, String>?): String {
    val origin = findHeaderIgnoreCase(headers, "Origin")?.trim().orEmpty()
    return if (origin == "https://localhost" || origin == "http://localhost" || origin == "https://127.0.0.1") {
        origin
    } else {
        "https://localhost"
    }
}

private fun buildNotFoundResponse(corsOrigin: String): LocalInterceptResponse = LocalInterceptResponse(
    mimeType = "text/plain",
    encoding = "utf-8",
    statusCode = 404,
    reasonPhrase = "Not Found",
    headers = mapOf(
        "Cache-Control" to "no-store",
        "X-Content-Type-Options" to "nosniff",
        "Access-Control-Allow-Origin" to corsOrigin,
        "Access-Control-Allow-Credentials" to "true",
    ),
    body = "Not found".toByteArray(StandardCharsets.UTF_8),
)

private fun generateDefaultWebpThumbnail(
    sourceFile: File,
    requestedSize: Int,
    sdkIntProvider: SdkIntProvider,
): LocalCoverThumbnailResult? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(sourceFile.absolutePath, bounds)
    val srcWidth = bounds.outWidth
    val srcHeight = bounds.outHeight
    if (srcWidth <= 0 || srcHeight <= 0) return null
    val maxDim = maxOf(srcWidth, srcHeight)
    if (maxDim <= requestedSize) {
        // Original is already within the requested box; serve original without upscaling.
        return null
    }

    var sampleSize = 1
    while ((maxDim / (sampleSize * 2)) >= requestedSize) {
        sampleSize *= 2
    }
    val decodeOptions = BitmapFactory.Options().apply {
        inSampleSize = sampleSize
        inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val decoded = BitmapFactory.decodeFile(sourceFile.absolutePath, decodeOptions) ?: return null
    var scaled: Bitmap? = null
    return try {
        val decodedMax = maxOf(decoded.width, decoded.height)
        if (decodedMax <= 0) return null
        val scale = requestedSize.toFloat() / decodedMax.toFloat()
        val targetBitmap = if (scale < 1f) {
            val targetWidth = maxOf(1, Math.round(decoded.width * scale))
            val targetHeight = maxOf(1, Math.round(decoded.height * scale))
            decoded.scale(targetWidth, targetHeight).also {
                if (it !== decoded) scaled = it
            }
        } else {
            decoded
        }
        val output = ByteArrayOutputStream()
        val format = resolveWebpCompressFormat(sdkIntProvider)
        if (!targetBitmap.compress(format, THUMBNAIL_QUALITY, output)) {
            return null
        }
        val encoded = output.toByteArray()
        if (encoded.isEmpty()) null else LocalCoverThumbnailResult(encoded, "image/webp")
    } finally {
        scaled?.recycle()
        decoded.recycle()
    }
}

private fun resolveWebpCompressFormat(sdkIntProvider: SdkIntProvider): Bitmap.CompressFormat =
    if (isAtLeastSdk(Build.VERSION_CODES.R, sdkIntProvider)) {
        Bitmap.CompressFormat.WEBP_LOSSY
    } else {
        @Suppress("DEPRECATION")
        Bitmap.CompressFormat.WEBP
    }

private fun writeBytesAtomic(target: File, bytes: ByteArray) {
    FileOutputStream(target).use { out ->
        out.write(bytes)
        out.fd.sync()
    }
}

private fun replaceFile(temp: File, target: File) {
    if (temp.renameTo(target)) return
    if (target.exists()) {
        target.delete()
    }
    check(temp.renameTo(target)) { "Failed to move temporary cover file into place" }
}
