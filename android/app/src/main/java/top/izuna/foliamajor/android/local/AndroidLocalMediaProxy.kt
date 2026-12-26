package top.izuna.foliamajor.android.local

import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.OpenableColumns
import top.izuna.foliamajor.android.FoliaBridgeWebViewClient
import top.izuna.foliamajor.android.LocalInterceptResponse
import java.io.ByteArrayInputStream
import java.io.FileInputStream
import java.io.InputStream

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
) {
    private val externalAudioLock = Any()
    private val authorizedExternalAudioUris = LinkedHashSet<String>()

    companion object {
        const val MAX_AUTHORIZED_EXTERNAL_AUDIO_URIS = 32

        fun create(context: Context): AndroidLocalMediaProxy =
            AndroidLocalMediaProxy(AndroidContentResolverMediaDataSource(context.applicationContext))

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
     * Registers a single external audio URI explicitly received via `ACTION_VIEW` in this session.
     * Uses a bounded LRU-like set so only explicitly opened URIs are readable via the local proxy.
     */
    fun authorizeExternalAudioUri(documentUri: String?): Boolean {
        val clean = documentUri?.trim().orEmpty()
        if (!AndroidLocalLibraryHelper.isValidExternalAudioUri(clean)) return false
        synchronized(externalAudioLock) {
            authorizedExternalAudioUris.remove(clean)
            authorizedExternalAudioUris.add(clean)
            while (authorizedExternalAudioUris.size > MAX_AUTHORIZED_EXTERNAL_AUDIO_URIS) {
                val oldest = authorizedExternalAudioUris.iterator().next()
                authorizedExternalAudioUris.remove(oldest)
            }
        }
        return true
    }

    fun isAuthorizedExternalAudioUri(documentUri: String?): Boolean {
        val clean = documentUri?.trim().orEmpty()
        if (clean.isEmpty()) return false
        synchronized(externalAudioLock) {
            return authorizedExternalAudioUris.contains(clean)
        }
    }

    fun clearAuthorizedExternalAudioUris() {
        synchronized(externalAudioLock) {
            authorizedExternalAudioUris.clear()
        }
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

        val isExternalSessionAuthorized =
            treeUri == AndroidLocalLibraryHelper.EXTERNAL_AUDIO_TREE_URI &&
                isAuthorizedExternalAudioUri(docUri)
        val authorizedTrees = if (isExternalSessionAuthorized) emptySet() else dataSource.getAuthorizedTreeUris()
        if (!isExternalSessionAuthorized && !AndroidLocalLibraryHelper.isDocumentUriWithinTree(treeUri, docUri, authorizedTrees)) {
            return buildSimpleError(403, "Forbidden", corsOrigin)
        }

        if (kind == "embeddedcover") {
            val coverBytes = dataSource.extractEmbeddedCover(docUri)
                ?: return buildSimpleError(404, "Not Found", corsOrigin)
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

        val meta = dataSource.queryFileMeta(docUri)
            ?: return buildSimpleError(404, "Not Found", corsOrigin)
        val resolvedMime = AndroidLocalLibraryHelper.guessMimeType(meta.displayName, meta.mimeType)
        val rangeHeader = findHeaderIgnoreCase(requestHeaders, "Range")
        val rangeResult = AndroidLocalLibraryHelper.parseByteRange(rangeHeader, meta.size)
        val cacheMaxAge = if (kind == "cover") 86400 else 3600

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
                val opened = dataSource.openStream(docUri, rangeResult.start)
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
                val opened = dataSource.openStream(docUri, 0L)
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

    override fun getAuthorizedTreeUris(): Set<String> {
        return try {
            context.contentResolver.persistedUriPermissions
                .filter { it.isReadPermission }
                .map { it.uri.toString() }
                .toSet()
        } catch (_: Exception) {
            emptySet()
        }
    }

    override fun queryFileMeta(documentUri: String): LocalMediaFileMeta? {
        val uri = try {
            Uri.parse(documentUri)
        } catch (_: Exception) {
            return null
        }
        if (uri.scheme.equals("file", ignoreCase = true)) {
            val path = uri.path ?: return null
            val file = java.io.File(path)
            if (!file.isFile || !file.canRead()) return null
            return LocalMediaFileMeta(
                size = file.length(),
                mimeType = AndroidLocalLibraryHelper.guessMimeType(file.name, null),
                displayName = file.name,
            )
        }
        val resolver = context.contentResolver
        var displayName: String? = null
        var size = -1L
        val mimeType = try {
            resolver.getType(uri)
        } catch (_: Exception) {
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
        } catch (_: Exception) {
            return null
        }
        if (size < 0L) {
            try {
                resolver.openFileDescriptor(uri, "r")?.use { pfd ->
                    if (pfd.statSize >= 0L) {
                        size = pfd.statSize
                    }
                }
            } catch (_: Exception) {
                // Keep size as -1 if provider does not expose statSize.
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
        } catch (_: Exception) {
            return null
        }
        if (uri.scheme.equals("file", ignoreCase = true)) {
            val path = uri.path ?: return null
            val file = java.io.File(path)
            if (!file.isFile || !file.canRead()) return null
            return try {
                val fis = FileInputStream(file)
                if (startOffset > 0L) {
                    fis.channel.position(startOffset)
                }
                OpenedLocalMediaStream(stream = fis, alreadyPositioned = true)
            } catch (_: Exception) {
                null
            }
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
                    } catch (_: Exception) {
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
            } catch (_: Exception) {
                // Fall back to sequential InputStream skip.
            }
        }

        val stream = try {
            resolver.openInputStream(uri)
        } catch (_: Exception) {
            null
        } ?: return null
        return OpenedLocalMediaStream(stream = stream, alreadyPositioned = false)
    }

    override fun extractEmbeddedCover(documentUri: String): ByteArray? {
        val uri = try {
            Uri.parse(documentUri)
        } catch (_: Exception) {
            return null
        }
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(context, uri)
            retriever.embeddedPicture
        } catch (_: Exception) {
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
