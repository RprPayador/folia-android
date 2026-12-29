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

private data class AssetVersionStamp(
    val generation: Long,
    val updatedAt: Long,
    val size: Long,
    val mimeType: String,
)

private data class ResolvedCoverResponseTarget(
    val file: File,
    val mimeType: String,
    val cacheControl: String,
)

/**
 * Content-addressed local cover binary store on Android backed by app-private `filesDir/local-cover-assets`.
 * Enforces strict `sha256:<64-hex>` IDs, MIME allowlist, canonical path confinement (API 24+),
 * atomic writes, non-blocking async 512/1024 WebP thumbnail generation with fast original fallback,
 * and `/__folia_cover/` request serving.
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

        private const val THUMBNAIL_QUALITY = 82
        private const val MAX_CONCURRENT_THUMBNAIL_JOBS = 2
        private const val DEFAULT_THUMBNAIL_QUEUE_CAPACITY = 64
        private const val THUMBNAIL_WORKER_KEEP_ALIVE_SECONDS = 30L
        private const val THUMBNAIL_WORKER_PRIORITY = Thread.MIN_PRIORITY + 1
        private const val MAX_NO_SCALE_CACHE_ENTRIES = 2048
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

    private val isClosed = AtomicBoolean(false)
    private val mutationLock = Any()
    private val mutationSeq = AtomicLong(0L)
    @Volatile
    private var clearGeneration = 0L
    private val assetGenerations = ConcurrentHashMap<String, Long>()
    private val inFlightThumbnails = ConcurrentHashMap.newKeySet<String>()
    private val noScaleNeededThumbnails = ConcurrentHashMap<String, AssetVersionStamp>()
    private val thumbnailExecutorDelegate = lazy { createThumbnailExecutor() }

    private fun createThumbnailExecutor(): ThreadPoolExecutor {
        val threadSeq = AtomicInteger(0)
        val boundedCapacity = maxOf(1, thumbnailQueueCapacity)
        return ThreadPoolExecutor(
            MAX_CONCURRENT_THUMBNAIL_JOBS,
            MAX_CONCURRENT_THUMBNAIL_JOBS,
            THUMBNAIL_WORKER_KEEP_ALIVE_SECONDS,
            TimeUnit.SECONDS,
            LinkedBlockingQueue(boundedCapacity),
            ThreadFactory { runnable ->
                Thread(runnable, "folia-cover-thumb-${threadSeq.incrementAndGet()}").apply {
                    isDaemon = true
                    priority = THUMBNAIL_WORKER_PRIORITY
                }
            },
            ThreadPoolExecutor.AbortPolicy(),
        ).apply {
            allowCoreThreadTimeOut(true)
        }
    }

    override fun close() {
        if (!isClosed.compareAndSet(false, true)) return
        if (thumbnailExecutorDelegate.isInitialized()) {
            thumbnailExecutorDelegate.value.shutdownNow()
        }
        inFlightThumbnails.clear()
        noScaleNeededThumbnails.clear()
    }

    private fun thumbnailTaskKey(digest: String, requestedSize: Int): String =
        "${rootDir.path}:$digest:$requestedSize"

    private fun currentAssetGeneration(digest: String): Long =
        maxOf(clearGeneration, assetGenerations[digest] ?: 0L)

    private fun invalidateAssetNoScaleCache(digest: String) {
        for (thumbSize in ALLOWED_THUMBNAIL_SIZES) {
            noScaleNeededThumbnails.remove(thumbnailTaskKey(digest, thumbSize))
        }
    }

    private fun isNoScaleNeeded(taskKey: String, descriptor: StoredLocalCoverDescriptor): Boolean {
        val stamp = noScaleNeededThumbnails[taskKey] ?: return false
        return stamp.generation == currentAssetGeneration(descriptor.digest) &&
            stamp.updatedAt == descriptor.updatedAt &&
            stamp.size == descriptor.size &&
            stamp.mimeType == descriptor.mimeType
    }

    private fun isAssetVersionCurrent(descriptor: StoredLocalCoverDescriptor, expectedGeneration: Long): Boolean {
        if (isClosed.get()) return false
        if (currentAssetGeneration(descriptor.digest) != expectedGeneration) return false
        val current = readDescriptor(descriptor.id) ?: return false
        return current.updatedAt == descriptor.updatedAt &&
            current.size == descriptor.size &&
            current.mimeType == descriptor.mimeType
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
            synchronized(mutationLock) {
                assetGenerations[parsed.digest] = mutationSeq.incrementAndGet()
                invalidateAssetNoScaleCache(parsed.digest)
                for (thumbSize in ALLOWED_THUMBNAIL_SIZES) {
                    thumbnailFileFor(parsed.digest, thumbSize)?.delete()
                }
                replaceFile(tempData, dataFile)
                replaceFile(tempMeta, metaFile)
            }
        } finally {
            if (tempData.exists()) tempData.delete()
            if (tempMeta.exists()) tempMeta.delete()
        }

        return StoredLocalCoverDescriptor(
            id = parsed.assetId,
            digest = parsed.digest,
            mimeType = normalizedMimeType,
            size = bytes.size.toLong(),
            updatedAt = now,
            dataFile = dataFile,
            metaFile = metaFile,
        )
    }

    fun remove(assetId: String): Boolean {
        val parsed = parseAssetId(assetId) ?: return false
        synchronized(mutationLock) {
            assetGenerations[parsed.digest] = mutationSeq.incrementAndGet()
            invalidateAssetNoScaleCache(parsed.digest)
            dataFileFor(parsed.digest)?.delete()
            metaFileFor(parsed.digest)?.delete()
            for (thumbSize in ALLOWED_THUMBNAIL_SIZES) {
                thumbnailFileFor(parsed.digest, thumbSize)?.delete()
            }
        }
        return true
    }

    fun removeMany(assetIds: Collection<String>): Int {
        val uniqueValidIds = LinkedHashSet<String>()
        for (rawId in assetIds) {
            if (parseAssetId(rawId) != null) {
                uniqueValidIds.add(rawId)
            }
        }
        var removedCount = 0
        for (assetId in uniqueValidIds) {
            if (remove(assetId)) {
                removedCount += 1
            }
        }
        return removedCount
    }

    fun clear(): Boolean = synchronized(mutationLock) {
        clearGeneration = mutationSeq.incrementAndGet()
        assetGenerations.clear()
        noScaleNeededThumbnails.clear()
        if (!rootDir.exists()) return@synchronized true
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

        val descriptor = readDescriptor(parsedId.assetId) ?: return LocalInterceptResponse(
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

        val requestedSize = parseThumbnailSize(FoliaBridgeWebViewClient.extractEncodedQueryParam(encodedQuery, "size"))
        val resolvedTarget = resolveCoverResponseTarget(descriptor, requestedSize)

        val targetFile = resolvedTarget.file
        val targetMimeType = resolvedTarget.mimeType
        val targetLength = targetFile.length()
        if (!targetFile.isFile || targetLength <= 0L) {
            return LocalInterceptResponse(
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
        }

        val headers = LinkedHashMap<String, String>().apply {
            put("Cache-Control", resolvedTarget.cacheControl)
            put("Content-Type", targetMimeType)
            put("Content-Length", targetLength.toString())
            put("X-Content-Type-Options", "nosniff")
            put("Access-Control-Allow-Origin", corsOrigin)
            put("Access-Control-Allow-Credentials", "true")
            put("Cross-Origin-Resource-Policy", "cross-origin")
            put("Vary", "Origin")
        }

        return LocalInterceptResponse(
            mimeType = targetMimeType,
            encoding = null,
            statusCode = 200,
            reasonPhrase = "OK",
            headers = headers,
            body = ByteArray(0),
            stream = if (isHead) null else FileInputStream(targetFile),
        )
    }

    private fun resolveCoverResponseTarget(
        descriptor: StoredLocalCoverDescriptor,
        requestedSize: Int?,
    ): ResolvedCoverResponseTarget {
        if (requestedSize == null) {
            return ResolvedCoverResponseTarget(
                file = descriptor.dataFile,
                mimeType = descriptor.mimeType,
                cacheControl = CACHE_CONTROL_IMMUTABLE,
            )
        }
        val thumbFile = thumbnailFileFor(descriptor.digest, requestedSize)
        if (thumbFile != null && thumbFile.isFile && thumbFile.length() > 0L) {
            return ResolvedCoverResponseTarget(
                file = thumbFile,
                mimeType = "image/webp",
                cacheControl = CACHE_CONTROL_IMMUTABLE,
            )
        }
        val taskKey = thumbnailTaskKey(descriptor.digest, requestedSize)
        if (isNoScaleNeeded(taskKey, descriptor)) {
            return ResolvedCoverResponseTarget(
                file = descriptor.dataFile,
                mimeType = descriptor.mimeType,
                cacheControl = CACHE_CONTROL_IMMUTABLE,
            )
        }
        if (thumbFile != null) {
            scheduleThumbnailGeneration(descriptor, requestedSize, thumbFile, taskKey)
        }
        return ResolvedCoverResponseTarget(
            file = descriptor.dataFile,
            mimeType = descriptor.mimeType,
            cacheControl = CACHE_CONTROL_NO_STORE,
        )
    }

    private fun scheduleThumbnailGeneration(
        descriptor: StoredLocalCoverDescriptor,
        requestedSize: Int,
        thumbFile: File,
        taskKey: String,
    ) {
        if (isClosed.get()) return
        if (!inFlightThumbnails.add(taskKey)) return
        val expectedGeneration = currentAssetGeneration(descriptor.digest)
        try {
            thumbnailExecutorDelegate.value.execute {
                try {
                    generateAndPersistThumbnail(
                        descriptor = descriptor,
                        requestedSize = requestedSize,
                        thumbFile = thumbFile,
                        taskKey = taskKey,
                        expectedGeneration = expectedGeneration,
                    )
                } finally {
                    inFlightThumbnails.remove(taskKey)
                }
            }
        } catch (_: RejectedExecutionException) {
            inFlightThumbnails.remove(taskKey)
        }
    }

    private fun generateAndPersistThumbnail(
        descriptor: StoredLocalCoverDescriptor,
        requestedSize: Int,
        thumbFile: File,
        taskKey: String,
        expectedGeneration: Long,
    ) {
        if (thumbFile.isFile && thumbFile.length() > 0L) return
        if (!isAssetVersionCurrent(descriptor, expectedGeneration)) return
        try {
            val generated = if (thumbnailGenerator != null) {
                thumbnailGenerator.invoke(descriptor.dataFile, requestedSize)
            } else {
                generateDefaultWebpThumbnail(descriptor.dataFile, requestedSize)
            }
            if (generated == null) {
                recordNoScaleNeededIfCurrent(descriptor, taskKey, expectedGeneration)
                return
            }
            if (generated.bytes.isEmpty()) return
            persistThumbnailIfCurrent(descriptor, requestedSize, thumbFile, generated.bytes, expectedGeneration)
        } catch (err: Exception) {
            Log.w(TAG, "[AndroidLocalCoverStore] Thumbnail generation failed (${err.javaClass.simpleName})")
        }
    }

    private fun recordNoScaleNeededIfCurrent(
        descriptor: StoredLocalCoverDescriptor,
        taskKey: String,
        expectedGeneration: Long,
    ) {
        synchronized(mutationLock) {
            if (!isAssetVersionCurrent(descriptor, expectedGeneration)) return
            if (noScaleNeededThumbnails.size >= MAX_NO_SCALE_CACHE_ENTRIES) {
                noScaleNeededThumbnails.clear()
            }
            noScaleNeededThumbnails[taskKey] = AssetVersionStamp(
                generation = expectedGeneration,
                updatedAt = descriptor.updatedAt,
                size = descriptor.size,
                mimeType = descriptor.mimeType,
            )
        }
    }

    private fun persistThumbnailIfCurrent(
        descriptor: StoredLocalCoverDescriptor,
        requestedSize: Int,
        thumbFile: File,
        bytes: ByteArray,
        expectedGeneration: Long,
    ) {
        val nonce = UUID.randomUUID().toString()
        val tempThumb = resolveConfinedFile("${descriptor.digest}.bin.$requestedSize.webp.$nonce.tmp") ?: return
        try {
            writeBytesAtomic(tempThumb, bytes)
            synchronized(mutationLock) {
                if (!isAssetVersionCurrent(descriptor, expectedGeneration)) {
                    return
                }
                if (thumbFile.isFile && thumbFile.length() > 0L) {
                    return
                }
                replaceFile(tempThumb, thumbFile)
            }
        } finally {
            if (tempThumb.exists()) tempThumb.delete()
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
