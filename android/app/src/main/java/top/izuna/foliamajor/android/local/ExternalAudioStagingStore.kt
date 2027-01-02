package top.izuna.foliamajor.android.local

// 受管外部音频缓存仓库：将合法 content:// 音频流落盘至 cacheDir/external_audio/，强制规范路径隔离、元数据提取与 LRU 容量淘汰。
import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import top.izuna.foliamajor.android.AndroidFileExportHelper
import top.izuna.foliamajor.android.Base64Compat
import top.izuna.foliamajor.android.DEFAULT_SDK_INT_PROVIDER
import top.izuna.foliamajor.android.SdkIntProvider
import top.izuna.foliamajor.android.isAtLeastSdk
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.lang.ref.WeakReference
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.SecureRandom
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlin.concurrent.withLock

data class ExtractedExternalAudioMetadata(
    val durationMs: Long = 0L,
    val title: String? = null,
    val artist: String? = null,
    val album: String? = null,
    val hasEmbeddedCover: Boolean = false,
)

data class StagedExternalAudioEntry(
    val id: String,
    val fileName: String,
    val displayName: String,
    val mimeType: String,
    val fileSize: Long,
    val durationMs: Long = 0L,
    val title: String? = null,
    val artist: String? = null,
    val album: String? = null,
    val hasEmbeddedCover: Boolean = false,
    val createdAtMs: Long,
    val lastAccessedAtMs: Long,
) {
    val stagedUri: String
        get() = AndroidLocalLibraryHelper.buildStagedExternalAudioUri(id)

    fun toJsonObject(): JSONObject = JSONObject().apply {
        put("id", id)
        put("fileName", fileName)
        put("displayName", displayName)
        put("mimeType", mimeType)
        put("fileSize", fileSize)
        put("durationMs", durationMs)
        title?.let { put("title", it) }
        artist?.let { put("artist", it) }
        album?.let { put("album", it) }
        put("hasEmbeddedCover", hasEmbeddedCover)
        put("createdAtMs", createdAtMs)
        put("lastAccessedAtMs", lastAccessedAtMs)
    }

    companion object {
        fun fromJsonObject(obj: JSONObject?): StagedExternalAudioEntry? {
            if (obj == null) return null
            val id = obj.optString("id", "").trim()
            if (!AndroidLocalLibraryHelper.isValidStagedExternalAudioId(id)) return null
            val fileName = obj.optString("fileName", "").trim()
            if (!isSafeSingleFileName(fileName)) return null
            val displayName = obj.optString("displayName", "").trim().ifEmpty { "Audio" }
            val mimeType = obj.optString("mimeType", "").trim().ifEmpty { "application/octet-stream" }
            val fileSize = obj.optLong("fileSize", -1L)
            if (fileSize <= 0L) return null
            val durationMs = obj.optLong("durationMs", 0L).coerceAtLeast(0L)
            val title = obj.optString("title", "").trim().takeIf { it.isNotEmpty() }
            val artist = obj.optString("artist", "").trim().takeIf { it.isNotEmpty() }
            val album = obj.optString("album", "").trim().takeIf { it.isNotEmpty() }
            val hasEmbeddedCover = obj.optBoolean("hasEmbeddedCover", false)
            val createdAtMs = obj.optLong("createdAtMs", 0L)
            val lastAccessedAtMs = obj.optLong("lastAccessedAtMs", createdAtMs)
            return StagedExternalAudioEntry(
                id = id,
                fileName = fileName,
                displayName = displayName,
                mimeType = mimeType,
                fileSize = fileSize,
                durationMs = durationMs,
                title = title,
                artist = artist,
                album = album,
                hasEmbeddedCover = hasEmbeddedCover,
                createdAtMs = createdAtMs,
                lastAccessedAtMs = lastAccessedAtMs,
            )
        }

        internal fun isSafeSingleFileName(fileName: String): Boolean {
            if (fileName.isEmpty() || fileName == "." || fileName == "..") return false
            if (fileName.contains('/') || fileName.contains('\\') || fileName.contains('\u0000')) return false
            return !fileName.contains("..")
        }
    }
}

data class ResolvedStagedExternalAudio(
    val entry: StagedExternalAudioEntry,
    val file: File,
)

sealed class ExternalAudioStageResult {
    data class Success(
        val entry: StagedExternalAudioEntry,
        val file: File,
    ) : ExternalAudioStageResult()

    data class Failure(
        val reason: String,
        val detail: String? = null,
    ) : ExternalAudioStageResult()
}

private data class IndexFileFingerprint(
    val exists: Boolean,
    val length: Long,
    val lastModified: Long,
)

private fun indexFileFingerprint(file: File): IndexFileFingerprint = if (file.isFile) {
    IndexFileFingerprint(
        exists = true,
        length = file.length(),
        lastModified = file.lastModified(),
    )
} else {
    IndexFileFingerprint(
        exists = false,
        length = 0L,
        lastModified = 0L,
    )
}

private class DirectoryCoordinationState {
    val lock = ReentrantReadWriteLock()
    val inFlightTempFileNames = HashSet<String>()
    var cachedIndex: LinkedHashMap<String, StagedExternalAudioEntry>? = null
    var cachedIndexFingerprint: IndexFileFingerprint? = null

    fun validCachedIndexReadLocked(indexFile: File): LinkedHashMap<String, StagedExternalAudioEntry>? {
        val cached = cachedIndex ?: return null
        val cachedFingerprint = cachedIndexFingerprint ?: return null
        return if (indexFileFingerprint(indexFile) == cachedFingerprint) cached else null
    }

    fun ensureIndexLoadedWriteLocked(
        indexFile: File,
        loadFromDisk: () -> LinkedHashMap<String, StagedExternalAudioEntry>,
    ): LinkedHashMap<String, StagedExternalAudioEntry> {
        val currentFingerprint = indexFileFingerprint(indexFile)
        val cached = cachedIndex
        if (cached != null && cachedIndexFingerprint == currentFingerprint) {
            return cached
        }
        val loaded = loadFromDisk()
        cachedIndex = loaded
        cachedIndexFingerprint = indexFileFingerprint(indexFile)
        return loaded
    }

    fun updateCacheWriteLocked(
        indexFile: File,
        snapshot: LinkedHashMap<String, StagedExternalAudioEntry>,
    ) {
        cachedIndex = snapshot
        cachedIndexFingerprint = indexFileFingerprint(indexFile)
    }

    fun invalidateCacheWriteLocked() {
        cachedIndex = null
        cachedIndexFingerprint = null
    }
}

private const val STAGING_COPY_BUFFER_BYTES = 64 * 1024

private sealed class CopyStreamResult {
    data class Copied(val bytesWritten: Long, val verifiedTempFile: File) : CopyStreamResult()
    data class Failed(val failure: ExternalAudioStageResult.Failure) : CopyStreamResult()
}

private fun copyStreamWithLimit(
    stream: InputStream,
    output: FileOutputStream,
    maxFileBytes: Long,
): Pair<Long, Boolean> {
    var bytesWritten = 0L
    val buffer = ByteArray(STAGING_COPY_BUFFER_BYTES)
    while (true) {
        val read = stream.read(buffer)
        if (read <= 0) break
        bytesWritten += read.toLong()
        if (bytesWritten > maxFileBytes) {
            return bytesWritten to true
        }
        output.write(buffer, 0, read)
    }
    output.flush()
    return bytesWritten to false
}

private fun copyStreamToTempFile(
    tempFile: File,
    maxFileBytes: Long,
    openInputStream: () -> InputStream?,
    verifyConfined: (File) -> File?,
    deleteQuietly: (File?) -> Unit,
): CopyStreamResult {
    val (bytesWritten, exceededLimit) = try {
        val input = openInputStream()
            ?: return CopyStreamResult.Failed(ExternalAudioStageResult.Failure(ExternalAudioStagingStore.REASON_UNREADABLE_AUDIO))
        input.use { stream ->
            FileOutputStream(tempFile).use { output ->
                copyStreamWithLimit(stream, output, maxFileBytes)
            }
        }
    } catch (err: Exception) {
        deleteQuietly(tempFile)
        return CopyStreamResult.Failed(
            ExternalAudioStageResult.Failure(ExternalAudioStagingStore.REASON_UNREADABLE_AUDIO, err.message),
        )
    }
    if (exceededLimit) {
        deleteQuietly(tempFile)
        return CopyStreamResult.Failed(ExternalAudioStageResult.Failure(ExternalAudioStagingStore.REASON_FILE_TOO_LARGE))
    }
    if (bytesWritten <= 0L) {
        deleteQuietly(tempFile)
        return CopyStreamResult.Failed(
            ExternalAudioStageResult.Failure(ExternalAudioStagingStore.REASON_UNREADABLE_AUDIO, "Empty audio stream"),
        )
    }
    val verifiedTempFile = verifyConfined(tempFile)
    if (verifiedTempFile == null) {
        deleteQuietly(tempFile)
        return CopyStreamResult.Failed(
            ExternalAudioStageResult.Failure(
                ExternalAudioStagingStore.REASON_INVALID_AUDIO_URI,
                "Staged file escaped staging boundary",
            ),
        )
    }
    return CopyStreamResult.Copied(bytesWritten = bytesWritten, verifiedTempFile = verifiedTempFile)
}

private sealed class ReserveSlotResult {
    data class Reserved(
        val dir: File,
        val stagedId: String,
        val finalFileName: String,
        val tempFileName: String,
    ) : ReserveSlotResult()

    data class Failed(val failure: ExternalAudioStageResult.Failure) : ReserveSlotResult()
}

private fun errorTypeName(err: Throwable): String =
    err.javaClass.simpleName.ifEmpty { err.javaClass.name }

private fun moveFileLegacyHelper(
    source: File,
    target: File,
    warningLogger: (String) -> Unit,
): Boolean {
    if (source.renameTo(target)) return true
    if (target.exists() && target.delete() && source.renameTo(target)) return true
    return try {
        source.inputStream().use { input ->
            FileOutputStream(target).use { output ->
                input.copyTo(output, STAGING_COPY_BUFFER_BYTES)
                output.flush()
            }
        }
        source.delete()
        true
    } catch (err: Exception) {
        warningLogger("[ExternalAudioStagingStore] moveFileLegacy failed: ${errorTypeName(err)}")
        false
    }
}

private fun moveFileCompatHelper(
    source: File,
    target: File,
    preferAtomic: Boolean,
    sdkIntProvider: SdkIntProvider,
    warningLogger: (String) -> Unit,
): Boolean {
    if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
        if (preferAtomic) {
            try {
                Files.move(
                    source.toPath(),
                    target.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                    StandardCopyOption.ATOMIC_MOVE,
                )
                return true
            } catch (err: Exception) {
                // Fall back to standard replace move below.
                warningLogger("[ExternalAudioStagingStore] moveFileCompat atomic move failed: ${errorTypeName(err)}")
            }
        }
        return try {
            Files.move(
                source.toPath(),
                target.toPath(),
                StandardCopyOption.REPLACE_EXISTING,
            )
            true
        } catch (err: Exception) {
            warningLogger("[ExternalAudioStagingStore] moveFileCompat move failed: ${errorTypeName(err)}")
            moveFileLegacyHelper(source, target, warningLogger)
        }
    }
    return moveFileLegacyHelper(source, target, warningLogger)
}

private fun isSymbolicLinkLegacy(
    file: File,
    warningLogger: (String) -> Unit,
): Boolean = try {
    val parent = file.parentFile ?: return false
    val canonicalParent = parent.canonicalFile
    val fileInCanonicalParent = File(canonicalParent, file.name)
    fileInCanonicalParent.canonicalFile != fileInCanonicalParent.absoluteFile
} catch (err: Exception) {
    warningLogger("[ExternalAudioStagingStore] isSymbolicLinkLegacy failed: ${errorTypeName(err)}")
    false
}

private fun readIndexFromDisk(
    file: File,
    onDiskRead: () -> Unit,
    warningLogger: (String) -> Unit,
): LinkedHashMap<String, StagedExternalAudioEntry> {
    val map = LinkedHashMap<String, StagedExternalAudioEntry>()
    if (!file.isFile || !file.canRead()) return map
    onDiskRead()
    try {
        val raw = file.readText(StandardCharsets.UTF_8)
        if (raw.isBlank()) return map
        val root = JSONObject(raw)
        val entries = root.optJSONArray("entries") ?: return map
        for (i in 0 until entries.length()) {
            val parsed = StagedExternalAudioEntry.fromJsonObject(entries.optJSONObject(i)) ?: continue
            map[parsed.id] = parsed
        }
    } catch (err: Exception) {
        // Corrupt index is treated as empty and overwritten on next write.
        val typeName = err.javaClass.simpleName.ifEmpty { err.javaClass.name }
        warningLogger("[ExternalAudioStagingStore] readIndexLocked failed: $typeName")
    }
    return map
}

private fun serializeIndexJson(entries: Map<String, StagedExternalAudioEntry>): String {
    val array = JSONArray()
    for (entry in entries.values) {
        array.put(entry.toJsonObject())
    }
    return JSONObject().apply {
        put("version", 1)
        put("entries", array)
    }.toString()
}

private val directoryStatesLock = Any()
private val directoryStates = HashMap<String, WeakReference<DirectoryCoordinationState>>()

private fun canonicalStagingDirKey(cacheDir: File): String {
    val canonicalCacheDir = try {
        cacheDir.canonicalFile
    } catch (_: IOException) {
        cacheDir.absoluteFile
    }
    return File(canonicalCacheDir, ExternalAudioStagingStore.STAGING_CACHE_SUBDIR).path
}

private fun coordinationStateFor(cacheDir: File): DirectoryCoordinationState {
    val key = canonicalStagingDirKey(cacheDir)
    synchronized(directoryStatesLock) {
        val existing = directoryStates[key]?.get()
        if (existing != null) {
            return existing
        }
        val iterator = directoryStates.entries.iterator()
        while (iterator.hasNext()) {
            if (iterator.next().value.get() == null) {
                iterator.remove()
            }
        }
        val created = DirectoryCoordinationState()
        directoryStates[key] = WeakReference(created)
        return created
    }
}

/**
 * Managed staging store for external `content://` audio opened via `ACTION_VIEW`, `ACTION_SEND`,
 * or `ACTION_SEND_MULTIPLE`.
 *
 * Guarantees:
 * - Only accepts validated `content://` URIs at ingestion time (never reads arbitrary `file://` paths).
 * - Copies audio bytes into `<cacheDir>/external_audio/` under an opaque random ID with hard per-file
 *   and total cache quotas plus LRU eviction.
 * - Verifies `File.canonicalPath` confinement and rejects symlinks on every read.
 * - Persists an atomic JSON index so playback, Range seeks, HEAD requests, and embedded covers survive
 *   Activity recreation, process restart, and queue restoration.
 */
@Suppress("LongParameterList")
class ExternalAudioStagingStore(
    private val cacheDir: File,
    val maxFileBytes: Long = DEFAULT_MAX_FILE_BYTES,
    val maxTotalBytes: Long = DEFAULT_MAX_TOTAL_BYTES,
    val maxFileCount: Int = DEFAULT_MAX_FILE_COUNT,
    private val metadataExtractor: (File) -> ExtractedExternalAudioMetadata = { file ->
        extractMetadataWithMediaMetadataRetriever(file)
    },
    private val coverExtractor: (File) -> ByteArray? = { file ->
        extractEmbeddedCoverWithMediaMetadataRetriever(file)
    },
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val idGenerator: () -> String = ::generateStagedId,
    private val sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
    private val warningLogger: (String) -> Unit = DEFAULT_WARNING_LOGGER,
    val lruTouchThrottleMs: Long = DEFAULT_LRU_TOUCH_THROTTLE_MS,
) {
    companion object {
        private const val TAG = "FoliaExternalAudioStore"
        private val DEFAULT_WARNING_LOGGER: (String) -> Unit = { msg -> Log.w(TAG, msg) }

        const val STAGING_CACHE_SUBDIR = "external_audio"
        const val INDEX_FILE_NAME = "index.json"
        const val INDEX_TEMP_FILE_NAME = "index.json.tmp"
        const val DEFAULT_MAX_FILE_BYTES: Long = 256L * 1024L * 1024L
        const val DEFAULT_MAX_TOTAL_BYTES: Long = 512L * 1024L * 1024L
        const val DEFAULT_MAX_FILE_COUNT: Int = 32
        const val DEFAULT_LRU_TOUCH_THROTTLE_MS: Long = 60_000L

        const val REASON_INVALID_AUDIO_URI = "invalid_audio_uri"
        const val REASON_UNSUPPORTED_AUDIO_FORMAT = "unsupported_audio_format"
        const val REASON_FILE_TOO_LARGE = "file_too_large"
        const val REASON_QUOTA_EXCEEDED = "quota_exceeded"
        const val REASON_UNREADABLE_AUDIO = "unreadable_audio"

        internal const val MIME_APPLICATION_OGG = "application/ogg"

        private val SECURE_RANDOM = SecureRandom()

        internal fun normalizeSupportedAudioMimeType(rawMimeType: String?): String? {
            val normalized = rawMimeType
                ?.substringBefore(';')
                ?.trim()
                ?.lowercase(Locale.US)
                .orEmpty()
            return normalized.takeIf { it.startsWith("audio/") || it == MIME_APPLICATION_OGG }
        }

        internal fun isSupportedAudioMimeType(rawMimeType: String?): Boolean =
            normalizeSupportedAudioMimeType(rawMimeType) != null

        fun stagingDirFor(cacheDir: File): File = File(cacheDir, STAGING_CACHE_SUBDIR)

        fun create(context: Context): ExternalAudioStagingStore =
            ExternalAudioStagingStore(cacheDir = context.applicationContext.cacheDir)

        internal fun generateStagedId(): String {
            val bytes = ByteArray(18)
            SECURE_RANDOM.nextBytes(bytes)
            return Base64Compat.encodeUrlSafeToString(bytes, padding = false)
        }

        /**
         * Extracts a staged external audio ID from a frontend `mediaId` such as
         * `local:android-external-audio:folia-external-audio://staged/<id>` or
         * `android-external-audio:folia-external-audio://staged/<id>`.
         */
        fun extractStagedIdFromMediaId(mediaId: String?): String? {
            val raw = mediaId?.trim().orEmpty()
            if (raw.isEmpty()) return null
            val prefix = AndroidLocalLibraryHelper.EXTERNAL_AUDIO_STAGED_URI_PREFIX
            val idx = raw.indexOf(prefix, ignoreCase = true)
            if (idx < 0) return null
            val tail = raw.substring(idx + prefix.length).trim()
            return tail.takeIf { AndroidLocalLibraryHelper.isValidStagedExternalAudioId(it) }
        }

        internal fun resolveAudioExtension(displayName: String?, mimeType: String?): String? {
            val extFromName = displayName
                ?.trim()
                ?.lowercase(Locale.US)
                ?.substringAfterLast('.', "")
                .orEmpty()
            if (extFromName.isNotEmpty() && AndroidLocalLibraryHelper.isSupportedAudioFileName("a.$extFromName")) {
                return extFromName
            }
            val normalizedMime = mimeType
                ?.substringBefore(';')
                ?.trim()
                ?.lowercase(Locale.US)
                .orEmpty()
            return when (normalizedMime) {
                "audio/mpeg", "audio/mp3" -> "mp3"
                "audio/flac", "audio/x-flac" -> "flac"
                "audio/mp4", "audio/m4a", "audio/x-m4a", "audio/aac" -> "m4a"
                "audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave" -> "wav"
                "audio/ogg", "audio/vorbis", MIME_APPLICATION_OGG -> "ogg"
                "audio/opus" -> "opus"
                else -> if (normalizedMime.startsWith("audio/")) "audio" else null
            }
        }

        internal fun isSupportedExternalAudio(displayName: String?, mimeType: String?): Boolean {
            if (isSupportedAudioMimeType(mimeType)) return true
            return !displayName.isNullOrBlank() && AndroidLocalLibraryHelper.isSupportedAudioFileName(displayName)
        }

        private fun releaseRetrieverQuietly(
            retriever: MediaMetadataRetriever,
            operation: String,
            warningLogger: (String) -> Unit,
        ) {
            try {
                retriever.release()
            } catch (err: Throwable) {
                if (err is VirtualMachineError) throw err
                warningLogger("[ExternalAudioStagingStore] $operation retriever.release failed: ${errorTypeName(err)}")
            }
        }

        internal fun extractMetadataWithMediaMetadataRetriever(
            file: File,
            warningLogger: (String) -> Unit = DEFAULT_WARNING_LOGGER,
            retrieverFactory: () -> MediaMetadataRetriever = ::MediaMetadataRetriever,
        ): ExtractedExternalAudioMetadata {
            val retriever = retrieverFactory()
            return try {
                retriever.setDataSource(file.path)
                val durationMs = retriever
                    .extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                    ?.trim()
                    ?.toLongOrNull()
                    ?.coerceAtLeast(0L)
                    ?: 0L
                val title = retriever
                    .extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE)
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
                val artist = (
                    retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)
                        ?: retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST)
                    )?.trim()?.takeIf { it.isNotEmpty() }
                val album = retriever
                    .extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM)
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
                val hasEmbeddedCover = try {
                    retriever.embeddedPicture?.isNotEmpty() == true
                } catch (err: Throwable) {
                    if (err is VirtualMachineError) throw err
                    warningLogger("[ExternalAudioStagingStore] extractMetadata embeddedPicture failed: ${errorTypeName(err)}")
                    false
                }
                ExtractedExternalAudioMetadata(
                    durationMs = durationMs,
                    title = title,
                    artist = artist,
                    album = album,
                    hasEmbeddedCover = hasEmbeddedCover,
                )
            } catch (err: Throwable) {
                if (err is VirtualMachineError) throw err
                warningLogger("[ExternalAudioStagingStore] extractMetadata failed: ${errorTypeName(err)}")
                ExtractedExternalAudioMetadata()
            } finally {
                releaseRetrieverQuietly(retriever, "extractMetadata", warningLogger)
            }
        }

        internal fun extractEmbeddedCoverWithMediaMetadataRetriever(
            file: File,
            warningLogger: (String) -> Unit = DEFAULT_WARNING_LOGGER,
            retrieverFactory: () -> MediaMetadataRetriever = ::MediaMetadataRetriever,
        ): ByteArray? {
            val retriever = retrieverFactory()
            return try {
                retriever.setDataSource(file.path)
                retriever.embeddedPicture?.takeIf { it.isNotEmpty() }
            } catch (err: Throwable) {
                if (err is VirtualMachineError) throw err
                warningLogger("[ExternalAudioStagingStore] extractEmbeddedCover failed: ${errorTypeName(err)}")
                null
            } finally {
                releaseRetrieverQuietly(retriever, "extractEmbeddedCover", warningLogger)
            }
        }

        /**
         * Cleans `<cacheDir>/external_audio/` during native cache clear while preserving any staged
         * audio files referenced in [protectedIds] (e.g., currently playing external audio) and any
         * active in-flight staging files.
         */
        fun cleanStagingCacheForNativeClear(
            cacheDir: File,
            protectedIds: Set<String> = emptySet(),
        ) {
            val validProtected = protectedIds
                .filter { AndroidLocalLibraryHelper.isValidStagedExternalAudioId(it) }
                .toSet()
            val store = ExternalAudioStagingStore(cacheDir = cacheDir)
            store.clearExceptProtected(
                protectedIds = validProtected,
                removeEmptyStagingDir = true,
            )
        }
    }

    private val coordinationState: DirectoryCoordinationState = coordinationStateFor(cacheDir)
    private val lock: ReentrantReadWriteLock
        get() = coordinationState.lock
    private val inFlightTempFileNames: MutableSet<String>
        get() = coordinationState.inFlightTempFileNames
    private val stagingDir: File
        get() = stagingDirFor(cacheDir)
    private val indexFile: File
        get() = File(stagingDir, INDEX_FILE_NAME)

    internal val indexDiskReadCount = AtomicInteger(0)
    internal val indexDiskWriteCount = AtomicInteger(0)

    internal fun invalidateIndexCacheForTesting() {
        lock.writeLock().withLock {
            coordinationState.invalidateCacheWriteLocked()
        }
    }

    private fun ensureStagingDir(): File? {
        val dir = stagingDir
        if (!dir.exists() && !dir.mkdirs()) {
            return null
        }
        return if (dir.isDirectory) dir else null
    }

    private fun resolveCanonicalRootPrefix(): String? {
        val dir = stagingDir
        if (!dir.exists() || !dir.isDirectory) return null
        return try {
            val canonical = dir.canonicalFile.path
            if (canonical.endsWith(File.separator)) canonical else canonical + File.separator
        } catch (err: IOException) {
            warningLogger("[ExternalAudioStagingStore] resolveCanonicalRootPrefix failed: ${errorTypeName(err)}")
            null
        }
    }

    private fun isSymbolicLinkCompat(file: File): Boolean {
        if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
            return try {
                Files.isSymbolicLink(file.toPath())
            } catch (err: Exception) {
                warningLogger("[ExternalAudioStagingStore] isSymbolicLinkCompat failed: ${errorTypeName(err)}")
                isSymbolicLinkLegacy(file, warningLogger)
            }
        }
        return isSymbolicLinkLegacy(file, warningLogger)
    }

    private fun moveFileCompat(
        source: File,
        target: File,
        preferAtomic: Boolean = false,
    ): Boolean = moveFileCompatHelper(
        source = source,
        target = target,
        preferAtomic = preferAtomic,
        sdkIntProvider = sdkIntProvider,
        warningLogger = warningLogger,
    )

    private fun verifyConfinedFile(file: File): File? {
        val rootPrefix = resolveCanonicalRootPrefix() ?: return null
        return try {
            if (isSymbolicLinkCompat(file)) return null
            val canonical = file.canonicalFile
            if (!canonical.path.startsWith(rootPrefix)) return null
            if (!canonical.isFile || !canonical.canRead()) return null
            canonical
        } catch (err: Exception) {
            warningLogger("[ExternalAudioStagingStore] verifyConfinedFile failed: ${errorTypeName(err)}")
            null
        }
    }

    private fun ensureIndexLoadedWriteLocked(): LinkedHashMap<String, StagedExternalAudioEntry> =
        coordinationState.ensureIndexLoadedWriteLocked(indexFile, ::readIndexLocked)

    private fun shouldTouchLru(entry: StagedExternalAudioEntry, nowMs: Long): Boolean {
        if (lruTouchThrottleMs <= 0L) return true
        return nowMs < entry.lastAccessedAtMs || (nowMs - entry.lastAccessedAtMs) >= lruTouchThrottleMs
    }

    private fun readIndexLocked(): LinkedHashMap<String, StagedExternalAudioEntry> =
        readIndexFromDisk(
            file = indexFile,
            onDiskRead = { indexDiskReadCount.incrementAndGet() },
            warningLogger = warningLogger,
        )

    private fun writeIndexLocked(entries: Map<String, StagedExternalAudioEntry>) {
        val dir = ensureStagingDir()
        if (dir == null) {
            coordinationState.invalidateCacheWriteLocked()
            return
        }
        val tmpFile = File(dir, INDEX_TEMP_FILE_NAME)
        val targetFile = File(dir, INDEX_FILE_NAME)
        try {
            indexDiskWriteCount.incrementAndGet()
            tmpFile.writeText(serializeIndexJson(entries), StandardCharsets.UTF_8)
            if (!moveFileCompat(tmpFile, targetFile, preferAtomic = true)) {
                tmpFile.delete()
                coordinationState.invalidateCacheWriteLocked()
            } else {
                coordinationState.updateCacheWriteLocked(indexFile, LinkedHashMap(entries))
            }
        } catch (err: Exception) {
            warningLogger("[ExternalAudioStagingStore] writeIndexLocked failed: ${errorTypeName(err)}")
            tmpFile.delete()
            coordinationState.invalidateCacheWriteLocked()
        }
    }

    private fun deleteQuietly(file: File?) {
        if (file == null) return
        try {
            if (file.exists() || isSymbolicLinkCompat(file)) {
                file.delete()
            }
        } catch (_: Exception) {
            // Best-effort cleanup.
        }
    }

    /**
     * Stages an Android `content://` [Uri] via [Context.getContentResolver].
     * Must be invoked on a background thread.
     */
    fun stageContentUri(
        context: Context,
        uri: Uri,
        fallbackMimeType: String? = null,
        protectedIds: Set<String> = emptySet(),
        softProtectedIds: Set<String> = emptySet(),
        softProtectedPlayingIds: Set<String> = emptySet(),
    ): ExternalAudioStageResult {
        val uriString = uri.toString()
        val resolver = context.contentResolver
        return stageContentUriWithResolvers(
            uriString = uriString,
            fallbackMimeType = fallbackMimeType,
            protectedIds = protectedIds,
            softProtectedIds = softProtectedIds,
            softProtectedPlayingIds = softProtectedPlayingIds,
            getType = { resolver.getType(uri) },
            queryDisplayNameAndSize = {
                var queriedName: String? = null
                var queriedSize = -1L
                resolver.query(
                    uri,
                    arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                    null,
                    null,
                    null,
                )?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                        if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                            queriedName = cursor.getString(nameIdx)
                        }
                        if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                            queriedSize = cursor.getLong(sizeIdx)
                        }
                    }
                }
                queriedName to queriedSize
            },
            openStream = { resolver.openInputStream(uri) },
        )
    }

    @Suppress("LongParameterList")
    internal fun stageContentUriWithResolvers(
        uriString: String,
        fallbackMimeType: String? = null,
        protectedIds: Set<String> = emptySet(),
        softProtectedIds: Set<String> = emptySet(),
        softProtectedPlayingIds: Set<String> = emptySet(),
        getType: () -> String?,
        queryDisplayNameAndSize: () -> Pair<String?, Long>,
        openStream: () -> InputStream?,
    ): ExternalAudioStageResult {
        if (!AndroidLocalLibraryHelper.isValidExternalAudioSourceUri(uriString)) {
            return ExternalAudioStageResult.Failure(REASON_INVALID_AUDIO_URI)
        }
        var displayName: String? = null
        var expectedSize = -1L
        val resolvedMime = try {
            getType()
        } catch (err: Exception) {
            warningLogger("[ExternalAudioStagingStore] stageContentUri getType failed: ${errorTypeName(err)}")
            null
        } ?: fallbackMimeType

        try {
            val (queriedName, queriedSize) = queryDisplayNameAndSize()
            displayName = queriedName
            expectedSize = queriedSize
        } catch (err: Exception) {
            // Continue with fallback displayName / size check during stream copy.
            warningLogger("[ExternalAudioStagingStore] stageContentUri query failed: ${errorTypeName(err)}")
        }

        var openStreamErrorDetail: String? = null
        val result = stageStream(
            sourceUri = uriString,
            displayName = displayName,
            mimeType = resolvedMime,
            expectedSizeBytes = expectedSize,
            openInputStream = {
                try {
                    openStream()
                } catch (err: Exception) {
                    val errorType = errorTypeName(err)
                    openStreamErrorDetail = errorType
                    warningLogger("[ExternalAudioStagingStore] stageContentUri openInputStream failed: $errorType")
                    null
                }
            },
            protectedIds = protectedIds,
            softProtectedIds = softProtectedIds,
            softProtectedPlayingIds = softProtectedPlayingIds,
        )
        return if (
            result is ExternalAudioStageResult.Failure &&
            result.reason == REASON_UNREADABLE_AUDIO &&
            result.detail == null &&
            openStreamErrorDetail != null
        ) {
            result.copy(detail = openStreamErrorDetail)
        } else {
            result
        }
    }

    private fun reserveStagingSlotWriteLocked(
        ext: String,
        expectedSizeBytes: Long,
        protectedIds: Set<String>,
    ): ReserveSlotResult {
        val ensuredDir = ensureStagingDir()
            ?: return ReserveSlotResult.Failed(
                ExternalAudioStageResult.Failure(REASON_UNREADABLE_AUDIO, "Unable to create staging directory"),
            )
        val index = LinkedHashMap(ensureIndexLoadedWriteLocked())
        pruneMissingEntriesLocked(index)
        if (exceedsProtectedQuotaLocked(index, protectedIds, expectedSizeBytes)) {
            return ReserveSlotResult.Failed(ExternalAudioStageResult.Failure(REASON_QUOTA_EXCEEDED))
        }
        val generatedId = idGenerator()
        require(AndroidLocalLibraryHelper.isValidStagedExternalAudioId(generatedId)) {
            "Generated staged external audio ID is invalid"
        }
        val tempFileName = "$generatedId.tmp"
        inFlightTempFileNames.add(tempFileName)
        return ReserveSlotResult.Reserved(
            dir = ensuredDir,
            stagedId = generatedId,
            finalFileName = "$generatedId.$ext",
            tempFileName = tempFileName,
        )
    }

    private fun commitStagedEntryWriteLocked(
        entry: StagedExternalAudioEntry,
        tempFile: File,
        targetFile: File,
        protectedIds: Set<String>,
        softProtectedIds: Set<String>,
        softProtectedPlayingIds: Set<String>,
    ): ExternalAudioStageResult {
        val index = LinkedHashMap(ensureIndexLoadedWriteLocked())
        pruneMissingEntriesLocked(index)
        if (exceedsProtectedQuotaLocked(index, protectedIds, entry.fileSize)) {
            deleteQuietly(tempFile)
            deleteQuietly(targetFile)
            return ExternalAudioStageResult.Failure(REASON_QUOTA_EXCEEDED)
        }
        if (!moveFileCompat(tempFile, targetFile, preferAtomic = false)) {
            deleteQuietly(tempFile)
            deleteQuietly(targetFile)
            return ExternalAudioStageResult.Failure(REASON_UNREADABLE_AUDIO, "Failed to commit staged audio file")
        }
        val verifiedTarget = verifyConfinedFile(targetFile)
        if (verifiedTarget == null) {
            deleteQuietly(tempFile)
            deleteQuietly(targetFile)
            return ExternalAudioStageResult.Failure(REASON_INVALID_AUDIO_URI, "Staged file escaped staging boundary")
        }
        index[entry.id] = entry
        val effectiveProtected = protectedIds + entry.id
        evictLruLocked(
            index = index,
            protectedIds = effectiveProtected,
            softProtectedIds = softProtectedIds,
            softProtectedPlayingIds = softProtectedPlayingIds,
        )
        writeIndexLocked(index)
        return ExternalAudioStageResult.Success(entry = entry, file = verifiedTarget)
    }

    /**
     * Pure-JVM testable staging entrypoint: validates [sourceUri] as strict `content://`,
     * copies bytes into `<cacheDir>/external_audio/` with size limits, extracts metadata,
     * persists the index, and enforces LRU quotas.
     */
    @Suppress("LongParameterList")
    fun stageStream(
        sourceUri: String?,
        displayName: String?,
        mimeType: String?,
        expectedSizeBytes: Long = -1L,
        openInputStream: () -> InputStream?,
        protectedIds: Set<String> = emptySet(),
        softProtectedIds: Set<String> = emptySet(),
        softProtectedPlayingIds: Set<String> = emptySet(),
    ): ExternalAudioStageResult {
        if (!AndroidLocalLibraryHelper.isValidExternalAudioSourceUri(sourceUri)) {
            return ExternalAudioStageResult.Failure(REASON_INVALID_AUDIO_URI)
        }
        if (!isSupportedExternalAudio(displayName, mimeType)) {
            return ExternalAudioStageResult.Failure(REASON_UNSUPPORTED_AUDIO_FORMAT)
        }
        if (expectedSizeBytes > maxFileBytes) {
            return ExternalAudioStageResult.Failure(REASON_FILE_TOO_LARGE)
        }
        val ext = resolveAudioExtension(displayName, mimeType)
            ?: return ExternalAudioStageResult.Failure(REASON_UNSUPPORTED_AUDIO_FORMAT)

        // Atomically ensure the staging directory exists, verify hard-protected quota, and register the
        // in-flight temp file under the shared directory lock so concurrent cache clears cannot
        // delete the newly created directory before staging begins.
        val slot = lock.writeLock().withLock {
            reserveStagingSlotWriteLocked(ext, expectedSizeBytes, protectedIds)
        }
        val reserved = when (slot) {
            is ReserveSlotResult.Failed -> return slot.failure
            is ReserveSlotResult.Reserved -> slot
        }
        try {
            val tempFile = File(reserved.dir, reserved.tempFileName)
            val targetFile = File(reserved.dir, reserved.finalFileName)
            val copied = when (
                val copyResult = copyStreamToTempFile(
                    tempFile = tempFile,
                    maxFileBytes = maxFileBytes,
                    openInputStream = openInputStream,
                    verifyConfined = ::verifyConfinedFile,
                    deleteQuietly = ::deleteQuietly,
                )
            ) {
                is CopyStreamResult.Failed -> return copyResult.failure
                is CopyStreamResult.Copied -> copyResult
            }
            val sanitizedDisplayName = AndroidFileExportHelper.sanitizeExportFileName(
                rawName = displayName,
                fallback = "Audio.$ext",
            )
            val resolvedMime = AndroidLocalLibraryHelper.guessMimeType(sanitizedDisplayName, mimeType)
            val extracted = try {
                metadataExtractor(copied.verifiedTempFile)
            } catch (err: Throwable) {
                if (err is VirtualMachineError) throw err
                warningLogger("[ExternalAudioStagingStore] metadataExtractor failed: ${errorTypeName(err)}")
                ExtractedExternalAudioMetadata()
            }
            val now = clockMs()
            val entry = StagedExternalAudioEntry(
                id = reserved.stagedId,
                fileName = reserved.finalFileName,
                displayName = sanitizedDisplayName,
                mimeType = resolvedMime,
                fileSize = copied.bytesWritten,
                durationMs = extracted.durationMs.coerceAtLeast(0L),
                title = extracted.title?.trim()?.takeIf { it.isNotEmpty() },
                artist = extracted.artist?.trim()?.takeIf { it.isNotEmpty() },
                album = extracted.album?.trim()?.takeIf { it.isNotEmpty() },
                hasEmbeddedCover = extracted.hasEmbeddedCover,
                createdAtMs = now,
                lastAccessedAtMs = now,
            )

            return lock.writeLock().withLock {
                commitStagedEntryWriteLocked(
                    entry = entry,
                    tempFile = tempFile,
                    targetFile = targetFile,
                    protectedIds = protectedIds,
                    softProtectedIds = softProtectedIds,
                    softProtectedPlayingIds = softProtectedPlayingIds,
                )
            }
        } finally {
            lock.writeLock().withLock {
                inFlightTempFileNames.remove(reserved.tempFileName)
            }
        }
    }

    /**
     * Resolves an opaque staged URI (`folia-external-audio://staged/<id>`) or bare `<id>` against
     * the persisted index and verifies canonical-path confinement inside `<cacheDir>/external_audio/`.
     */
    fun resolveStagedEntry(
        stagedUriOrId: String?,
        touchLru: Boolean = true,
    ): ResolvedStagedExternalAudio? {
        val id = AndroidLocalLibraryHelper.parseStagedExternalAudioId(stagedUriOrId) ?: return null
        lock.readLock().withLock {
            val snapshot = coordinationState.validCachedIndexReadLocked(indexFile)
            if (snapshot != null) {
                val entry = snapshot[id] ?: return null
                val verified = verifyConfinedFile(File(stagingDir, entry.fileName))
                if (verified != null && (!touchLru || !shouldTouchLru(entry, clockMs()))) {
                    return ResolvedStagedExternalAudio(entry = entry, file = verified)
                }
            }
        }
        return resolveStagedEntryWriteLocked(id = id, touchLru = touchLru)
    }

    private fun resolveStagedEntryWriteLocked(
        id: String,
        touchLru: Boolean,
    ): ResolvedStagedExternalAudio? = lock.writeLock().withLock {
        val index = ensureIndexLoadedWriteLocked()
        val entry = index[id] ?: return null
        val verified = verifyConfinedFile(File(stagingDir, entry.fileName))
        if (verified == null) {
            val updatedIndex = LinkedHashMap(index)
            updatedIndex.remove(id)
            writeIndexLocked(updatedIndex)
            return null
        }
        val now = clockMs()
        val actualEntry = if (touchLru && shouldTouchLru(entry, now)) {
            val updated = entry.copy(lastAccessedAtMs = now)
            val updatedIndex = LinkedHashMap(index)
            updatedIndex[id] = updated
            writeIndexLocked(updatedIndex)
            updated
        } else {
            entry
        }
        ResolvedStagedExternalAudio(entry = actualEntry, file = verified)
    }

    fun isStagedUriAvailable(stagedUriOrId: String?): Boolean =
        resolveStagedEntry(stagedUriOrId, touchLru = false) != null

    fun extractEmbeddedCover(stagedUriOrId: String?): ByteArray? {
        val resolved = resolveStagedEntry(stagedUriOrId, touchLru = false) ?: return null
        return try {
            coverExtractor(resolved.file)?.takeIf { it.isNotEmpty() }
        } catch (err: Throwable) {
            if (err is VirtualMachineError) throw err
            warningLogger("[ExternalAudioStagingStore] coverExtractor failed: ${errorTypeName(err)}")
            null
        }
    }

    fun listEntries(): List<StagedExternalAudioEntry> {
        lock.readLock().withLock {
            val snapshot = coordinationState.validCachedIndexReadLocked(indexFile)
            if (snapshot != null) {
                return snapshot.values.toList()
            }
        }
        return lock.writeLock().withLock {
            ensureIndexLoadedWriteLocked().values.toList()
        }
    }

    fun clearExceptProtected(
        protectedIds: Set<String> = emptySet(),
        removeEmptyStagingDir: Boolean = false,
    ) {
        lock.writeLock().withLock {
            val dir = stagingDir
            if (!dir.exists() || !dir.isDirectory) {
                coordinationState.updateCacheWriteLocked(indexFile, LinkedHashMap())
                return
            }
            val index = ensureIndexLoadedWriteLocked()
            val kept = LinkedHashMap<String, StagedExternalAudioEntry>()
            val keptFileNames = HashSet<String>()
            for ((id, entry) in index) {
                if (id in protectedIds) {
                    val verified = verifyConfinedFile(File(dir, entry.fileName))
                    if (verified != null) {
                        kept[id] = entry
                        keptFileNames.add(entry.fileName)
                    }
                }
            }
            dir.listFiles()?.forEach { child ->
                if (child.name == INDEX_FILE_NAME || child.name == INDEX_TEMP_FILE_NAME) return@forEach
                if (child.name !in keptFileNames && child.name !in inFlightTempFileNames) {
                    if (child.isDirectory && !isSymbolicLinkCompat(child)) {
                        child.deleteRecursively()
                    } else {
                        deleteQuietly(child)
                    }
                }
            }
            if (kept.isEmpty()) {
                deleteQuietly(indexFile)
                deleteQuietly(File(dir, INDEX_TEMP_FILE_NAME))
                if (removeEmptyStagingDir && inFlightTempFileNames.isEmpty()) {
                    dir.delete()
                }
                coordinationState.updateCacheWriteLocked(indexFile, LinkedHashMap())
            } else {
                writeIndexLocked(kept)
            }
        }
    }

    private fun pruneMissingEntriesLocked(index: LinkedHashMap<String, StagedExternalAudioEntry>) {
        val dir = stagingDir
        val missingIds = index.values
            .filter { verifyConfinedFile(File(dir, it.fileName)) == null }
            .map { it.id }
        for (missing in missingIds) {
            index.remove(missing)
        }
    }

    private fun exceedsProtectedQuotaLocked(
        index: LinkedHashMap<String, StagedExternalAudioEntry>,
        protectedIds: Set<String>,
        incomingSizeBytes: Long,
    ): Boolean {
        if (maxFileCount <= 0 || maxTotalBytes <= 0L) return true
        var protectedCount = 0
        var protectedBytes = 0L
        for (existing in index.values) {
            if (existing.id in protectedIds) {
                protectedCount += 1
                protectedBytes += existing.fileSize
            }
        }
        if (protectedCount + 1 > maxFileCount) {
            return true
        }
        return if (incomingSizeBytes > 0L) {
            protectedBytes >= maxTotalBytes || incomingSizeBytes > maxTotalBytes - protectedBytes
        } else {
            protectedBytes >= maxTotalBytes
        }
    }

    private fun evictLruLocked(
        index: LinkedHashMap<String, StagedExternalAudioEntry>,
        protectedIds: Set<String>,
        softProtectedIds: Set<String> = emptySet(),
        softProtectedPlayingIds: Set<String> = emptySet(),
    ) {
        val dir = stagingDir
        // Prune stale index entries whose files no longer exist on disk.
        pruneMissingEntriesLocked(index)

        var totalBytes = index.values.sumOf { it.fileSize }
        val candidates = index.values
            .filter { it.id !in protectedIds }
            .sortedWith(
                compareBy<StagedExternalAudioEntry> { entry ->
                    when {
                        entry.id in softProtectedPlayingIds -> 2
                        entry.id in softProtectedIds -> 1
                        else -> 0
                    }
                }.thenBy { it.lastAccessedAtMs }
                    .thenBy { it.createdAtMs },
            )

        for (candidate in candidates) {
            if (index.size <= maxFileCount && totalBytes <= maxTotalBytes) break
            deleteQuietly(File(dir, candidate.fileName))
            index.remove(candidate.id)
            totalBytes = (totalBytes - candidate.fileSize).coerceAtLeast(0L)
        }

        // Remove orphaned files not tracked in index (keep active .tmp files out of deletion only if needed;
        // .tmp files are cleaned on staging failure and stale ones can be removed on clear).
        val trackedFileNames = index.values.mapTo(HashSet()) { it.fileName }
        dir.listFiles()?.forEach { child ->
            val name = child.name
            if (name == INDEX_FILE_NAME || name == INDEX_TEMP_FILE_NAME || name.endsWith(".tmp")) {
                return@forEach
            }
            if (name !in trackedFileNames) {
                deleteQuietly(child)
            }
        }
    }
}
