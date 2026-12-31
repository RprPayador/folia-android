package top.izuna.foliamajor.android.local

import top.izuna.foliamajor.android.AndroidUriParser
import java.io.ByteArrayOutputStream
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.regex.PatternSyntaxException

enum class LocalFileKind(val wireValue: String) {
    AUDIO("audio"),
    LYRIC("lyric"),
    TRANSLATION_LYRIC("translationLyric"),
    COVER("cover"),
    IGNORE_FILE("ignore"),
    OTHER("other"),
}

sealed class ByteRangeResult {
    data object Full : ByteRangeResult()

    data class Partial(
        val start: Long,
        val end: Long,
        val contentLength: Long,
        val contentRange: String,
    ) : ByteRangeResult()

    data class Unsatisfiable(
        val totalLength: Long,
    ) : ByteRangeResult()
}

internal data class ParsedSafTreeUri(
    val authority: String,
    val treeDocumentId: String,
)

internal data class ParsedSafDocumentUri(
    val authority: String,
    val treeDocumentId: String,
    val documentId: String,
)

/**
 * Pure-Kotlin helper for Android SAF local library scanning, `.foliaignore` matching,
 * URI containment validation, and HTTP byte-range calculation.
 * Kept free of Android framework dependencies so every rule is verified in JVM unit tests.
 */
object AndroidLocalLibraryHelper {

    const val LOCAL_MEDIA_PROXY_PATH = "/__folia_local_media"
    const val EXTERNAL_AUDIO_TREE_URI = "folia-external-audio://session"
    const val EXTERNAL_AUDIO_STAGED_URI_PREFIX = "folia-external-audio://staged/"
    const val EXTERNAL_STORAGE_DOCUMENTS_AUTHORITY = "com.android.externalstorage.documents"
    const val QUERY_PARAM_TREE_URI = "treeUri"
    const val QUERY_PARAM_DOCUMENT_URI = "documentUri"
    const val QUERY_PARAM_KIND = "kind"
    const val MAX_LYRIC_FILE_BYTES: Long = 1024L * 1024L

    private val STAGED_EXTERNAL_AUDIO_ID_REGEX = Regex("""^[A-Za-z0-9_-]{8,64}$""")
    private val AUDIO_EXTENSIONS = setOf("mp3", "flac", "m4a", "wav", "ogg", "opus", "aac")
    private val LYRIC_EXTENSIONS = setOf("lrc", "vtt", "ttml", "qrc", "yrc", "krc", "fia")
    private val TRANSLATION_LYRIC_REGEX = Regex("""\.t\.(lrc|vtt)$""", RegexOption.IGNORE_CASE)
    private val PREFERRED_FOLDER_COVERS = setOf("cover.png", "cover.jpg", "cover.jpeg")

    fun classifyFileKind(fileName: String): LocalFileKind {
        val trimmed = fileName.trim()
        if (trimmed.isEmpty()) return LocalFileKind.OTHER
        val lower = trimmed.lowercase(Locale.US)
        if (lower == ".foliaignore") return LocalFileKind.IGNORE_FILE
        if (TRANSLATION_LYRIC_REGEX.containsMatchIn(lower)) return LocalFileKind.TRANSLATION_LYRIC
        if (lower in PREFERRED_FOLDER_COVERS) return LocalFileKind.COVER
        val ext = lower.substringAfterLast('.', "")
        if (ext in LYRIC_EXTENSIONS) return LocalFileKind.LYRIC
        if (ext in AUDIO_EXTENSIONS) return LocalFileKind.AUDIO
        return LocalFileKind.OTHER
    }

    fun isSupportedAudioFileName(fileName: String): Boolean =
        classifyFileKind(fileName) == LocalFileKind.AUDIO

    fun guessMimeType(fileName: String?, fallbackMime: String? = null): String {
        val ext = fileName?.trim()?.lowercase(Locale.US)?.substringAfterLast('.', "").orEmpty()
        val byExtension = when (ext) {
            "mp3" -> "audio/mpeg"
            "flac" -> "audio/flac"
            "m4a" -> "audio/mp4"
            "wav" -> "audio/wav"
            "ogg" -> "audio/ogg"
            "opus" -> "audio/opus"
            "aac" -> "audio/aac"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            else -> null
        }
        if (byExtension != null) return byExtension
        val normalizedFallback = fallbackMime
            ?.substringBefore(';')
            ?.trim()
            ?.lowercase(Locale.US)
            .orEmpty()
        if (normalizedFallback.contains('/') && normalizedFallback != "application/octet-stream") {
            return normalizedFallback
        }
        return "application/octet-stream"
    }

    fun detectImageMimeType(bytes: ByteArray): String {
        if (bytes.size >= 8 &&
            bytes[0] == 0x89.toByte() &&
            bytes[1] == 0x50.toByte() &&
            bytes[2] == 0x4E.toByte() &&
            bytes[3] == 0x47.toByte()
        ) {
            return "image/png"
        }
        if (bytes.size >= 12 &&
            bytes[0] == 0x52.toByte() &&
            bytes[1] == 0x49.toByte() &&
            bytes[2] == 0x46.toByte() &&
            bytes[3] == 0x46.toByte() &&
            bytes[8] == 0x57.toByte() &&
            bytes[9] == 0x45.toByte() &&
            bytes[10] == 0x42.toByte() &&
            bytes[11] == 0x50.toByte()
        ) {
            return "image/webp"
        }
        return "image/jpeg"
    }

    fun normalizeRelativePath(rawPath: String): String {
        val replaced = rawPath.replace('\\', '/').trim()
        if (replaced.isEmpty()) return ""
        val segments = replaced.split('/').filter { it.isNotEmpty() && it != "." }
        if (segments.any { it == ".." }) {
            throw IllegalArgumentException("Path traversal segment is not allowed: $rawPath")
        }
        return segments.joinToString("/")
    }

    fun buildRelativePath(rootFolderName: String, childSegments: List<String>): String {
        val cleanRoot = normalizeRelativePath(rootFolderName)
        val cleanChildren = childSegments.mapNotNull { segment ->
            val trimmed = segment.trim()
            if (trimmed.isEmpty() || trimmed == "." || trimmed == ".." || trimmed.contains('/') || trimmed.contains('\\')) {
                null
            } else {
                trimmed
            }
        }
        return if (cleanChildren.isEmpty()) cleanRoot else "$cleanRoot/${cleanChildren.joinToString("/")}"
    }

    internal fun encodeQueryParamRfc3986(value: String): String =
        URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20")

    fun buildLocalMediaUrl(treeUri: String, documentUri: String, kind: String = "audio"): String {
        val encTree = encodeQueryParamRfc3986(treeUri)
        val encDoc = encodeQueryParamRfc3986(documentUri)
        val encKind = encodeQueryParamRfc3986(kind)
        return "$LOCAL_MEDIA_PROXY_PATH?$QUERY_PARAM_TREE_URI=$encTree&$QUERY_PARAM_DOCUMENT_URI=$encDoc&$QUERY_PARAM_KIND=$encKind"
    }

    fun buildExternalAudioMediaUrl(documentUri: String, kind: String = "audio"): String =
        buildLocalMediaUrl(EXTERNAL_AUDIO_TREE_URI, documentUri, kind)

    fun isValidStagedExternalAudioId(rawId: String?): Boolean =
        !rawId.isNullOrBlank() && STAGED_EXTERNAL_AUDIO_ID_REGEX.matches(rawId)

    fun buildStagedExternalAudioUri(stagedId: String): String {
        require(isValidStagedExternalAudioId(stagedId)) { "Invalid staged external audio ID" }
        return "$EXTERNAL_AUDIO_STAGED_URI_PREFIX$stagedId"
    }

    /**
     * Extracts and validates the opaque staged external audio ID from either a full
     * `folia-external-audio://staged/<id>` URI or a bare `<id>` token.
     */
    fun parseStagedExternalAudioId(rawUriOrId: String?): String? {
        val trimmed = rawUriOrId?.trim().orEmpty()
        if (trimmed.isEmpty() || trimmed.contains('\u0000')) return null
        val candidate = if (trimmed.startsWith(EXTERNAL_AUDIO_STAGED_URI_PREFIX, ignoreCase = true)) {
            trimmed.substring(EXTERNAL_AUDIO_STAGED_URI_PREFIX.length)
        } else {
            trimmed
        }
        return candidate.takeIf { isValidStagedExternalAudioId(it) }
    }

    /**
     * Validates an incoming external audio source URI from `ACTION_VIEW` / `ACTION_SEND` / `ACTION_SEND_MULTIPLE`.
     * Strictly allows only `content://` URIs with non-blank authority/path and rejects all `file://` paths,
     * NUL bytes, and `..` path traversal segments.
     */
    fun isValidExternalAudioSourceUri(rawUri: String?): Boolean {
        val parsed = AndroidUriParser.parse(rawUri) ?: return false
        if (parsed.scheme != "content") return false
        if (parsed.rawAuthority.isNullOrBlank() || parsed.rawPath.isBlank()) return false
        val rawPath = parsed.rawPath
        val decodedPath = decodePercent(rawPath)
        if (AndroidUriParser.containsAsciiControlChar(decodedPath)) return false
        if (containsTraversalSegment(rawPath) || containsTraversalSegment(decodedPath)) return false
        return true
    }

    /**
     * Validates an external audio URI: accepts either a strict `content://` source URI or an opaque
     * managed staged URI (`folia-external-audio://staged/<id>`). Rejects all `file://` URIs.
     */
    fun isValidExternalAudioUri(rawUri: String?): Boolean {
        if (parseStagedExternalAudioId(rawUri)?.let { rawUri?.trim()?.startsWith(EXTERNAL_AUDIO_STAGED_URI_PREFIX, ignoreCase = true) } == true) {
            return true
        }
        return isValidExternalAudioSourceUri(rawUri)
    }

    fun parsePositiveTrackIndex(raw: String?): Int? {
        if (raw.isNullOrBlank()) return null
        val head = raw.trim().substringBefore('/').trim()
        val parsed = head.toIntOrNull() ?: return null
        return if (parsed > 0) parsed else null
    }

    internal fun decodePercent(encoded: String): String {
        val out = ByteArrayOutputStream(encoded.length)
        var i = 0
        while (i < encoded.length) {
            val ch = encoded[i]
            if (ch == '%' && i + 2 < encoded.length) {
                val hi = Character.digit(encoded[i + 1], 16)
                val lo = Character.digit(encoded[i + 2], 16)
                if (hi >= 0 && lo >= 0) {
                    out.write((hi shl 4) or lo)
                    i += 3
                    continue
                }
            }
            out.write(ch.toString().toByteArray(StandardCharsets.UTF_8))
            i += 1
        }
        return String(out.toByteArray(), StandardCharsets.UTF_8)
    }

    internal fun parseSafTreeUri(rawUri: String?): ParsedSafTreeUri? {
        val parsed = AndroidUriParser.parse(rawUri) ?: return null
        if (parsed.scheme != "content") return null
        val authority = parsed.rawAuthority?.trim().orEmpty()
        if (authority.isEmpty()) return null
        val segments = parsed.rawPath.split('/').filter { it.isNotEmpty() }
        // Standard SAF tree URI: content://<authority>/tree/<encodedTreeId>
        if (segments.size < 2 || segments[0] != "tree") return null
        val rawTreeSegment = segments[1]
        if (containsTraversalSegment(rawTreeSegment)) return null
        val treeDocId = decodePercent(rawTreeSegment).trim()
        if (treeDocId.isEmpty() || AndroidUriParser.containsAsciiControlChar(treeDocId) || containsTraversalSegment(treeDocId)) {
            return null
        }
        return ParsedSafTreeUri(authority = authority, treeDocumentId = treeDocId)
    }

    internal fun parseSafDocumentUri(rawUri: String?): ParsedSafDocumentUri? {
        val parsed = AndroidUriParser.parse(rawUri) ?: return null
        if (parsed.scheme != "content") return null
        val authority = parsed.rawAuthority?.trim().orEmpty()
        if (authority.isEmpty()) return null
        val segments = parsed.rawPath.split('/').filter { it.isNotEmpty() }
        // Standard SAF tree-scoped document URI: content://<authority>/tree/<treeId>/document/<docId>
        if (segments.size != 4 || segments[0] != "tree" || segments[2] != "document") return null
        val rawTreeSegment = segments[1]
        val rawDocSegment = segments[3]
        if (containsTraversalSegment(rawTreeSegment) || containsTraversalSegment(rawDocSegment)) return null
        val treeDocId = decodePercent(rawTreeSegment).trim()
        val docId = decodePercent(rawDocSegment).trim()
        if (treeDocId.isEmpty() || docId.isEmpty()) return null
        if (AndroidUriParser.containsAsciiControlChar(treeDocId) || AndroidUriParser.containsAsciiControlChar(docId)) return null
        if (containsTraversalSegment(treeDocId) || containsTraversalSegment(docId)) return null
        return ParsedSafDocumentUri(
            authority = authority,
            treeDocumentId = treeDocId,
            documentId = docId,
        )
    }

    private fun containsTraversalSegment(value: String): Boolean {
        val normalized = value.replace('\\', '/')
        if (normalized.contains('\u0000')) return true
        return normalized.split('/').any { it == ".." }
    }

    /**
     * Strictly verifies that [documentUri] belongs to [treeUri] and that [treeUri] is in the
     * caller's persisted [authorizedTreeUris] set. Rejects non-content schemes, authority
     * mismatches, path traversal (`..`), and sibling directory prefix escapes.
     */
    fun isDocumentUriWithinTree(
        treeUri: String?,
        documentUri: String?,
        authorizedTreeUris: Set<String>,
    ): Boolean {
        val parsedTree = parseSafTreeUri(treeUri) ?: return false
        val parsedDoc = parseSafDocumentUri(documentUri) ?: return false

        val isAuthorized = authorizedTreeUris.any { candidate ->
            val parsedCandidate = parseSafTreeUri(candidate) ?: return@any false
            parsedCandidate.authority == parsedTree.authority &&
                parsedCandidate.treeDocumentId == parsedTree.treeDocumentId
        }
        if (!isAuthorized) return false

        if (parsedDoc.authority != parsedTree.authority) return false
        if (parsedDoc.treeDocumentId != parsedTree.treeDocumentId) return false

        // For hierarchical ExternalStorageProvider IDs (e.g. "primary:Music" -> "primary:Music/a.mp3"),
        // enforce strict prefix containment on the decoded document ID. Non-hierarchical SAF providers
        // (e.g. DownloadsProvider "msd:123" -> "msf:456", Nextcloud/SMB) use opaque document IDs and
        // are already confined by authority, authorized treeDocumentId, and traversal checks above.
        if (parsedTree.authority.equals(EXTERNAL_STORAGE_DOCUMENTS_AUTHORITY, ignoreCase = true) &&
            parsedTree.treeDocumentId.contains(':')
        ) {
            val treePrefix = parsedTree.treeDocumentId
            val docId = parsedDoc.documentId
            val withinPrefix = if (treePrefix.endsWith(':')) {
                docId.startsWith(treePrefix)
            } else {
                docId == treePrefix || docId.startsWith("$treePrefix/")
            }
            if (!withinPrefix) return false
        }

        return true
    }

    /**
     * Parses a single HTTP `Range: bytes=...` header against [totalLength].
     * Supports closed (`bytes=0-1023`), open-ended (`bytes=1024-`), and suffix (`bytes=-512`) ranges.
     */
    fun parseByteRange(rangeHeader: String?, totalLength: Long): ByteRangeResult {
        if (rangeHeader.isNullOrBlank()) return ByteRangeResult.Full
        if (totalLength < 0L) return ByteRangeResult.Full
        if (totalLength == 0L) return ByteRangeResult.Unsatisfiable(0L)

        val trimmed = rangeHeader.trim()
        if (!trimmed.startsWith("bytes=", ignoreCase = true)) {
            return ByteRangeResult.Unsatisfiable(totalLength)
        }
        val spec = trimmed.substring(6).trim()
        // Reject multi-range specs or empty specs cleanly.
        if (spec.isEmpty() || spec.contains(',')) {
            return ByteRangeResult.Unsatisfiable(totalLength)
        }
        val dashIndex = spec.indexOf('-')
        if (dashIndex < 0) return ByteRangeResult.Unsatisfiable(totalLength)

        val startPart = spec.substring(0, dashIndex).trim()
        val endPart = spec.substring(dashIndex + 1).trim()

        val start: Long
        val end: Long

        if (startPart.isEmpty()) {
            // Suffix byte range: bytes=-N
            val suffixLength = endPart.toLongOrNull() ?: return ByteRangeResult.Unsatisfiable(totalLength)
            if (suffixLength <= 0L) return ByteRangeResult.Unsatisfiable(totalLength)
            start = (totalLength - suffixLength).coerceAtLeast(0L)
            end = totalLength - 1L
        } else {
            val parsedStart = startPart.toLongOrNull() ?: return ByteRangeResult.Unsatisfiable(totalLength)
            if (parsedStart < 0L || parsedStart >= totalLength) {
                return ByteRangeResult.Unsatisfiable(totalLength)
            }
            start = parsedStart
            if (endPart.isEmpty()) {
                end = totalLength - 1L
            } else {
                val parsedEnd = endPart.toLongOrNull() ?: return ByteRangeResult.Unsatisfiable(totalLength)
                if (parsedEnd < start) return ByteRangeResult.Unsatisfiable(totalLength)
                end = minOf(parsedEnd, totalLength - 1L)
            }
        }

        val length = end - start + 1L
        return ByteRangeResult.Partial(
            start = start,
            end = end,
            contentLength = length,
            contentRange = "bytes $start-$end/$totalLength",
        )
    }

    /**
     * Extracts a human-friendly root folder name from a SAF tree document ID when
     * `DocumentsContract` display name is unavailable.
     */
    fun fallbackDisplayNameFromTreeId(treeDocId: String?): String {
        val raw = treeDocId?.trim().orEmpty()
        if (raw.isEmpty()) return "Music"
        val afterColon = raw.substringAfter(':', raw).trimEnd('/')
        if (afterColon.isEmpty()) {
            return raw.substringBefore(':').ifBlank { "Storage" }
        }
        return afterColon.substringAfterLast('/').ifBlank { afterColon }
    }
}

/**
 * Pure-Kotlin `.foliaignore` matcher mirroring `src/utils/foliaIgnore.ts`.
 */
class FoliaIgnoreMatcher private constructor(
    private val rules: List<Rule>,
    private val normalizedBaseDirectory: String,
) {
    private data class Rule(
        val negated: Boolean,
        val directoryOnly: Boolean,
        val matcher: Regex,
    )

    val ruleCount: Int get() = rules.size

    fun getDecision(relativePath: String, isDirectory: Boolean): Boolean? {
        val normalizedPath = normalizeIgnorePath(relativePath)
        val localPath = if (normalizedBaseDirectory.isNotEmpty()) {
            when {
                normalizedPath.startsWith("$normalizedBaseDirectory/") ->
                    normalizedPath.substring(normalizedBaseDirectory.length + 1)
                normalizedPath == normalizedBaseDirectory -> ""
                else -> null
            }
        } else {
            normalizedPath
        }
        if (localPath.isNullOrEmpty()) return null

        var decision: Boolean? = null
        for (rule in rules) {
            if (rule.directoryOnly && !isDirectory) continue
            if (rule.matcher.containsMatchIn(localPath)) {
                decision = !rule.negated
            }
        }
        return decision
    }

    fun isIgnored(relativePath: String, isDirectory: Boolean): Boolean =
        getDecision(relativePath, isDirectory) == true

    companion object {
        private val REGEX_SPECIAL_CHARS = setOf('\\', '^', '$', '.', '*', '+', '?', '(', ')', '[', ']', '{', '}', '|')

        private fun normalizeIgnorePath(value: String): String = value
            .replace('\\', '/')
            .removePrefix("./")
            .trim('/')

        private fun compileGlobBody(glob: String): String {
            val sb = StringBuilder(glob.length * 2)
            var index = 0
            while (index < glob.length) {
                val ch = glob[index]
                if (ch == '*') {
                    if (index + 1 < glob.length && glob[index + 1] == '*') {
                        index += 1
                        if (index + 1 < glob.length && glob[index + 1] == '/') {
                            index += 1
                            sb.append("(?:.*/)?")
                        } else {
                            sb.append(".*")
                        }
                    } else {
                        sb.append("[^/]*")
                    }
                    index += 1
                    continue
                }
                if (ch == '?') {
                    sb.append("[^/]")
                    index += 1
                    continue
                }
                if (ch in REGEX_SPECIAL_CHARS) {
                    sb.append('\\')
                }
                sb.append(ch)
                index += 1
            }
            return sb.toString()
        }

        private fun parseRule(sourceLine: String): Rule? {
            var line = sourceLine.removeSuffix("\r").trim()
            if (line.isEmpty() || line.startsWith('#')) return null
            val escapedLeading = line.startsWith("\\#") || line.startsWith("\\!")
            if (escapedLeading) line = line.substring(1)

            val negated = !escapedLeading && line.startsWith('!')
            if (negated) line = line.substring(1)
            if (line.isEmpty()) return null

            val directoryOnly = line.endsWith('/')
            if (directoryOnly) line = line.dropLast(1)

            val anchored = line.startsWith('/')
            if (anchored) line = line.substring(1)

            val normalizedPattern = normalizeIgnorePath(line)
            if (normalizedPattern.isEmpty()) return null

            val patternHasSlash = normalizedPattern.contains('/')
            val body = compileGlobBody(normalizedPattern)
            val regex = try {
                if (anchored || patternHasSlash) {
                    Regex("^$body$")
                } else {
                    Regex("(?:^|/)$body$")
                }
            } catch (_: PatternSyntaxException) {
                return null
            }
            return Rule(negated = negated, directoryOnly = directoryOnly, matcher = regex)
        }

        fun create(contents: String, baseDirectory: String = ""): FoliaIgnoreMatcher {
            val cleaned = contents.removePrefix("\uFEFF")
            val parsed = cleaned.split('\n').mapNotNull(::parseRule)
            return FoliaIgnoreMatcher(parsed, normalizeIgnorePath(baseDirectory))
        }

        fun isIgnoredByMatchers(
            matchers: List<FoliaIgnoreMatcher>,
            relativePath: String,
            isDirectory: Boolean,
        ): Boolean {
            var ignored = false
            for (matcher in matchers) {
                val decision = matcher.getDecision(relativePath, isDirectory)
                if (decision != null) ignored = decision
            }
            return ignored
        }
    }
}

/**
 * Wraps an [InputStream] to skip [startOffset] bytes (if not already positioned) and yield
 * at most [maxBytes] bytes, closing [extraCloseable] (e.g. ParcelFileDescriptor) on close.
 */
class RangedInputStream(
    delegate: InputStream,
    startOffset: Long,
    maxBytes: Long,
    private val alreadyPositioned: Boolean = false,
    private val extraCloseable: AutoCloseable? = null,
) : FilterInputStream(delegate) {

    private var remaining: Long = maxBytes.coerceAtLeast(0L)
    private var pendingSkip: Long = if (alreadyPositioned) 0L else startOffset.coerceAtLeast(0L)
    private var preSkippedRemaining: Long = if (alreadyPositioned) startOffset.coerceAtLeast(0L) else 0L
    private var hasReadAnyByte: Boolean = false

    @Throws(IOException::class)
    private fun skipUnderlying(bytesToSkip: Long): Long {
        if (bytesToSkip <= 0L) return 0L
        var left = bytesToSkip
        var skippedTotal = 0L
        var scratch: ByteArray? = null
        while (left > 0L) {
            val direct = `in`.skip(left)
            if (direct > 0L) {
                val bounded = minOf(direct, left)
                left -= bounded
                skippedTotal += bounded
                continue
            }
            val buf = scratch ?: ByteArray(8192).also { scratch = it }
            val toRead = minOf(left, buf.size.toLong()).toInt()
            val readCount = `in`.read(buf, 0, toRead)
            if (readCount <= 0) break
            left -= readCount.toLong()
            skippedTotal += readCount.toLong()
        }
        return skippedTotal
    }

    @Throws(IOException::class)
    private fun ensureSkipped() {
        if (pendingSkip <= 0L) return
        val requested = pendingSkip
        val skipped = skipUnderlying(requested)
        pendingSkip = (pendingSkip - skipped).coerceAtLeast(0L)
        if (skipped < requested) {
            pendingSkip = 0L
            remaining = 0L
        }
    }

    @Throws(IOException::class)
    override fun skip(n: Long): Long {
        if (n <= 0L) return 0L
        var toSkip = n
        var totalSkipped = 0L

        if (!hasReadAnyByte && preSkippedRemaining > 0L) {
            val virtualSkip = minOf(toSkip, preSkippedRemaining)
            preSkippedRemaining -= virtualSkip
            toSkip -= virtualSkip
            totalSkipped += virtualSkip
            if (toSkip <= 0L) return totalSkipped
        }

        if (!hasReadAnyByte && pendingSkip > 0L) {
            val requested = minOf(toSkip, pendingSkip)
            val skipped = skipUnderlying(requested)
            pendingSkip = (pendingSkip - skipped).coerceAtLeast(0L)
            toSkip -= skipped
            totalSkipped += skipped
            if (skipped < requested) {
                pendingSkip = 0L
                remaining = 0L
                return totalSkipped
            }
            if (toSkip <= 0L) return totalSkipped
        }

        hasReadAnyByte = true
        preSkippedRemaining = 0L
        ensureSkipped()
        if (remaining <= 0L || toSkip <= 0L) return totalSkipped

        val extraRequested = minOf(toSkip, remaining)
        val extraSkipped = skipUnderlying(extraRequested)
        remaining = (remaining - extraSkipped).coerceAtLeast(0L)
        totalSkipped += extraSkipped
        return totalSkipped
    }

    @Throws(IOException::class)
    override fun read(): Int {
        hasReadAnyByte = true
        preSkippedRemaining = 0L
        if (remaining <= 0L) return -1
        ensureSkipped()
        if (remaining <= 0L) return -1
        val value = `in`.read()
        if (value != -1) {
            remaining -= 1L
        }
        return value
    }

    @Throws(IOException::class)
    override fun read(b: ByteArray, off: Int, len: Int): Int {
        hasReadAnyByte = true
        preSkippedRemaining = 0L
        if (len == 0) return 0
        if (remaining <= 0L) return -1
        ensureSkipped()
        if (remaining <= 0L) return -1
        val toRead = minOf(len.toLong(), remaining).toInt()
        val count = `in`.read(b, off, toRead)
        if (count > 0) {
            remaining -= count.toLong()
        }
        return count
    }

    @Throws(IOException::class)
    override fun available(): Int = minOf(super.available().toLong(), remaining).toInt()

    @Throws(IOException::class)
    override fun close() {
        var firstError: Throwable? = null
        try {
            super.close()
        } catch (err: Throwable) {
            firstError = err
        }
        try {
            extraCloseable?.close()
        } catch (err: Throwable) {
            if (firstError == null) firstError = err
        }
        if (firstError is IOException) throw firstError
        if (firstError != null) throw IOException("Failed to close ranged stream", firstError)
    }
}
