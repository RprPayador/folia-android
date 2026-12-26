package top.izuna.foliamajor.android.local

import android.content.Context
import android.content.Intent
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.DocumentsContract
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.util.concurrent.CancellationException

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
    val hasEmbeddedCover: Boolean,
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

/**
 * Android Storage Access Framework (SAF) directory authorization, permission verification,
 * recursive document-tree traversal, and basic MediaMetadataRetriever extraction.
 */
class AndroidSafLocalLibrary(
    private val context: Context,
) : SafLocalLibraryClient {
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
        private const val MAX_IGNORE_FILE_BYTES = 256 * 1024
    }

    override fun persistTreePermission(treeUri: Uri): Boolean {
        return try {
            context.contentResolver.takePersistableUriPermission(
                treeUri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION,
            )
            true
        } catch (_: Exception) {
            false
        }
    }

    override fun releaseTreePermission(treeUriString: String): Boolean {
        val uri = try {
            Uri.parse(treeUriString)
        } catch (_: Exception) {
            return false
        }
        return try {
            context.contentResolver.releasePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION,
            )
            true
        } catch (_: Exception) {
            false
        }
    }

    override fun resolveTreeDisplayName(treeUri: Uri): String {
        val treeDocId = try {
            DocumentsContract.getTreeDocumentId(treeUri)
        } catch (_: Exception) {
            null
        }
        if (!treeDocId.isNullOrBlank()) {
            try {
                val rootDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId)
                context.contentResolver.query(rootDocUri, ROOT_PROJECTION, null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                        if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                            val name = cursor.getString(nameIdx)?.trim().orEmpty()
                            if (name.isNotEmpty()) return name
                        }
                    }
                }
            } catch (_: Exception) {
                // Fall back to parsing treeDocId.
            }
        }
        return AndroidLocalLibraryHelper.fallbackDisplayNameFromTreeId(treeDocId)
    }

    override fun listAuthorizedDirectories(): List<SafDirectoryInfo> {
        val persisted = try {
            context.contentResolver.persistedUriPermissions
        } catch (_: Exception) {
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
            Uri.parse(treeUriString)
        } catch (_: Exception) {
            return SafDirectoryInfo(treeUri = treeUriString, displayName = "", readable = false)
        }
        val persisted = try {
            context.contentResolver.persistedUriPermissions.any { perm ->
                perm.isReadPermission && perm.uri.toString() == treeUriString
            }
        } catch (_: Exception) {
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
            val treeDocId = DocumentsContract.getTreeDocumentId(treeUri)
            val rootDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId)
            context.contentResolver.query(rootDocUri, ROOT_PROJECTION, null, null, null)?.use { cursor ->
                cursor.moveToFirst()
            } ?: false
        } catch (_: Exception) {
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
        val treeUri = Uri.parse(treeUriString)
        val treeDocId = DocumentsContract.getTreeDocumentId(treeUri)
        val rootFolderName = rootFolderNameOverride?.trim()?.takeIf { it.isNotEmpty() }
            ?: resolveTreeDisplayName(treeUri)

        val snapshotFiles = ArrayList<SafSnapshotFileEntry>()
        val pendingAudios = ArrayList<PendingAudioFile>()
        val lyrics = ArrayList<SafLyricFileEntry>()
        val covers = ArrayList<SafCoverFileEntry>()
        val unreadablePaths = ArrayList<String>()
        var ignoreRuleCount = 0

        fun traverse(
            parentDocId: String,
            currentPath: String,
            inheritedMatchers: List<FoliaIgnoreMatcher>,
            isRoot: Boolean,
        ) {
            checkCancelled(isCancelled)
            val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
            val rawChildren = ArrayList<RawChildEntry>()
            try {
                context.contentResolver.query(childrenUri, CHILD_PROJECTION, null, null, null)?.use { cursor ->
                    val idIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                    val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                    val mimeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
                    val sizeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
                    val modIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED)

                    while (cursor.moveToNext()) {
                        checkCancelled(isCancelled)
                        val docId = if (idIdx >= 0 && !cursor.isNull(idIdx)) cursor.getString(idIdx) else continue
                        val name = if (nameIdx >= 0 && !cursor.isNull(nameIdx)) cursor.getString(nameIdx)?.trim().orEmpty() else ""
                        if (name.isEmpty() || name == "." || name == "..") continue
                        val mime = if (mimeIdx >= 0 && !cursor.isNull(mimeIdx)) cursor.getString(mimeIdx).orEmpty() else ""
                        val size = if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) cursor.getLong(sizeIdx).coerceAtLeast(0L) else 0L
                        val mod = if (modIdx >= 0 && !cursor.isNull(modIdx)) cursor.getLong(modIdx).coerceAtLeast(0L) else 0L
                        rawChildren.add(RawChildEntry(docId, name, mime, size, mod))
                    }
                } ?: throw IllegalStateException("SAF directory query returned null cursor for $currentPath")
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (isRoot) {
                    throw err
                }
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
                checkCancelled(isCancelled)
                val ignoreUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, ignoreEntry.documentId)
                val ignoreText = readTextFile(ignoreUri, MAX_IGNORE_FILE_BYTES)
                val localMatcher = FoliaIgnoreMatcher.create(ignoreText.orEmpty(), directoryRelativePath)
                ignoreRuleCount += localMatcher.ruleCount
                if (localMatcher.ruleCount > 0) inheritedMatchers + localMatcher else inheritedMatchers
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
                    traverse(child.documentId, entryPath, activeMatchers, isRoot = false)
                    continue
                }

                val kind = AndroidLocalLibraryHelper.classifyFileKind(child.name)
                if (kind == LocalFileKind.OTHER || kind == LocalFileKind.IGNORE_FILE) continue

                val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, child.documentId)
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

        traverse(treeDocId, rootFolderName, emptyList(), isRoot = true)
        checkCancelled(isCancelled)

        val totalAudio = pendingAudios.size
        if (totalAudio > 0) {
            onProgress(0, totalAudio, rootFolderName)
        }

        val audioTracks = ArrayList<SafAudioTrackEntry>(totalAudio)
        for ((index, audio) in pendingAudios.withIndex()) {
            checkCancelled(isCancelled)
            val signature = "${audio.relativePath}::${audio.size}::${audio.lastModified}"
            val isReused = knownSignatures[audio.relativePath] == signature
            val track = if (isReused) {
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
                    hasEmbeddedCover = false,
                )
            } else {
                extractAudioMetadata(audio, isCancelled)
            }
            audioTracks.add(track)
            val completed = index + 1
            if (completed == totalAudio || completed % 5 == 0) {
                checkCancelled(isCancelled)
                onProgress(completed, totalAudio, rootFolderName)
            }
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
        val retriever = MediaMetadataRetriever()
        var durationMs = 0L
        var bitrate = 0
        var title: String? = null
        var artist: String? = null
        var albumArtist: String? = null
        var album: String? = null
        var trackNumber: Int? = null
        var discNumber: Int? = null
        var hasEmbeddedCover = false

        try {
            checkCancelled(isCancelled)
            retriever.setDataSource(context, audio.documentUri)
            checkCancelled(isCancelled)
            durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                ?.toLongOrNull()
                ?.coerceAtLeast(0L)
                ?: 0L
            bitrate = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE)
                ?.toIntOrNull()
                ?.coerceAtLeast(0)
                ?: 0
            title = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE)?.trim()?.takeIf { it.isNotEmpty() }
            artist = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)?.trim()?.takeIf { it.isNotEmpty() }
            albumArtist = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST)?.trim()?.takeIf { it.isNotEmpty() }
            album = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM)?.trim()?.takeIf { it.isNotEmpty() }
            trackNumber = AndroidLocalLibraryHelper.parsePositiveTrackIndex(
                retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_CD_TRACK_NUMBER),
            )
            discNumber = AndroidLocalLibraryHelper.parsePositiveTrackIndex(
                retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DISC_NUMBER),
            )
            checkCancelled(isCancelled)
            hasEmbeddedCover = try {
                val picture = retriever.embeddedPicture
                picture != null && picture.isNotEmpty()
            } catch (_: Exception) {
                false
            }
        } catch (err: CancellationException) {
            throw err
        } catch (_: Exception) {
            // Fall back to filename metadata on frontend if MediaMetadataRetriever cannot read tags.
        } finally {
            try {
                retriever.release()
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
            hasEmbeddedCover = hasEmbeddedCover,
        )
    }

    private fun readTextFile(uri: Uri, maxBytes: Int): String? {
        return try {
            context.contentResolver.openInputStream(uri)?.use { input ->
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
        } catch (_: Exception) {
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
