package top.izuna.foliamajor.android.local

import android.content.Context
import android.content.Intent
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.DocumentsContract
import android.util.Log
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.charset.StandardCharsets
import java.util.concurrent.CancellationException
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.Executors
import java.util.concurrent.ThreadFactory
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReferenceArray

private const val TAG = "FoliaSafLocalLibrary"

data class SafDirectoryInfo(
    val treeUri: String,
    val displayName: String,
    val readable: Boolean,
)

data class SafSnapshotFileEntry(
    val name: String,
    val relativePath: String,
    val kind: String,
    val size: Long,
    val lastModified: Long,
    val documentUri: String,
    val mimeType: String,
)

data class SafAudioTrackEntry(
    val documentUri: String,
    val fileName: String,
    val folderName: String,
    val relativePath: String,
    val size: Long,
    val lastModified: Long,
    val mimeType: String,
    val reused: Boolean,
    val durationMs: Long,
    val bitrate: Int,
    val title: String?,
    val artist: String?,
    val albumArtist: String?,
    val album: String?,
    val trackNumber: Int?,
    val discNumber: Int?,
    val hasEmbeddedCover: Boolean? = null,
)

data class SafLyricFileEntry(
    val name: String,
    val relativePath: String,
    val kind: String,
    val size: Long,
    val lastModified: Long,
    val documentUri: String,
)

data class SafCoverFileEntry(
    val name: String,
    val relativePath: String,
    val folderName: String,
    val size: Long,
    val lastModified: Long,
    val documentUri: String,
    val mimeType: String,
)

data class SafScanResult(
    val treeUri: String,
    val rootFolderName: String,
    val relevantFileCount: Int,
    val ignoreRuleCount: Int,
    val unreadablePaths: List<String>,
    val files: List<SafSnapshotFileEntry>,
    val audioTracks: List<SafAudioTrackEntry>,
    val lyrics: List<SafLyricFileEntry>,
    val covers: List<SafCoverFileEntry>,
)

internal interface SafLocalLibraryClient {
    fun persistTreePermission(treeUri: Uri): Boolean
    fun releaseTreePermission(treeUriString: String): Boolean
    fun resolveTreeDisplayName(treeUri: Uri): String
    fun listAuthorizedDirectories(): List<SafDirectoryInfo>
    fun checkTreePermission(treeUriString: String): SafDirectoryInfo
    fun scanTree(
        treeUriString: String,
        rootFolderNameOverride: String? = null,
        ignoredFolderPaths: Set<String> = emptySet(),
        knownSignatures: Map<String, String> = emptyMap(),
        isCancelled: () -> Boolean = { false },
        onProgress: (completed: Int, total: Int, folderName: String) -> Unit = { _, _, _ -> },
    ): SafScanResult
}

internal data class SafPersistedPermission(
    val uri: Uri,
    val isReadPermission: Boolean,
)

internal data class SafRawChildDocument(
    val documentId: String,
    val displayName: String?,
    val mimeType: String?,
    val size: Long,
    val lastModified: Long,
)

internal interface SafAudioMetadataSession : AutoCloseable {
    fun extractMetadata(keyCode: Int): String?
    fun extractEmbeddedPicture(): ByteArray?
}

/**
 * Minimal abstraction over Android SAF framework primitives ([Uri], [DocumentsContract],
 * [android.content.ContentResolver], [MediaMetadataRetriever]) so [AndroidSafLocalLibrary]
 * can be deterministically unit-tested on the JVM without altering Android runtime behavior.
 */
internal interface SafDocumentBackend {
    fun parseUri(uriString: String): Uri
    fun takePersistableReadPermission(treeUri: Uri)
    fun releasePersistableReadPermission(treeUri: Uri)
    fun getPersistedUriPermissions(): List<SafPersistedPermission>
    fun getTreeDocumentId(treeUri: Uri): String
    fun buildDocumentUriUsingTree(treeUri: Uri, documentId: String): Uri
    fun queryRootDisplayName(treeUri: Uri, treeDocId: String): String?
    fun isTreeRootReadable(treeUri: Uri, treeDocId: String): Boolean
    fun listChildDocuments(
        treeUri: Uri,
        parentDocId: String,
        checkCancelled: () -> Unit,
    ): List<SafRawChildDocument>?
    fun openInputStream(documentUri: Uri): InputStream?
    fun openAudioMetadataSession(documentUri: Uri): SafAudioMetadataSession
}

private class AndroidContentResolverSafBackend(
    private val context: Context,
) : SafDocumentBackend {
    companion object {
        private val CHILD_PROJECTION = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
        )
        private val ROOT_PROJECTION = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
        )
    }

    override fun parseUri(uriString: String): Uri = Uri.parse(uriString)

    override fun takePersistableReadPermission(treeUri: Uri) {
        context.contentResolver.takePersistableUriPermission(
            treeUri,
            Intent.FLAG_GRANT_READ_URI_PERMISSION,
        )
    }

    override fun releasePersistableReadPermission(treeUri: Uri) {
        context.contentResolver.releasePersistableUriPermission(
            treeUri,
            Intent.FLAG_GRANT_READ_URI_PERMISSION,
        )
    }

    override fun getPersistedUriPermissions(): List<SafPersistedPermission> =
        context.contentResolver.persistedUriPermissions.map { perm ->
            SafPersistedPermission(
                uri = perm.uri,
                isReadPermission = perm.isReadPermission,
            )
        }

    override fun getTreeDocumentId(treeUri: Uri): String =
        DocumentsContract.getTreeDocumentId(treeUri)

    override fun buildDocumentUriUsingTree(treeUri: Uri, documentId: String): Uri =
        DocumentsContract.buildDocumentUriUsingTree(treeUri, documentId)

    override fun queryRootDisplayName(treeUri: Uri, treeDocId: String): String? {
        val rootDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId)
        context.contentResolver.query(rootDocUri, ROOT_PROJECTION, null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                    return cursor.getString(nameIdx)
                }
            }
        }
        return null
    }

    override fun isTreeRootReadable(treeUri: Uri, treeDocId: String): Boolean {
        val rootDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId)
        return context.contentResolver.query(rootDocUri, ROOT_PROJECTION, null, null, null)?.use { cursor ->
            cursor.moveToFirst()
        } ?: false
    }

    override fun listChildDocuments(
        treeUri: Uri,
        parentDocId: String,
        checkCancelled: () -> Unit,
    ): List<SafRawChildDocument>? {
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
        val cursor = context.contentResolver.query(childrenUri, CHILD_PROJECTION, null, null, null)
            ?: return null
        val results = ArrayList<SafRawChildDocument>()
        cursor.use { c ->
            val idIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
            val nameIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
            val mimeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
            val sizeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
            val modIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED)

            while (c.moveToNext()) {
                checkCancelled()
                val docId = if (idIdx >= 0 && !c.isNull(idIdx)) c.getString(idIdx) else continue
                val name = if (nameIdx >= 0 && !c.isNull(nameIdx)) c.getString(nameIdx) else null
                val mime = if (mimeIdx >= 0 && !c.isNull(mimeIdx)) c.getString(mimeIdx) else null
                val size = if (sizeIdx >= 0 && !c.isNull(sizeIdx)) c.getLong(sizeIdx) else 0L
                val mod = if (modIdx >= 0 && !c.isNull(modIdx)) c.getLong(modIdx) else 0L
                results.add(SafRawChildDocument(docId, name, mime, size, mod))
            }
        }
        return results
    }

    override fun openInputStream(documentUri: Uri): InputStream? =
        context.contentResolver.openInputStream(documentUri)

    override fun openAudioMetadataSession(documentUri: Uri): SafAudioMetadataSession {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(context, documentUri)
            object : SafAudioMetadataSession {
                override fun extractMetadata(keyCode: Int): String? = retriever.extractMetadata(keyCode)
                override fun extractEmbeddedPicture(): ByteArray? = retriever.embeddedPicture
                override fun close() {
                    retriever.release()
                }
            }
        } catch (err: Throwable) {
            try {
                retriever.release()
            } catch (_: Exception) {
                // Ignore release errors.
            }
            throw err
        }
    }
}

/**
 * Android Storage Access Framework (SAF) directory authorization, permission verification,
 * recursive document-tree traversal, and basic MediaMetadataRetriever extraction.
 */
class AndroidSafLocalLibrary internal constructor(
    private val backend: SafDocumentBackend,
    metadataConcurrency: Int = DEFAULT_METADATA_CONCURRENCY,
    private val warnLogger: (String, String) -> Unit = { tag, message -> Log.w(tag, message) },
) : SafLocalLibraryClient {

    constructor(context: Context) : this(AndroidContentResolverSafBackend(context.applicationContext))

    companion object {
        internal const val MAX_IGNORE_FILE_BYTES = 256 * 1024
        internal const val MAX_SCAN_DEPTH = 32
        internal const val DEFAULT_METADATA_CONCURRENCY = 4
        internal const val MAX_METADATA_CONCURRENCY = 4
    }

    private val maxMetadataConcurrency: Int = metadataConcurrency.coerceIn(1, MAX_METADATA_CONCURRENCY)

    private fun logWarn(operation: String, err: Exception) {
        warnLogger(TAG, "[AndroidSafLocalLibrary] $operation failed (${err.javaClass.simpleName})")
    }

    override fun persistTreePermission(treeUri: Uri): Boolean {
        return try {
            backend.takePersistableReadPermission(treeUri)
            true
        } catch (err: Exception) {
            logWarn("persistTreePermission", err)
            false
        }
    }

    override fun releaseTreePermission(treeUriString: String): Boolean {
        val uri = try {
            backend.parseUri(treeUriString)
        } catch (err: Exception) {
            logWarn("releaseTreePermission parseUri", err)
            return false
        }
        return try {
            backend.releasePersistableReadPermission(uri)
            true
        } catch (err: Exception) {
            logWarn("releaseTreePermission", err)
            false
        }
    }

    override fun resolveTreeDisplayName(treeUri: Uri): String {
        val treeDocId = try {
            backend.getTreeDocumentId(treeUri)
        } catch (err: Exception) {
            logWarn("resolveTreeDisplayName getTreeDocumentId", err)
            null
        }
        if (!treeDocId.isNullOrBlank()) {
            try {
                val name = backend.queryRootDisplayName(treeUri, treeDocId)?.trim().orEmpty()
                if (name.isNotEmpty()) return name
            } catch (err: Exception) {
                // Fall back to parsing treeDocId.
                logWarn("resolveTreeDisplayName queryRootDisplayName", err)
            }
        }
        return AndroidLocalLibraryHelper.fallbackDisplayNameFromTreeId(treeDocId)
    }

    override fun listAuthorizedDirectories(): List<SafDirectoryInfo> {
        val persisted = try {
            backend.getPersistedUriPermissions()
        } catch (err: Exception) {
            logWarn("listAuthorizedDirectories", err)
            return emptyList()
        }
        return persisted
            .filter { it.isReadPermission }
            .map { perm ->
                val uri = perm.uri
                val readable = isTreeReadable(uri)
                SafDirectoryInfo(
                    treeUri = uri.toString(),
                    displayName = resolveTreeDisplayName(uri),
                    readable = readable,
                )
            }
    }

    override fun checkTreePermission(treeUriString: String): SafDirectoryInfo {
        val uri = try {
            backend.parseUri(treeUriString)
        } catch (err: Exception) {
            logWarn("checkTreePermission parseUri", err)
            return SafDirectoryInfo(treeUri = treeUriString, displayName = "", readable = false)
        }
        val persisted = try {
            backend.getPersistedUriPermissions().any { perm ->
                perm.isReadPermission && perm.uri.toString() == treeUriString
            }
        } catch (err: Exception) {
            logWarn("checkTreePermission getPersistedUriPermissions", err)
            false
        }
        if (!persisted) {
            return SafDirectoryInfo(
                treeUri = treeUriString,
                displayName = resolveTreeDisplayName(uri),
                readable = false,
            )
        }
        val readable = isTreeReadable(uri)
        return SafDirectoryInfo(
            treeUri = treeUriString,
            displayName = resolveTreeDisplayName(uri),
            readable = readable,
        )
    }

    private fun isTreeReadable(treeUri: Uri): Boolean {
        return try {
            val treeDocId = backend.getTreeDocumentId(treeUri)
            backend.isTreeRootReadable(treeUri, treeDocId)
        } catch (err: Exception) {
            logWarn("isTreeReadable", err)
            false
        }
    }

    private data class RawChildEntry(
        val documentId: String,
        val name: String,
        val mimeType: String,
        val size: Long,
        val lastModified: Long,
    ) {
        val isDirectory: Boolean
            get() = mimeType == DocumentsContract.Document.MIME_TYPE_DIR
    }

    private data class PendingAudioFile(
        val documentUri: Uri,
        val fileName: String,
        val folderName: String,
        val relativePath: String,
        val size: Long,
        val lastModified: Long,
        val mimeType: String,
    )

    private data class IndexedPendingAudio(
        val originalIndex: Int,
        val audio: PendingAudioFile,
    )

    private class ScanProgressReporter(
        private val totalAudio: Int,
        private val rootFolderName: String,
        private val isCancelled: () -> Boolean,
        private val onProgress: (completed: Int, total: Int, folderName: String) -> Unit,
    ) {
        private val completedCounter = AtomicInteger(0)
        private val lock = Any()
        private var lastReportedCompleted = 0

        fun recordCompleted() {
            val completed = completedCounter.incrementAndGet()
            if (completed != totalAudio && completed % 5 != 0) return
            if (isCancelled()) return
            synchronized(lock) {
                if (isCancelled() || completed <= lastReportedCompleted) return
                lastReportedCompleted = completed
                onProgress(completed, totalAudio, rootFolderName)
            }
        }
    }

    private fun buildReusedTrackEntry(audio: PendingAudioFile): SafAudioTrackEntry =
        SafAudioTrackEntry(
            documentUri = audio.documentUri.toString(),
            fileName = audio.fileName,
            folderName = audio.folderName,
            relativePath = audio.relativePath,
            size = audio.size,
            lastModified = audio.lastModified,
            mimeType = audio.mimeType,
            reused = true,
            durationMs = 0L,
            bitrate = 0,
            title = null,
            artist = null,
            albumArtist = null,
            album = null,
            trackNumber = null,
            discNumber = null,
            hasEmbeddedCover = null,
        )

    private fun runMetadataWorkerLoop(
        uncachedAudios: List<IndexedPendingAudio>,
        nextTaskIndex: AtomicInteger,
        results: AtomicReferenceArray<SafAudioTrackEntry?>,
        progressReporter: ScanProgressReporter,
        cancelled: AtomicBoolean,
        effectiveCancelled: () -> Boolean,
    ) {
        while (true) {
            if (effectiveCancelled()) {
                cancelled.set(true)
                checkCancelled(effectiveCancelled)
            }
            val taskPos = nextTaskIndex.getAndIncrement()
            if (taskPos >= uncachedAudios.size) break
            val item = uncachedAudios[taskPos]
            val track = try {
                extractAudioMetadata(item.audio, effectiveCancelled)
            } catch (err: CancellationException) {
                cancelled.set(true)
                throw err
            }
            results.set(item.originalIndex, track)
            if (effectiveCancelled()) {
                cancelled.set(true)
                checkCancelled(effectiveCancelled)
            }
            progressReporter.recordCompleted()
        }
    }

    private fun rethrowWorkerFailure(err: ExecutionException): Nothing {
        val toThrow: Throwable = when (val cause = err.cause) {
            is CancellationException, is RuntimeException, is Error -> cause
            else -> IllegalStateException("Unexpected SAF metadata worker failure", cause ?: err)
        }
        throw toThrow
    }

    private fun awaitMetadataWorkers(
        workerCount: Int,
        completionService: ExecutorCompletionService<Unit>,
        cancelled: AtomicBoolean,
        effectiveCancelled: () -> Boolean,
    ) {
        repeat(workerCount) {
            checkCancelled(effectiveCancelled)
            try {
                completionService.take().get()
            } catch (err: InterruptedException) {
                cancelled.set(true)
                Thread.currentThread().interrupt()
                throw CancellationException("SAF local library scan interrupted").apply { initCause(err) }
            } catch (err: ExecutionException) {
                cancelled.set(true)
                rethrowWorkerFailure(err)
            }
        }
    }

    private fun extractUncachedMetadata(
        uncachedAudios: List<IndexedPendingAudio>,
        results: AtomicReferenceArray<SafAudioTrackEntry?>,
        progressReporter: ScanProgressReporter,
        isCancelled: () -> Boolean,
    ) {
        if (uncachedAudios.isEmpty()) return
        val workerCount = minOf(maxMetadataConcurrency, uncachedAudios.size)
        if (workerCount <= 1) {
            for (item in uncachedAudios) {
                checkCancelled(isCancelled)
                val track = extractAudioMetadata(item.audio, isCancelled)
                results.set(item.originalIndex, track)
                checkCancelled(isCancelled)
                progressReporter.recordCompleted()
            }
            return
        }

        val cancelled = AtomicBoolean(false)
        val effectiveCancelled: () -> Boolean = { cancelled.get() || isCancelled() }
        val nextTaskIndex = AtomicInteger(0)
        val threadSeq = AtomicInteger(0)
        val pool = Executors.newFixedThreadPool(
            workerCount,
            ThreadFactory { runnable ->
                Thread(runnable, "folia-saf-meta-${threadSeq.incrementAndGet()}").apply {
                    isDaemon = true
                }
            },
        )
        val completionService = ExecutorCompletionService<Unit>(pool)
        var completedNormally = false
        try {
            repeat(workerCount) {
                completionService.submit {
                    runMetadataWorkerLoop(
                        uncachedAudios = uncachedAudios,
                        nextTaskIndex = nextTaskIndex,
                        results = results,
                        progressReporter = progressReporter,
                        cancelled = cancelled,
                        effectiveCancelled = effectiveCancelled,
                    )
                }
            }
            awaitMetadataWorkers(workerCount, completionService, cancelled, effectiveCancelled)
            completedNormally = true
        } finally {
            if (completedNormally) {
                pool.shutdown()
            } else {
                cancelled.set(true)
                pool.shutdownNow()
            }
        }
    }

    private fun checkCancelled(isCancelled: () -> Boolean) {
        if (isCancelled() || Thread.currentThread().isInterrupted) {
            throw CancellationException("SAF local library scan cancelled")
        }
    }

    override fun scanTree(
        treeUriString: String,
        rootFolderNameOverride: String?,
        ignoredFolderPaths: Set<String>,
        knownSignatures: Map<String, String>,
        isCancelled: () -> Boolean,
        onProgress: (completed: Int, total: Int, folderName: String) -> Unit,
    ): SafScanResult {
        checkCancelled(isCancelled)
        val treeUri = backend.parseUri(treeUriString)
        val treeDocId = backend.getTreeDocumentId(treeUri)
        val rootFolderName = rootFolderNameOverride?.trim()?.takeIf { it.isNotEmpty() }
            ?: resolveTreeDisplayName(treeUri)

        val snapshotFiles = ArrayList<SafSnapshotFileEntry>()
        val pendingAudios = ArrayList<PendingAudioFile>()
        val lyrics = ArrayList<SafLyricFileEntry>()
        val covers = ArrayList<SafCoverFileEntry>()
        val unreadablePaths = ArrayList<String>()
        var ignoreRuleCount = 0
        val visitedDocIds = HashSet<String>().apply { add(treeDocId) }

        fun traverse(
            parentDocId: String,
            currentPath: String,
            inheritedMatchers: List<FoliaIgnoreMatcher>,
            isRoot: Boolean,
            depth: Int,
        ) {
            checkCancelled(isCancelled)
            val rawChildren = ArrayList<RawChildEntry>()
            try {
                val queried = backend.listChildDocuments(treeUri, parentDocId) {
                    checkCancelled(isCancelled)
                } ?: throw IllegalStateException("SAF directory query returned null cursor for $currentPath")

                for (entry in queried) {
                    checkCancelled(isCancelled)
                    val name = entry.displayName?.trim().orEmpty()
                    if (name.isEmpty() || name == "." || name == "..") continue
                    val mime = entry.mimeType.orEmpty()
                    val size = entry.size.coerceAtLeast(0L)
                    val mod = entry.lastModified.coerceAtLeast(0L)
                    rawChildren.add(RawChildEntry(entry.documentId, name, mime, size, mod))
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (isRoot) {
                    throw err
                }
                logWarn("scanTree subtree", err)
                unreadablePaths.add(currentPath)
                return
            }

            checkCancelled(isCancelled)
            rawChildren.sortBy { it.name.lowercase() }

            val directoryRelativePath = if (currentPath == rootFolderName) {
                ""
            } else {
                currentPath.removePrefix("$rootFolderName/")
            }

            val ignoreEntry = rawChildren.firstOrNull { !it.isDirectory && it.name == ".foliaignore" }
            val activeMatchers = if (ignoreEntry != null) {
                try {
                    checkCancelled(isCancelled)
                    val ignoreUri = backend.buildDocumentUriUsingTree(treeUri, ignoreEntry.documentId)
                    val ignoreText = readTextFile(ignoreUri, MAX_IGNORE_FILE_BYTES)
                    val localMatcher = FoliaIgnoreMatcher.create(ignoreText.orEmpty(), directoryRelativePath)
                    ignoreRuleCount += localMatcher.ruleCount
                    if (localMatcher.ruleCount > 0) inheritedMatchers + localMatcher else inheritedMatchers
                } catch (err: CancellationException) {
                    throw err
                } catch (err: Exception) {
                    logWarn("scanTree .foliaignore", err)
                    inheritedMatchers
                }
            } else {
                inheritedMatchers
            }

            for (child in rawChildren) {
                checkCancelled(isCancelled)
                if (!child.isDirectory && child.name == ".foliaignore") continue
                val entryPath = "$currentPath/${child.name}"
                if (child.isDirectory && entryPath in ignoredFolderPaths) {
                    continue
                }
                val importRelativePath = entryPath.removePrefix("$rootFolderName/")
                if (FoliaIgnoreMatcher.isIgnoredByMatchers(activeMatchers, importRelativePath, child.isDirectory)) {
                    continue
                }

                if (child.isDirectory) {
                    if (depth >= MAX_SCAN_DEPTH) {
                        warnLogger(
                            TAG,
                            "[AndroidSafLocalLibrary] scanTree skipped directory exceeding max depth ($MAX_SCAN_DEPTH)",
                        )
                        continue
                    }
                    if (!visitedDocIds.add(child.documentId)) {
                        warnLogger(
                            TAG,
                            "[AndroidSafLocalLibrary] scanTree skipped cyclic or duplicate directory (depth=${depth + 1})",
                        )
                        continue
                    }
                    traverse(child.documentId, entryPath, activeMatchers, isRoot = false, depth = depth + 1)
                    continue
                }

                val kind = AndroidLocalLibraryHelper.classifyFileKind(child.name)
                if (kind == LocalFileKind.OTHER || kind == LocalFileKind.IGNORE_FILE) continue

                val docUri = backend.buildDocumentUriUsingTree(treeUri, child.documentId)
                val resolvedMime = AndroidLocalLibraryHelper.guessMimeType(child.name, child.mimeType)
                snapshotFiles.add(
                    SafSnapshotFileEntry(
                        name = child.name,
                        relativePath = entryPath,
                        kind = kind.wireValue,
                        size = child.size,
                        lastModified = child.lastModified,
                        documentUri = docUri.toString(),
                        mimeType = resolvedMime,
                    ),
                )

                when (kind) {
                    LocalFileKind.AUDIO -> {
                        pendingAudios.add(
                            PendingAudioFile(
                                documentUri = docUri,
                                fileName = child.name,
                                folderName = currentPath,
                                relativePath = entryPath,
                                size = child.size,
                                lastModified = child.lastModified,
                                mimeType = resolvedMime,
                            ),
                        )
                    }

                    LocalFileKind.LYRIC, LocalFileKind.TRANSLATION_LYRIC -> {
                        lyrics.add(
                            SafLyricFileEntry(
                                name = child.name,
                                relativePath = entryPath,
                                kind = kind.wireValue,
                                size = child.size,
                                lastModified = child.lastModified,
                                documentUri = docUri.toString(),
                            ),
                        )
                    }

                    LocalFileKind.COVER -> {
                        covers.add(
                            SafCoverFileEntry(
                                name = child.name,
                                relativePath = entryPath,
                                folderName = currentPath,
                                size = child.size,
                                lastModified = child.lastModified,
                                documentUri = docUri.toString(),
                                mimeType = resolvedMime,
                            ),
                        )
                    }

                    else -> Unit
                }
            }
        }

        traverse(treeDocId, rootFolderName, emptyList(), isRoot = true, depth = 0)
        checkCancelled(isCancelled)

        val totalAudio = pendingAudios.size
        if (totalAudio > 0) {
            onProgress(0, totalAudio, rootFolderName)
        }

        val results = AtomicReferenceArray<SafAudioTrackEntry?>(totalAudio)
        val uncachedAudios = ArrayList<IndexedPendingAudio>()
        val scanCancelled = AtomicBoolean(false)
        val effectiveCancelled: () -> Boolean = { scanCancelled.get() || isCancelled() }
        val progressReporter = ScanProgressReporter(
            totalAudio = totalAudio,
            rootFolderName = rootFolderName,
            isCancelled = effectiveCancelled,
            onProgress = onProgress,
        )

        for ((index, audio) in pendingAudios.withIndex()) {
            checkCancelled(effectiveCancelled)
            val signature = "${audio.relativePath}::${audio.size}::${audio.lastModified}"
            val isReused = knownSignatures[audio.relativePath] == signature
            if (isReused) {
                results.set(index, buildReusedTrackEntry(audio))
                progressReporter.recordCompleted()
            } else {
                uncachedAudios.add(IndexedPendingAudio(index, audio))
            }
        }

        try {
            extractUncachedMetadata(
                uncachedAudios = uncachedAudios,
                results = results,
                progressReporter = progressReporter,
                isCancelled = effectiveCancelled,
            )
        } catch (err: CancellationException) {
            scanCancelled.set(true)
            throw err
        }

        checkCancelled(effectiveCancelled)
        val audioTracks = ArrayList<SafAudioTrackEntry>(totalAudio)
        for (i in 0 until totalAudio) {
            val entry = results.get(i)
                ?: error("Missing SAF audio track entry at index $i")
            audioTracks.add(entry)
        }

        return SafScanResult(
            treeUri = treeUriString,
            rootFolderName = rootFolderName,
            relevantFileCount = snapshotFiles.size,
            ignoreRuleCount = ignoreRuleCount,
            unreadablePaths = unreadablePaths,
            files = snapshotFiles,
            audioTracks = audioTracks,
            lyrics = lyrics,
            covers = covers,
        )
    }

    private fun extractAudioMetadata(
        audio: PendingAudioFile,
        isCancelled: () -> Boolean,
    ): SafAudioTrackEntry {
        checkCancelled(isCancelled)
        var session: SafAudioMetadataSession? = null
        var durationMs = 0L
        var bitrate = 0
        var title: String? = null
        var artist: String? = null
        var albumArtist: String? = null
        var album: String? = null
        var trackNumber: Int? = null
        var discNumber: Int? = null

        try {
            checkCancelled(isCancelled)
            session = backend.openAudioMetadataSession(audio.documentUri)
            checkCancelled(isCancelled)
            durationMs = session.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                ?.toLongOrNull()
                ?.coerceAtLeast(0L)
                ?: 0L
            bitrate = session.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE)
                ?.toIntOrNull()
                ?.coerceAtLeast(0)
                ?: 0
            title = session.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE)?.trim()?.takeIf { it.isNotEmpty() }
            artist = session.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)?.trim()?.takeIf { it.isNotEmpty() }
            albumArtist = session.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST)?.trim()?.takeIf { it.isNotEmpty() }
            album = session.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM)?.trim()?.takeIf { it.isNotEmpty() }
            trackNumber = AndroidLocalLibraryHelper.parsePositiveTrackIndex(
                session.extractMetadata(MediaMetadataRetriever.METADATA_KEY_CD_TRACK_NUMBER),
            )
            discNumber = AndroidLocalLibraryHelper.parsePositiveTrackIndex(
                session.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DISC_NUMBER),
            )
            checkCancelled(isCancelled)
        } catch (err: CancellationException) {
            throw err
        } catch (err: Exception) {
            // Fall back to filename metadata on frontend if MediaMetadataRetriever cannot read tags.
            logWarn("extractAudioMetadata", err)
        } finally {
            try {
                session?.close()
            } catch (_: Exception) {
                // Ignore release errors.
            }
        }

        return SafAudioTrackEntry(
            documentUri = audio.documentUri.toString(),
            fileName = audio.fileName,
            folderName = audio.folderName,
            relativePath = audio.relativePath,
            size = audio.size,
            lastModified = audio.lastModified,
            mimeType = audio.mimeType,
            reused = false,
            durationMs = durationMs,
            bitrate = bitrate,
            title = title,
            artist = artist,
            albumArtist = albumArtist,
            album = album,
            trackNumber = trackNumber,
            discNumber = discNumber,
            hasEmbeddedCover = null,
        )
    }

    private fun readTextFile(uri: Uri, maxBytes: Int): String? {
        return try {
            backend.openInputStream(uri)?.use { input ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(8192)
                var total = 0
                while (total < maxBytes) {
                    val toRead = minOf(buf.size, maxBytes - total)
                    val count = input.read(buf, 0, toRead)
                    if (count <= 0) break
                    out.write(buf, 0, count)
                    total += count
                }
                val bytes = out.toByteArray()
                decodeTextWithBom(bytes)
            }
        } catch (err: CancellationException) {
            throw err
        } catch (err: Exception) {
            logWarn("readTextFile", err)
            null
        }
    }

    private fun decodeTextWithBom(bytes: ByteArray): String {
        if (bytes.size >= 2) {
            if (bytes[0] == 0xFF.toByte() && bytes[1] == 0xFE.toByte()) {
                return String(bytes, 2, bytes.size - 2, StandardCharsets.UTF_16LE)
            }
            if (bytes[0] == 0xFE.toByte() && bytes[1] == 0xFF.toByte()) {
                return String(bytes, 2, bytes.size - 2, StandardCharsets.UTF_16BE)
            }
        }
        if (bytes.size >= 3 &&
            bytes[0] == 0xEF.toByte() &&
            bytes[1] == 0xBB.toByte() &&
            bytes[2] == 0xBF.toByte()
        ) {
            return String(bytes, 3, bytes.size - 3, StandardCharsets.UTF_8)
        }
        return String(bytes, StandardCharsets.UTF_8)
    }
}
