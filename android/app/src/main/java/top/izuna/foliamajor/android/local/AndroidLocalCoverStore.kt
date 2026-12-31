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
import java.util.concurrent.locks.ReentrantReadWriteLock

private const val TAG = "FoliaLocalCoverStore"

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

/**
 * Content-addressed local cover binary store on Android backed by app-private `filesDir/local-cover-assets`.
 * Enforces strict `sha256:<64-hex>` IDs, MIME allowlist, canonical path confinement (API 24+),
 * atomic writes, asynchronous low-priority bounded 512/1024 WebP thumbnail generation with fast
 * original fallback on miss, and `/__folia_cover/` request serving.
 */
class AndroidLocalCoverStore(
    private val rootDir: File,
    private val sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val thumbnailGenerator: ((File, Int) -> LocalCoverThumbnailResult?)? = null,
    private val thumbnailQueueCapacity: Int = DEFAULT_THUMBNAIL_QUEUE_CAPACITY,
) : Closeable {
    companion object {
        const val LOCAL_COVER_PATH_PREFIX = "/__folia_cover/"
        const val LOCAL_COVER_DIR_NAME = "local-cover-assets"
        const val MAX_COVER_BYTES = 25 * 1024 * 1024
        const val DEFAULT_THUMBNAIL_QUEUE_CAPACITY = 64

        private const val THUMBNAIL_QUALITY = 82
        private const val MAX_CONCURRENT_THUMBNAIL_JOBS = 2
        private const val THUMBNAIL_THREAD_KEEP_ALIVE_SECONDS = 30L
        private const val THUMBNAIL_THREAD_PRIORITY = Thread.NORM_PRIORITY - 2
        private const val DIGEST_LOCK_STRIPE_COUNT = 64
        private const val MAX_NO_SCALE_CACHE_ENTRIES = 1024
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
        private val directoryLocks = ConcurrentHashMap<String, ReentrantReadWriteLock>()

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
    }

    private data class PendingThumbnailJob(
        val descriptor: StoredLocalCoverDescriptor,
        val requestedSize: Int,
        val thumbFile: File,
        val taskKey: String,
        val snapshotStoreGen: Long,
        val snapshotDigestGen: Long,
    )

    private data class OpenedCoverTarget(
        val mimeType: String,
        val length: Long,
        val stream: FileInputStream?,
        val cacheControl: String,
        val pendingThumbnailJob: PendingThumbnailJob? = null,
    )

    private val closed = AtomicBoolean(false)
    private val executorLock = Any()
    @Volatile
    private var thumbnailExecutor: ThreadPoolExecutor? = null
    private val thumbnailThreadSeq = AtomicInteger(0)
    private val inFlightThumbnailJobs = ConcurrentHashMap<String, Any>()
    private val noScaleThumbnails = ConcurrentHashMap<String, Long>()
    private val storeMutationGeneration = AtomicLong(0L)
    private val digestGenerations = ConcurrentHashMap<String, AtomicLong>()
    private val digestCommitLocks = Array(DIGEST_LOCK_STRIPE_COUNT) { Any() }

    private val canonicalRootPath: String by lazy(LazyThreadSafetyMode.PUBLICATION) {
        try {
            rootDir.canonicalPath
        } catch (_: Exception) {
            rootDir.absolutePath
        }
    }

    private val directoryLock: ReentrantReadWriteLock by lazy(LazyThreadSafetyMode.PUBLICATION) {
        directoryLocks.computeIfAbsent(canonicalRootPath) { ReentrantReadWriteLock() }
    }

    private inline fun <T> withReadLock(block: () -> T): T {
        val lock = directoryLock.readLock()
        lock.lock()
        return try {
            block()
        } finally {
            lock.unlock()
        }
    }

    private inline fun <T> withWriteLock(block: () -> T): T {
        val lock = directoryLock.writeLock()
        lock.lock()
        return try {
            block()
        } finally {
            lock.unlock()
        }
    }

    private fun digestCommitLockFor(digest: String): Any =
        digestCommitLocks[(digest.hashCode() and Int.MAX_VALUE) % digestCommitLocks.size]

    private fun currentDigestGeneration(digest: String): Long =
        digestGenerations[digest]?.get() ?: 0L

    private fun bumpDigestGeneration(digest: String): Long =
        digestGenerations.computeIfAbsent(digest) { AtomicLong(0L) }.incrementAndGet()

    private fun thumbnailTaskKey(digest: String, requestedSize: Int): String =
        "$canonicalRootPath:$digest:$requestedSize"

    private fun invalidateDigestThumbnailState(digest: String) {
        for (thumbSize in ALLOWED_THUMBNAIL_SIZES) {
            val taskKey = thumbnailTaskKey(digest, thumbSize)
            noScaleThumbnails.remove(taskKey)
            inFlightThumbnailJobs.remove(taskKey)
        }
    }

    internal fun activeInFlightThumbnailJobCountForTesting(): Int = inFlightThumbnailJobs.size

    private fun getOrCreateThumbnailExecutor(): ThreadPoolExecutor? {
        if (closed.get()) return null
        thumbnailExecutor?.let { existing ->
            return if (existing.isShutdown) null else existing
        }
        return synchronized(executorLock) {
            if (closed.get()) return@synchronized null
            val existing = thumbnailExecutor
            if (existing != null && !existing.isShutdown) {
                return@synchronized existing
            }
            val boundedCapacity = thumbnailQueueCapacity.coerceAtLeast(1)
            val created = ThreadPoolExecutor(
                MAX_CONCURRENT_THUMBNAIL_JOBS,
                MAX_CONCURRENT_THUMBNAIL_JOBS,
                THUMBNAIL_THREAD_KEEP_ALIVE_SECONDS,
                TimeUnit.SECONDS,
                LinkedBlockingQueue(boundedCapacity),
                ThreadFactory { runnable ->
                    Thread(
                        runnable,
                        "folia-local-cover-thumb-${thumbnailThreadSeq.incrementAndGet()}",
                    ).apply {
                        isDaemon = true
                        priority = THUMBNAIL_THREAD_PRIORITY
                    }
                },
                ThreadPoolExecutor.AbortPolicy(),
            ).apply {
                allowCoreThreadTimeOut(true)
            }
            thumbnailExecutor = created
            created
        }
    }

    /**
     * Releases the background thumbnail thread pool and clears transient scheduling state.
     * Safe to invoke multiple times and safe to call even if no thumbnail job was ever scheduled.
     */
    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        val executorToStop = synchronized(executorLock) {
            val current = thumbnailExecutor
            thumbnailExecutor = null
            current
        }
        executorToStop?.shutdownNow()
        inFlightThumbnailJobs.clear()
        noScaleThumbnails.clear()
    }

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
        return withReadLock {
            readDescriptorLocked(parsed)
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
        return withWriteLock {
            if (!rootDir.exists() && !rootDir.mkdirs() && !rootDir.exists()) {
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
                writeBytesAtomic(tempData, bytes)
                writeBytesAtomic(tempMeta, descriptorJson.toByteArray(StandardCharsets.UTF_8))
                bumpDigestGeneration(parsed.digest)
                invalidateDigestThumbnailState(parsed.digest)
                for (thumbSize in ALLOWED_THUMBNAIL_SIZES) {
                    thumbnailFileFor(parsed.digest, thumbSize)?.delete()
                }
                replaceFile(tempData, dataFile)
                replaceFile(tempMeta, metaFile)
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

    fun remove(assetId: String): Boolean {
        val parsed = parseAssetId(assetId) ?: return false
        return withWriteLock {
            removeLocked(parsed)
        }
    }

    private fun removeLocked(parsed: ParsedLocalCoverAssetId): Boolean {
        bumpDigestGeneration(parsed.digest)
        invalidateDigestThumbnailState(parsed.digest)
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
        return withWriteLock {
            var removedCount = 0
            for (parsed in uniqueValidParsed.values) {
                if (removeLocked(parsed)) {
                    removedCount += 1
                }
            }
            removedCount
        }
    }

    fun clear(): Boolean = withWriteLock {
        storeMutationGeneration.incrementAndGet()
        inFlightThumbnailJobs.clear()
        noScaleThumbnails.clear()
        digestGenerations.clear()
        if (!rootDir.exists()) return@withWriteLock true
        val deleted = rootDir.deleteRecursively()
        deleted || !rootDir.exists()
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
        val opened = withReadLock {
            val descriptor = readDescriptorLocked(parsedId) ?: return@withReadLock null
            openResponseTargetLocked(descriptor, requestedSize, isHead)
        } ?: return buildNotFoundResponse(corsOrigin)

        opened.pendingThumbnailJob?.let { job ->
            enqueueThumbnailGeneration(job)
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

    private fun buildNotFoundResponse(corsOrigin: String): LocalInterceptResponse = LocalInterceptResponse(
        mimeType = "text/plain",
        encoding = "utf-8",
        statusCode = 404,
        reasonPhrase = "Not Found",
        headers = mapOf(
            "Cache-Control" to CACHE_CONTROL_NO_STORE,
            "X-Content-Type-Options" to "nosniff",
            "Access-Control-Allow-Origin" to corsOrigin,
            "Access-Control-Allow-Credentials" to "true",
        ),
        body = "Not found".toByteArray(StandardCharsets.UTF_8),
    )

    private fun openResponseTargetLocked(
        descriptor: StoredLocalCoverDescriptor,
        requestedSize: Int?,
        isHead: Boolean,
    ): OpenedCoverTarget? {
        if (requestedSize == null) {
            return openSingleFileLocked(descriptor.dataFile, descriptor.mimeType, CACHE_CONTROL_IMMUTABLE, isHead)
        }
        val candidateThumb = thumbnailFileFor(descriptor.digest, requestedSize)
            ?: return openSingleFileLocked(descriptor.dataFile, descriptor.mimeType, CACHE_CONTROL_IMMUTABLE, isHead)
        openSingleFileLocked(candidateThumb, "image/webp", CACHE_CONTROL_IMMUTABLE, isHead)?.let { return it }

        val taskKey = thumbnailTaskKey(descriptor.digest, requestedSize)
        if (noScaleThumbnails[taskKey] == descriptor.updatedAt) {
            return openSingleFileLocked(descriptor.dataFile, descriptor.mimeType, CACHE_CONTROL_IMMUTABLE, isHead)
        }
        val pendingJob = PendingThumbnailJob(
            descriptor = descriptor,
            requestedSize = requestedSize,
            thumbFile = candidateThumb,
            taskKey = taskKey,
            snapshotStoreGen = storeMutationGeneration.get(),
            snapshotDigestGen = currentDigestGeneration(descriptor.digest),
        )
        return openSingleFileLocked(
            targetFile = descriptor.dataFile,
            mimeType = descriptor.mimeType,
            cacheControl = CACHE_CONTROL_NO_STORE,
            isHead = isHead,
            pendingThumbnailJob = pendingJob,
        )
    }

    private fun openSingleFileLocked(
        targetFile: File,
        mimeType: String,
        cacheControl: String,
        isHead: Boolean,
        pendingThumbnailJob: PendingThumbnailJob? = null,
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
                pendingThumbnailJob = pendingThumbnailJob,
            )
        }
        return try {
            OpenedCoverTarget(
                mimeType = mimeType,
                length = targetLength,
                stream = FileInputStream(targetFile),
                cacheControl = cacheControl,
                pendingThumbnailJob = pendingThumbnailJob,
            )
        } catch (_: FileNotFoundException) {
            null
        }
    }

    private fun enqueueThumbnailGeneration(job: PendingThumbnailJob) {
        if (closed.get()) return
        val jobToken = Any()
        if (inFlightThumbnailJobs.putIfAbsent(job.taskKey, jobToken) != null) {
            return
        }
        val executor = getOrCreateThumbnailExecutor()
        if (executor == null) {
            inFlightThumbnailJobs.remove(job.taskKey, jobToken)
            return
        }
        try {
            executor.execute {
                try {
                    generateAndPersistThumbnail(job)
                } finally {
                    inFlightThumbnailJobs.remove(job.taskKey, jobToken)
                }
            }
        } catch (err: RejectedExecutionException) {
            inFlightThumbnailJobs.remove(job.taskKey, jobToken)
            Log.d(
                TAG,
                "[AndroidLocalCoverStore] Dropped background thumbnail job (${err.javaClass.simpleName})",
            )
        }
    }

    private fun generateAndPersistThumbnail(job: PendingThumbnailJob) {
        val shouldGenerate = withReadLock {
            isAssetVersionCurrentLocked(job.descriptor, job.snapshotStoreGen, job.snapshotDigestGen) &&
                !(job.thumbFile.isFile && job.thumbFile.length() > 0L)
        }
        if (!shouldGenerate) return
        try {
            val generated = if (thumbnailGenerator != null) {
                thumbnailGenerator.invoke(job.descriptor.dataFile, job.requestedSize)
            } else {
                generateDefaultWebpThumbnail(job.descriptor.dataFile, job.requestedSize)
            }
            if (generated == null) {
                recordNoScaleThumbnail(job)
                return
            }
            if (generated.bytes.isEmpty()) return
            commitGeneratedThumbnail(job, generated.bytes)
        } catch (err: Exception) {
            Log.w(TAG, "[AndroidLocalCoverStore] Thumbnail generation failed (${err.javaClass.simpleName})")
        }
    }

    private fun isAssetVersionCurrentLocked(
        descriptor: StoredLocalCoverDescriptor,
        snapshotStoreGen: Long,
        snapshotDigestGen: Long,
    ): Boolean {
        if (closed.get()) return false
        if (storeMutationGeneration.get() != snapshotStoreGen) return false
        if (currentDigestGeneration(descriptor.digest) != snapshotDigestGen) return false
        val current = readDescriptorLocked(ParsedLocalCoverAssetId(descriptor.id, descriptor.digest)) ?: return false
        return current.updatedAt == descriptor.updatedAt &&
            current.size == descriptor.size &&
            current.mimeType == descriptor.mimeType
    }

    private fun recordNoScaleThumbnail(job: PendingThumbnailJob) {
        withReadLock {
            synchronized(digestCommitLockFor(job.descriptor.digest)) {
                if (!isAssetVersionCurrentLocked(job.descriptor, job.snapshotStoreGen, job.snapshotDigestGen)) {
                    return@withReadLock
                }
                if (noScaleThumbnails.size >= MAX_NO_SCALE_CACHE_ENTRIES) {
                    noScaleThumbnails.clear()
                }
                noScaleThumbnails[job.taskKey] = job.descriptor.updatedAt
            }
        }
    }

    private fun commitGeneratedThumbnail(job: PendingThumbnailJob, bytes: ByteArray) {
        withReadLock {
            synchronized(digestCommitLockFor(job.descriptor.digest)) {
                if (!isAssetVersionCurrentLocked(job.descriptor, job.snapshotStoreGen, job.snapshotDigestGen)) {
                    return@withReadLock
                }
                if (job.thumbFile.isFile && job.thumbFile.length() > 0L) return@withReadLock
                val nonce = UUID.randomUUID().toString()
                val tempThumb = resolveConfinedFile("${job.descriptor.digest}.bin.${job.requestedSize}.webp.$nonce.tmp")
                    ?: return@withReadLock
                try {
                    writeBytesAtomic(tempThumb, bytes)
                    replaceFile(tempThumb, job.thumbFile)
                } finally {
                    if (tempThumb.exists()) tempThumb.delete()
                }
            }
        }
    }

    private fun generateDefaultWebpThumbnail(sourceFile: File, requestedSize: Int): LocalCoverThumbnailResult? {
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
            val format = resolveWebpCompressFormat()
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

    private fun resolveWebpCompressFormat(): Bitmap.CompressFormat =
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
        if (!temp.renameTo(target)) {
            throw IllegalStateException("Failed to move temporary cover file into place")
        }
    }
}
