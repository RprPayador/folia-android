package top.izuna.foliamajor.android.local

import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Log
import top.izuna.foliamajor.android.FoliaBridgeWebViewClient
import top.izuna.foliamajor.android.LocalInterceptResponse
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.InputStream

private const val TAG = "FoliaLocalMediaProxy"

data class LocalMediaFileMeta(
    val size: Long,
    val mimeType: String,
    val displayName: String? = null,
)

data class OpenedLocalMediaStream(
    val stream: InputStream,
    val alreadyPositioned: Boolean = false,
    val extraCloseable: AutoCloseable? = null,
)

/**
 * Abstraction over Android ContentResolver so [AndroidLocalMediaProxy] can be fully unit-tested
 * on the JVM without Android framework instrumentation.
 */
interface LocalMediaDataSource {
    fun getAuthorizedTreeUris(): Set<String>
    fun queryFileMeta(documentUri: String): LocalMediaFileMeta?
    fun openStream(documentUri: String, startOffset: Long): OpenedLocalMediaStream?
    fun extractEmbeddedCover(documentUri: String): ByteArray?
}

/**
 * Same-origin local media streaming proxy for `/__folia_local_media`.
 * Enforces SAF tree authorization, supports HTTP Range (206 Partial Content / 416),
 * HEAD requests, CORS preflight, and embedded cover extraction without Base64 audio bridging.
 */
class AndroidLocalMediaProxy(
    private val dataSource: LocalMediaDataSource,
    private val externalAudioStagingStore: ExternalAudioStagingStore? = null,
) {
    internal var warnLogger: (String, String) -> Unit = { tag, message -> Log.w(tag, message) }
    internal var stagedFileStreamOpener: (File) -> FileInputStream = { file -> FileInputStream(file) }

    companion object {
        fun create(
            context: Context,
            externalAudioStagingStore: ExternalAudioStagingStore = ExternalAudioStagingStore.create(context.applicationContext),
        ): AndroidLocalMediaProxy = AndroidLocalMediaProxy(
            dataSource = AndroidContentResolverMediaDataSource(context.applicationContext),
            externalAudioStagingStore = externalAudioStagingStore,
        )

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

    /**
     * Checks whether [documentUri] is an opaque managed staged external audio URI whose backing file
     * exists in the persisted index and passes `File.canonicalPath` confinement inside `cacheDir/external_audio/`.
     */
    fun isAuthorizedExternalAudioUri(documentUri: String?): Boolean {
        val clean = documentUri?.trim().orEmpty()
        if (!clean.startsWith(AndroidLocalLibraryHelper.EXTERNAL_AUDIO_STAGED_URI_PREFIX, ignoreCase = true)) {
            return false
        }
        return externalAudioStagingStore?.isStagedUriAvailable(clean) == true
    }

    fun clearAuthorizedExternalAudioUris(protectedIds: Set<String> = emptySet()) {
        externalAudioStagingStore?.clearExceptProtected(protectedIds)
    }

    internal fun handleRequest(
        method: String?,
        encodedQuery: String?,
        requestHeaders: Map<String, String>?,
    ): LocalInterceptResponse {
        val corsOrigin = resolveCorsOrigin(requestHeaders)
        val upperMethod = method?.trim()?.uppercase() ?: "GET"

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
                    "Access-Control-Allow-Headers" to "Range, Accept, Content-Type",
                    "Access-Control-Expose-Headers" to "Content-Range, Content-Length, Accept-Ranges",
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
                encoding = null,
                statusCode = 405,
                reasonPhrase = "Method Not Allowed",
                headers = mapOf(
                    "Allow" to "GET, HEAD, OPTIONS",
                    "Access-Control-Allow-Origin" to corsOrigin,
                ),
                body = ByteArray(0),
            )
        }

        val treeUri = FoliaBridgeWebViewClient.extractEncodedQueryParam(
            encodedQuery,
            AndroidLocalLibraryHelper.QUERY_PARAM_TREE_URI,
        )?.trim().orEmpty()
        val docUri = FoliaBridgeWebViewClient.extractEncodedQueryParam(
            encodedQuery,
            AndroidLocalLibraryHelper.QUERY_PARAM_DOCUMENT_URI,
        )?.trim().orEmpty()
        val kind = FoliaBridgeWebViewClient.extractEncodedQueryParam(
            encodedQuery,
            AndroidLocalLibraryHelper.QUERY_PARAM_KIND,
        )?.trim()?.lowercase() ?: "audio"

        val isExternalAudioRequest = treeUri == AndroidLocalLibraryHelper.EXTERNAL_AUDIO_TREE_URI
        val resolvedStagedExternalAudio = if (isExternalAudioRequest) {
            if (!docUri.startsWith(AndroidLocalLibraryHelper.EXTERNAL_AUDIO_STAGED_URI_PREFIX, ignoreCase = true)) {
                return buildSimpleError(403, "Forbidden", corsOrigin)
            }
            externalAudioStagingStore?.resolveStagedEntry(docUri, touchLru = !isHead)
                ?: return buildSimpleError(403, "Forbidden", corsOrigin)
        } else {
            null
        }
        if (!isExternalAudioRequest) {
            val authorizedTrees = dataSource.getAuthorizedTreeUris()
            if (!AndroidLocalLibraryHelper.isDocumentUriWithinTree(treeUri, docUri, authorizedTrees)) {
                return buildSimpleError(403, "Forbidden", corsOrigin)
            }
        }

        if (kind == "embeddedcover") {
            val coverBytes = if (resolvedStagedExternalAudio != null) {
                externalAudioStagingStore?.extractEmbeddedCover(resolvedStagedExternalAudio.entry.stagedUri)
            } else {
                dataSource.extractEmbeddedCover(docUri)
            } ?: return buildSimpleError(404, "Not Found", corsOrigin)
            if (coverBytes.isEmpty()) {
                return buildSimpleError(404, "Not Found", corsOrigin)
            }
            val mime = AndroidLocalLibraryHelper.detectImageMimeType(coverBytes)
            val headers = FoliaBridgeWebViewClient.buildMediaCorsHeaders(
                ok = true,
                isPlaylist = false,
                contentLength = coverBytes.size.toLong(),
                contentRange = null,
                acceptRanges = "bytes",
                cacheMaxAgeSeconds = 86400,
                contentType = mime,
                corsOrigin = corsOrigin,
            )
            return LocalInterceptResponse(
                mimeType = mime,
                encoding = null,
                statusCode = 200,
                reasonPhrase = "OK",
                headers = headers,
                body = if (isHead) ByteArray(0) else coverBytes,
            )
        }

        if (kind == "lyric") {
            if (resolvedStagedExternalAudio != null) {
                return buildSimpleError(404, "Not Found", corsOrigin)
            }
            val meta = dataSource.queryFileMeta(docUri)
                ?: return buildSimpleError(404, "Not Found", corsOrigin)
            val maxBytes = if (meta.size >= 0L) {
                minOf(meta.size, AndroidLocalLibraryHelper.MAX_LYRIC_FILE_BYTES)
            } else {
                AndroidLocalLibraryHelper.MAX_LYRIC_FILE_BYTES
            }
            val headers = FoliaBridgeWebViewClient.buildMediaCorsHeaders(
                ok = true,
                isPlaylist = false,
                contentLength = if (meta.size >= 0L) maxBytes else null,
                contentRange = null,
                acceptRanges = "none",
                cacheMaxAgeSeconds = 3600,
                contentType = "text/plain; charset=utf-8",
                corsOrigin = corsOrigin,
            )
            if (isHead) {
                return LocalInterceptResponse(
                    mimeType = "text/plain",
                    encoding = "utf-8",
                    statusCode = 200,
                    reasonPhrase = "OK",
                    headers = headers,
                    stream = ByteArrayInputStream(ByteArray(0)),
                )
            }
            val opened = dataSource.openStream(docUri, 0L)
                ?: return buildSimpleError(404, "Not Found", corsOrigin)
            val bounded = RangedInputStream(
                delegate = opened.stream,
                startOffset = 0L,
                maxBytes = maxBytes,
                alreadyPositioned = true,
                extraCloseable = opened.extraCloseable,
            )
            return LocalInterceptResponse(
                mimeType = "text/plain",
                encoding = "utf-8",
                statusCode = 200,
                reasonPhrase = "OK",
                headers = headers,
                stream = bounded,
            )
        }

        val meta = if (resolvedStagedExternalAudio != null) {
            val file = resolvedStagedExternalAudio.file
            LocalMediaFileMeta(
                size = file.length(),
                mimeType = resolvedStagedExternalAudio.entry.mimeType,
                displayName = resolvedStagedExternalAudio.entry.displayName,
            )
        } else {
            dataSource.queryFileMeta(docUri)
        } ?: return buildSimpleError(404, "Not Found", corsOrigin)
        val resolvedMime = AndroidLocalLibraryHelper.guessMimeType(meta.displayName, meta.mimeType)
        val rangeHeader = findHeaderIgnoreCase(requestHeaders, "Range")
        val rangeResult = AndroidLocalLibraryHelper.parseByteRange(rangeHeader, meta.size)
        val cacheMaxAge = if (kind == "cover") 86400 else 3600

        fun openResolvedStream(startOffset: Long): OpenedLocalMediaStream? {
            if (resolvedStagedExternalAudio != null) {
                var fis: FileInputStream? = null
                return try {
                    fis = stagedFileStreamOpener(resolvedStagedExternalAudio.file)
                    if (startOffset > 0L) {
                        fis.channel.position(startOffset)
                    }
                    OpenedLocalMediaStream(stream = fis, alreadyPositioned = true)
                } catch (err: Exception) {
                    fis?.let { stream ->
                        runCatching { stream.close() }
                    }
                    warnLogger(
                        TAG,
                        "[AndroidLocalMediaProxy] openResolvedStream kind=$kind startOffset=$startOffset failed (${err.javaClass.simpleName})",
                    )
                    null
                }
            }
            return dataSource.openStream(docUri, startOffset)
        }

        when (rangeResult) {
            is ByteRangeResult.Unsatisfiable -> {
                val headers = FoliaBridgeWebViewClient.buildMediaCorsHeaders(
                    ok = false,
                    isPlaylist = false,
                    contentLength = 0L,
                    contentRange = "bytes */${rangeResult.totalLength}",
                    acceptRanges = "bytes",
                    cacheMaxAgeSeconds = 0,
                    contentType = "text/plain",
                    corsOrigin = corsOrigin,
                )
                return LocalInterceptResponse(
                    mimeType = "text/plain",
                    encoding = null,
                    statusCode = 416,
                    reasonPhrase = "Range Not Satisfiable",
                    headers = headers,
                    body = ByteArray(0),
                )
            }

            is ByteRangeResult.Partial -> {
                val headers = FoliaBridgeWebViewClient.buildMediaCorsHeaders(
                    ok = true,
                    isPlaylist = false,
                    contentLength = rangeResult.contentLength,
                    contentRange = rangeResult.contentRange,
                    acceptRanges = "bytes",
                    cacheMaxAgeSeconds = cacheMaxAge,
                    contentType = resolvedMime,
                    corsOrigin = corsOrigin,
                )
                if (isHead) {
                    return LocalInterceptResponse(
                        mimeType = resolvedMime,
                        encoding = null,
                        statusCode = 206,
                        reasonPhrase = "Partial Content",
                        headers = headers,
                        stream = ByteArrayInputStream(ByteArray(0)),
                    )
                }
                val opened = openResolvedStream(rangeResult.start)
                    ?: return buildSimpleError(404, "Not Found", corsOrigin)
                val bounded = RangedInputStream(
                    delegate = opened.stream,
                    startOffset = rangeResult.start,
                    maxBytes = rangeResult.contentLength,
                    alreadyPositioned = opened.alreadyPositioned,
                    extraCloseable = opened.extraCloseable,
                )
                return LocalInterceptResponse(
                    mimeType = resolvedMime,
                    encoding = null,
                    statusCode = 206,
                    reasonPhrase = "Partial Content",
                    headers = headers,
                    stream = bounded,
                )
            }

            ByteRangeResult.Full -> {
                val headers = FoliaBridgeWebViewClient.buildMediaCorsHeaders(
                    ok = true,
                    isPlaylist = false,
                    contentLength = if (meta.size >= 0L) meta.size else null,
                    contentRange = null,
                    acceptRanges = if (meta.size >= 0L) "bytes" else "none",
                    cacheMaxAgeSeconds = cacheMaxAge,
                    contentType = resolvedMime,
                    corsOrigin = corsOrigin,
                )
                if (isHead) {
                    return LocalInterceptResponse(
                        mimeType = resolvedMime,
                        encoding = null,
                        statusCode = 200,
                        reasonPhrase = "OK",
                        headers = headers,
                        stream = ByteArrayInputStream(ByteArray(0)),
                    )
                }
                val opened = openResolvedStream(0L)
                    ?: return buildSimpleError(404, "Not Found", corsOrigin)
                val stream = if (opened.extraCloseable != null) {
                    RangedInputStream(
                        delegate = opened.stream,
                        startOffset = 0L,
                        maxBytes = if (meta.size > 0L) meta.size else Long.MAX_VALUE,
                        alreadyPositioned = true,
                        extraCloseable = opened.extraCloseable,
                    )
                } else {
                    opened.stream
                }
                return LocalInterceptResponse(
                    mimeType = resolvedMime,
                    encoding = null,
                    statusCode = 200,
                    reasonPhrase = "OK",
                    headers = headers,
                    stream = stream,
                )
            }
        }
    }

    private fun buildSimpleError(statusCode: Int, reasonPhrase: String, corsOrigin: String): LocalInterceptResponse {
        val headers = FoliaBridgeWebViewClient.buildMediaCorsHeaders(
            ok = false,
            isPlaylist = false,
            contentLength = 0L,
            contentRange = null,
            acceptRanges = null,
            cacheMaxAgeSeconds = 0,
            contentType = "text/plain",
            corsOrigin = corsOrigin,
        )
        return LocalInterceptResponse(
            mimeType = "text/plain",
            encoding = null,
            statusCode = statusCode,
            reasonPhrase = reasonPhrase,
            headers = headers,
            body = ByteArray(0),
        )
    }
}

internal class AndroidContentResolverMediaDataSource(
    private val context: Context,
) : LocalMediaDataSource {
    internal var warnLogger: (String, String) -> Unit = { tag, message -> Log.w(tag, message) }

    private fun logWarn(operation: String, err: Exception, details: String? = null) {
        val suffix = if (details.isNullOrEmpty()) "" else " $details"
        warnLogger(TAG, "[AndroidLocalMediaProxy] $operation$suffix failed (${err.javaClass.simpleName})")
    }

    private fun uriMetadata(uri: Uri): String =
        "scheme=${uri.scheme ?: "unknown"} authority=${uri.authority ?: "unknown"}"

    override fun getAuthorizedTreeUris(): Set<String> {
        return try {
            context.contentResolver.persistedUriPermissions
                .filter { it.isReadPermission }
                .map { it.uri.toString() }
                .toSet()
        } catch (err: Exception) {
            logWarn("getAuthorizedTreeUris", err)
            emptySet()
        }
    }

    override fun queryFileMeta(documentUri: String): LocalMediaFileMeta? {
        val uri = try {
            Uri.parse(documentUri)
        } catch (err: Exception) {
            logWarn("queryFileMeta parseUri", err)
            return null
        }
        if (!uri.scheme.equals("content", ignoreCase = true)) {
            return null
        }
        val resolver = context.contentResolver
        var displayName: String? = null
        var size = -1L
        val mimeType = try {
            resolver.getType(uri)
        } catch (err: Exception) {
            logWarn("queryFileMeta getType", err, uriMetadata(uri))
            null
        }
        try {
            resolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                null,
                null,
                null,
            )?.use { cursor ->
                if (!cursor.moveToFirst()) return null
                val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                    displayName = cursor.getString(nameIdx)
                }
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                    size = cursor.getLong(sizeIdx)
                }
            }
        } catch (err: Exception) {
            logWarn("queryFileMeta query", err, uriMetadata(uri))
            return null
        }
        if (size < 0L) {
            try {
                resolver.openFileDescriptor(uri, "r")?.use { pfd ->
                    if (pfd.statSize >= 0L) {
                        size = pfd.statSize
                    }
                }
            } catch (err: Exception) {
                // Keep size as -1 if provider does not expose statSize.
                logWarn("queryFileMeta statSize", err, uriMetadata(uri))
            }
        }
        return LocalMediaFileMeta(
            size = size,
            mimeType = AndroidLocalLibraryHelper.guessMimeType(displayName, mimeType),
            displayName = displayName,
        )
    }

    override fun openStream(documentUri: String, startOffset: Long): OpenedLocalMediaStream? {
        val uri = try {
            Uri.parse(documentUri)
        } catch (err: Exception) {
            logWarn("openStream parseUri", err, "startOffset=$startOffset")
            return null
        }
        if (!uri.scheme.equals("content", ignoreCase = true)) {
            return null
        }
        val resolver = context.contentResolver
        // Prefer ParcelFileDescriptor + FileChannel.position(startOffset) for O(1) seek on large FLAC/WAV files.
        if (startOffset > 0L) {
            try {
                val pfd = resolver.openFileDescriptor(uri, "r")
                if (pfd != null) {
                    val fis = FileInputStream(pfd.fileDescriptor)
                    try {
                        fis.channel.position(startOffset)
                        return OpenedLocalMediaStream(
                            stream = fis,
                            alreadyPositioned = true,
                            extraCloseable = pfd,
                        )
                    } catch (err: Exception) {
                        logWarn("openStream channelPosition", err, "startOffset=$startOffset ${uriMetadata(uri)}")
                        try {
                            fis.close()
                        } catch (_: Exception) {
                            // Ignore cleanup failure before fallback.
                        }
                        try {
                            pfd.close()
                        } catch (_: Exception) {
                            // Ignore cleanup failure before fallback.
                        }
                    }
                }
            } catch (err: Exception) {
                // Fall back to sequential InputStream skip.
                logWarn("openStream openFileDescriptor", err, "startOffset=$startOffset ${uriMetadata(uri)}")
            }
        }

        val stream = try {
            resolver.openInputStream(uri)
        } catch (err: Exception) {
            logWarn("openStream openInputStream", err, "startOffset=$startOffset ${uriMetadata(uri)}")
            null
        } ?: return null
        return OpenedLocalMediaStream(stream = stream, alreadyPositioned = false)
    }

    override fun extractEmbeddedCover(documentUri: String): ByteArray? {
        val uri = try {
            Uri.parse(documentUri)
        } catch (err: Exception) {
            logWarn("extractEmbeddedCover parseUri", err)
            return null
        }
        if (!uri.scheme.equals("content", ignoreCase = true)) {
            return null
        }
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(context, uri)
            retriever.embeddedPicture
        } catch (err: Exception) {
            logWarn("extractEmbeddedCover", err, uriMetadata(uri))
            null
        } finally {
            try {
                retriever.release()
            } catch (_: Exception) {
                // Ignore MediaMetadataRetriever release errors.
            }
        }
    }
}
