package top.izuna.foliamajor.android.source

import android.util.Log
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody
import top.izuna.foliamajor.android.FoliaHttpClients
import java.io.BufferedInputStream
import java.io.ByteArrayInputStream
import java.io.Closeable
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import java.util.regex.Matcher

/**
 * Policy defining domain allowlist, cookie injection scope, and WebView login endpoints for one streaming source.
 * Adding a new source (e.g. SoundCloud in Phase 2) only requires registering another SourceProxyPolicy entry.
 */
data class SourceProxyPolicy(
    val sourceId: String,
    val displayName: String,
    val allowedHosts: Set<String>,
    val allowedHostSuffixes: Set<String>,
    val cookieHosts: Set<String>,
    val cookieHostSuffixes: Set<String>,
    val authHeaderCookieName: String? = null,
    val authHeaderPrefix: String? = null,
    val authHeaderHosts: Set<String> = emptySet(),
    val authHeaderHostSuffixes: Set<String> = emptySet(),
    val coverHosts: Set<String> = emptySet(),
    val coverHostSuffixes: Set<String> = emptySet(),
    val mediaHosts: Set<String> = emptySet(),
    val mediaHostSuffixes: Set<String> = emptySet(),
    val loginUrl: String,
    val loginCookieDomain: String,
    val additionalCookieDomains: List<String> = emptyList(),
    val requiredCookieName: String,
    val defaultHeaders: Map<String, String> = emptyMap(),
) {
    fun isHostAllowed(host: String): Boolean {
        val lower = host.trim().lowercase()
        if (lower.isEmpty()) return false
        return allowedHosts.contains(lower) || allowedHostSuffixes.any { suffix -> lower.endsWith(suffix) }
    }

    fun shouldAttachCookie(host: String): Boolean {
        val lower = host.trim().lowercase()
        if (lower.isEmpty()) return false
        return cookieHosts.contains(lower) || cookieHostSuffixes.any { suffix -> lower.endsWith(suffix) }
    }

    fun shouldAttachAuthHeader(host: String): Boolean {
        if (authHeaderCookieName.isNullOrBlank() || authHeaderPrefix.isNullOrBlank()) return false
        val lower = host.trim().lowercase()
        if (lower.isEmpty()) return false
        return authHeaderHosts.contains(lower) || authHeaderHostSuffixes.any { suffix -> lower.endsWith(suffix) }
    }

    fun isCoverHostAllowed(host: String): Boolean {
        val lower = host.trim().lowercase()
        if (lower.isEmpty()) return false
        return coverHosts.contains(lower) || coverHostSuffixes.any { suffix -> lower.endsWith(suffix) }
    }

    fun isMediaHostAllowed(host: String): Boolean {
        val lower = host.trim().lowercase()
        if (lower.isEmpty()) return false
        return isCoverHostAllowed(lower) ||
            mediaHosts.contains(lower) ||
            mediaHostSuffixes.any { suffix -> lower.endsWith(suffix) }
    }
}

class SourceProxyRegistry(
    initialPolicies: List<SourceProxyPolicy> = defaultPolicies(),
) {
    private val policies = LinkedHashMap<String, SourceProxyPolicy>()

    init {
        for (policy in initialPolicies) {
            policies[policy.sourceId] = policy
        }
    }

    companion object {
        const val DEFAULT_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

        fun defaultPolicies(): List<SourceProxyPolicy> = listOf(
            SourceProxyPolicy(
                sourceId = "bandcamp",
                displayName = "Bandcamp",
                allowedHosts = setOf("bandcamp.com"),
                allowedHostSuffixes = setOf(".bandcamp.com", ".bcbits.com"),
                cookieHosts = setOf("bandcamp.com"),
                cookieHostSuffixes = setOf(".bandcamp.com"),
                coverHosts = setOf("bcbits.com"),
                coverHostSuffixes = setOf(".bcbits.com"),
                mediaHosts = setOf("bandcamp.com", "bcbits.com"),
                mediaHostSuffixes = setOf(".bcbits.com", ".bandcamp.com"),
                loginUrl = "https://bandcamp.com/login",
                loginCookieDomain = "https://bandcamp.com",
                requiredCookieName = "identity",
                defaultHeaders = mapOf(
                    "User-Agent" to DEFAULT_USER_AGENT,
                    "Accept-Language" to "en-US,en;q=0.9",
                ),
            ),
            SourceProxyPolicy(
                sourceId = "soundcloud",
                displayName = "SoundCloud",
                allowedHosts = setOf("soundcloud.com"),
                allowedHostSuffixes = setOf(".soundcloud.com", ".sndcdn.com", ".soundcloud.cloud"),
                cookieHosts = setOf("soundcloud.com"),
                cookieHostSuffixes = setOf(".soundcloud.com"),
                authHeaderCookieName = "oauth_token",
                authHeaderPrefix = "OAuth ",
                authHeaderHosts = setOf("soundcloud.com"),
                authHeaderHostSuffixes = setOf(".soundcloud.com"),
                coverHosts = emptySet(),
                coverHostSuffixes = setOf(".sndcdn.com"),
                mediaHosts = setOf("soundcloud.com"),
                mediaHostSuffixes = setOf(".soundcloud.com", ".sndcdn.com", ".soundcloud.cloud"),
                loginUrl = "https://soundcloud.com/signin",
                loginCookieDomain = "https://soundcloud.com",
                additionalCookieDomains = listOf(
                    "https://secure.soundcloud.com",
                    "https://m.soundcloud.com",
                ),
                requiredCookieName = "oauth_token",
                defaultHeaders = mapOf(
                    "User-Agent" to DEFAULT_USER_AGENT,
                    "Accept-Language" to "en-US,en;q=0.9",
                ),
            ),
        )
    }

    fun register(policy: SourceProxyPolicy) {
        policies[policy.sourceId] = policy
    }

    fun get(sourceId: String): SourceProxyPolicy? = policies[sourceId.trim()]

    // Public artwork only. The independent NetEase API bridge owns its login and API requests.
    internal fun isNeteaseArtwork(uri: URI): Boolean {
        val host = uri.host?.lowercase() ?: return false
        return (host == "music.126.net" || host.endsWith(".music.126.net")) &&
            uri.scheme.equals("https", ignoreCase = true) && uri.rawUserInfo == null &&
            (uri.port == -1 || uri.port == 443)
    }

    fun isCoverUrlAllowed(rawUrl: String): Boolean {
        val uri = parseHttpsUri(rawUrl) ?: return false
        val host = uri.host?.lowercase() ?: return false
        return isNeteaseArtwork(uri) || policies.values.any { it.isCoverHostAllowed(host) }
    }

    fun isMediaUrlAllowed(rawUrl: String): Boolean {
        val uri = parseHttpsUri(rawUrl) ?: return false
        val host = uri.host?.lowercase() ?: return false
        return policies.values.any { it.isMediaHostAllowed(host) }
    }

    internal fun parseHttpsUri(rawUrl: String): URI? {
        val uri = try {
            URI(rawUrl.trim())
        } catch (_: Exception) {
            return null
        }
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null
        if (scheme != "https" || host.isBlank()) return null
        return uri
    }
}

data class SourceProxyRequest(
    val sourceId: String,
    val method: String = "GET",
    val url: String,
    val headers: Map<String, String> = emptyMap(),
    val body: String? = null,
    val includeAuth: Boolean = true,
    val timeoutMs: Long = 30_000L,
)

data class SourceProxyResponse(
    val ok: Boolean,
    val status: Int,
    val statusText: String,
    val bodyText: String,
    val contentType: String = "",
    val finalUrl: String = "",
    val durationMs: Long,
    val errorCode: String? = null,
    val errorMessage: String? = null,
)

data class SourceBinaryResponse(
    val ok: Boolean,
    val status: Int,
    val contentType: String,
    val bytes: ByteArray,
    val contentLength: Long? = null,
    val contentRange: String? = null,
    val acceptRanges: String? = null,
)

data class SourceStreamResponse(
    val ok: Boolean,
    val status: Int,
    val contentType: String,
    val stream: InputStream,
    val contentLength: Long? = null,
    val contentRange: String? = null,
    val acceptRanges: String? = null,
    val retryAfterSeconds: Int? = null,
)

/**
 * Streaming InputStream wrapper for Android WebView `shouldInterceptRequest` media responses.
 *
 * Chromium's `AndroidStreamReaderURLLoader` parses the incoming HTTP `Range: bytes=<start>-` header
 * and calls `InputStream.skip(<start>)` before reading, even when the upstream OkHttp 206 Partial
 * Content stream is already positioned at byte `<start>`. Absorbing up to `preSkippedBytes`
 * virtually prevents double-skipping past EOF (`ERR_REQUEST_RANGE_NOT_SATISFIABLE` ->
 * `MEDIA_ELEMENT_ERROR: Format error`), while still working cleanly on WebView builds that skip
 * calling `skip()` for 206 responses (the first `read()` immediately clears virtual skip state).
 */
internal class RangeAwareProxyInputStream(
    delegate: InputStream,
    private val resource: Closeable?,
    preSkippedBytes: Long = 0L,
    private val onClose: (() -> Unit)? = null,
) : FilterInputStream(delegate) {
    private val closed = AtomicBoolean(false)
    private var preSkippedRemaining: Long = preSkippedBytes.coerceAtLeast(0L)
    private var hasReadAnyByte = false

    override fun skip(n: Long): Long {
        if (n <= 0L) return 0L
        var remaining = n
        var totalSkipped = 0L

        if (!hasReadAnyByte && preSkippedRemaining > 0L) {
            val virtualSkip = minOf(remaining, preSkippedRemaining)
            preSkippedRemaining -= virtualSkip
            remaining -= virtualSkip
            totalSkipped += virtualSkip
            if (remaining <= 0L) {
                return totalSkipped
            }
        }

        val scratch = ByteArray(8192)
        while (remaining > 0L) {
            val direct = super.skip(remaining)
            if (direct > 0L) {
                remaining -= direct
                totalSkipped += direct
                continue
            }
            val toRead = minOf(remaining, scratch.size.toLong()).toInt()
            val readCount = super.read(scratch, 0, toRead)
            if (readCount <= 0) break
            remaining -= readCount.toLong()
            totalSkipped += readCount.toLong()
        }
        return totalSkipped
    }

    override fun read(): Int {
        hasReadAnyByte = true
        preSkippedRemaining = 0L
        return super.read()
    }

    override fun read(b: ByteArray, off: Int, len: Int): Int {
        hasReadAnyByte = true
        preSkippedRemaining = 0L
        return super.read(b, off, len)
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        try {
            super.close()
        } finally {
            try {
                resource?.close()
            } catch (err: Exception) {
                // Best-effort OkHttp response close.
                Log.w(
                    "FoliaSourceHttpProxy",
                    "[RangeAwareProxyInputStream] Failed to close upstream response (${err.javaClass.simpleName})",
                )
            } finally {
                onClose?.invoke()
            }
        }
    }
}

data class AuthCookieResolution(
    val cookie: String?,
    val refreshed: Boolean,
)

/**
 * Streaming InputStream wrapper for cover art responses that enforces a strict upper byte limit
 * (16 MiB) on chunked/unknown-length bodies and immediately closes the underlying OkHttp Response
 * (and invokes optional [onClose] cleanup at most once) on EOF, read error, overflow, or WebView close.
 */
internal class BoundedProxyInputStream(
    delegate: InputStream,
    private val resource: Closeable?,
    private val maxBytes: Long,
    private val onClose: (() -> Unit)? = null,
) : FilterInputStream(delegate) {
    private val closed = AtomicBoolean(false)
    private var bytesRead = 0L

    override fun read(): Int {
        if (closed.get()) return -1
        val b = try {
            super.read()
        } catch (err: IOException) {
            close()
            throw err
        }
        if (b < 0) {
            close()
            return -1
        }
        bytesRead += 1L
        if (bytesRead > maxBytes) {
            close()
            throw IOException("Cover response exceeded maximum size of $maxBytes bytes")
        }
        return b
    }

    override fun read(b: ByteArray, off: Int, len: Int): Int {
        if (closed.get()) return -1
        if (len <= 0) return 0
        val remainingAllowed = maxBytes - bytesRead
        val toRead = minOf(len.toLong(), remainingAllowed + 1L).toInt()
        val count = try {
            super.read(b, off, toRead)
        } catch (err: IOException) {
            close()
            throw err
        }
        if (count < 0) {
            close()
            return -1
        }
        if (count > 0) {
            bytesRead += count.toLong()
            if (bytesRead > maxBytes) {
                close()
                throw IOException("Cover response exceeded maximum size of $maxBytes bytes")
            }
        }
        return count
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        try {
            super.close()
        } finally {
            try {
                resource?.close()
            } catch (err: Exception) {
                // Best-effort OkHttp response close.
                Log.w(
                    "FoliaSourceHttpProxy",
                    "[BoundedProxyInputStream] Failed to close upstream response (${err.javaClass.simpleName})",
                )
            } finally {
                onClose?.invoke()
            }
        }
    }
}

/**
 * Generic OkHttp proxy for Android streaming sources.
 * Enforces per-source HTTPS domain allowlists (including redirect targets), injects Keystore-stored cookies
 * strictly onto authenticated hosts, allows only safe request headers, and redacts cookie tokens from all outputs.
 */
class AndroidSourceHttpProxy(
    private val secretStore: AndroidSourceSecretStore,
    val registry: SourceProxyRegistry = SourceProxyRegistry(),
    private val baseClient: OkHttpClient = defaultClient(),
    private val oauthTokenRefresher: ((sourceId: String, failedToken: String?) -> Boolean)? = null,
    private val authCookieResolver: ((sourceId: String, failedToken: String?) -> AuthCookieResolution?)? = null,
    private val coverClient: OkHttpClient? = null,
    maxConcurrentCoverFetches: Int = DEFAULT_MAX_CONCURRENT_COVER_FETCHES,
    private val coverAcquireTimeoutMs: Long = DEFAULT_COVER_ACQUIRE_TIMEOUT_MS,
    private val streamRedirectHopTimeoutMs: Long = DEFAULT_STREAM_REDIRECT_HOP_TIMEOUT_MS,
    private val streamNegotiationDeadlineMs: Long = DEFAULT_STREAM_NEGOTIATION_DEADLINE_MS,
    private val streamBodyReadTimeoutMs: Long = DEFAULT_STREAM_BODY_READ_TIMEOUT_MS,
    private val requestTag: Any? = null,
    private val isNetworkOnline: () -> Boolean = { true },
    private val currentNetworkHandleProvider: () -> Long = { 0L },
    private val isDataSaverEnabled: () -> Boolean = { false },
    private val isAppInForeground: () -> Boolean = { true },
    private val nowMs: () -> Long = { TimeUnit.NANOSECONDS.toMillis(System.nanoTime()) },
) {
    private class ActiveMediaStream(
        val id: Long,
        val generation: Long,
        val networkHandle: Long,
        val call: Call,
    ) {
        val response = AtomicReference<Closeable?>(null)
        val closed = AtomicBoolean(false)

        fun abort() {
            if (!closed.compareAndSet(false, true)) return
            try {
                call.cancel()
            } catch (_: Exception) {
                // Best-effort call cancellation to unblock socket read immediately.
            }
            try {
                response.getAndSet(null)?.close()
            } catch (_: Exception) {
                // Best-effort response close.
            }
        }
    }

    private val coverSemaphore = Semaphore(maxConcurrentCoverFetches.coerceAtLeast(1), true)
    private val streamIdSeq = AtomicLong(0L)
    private val currentNetworkGeneration = AtomicLong(0L)
    private val activeMediaStreams = ConcurrentHashMap<Long, ActiveMediaStream>()

    internal fun activeMediaStreamCount(): Int = activeMediaStreams.size

    /**
     * Advances the network generation synchronously and aborts all active media proxy streams
     * created before this transition (or bound to a stale [activeNetworkHandle]), without
     * affecting recovery streams opened after the transition begins.
     */
    fun onNetworkTransition(
        activeNetworkHandle: Long = 0L,
        abortDispatcher: ((Runnable) -> Unit)? = null,
    ): Int {
        val nextGeneration = currentNetworkGeneration.incrementAndGet()
        val staleStreams = ArrayList<ActiveMediaStream>()
        val iterator = activeMediaStreams.entries.iterator()
        while (iterator.hasNext()) {
            val (_, stream) = iterator.next()
            val isStaleGeneration = stream.generation < nextGeneration
            val isStaleHandle = activeNetworkHandle != 0L &&
                stream.networkHandle != 0L &&
                stream.networkHandle != activeNetworkHandle
            if (isStaleGeneration || isStaleHandle) {
                if (activeMediaStreams.remove(stream.id, stream)) {
                    staleStreams.add(stream)
                }
            }
        }
        if (staleStreams.isEmpty()) return 0
        val abortTask = Runnable {
            for (stream in staleStreams) {
                stream.abort()
            }
        }
        if (abortDispatcher != null) {
            abortDispatcher(abortTask)
        } else {
            abortTask.run()
        }
        return staleStreams.size
    }

    companion object {
        private const val TAG = "FoliaSourceHttpProxy"
        internal const val MAX_BODY_CHARS = 2_000_000
        private const val TEXT_READ_BUFFER_CHARS = 8_192
        internal const val MAX_BINARY_BYTES = 16 * 1024 * 1024
        private const val REDACTED_TOKEN = "[REDACTED]"
        private const val OAUTH_REDACTED_TOKEN = "OAuth [REDACTED]"
        internal val OAUTH_REDACT_REGEX = Regex("(?i)\\bOAuth\\s+[^;\\s\"'&]+")
        private val REQUIRED_COOKIE_REGEX_CACHE = ConcurrentHashMap<String, Regex>()

        internal fun requiredCookieRedactRegex(cookieName: String): Regex =
            REQUIRED_COOKIE_REGEX_CACHE.computeIfAbsent(cookieName) { name ->
                Regex("(?i)\\b${Regex.escape(name)}=[^;\\s\"'&]+")
            }

        /**
         * Reads at most [maxChars] decoded characters from an OkHttp [ResponseBody] via streaming
         * fixed-size chunks, stopping immediately once the bound is reached without buffering
         * unbounded upstream payloads in heap memory.
         */
        internal fun readBoundedText(body: ResponseBody?, maxChars: Int = MAX_BODY_CHARS): String {
            if (body == null || maxChars <= 0) return ""
            val contentLength = body.contentLength()
            val initialCapacity = when {
                contentLength > 0L -> minOf(contentLength, maxChars.toLong()).toInt().coerceAtLeast(256)
                else -> minOf(TEXT_READ_BUFFER_CHARS, maxChars)
            }
            val sb = StringBuilder(initialCapacity)
            val buffer = CharArray(TEXT_READ_BUFFER_CHARS)
            body.charStream().use { reader ->
                var remaining = maxChars
                while (remaining > 0) {
                    val toRead = minOf(buffer.size, remaining)
                    val count = reader.read(buffer, 0, toRead)
                    if (count <= 0) break
                    sb.append(buffer, 0, count)
                    remaining -= count
                }
            }
            return sb.toString()
        }
        private const val MAX_REDIRECTS = 5
        internal const val DEFAULT_MAX_CONCURRENT_COVER_FETCHES = 4
        internal const val DEFAULT_COVER_ACQUIRE_TIMEOUT_MS = 0L
        internal const val DEFAULT_COVER_RETRY_AFTER_SECONDS = 1
        internal const val DEFAULT_STREAM_REDIRECT_HOP_TIMEOUT_MS = 10_000L
        internal const val DEFAULT_STREAM_NEGOTIATION_DEADLINE_MS = 20_000L
        internal const val DEFAULT_STREAM_BODY_READ_TIMEOUT_MS = 60_000L
        internal const val STREAM_READ_BUFFER_BYTES = 64 * 1024
        private val RASTER_CONTENT_TYPES = setOf("image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif", "image/avif", "image/bmp")
        private val CONTENT_RANGE_START_REGEX = Regex("^bytes\\s+(\\d+)-", RegexOption.IGNORE_CASE)
        private val REQUEST_RANGE_START_REGEX = Regex("^bytes=(\\d+)-", RegexOption.IGNORE_CASE)

        internal fun parseContentRangeStart(contentRange: String?): Long? {
            val match = CONTENT_RANGE_START_REGEX.find(contentRange?.trim().orEmpty()) ?: return null
            return match.groupValues[1].toLongOrNull()?.takeIf { it >= 0L }
        }

        internal fun parseRequestRangeStart(rangeHeader: String?): Long? {
            val match = REQUEST_RANGE_START_REGEX.find(rangeHeader?.trim().orEmpty()) ?: return null
            return match.groupValues[1].toLongOrNull()?.takeIf { it >= 0L }
        }

        private val SAFE_CALLER_HEADERS = setOf(
            "accept",
            "accept-language",
            "content-type",
            "referer",
            "origin",
            "user-agent",
            "x-requested-with",
        )

        internal fun defaultClient(): OkHttpClient = FoliaHttpClients.sourceApiClient()

        fun extractCookieValue(cookieHeader: String?, cookieName: String): String? {
            if (cookieHeader.isNullOrBlank() || cookieName.isBlank()) return null
            val parts = cookieHeader.split(';')
            for (part in parts) {
                val trimmed = part.trim()
                val idx = trimmed.indexOf('=')
                if (idx <= 0) continue
                val key = trimmed.substring(0, idx).trim()
                val value = trimmed.substring(idx + 1).trim()
                if (key.equals(cookieName, ignoreCase = true) && value.isNotEmpty()) {
                    return value
                }
            }
            return null
        }

        /**
         * Extracts an auth token from either a standard Cookie header (`oauth_token=...; ...`)
         * or a manually pasted bare token string without `=` / `;`.
         */
        fun extractAuthToken(savedCookie: String?, cookieName: String): String? {
            if (savedCookie.isNullOrBlank() || cookieName.isBlank()) return null
            val fromCookie = extractCookieValue(savedCookie, cookieName)
            if (!fromCookie.isNullOrBlank()) return fromCookie
            val trimmed = savedCookie.trim()
            if (!trimmed.contains('=') && !trimmed.contains(';') && trimmed.isNotEmpty()) {
                return trimmed
            }
            return null
        }

        /** Formats a saved cookie or bare token as a valid Cookie header for authenticated origins. */
        fun formatCookieHeader(savedCookie: String, requiredCookieName: String): String {
            val trimmed = savedCookie.trim()
            if (trimmed.contains('=') || requiredCookieName.isBlank()) {
                return trimmed
            }
            return "$requiredCookieName=$trimmed"
        }

        fun redactSecrets(text: String, savedCookie: String?, requiredCookieName: String? = null): String {
            val len = text.length
            if (len == 0) return text

            val startCharMask = BooleanArray(128)
            var hasNonAsciiStart = false
            startCharMask['o'.code] = true
            startCharMask['O'.code] = true

            val reqName = requiredCookieName?.takeIf { it.isNotBlank() }
            val reqLen = reqName?.length ?: 0
            val reqFirstLower = reqName?.get(0)?.lowercaseChar() ?: '\u0000'
            val reqFirstUpper = reqName?.get(0)?.uppercaseChar() ?: '\u0000'
            val reqReplacement = if (reqName != null) "$reqName=$REDACTED_TOKEN" else null
            if (reqName != null) {
                if (reqFirstLower.code < 128) {
                    startCharMask[reqFirstLower.code] = true
                } else {
                    hasNonAsciiStart = true
                }
                if (reqFirstUpper.code < 128) {
                    startCharMask[reqFirstUpper.code] = true
                } else {
                    hasNonAsciiStart = true
                }
            }

            var asciiBuckets: Array<ArrayList<String>?>? = null
            var nonAsciiLiterals: ArrayList<String>? = null
            if (!savedCookie.isNullOrBlank()) {
                val seen = HashSet<String>()
                val literals = ArrayList<String>()
                if (seen.add(savedCookie)) {
                    literals.add(savedCookie)
                }
                var start = 0
                val cookieLen = savedCookie.length
                while (start <= cookieLen) {
                    val semi = savedCookie.indexOf(';', start)
                    val end = if (semi < 0) cookieLen else semi
                    val eq = savedCookie.indexOf('=', start)
                    val candidate = if (eq in (start + 1) until end) {
                        savedCookie.substring(eq + 1, end).trim()
                    } else {
                        savedCookie.substring(start, end).trim()
                    }
                    if (candidate.length >= 6 && seen.add(candidate)) {
                        literals.add(candidate)
                    }
                    if (semi < 0) break
                    start = semi + 1
                }
                literals.sortByDescending { it.length }
                for (lit in literals) {
                    val firstCode = lit[0].code
                    if (firstCode < 128) {
                        startCharMask[firstCode] = true
                        val buckets = asciiBuckets ?: arrayOfNulls<ArrayList<String>>(128).also { asciiBuckets = it }
                        val list = buckets[firstCode] ?: ArrayList<String>(2).also { buckets[firstCode] = it }
                        list.add(lit)
                    } else {
                        hasNonAsciiStart = true
                        val list = nonAsciiLiterals ?: ArrayList<String>(2).also { nonAsciiLiterals = it }
                        list.add(lit)
                    }
                }
            }

            var oauthMatcher: Matcher? = null
            var cookieMatcher: Matcher? = null
            var sb: StringBuilder? = null
            var lastCopyIdx = 0
            var i = 0

            while (i < len) {
                val ch = text[i]
                val code = ch.code
                if (code < 128) {
                    if (!startCharMask[code]) {
                        i += 1
                        continue
                    }
                } else if (!hasNonAsciiStart) {
                    i += 1
                    continue
                }

                var bestLen = 0
                var bestReplacement: String? = null

                val bucket = if (code < 128) asciiBuckets?.get(code) else nonAsciiLiterals
                if (bucket != null) {
                    for (j in 0 until bucket.size) {
                        val lit = bucket[j]
                        val litLen = lit.length
                        if (i + litLen <= len && text.regionMatches(i, lit, 0, litLen)) {
                            bestLen = litLen
                            bestReplacement = REDACTED_TOKEN
                            break
                        }
                    }
                }

                if (
                    reqName != null &&
                    (ch == reqFirstLower || ch == reqFirstUpper || ch.lowercaseChar() == reqFirstLower) &&
                    i + reqLen + 1 < len &&
                    text[i + reqLen] == '=' &&
                    text.regionMatches(i, reqName, 0, reqLen, ignoreCase = true)
                ) {
                    val matcher = cookieMatcher ?: requiredCookieRedactRegex(reqName)
                        .toPattern()
                        .matcher(text)
                        .useTransparentBounds(true)
                        .also { cookieMatcher = it }
                    matcher.region(i, len)
                    if (matcher.lookingAt()) {
                        val matchLen = matcher.end() - i
                        if (matchLen > bestLen) {
                            bestLen = matchLen
                            bestReplacement = reqReplacement
                        }
                    }
                }

                if (
                    (ch == 'o' || ch == 'O') &&
                    i + 6 < len &&
                    text[i + 5].isWhitespace() &&
                    text.regionMatches(i, "oauth", 0, 5, ignoreCase = true)
                ) {
                    val matcher = oauthMatcher ?: OAUTH_REDACT_REGEX
                        .toPattern()
                        .matcher(text)
                        .useTransparentBounds(true)
                        .also { oauthMatcher = it }
                    matcher.region(i, len)
                    if (matcher.lookingAt()) {
                        val matchLen = matcher.end() - i
                        if (matchLen > bestLen) {
                            bestLen = matchLen
                            bestReplacement = OAUTH_REDACTED_TOKEN
                        }
                    }
                }

                if (bestLen > 0) {
                    val out = sb ?: StringBuilder(len).also { sb = it }
                    if (i > lastCopyIdx) {
                        out.append(text, lastCopyIdx, i)
                    }
                    out.append(bestReplacement)
                    i += bestLen
                    lastCopyIdx = i
                } else {
                    i += 1
                }
            }

            val out = sb ?: return text
            if (lastCopyIdx < len) {
                out.append(text, lastCopyIdx, len)
            }
            return out.toString()
        }
    }

    fun isUrlAllowed(sourceId: String, rawUrl: String): Boolean {
        val policy = registry.get(sourceId) ?: return false
        val uri = registry.parseHttpsUri(rawUrl) ?: return false
        return policy.isHostAllowed(uri.host ?: "")
    }

    fun execute(req: SourceProxyRequest): SourceProxyResponse {
        val startedAt = System.currentTimeMillis()
        val policy = registry.get(req.sourceId)
            ?: return SourceProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = 0L,
                errorCode = "unknown-source",
                errorMessage = "Source is not registered for native HTTP proxy",
            )

        val initialMethod = req.method.trim().uppercase()
        if (initialMethod != "GET" && initialMethod != "POST") {
            return SourceProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = 0L,
                errorCode = "invalid-method",
                errorMessage = "Only GET and POST methods are allowed",
            )
        }

        var currentUri = registry.parseHttpsUri(req.url)
        if (currentUri == null || !policy.isHostAllowed(currentUri.host ?: "")) {
            return SourceProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = 0L,
                errorCode = "disallowed-url",
                errorMessage = "URL is not in the HTTPS domain allowlist for ${policy.sourceId}",
            )
        }

        var savedCookie: String? = null
        if (req.includeAuth) {
            val resolved = if (authCookieResolver != null) {
                try {
                    authCookieResolver.invoke(policy.sourceId, null)
                } catch (err: Exception) {
                    val safeMsg = redactSecrets(err.message ?: err.javaClass.simpleName, savedCookie, policy.requiredCookieName)
                    Log.w(TAG, "[execute] Proactive authCookieResolver failed source=${policy.sourceId}: $safeMsg")
                    null
                }
            } else {
                null
            }
            if (resolved != null) {
                savedCookie = resolved.cookie
            } else {
                if (oauthTokenRefresher != null) {
                    try {
                        oauthTokenRefresher.invoke(policy.sourceId, null)
                    } catch (err: Exception) {
                        // Best-effort proactive refresh before issuing the request.
                        val safeMsg = redactSecrets(err.message ?: err.javaClass.simpleName, savedCookie, policy.requiredCookieName)
                        Log.w(TAG, "[execute] Proactive oauthTokenRefresher failed source=${policy.sourceId}: $safeMsg")
                    }
                }
                savedCookie = secretStore.readCookie(policy.sourceId)
            }
        }
        val safeTimeout = req.timeoutMs.coerceIn(5_000L, 60_000L)
        val client = baseClient.newBuilder()
            .callTimeout(safeTimeout, TimeUnit.MILLISECONDS)
            .readTimeout(safeTimeout, TimeUnit.MILLISECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .build()

        var method = initialMethod
        var body = req.body
        var retriedAuthRefresh = false
        var activeCall: Call? = null

        try {
            var hops = 0
            while (hops <= MAX_REDIRECTS) {
                val uri = currentUri!!
                val host = uri.host?.lowercase().orEmpty()
                if (!policy.isHostAllowed(host)) {
                    return SourceProxyResponse(
                        ok = false,
                        status = 0,
                        statusText = "",
                        bodyText = "",
                        durationMs = System.currentTimeMillis() - startedAt,
                        errorCode = "disallowed-redirect",
                        errorMessage = "Redirect target is outside the allowlist for ${policy.sourceId}",
                    )
                }

                val builder = Request.Builder().url(uri.toString())
                if (requestTag != null) {
                    builder.tag(requestTag)
                }
                for ((name, value) in policy.defaultHeaders) {
                    builder.header(name, value)
                }

                var explicitContentType: String? = null
                for ((rawName, rawValue) in req.headers) {
                    val lower = rawName.trim().lowercase()
                    if (lower !in SAFE_CALLER_HEADERS) continue
                    val cleanValue = rawValue.replace("\r", "").replace("\n", "").trim()
                    if (cleanValue.isEmpty()) continue
                    if (lower == "content-type") {
                        explicitContentType = cleanValue
                    }
                    builder.header(rawName.trim(), cleanValue)
                }

                // Inject Keystore-managed cookie & optional Authorization header strictly for authenticated hosts (never CDN).
                if (!savedCookie.isNullOrBlank() && policy.shouldAttachCookie(host)) {
                    builder.header("Cookie", formatCookieHeader(savedCookie, policy.requiredCookieName))
                }
                if (!savedCookie.isNullOrBlank() && policy.shouldAttachAuthHeader(host)) {
                    val token = extractAuthToken(savedCookie, policy.authHeaderCookieName ?: policy.requiredCookieName)
                    if (!token.isNullOrBlank()) {
                        builder.header("Authorization", "${policy.authHeaderPrefix}$token")
                    }
                }

                if (method == "POST") {
                    val mediaType = (explicitContentType ?: "application/json; charset=utf-8").toMediaTypeOrNull()
                    builder.post((body ?: "").toRequestBody(mediaType))
                } else {
                    builder.get()
                }

                val call = client.newCall(builder.build())
                activeCall = call
                val response = call.execute()
                var shouldRetryAfterRefresh = false
                try {
                    if (
                        response.code == 401 &&
                        req.includeAuth &&
                        !retriedAuthRefresh &&
                        (authCookieResolver != null || oauthTokenRefresher != null) &&
                        policy.shouldAttachAuthHeader(host)
                    ) {
                        val failedToken = extractAuthToken(
                            savedCookie,
                            policy.authHeaderCookieName ?: policy.requiredCookieName,
                        )
                        val resolved = if (authCookieResolver != null) {
                            try {
                                authCookieResolver.invoke(policy.sourceId, failedToken)
                            } catch (err: Exception) {
                                val safeMsg = redactSecrets(err.message ?: err.javaClass.simpleName, savedCookie, policy.requiredCookieName)
                                Log.w(TAG, "[execute] 401 authCookieResolver refresh failed source=${policy.sourceId}: $safeMsg")
                                null
                            }
                        } else {
                            null
                        }
                        if (resolved != null) {
                            if (resolved.refreshed) {
                                savedCookie = resolved.cookie
                                retriedAuthRefresh = true
                                shouldRetryAfterRefresh = true
                            }
                        } else if (oauthTokenRefresher != null) {
                            val refreshed = try {
                                oauthTokenRefresher.invoke(policy.sourceId, failedToken)
                            } catch (err: Exception) {
                                val safeMsg = redactSecrets(err.message ?: err.javaClass.simpleName, savedCookie, policy.requiredCookieName)
                                Log.w(TAG, "[execute] 401 oauthTokenRefresher refresh failed source=${policy.sourceId}: $safeMsg")
                                false
                            }
                            if (refreshed) {
                                savedCookie = secretStore.readCookie(policy.sourceId)
                                retriedAuthRefresh = true
                                shouldRetryAfterRefresh = true
                            }
                        }
                    }

                    if (!shouldRetryAfterRefresh) {
                        if (response.code in setOf(301, 302, 303, 307, 308)) {
                            val location = response.header("Location")?.trim()
                            if (!location.isNullOrEmpty() && hops < MAX_REDIRECTS) {
                                val resolved = try {
                                    uri.resolve(location)
                                } catch (err: Exception) {
                                    Log.w(TAG, "[execute] Failed to resolve redirect Location source=${policy.sourceId} (${err.javaClass.simpleName})")
                                    null
                                }
                                if (resolved == null || resolved.scheme?.lowercase() != "https" || !policy.isHostAllowed(resolved.host ?: "")) {
                                    return SourceProxyResponse(
                                        ok = false,
                                        status = 0,
                                        statusText = "",
                                        bodyText = "",
                                        durationMs = System.currentTimeMillis() - startedAt,
                                        errorCode = "disallowed-redirect",
                                        errorMessage = "Redirect target is outside the allowlist for ${policy.sourceId}",
                                    )
                                }
                                currentUri = resolved
                                if (response.code == 303 || (response.code in setOf(301, 302) && method == "POST")) {
                                    method = "GET"
                                    body = null
                                }
                                hops += 1
                                continue
                            }
                        }

                        val bounded = readBoundedText(response.body, MAX_BODY_CHARS)
                        return SourceProxyResponse(
                            ok = response.isSuccessful,
                            status = response.code,
                            statusText = response.message,
                            bodyText = redactSecrets(bounded, savedCookie, policy.requiredCookieName),
                            contentType = response.header("Content-Type").orEmpty(),
                            finalUrl = uri.toString(),
                            durationMs = System.currentTimeMillis() - startedAt,
                        )
                    }
                } finally {
                    response.close()
                }
                if (shouldRetryAfterRefresh) {
                    continue
                }
            }
            return SourceProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = System.currentTimeMillis() - startedAt,
                errorCode = "too-many-redirects",
                errorMessage = "Source request exceeded redirect limit",
            )
        } catch (_: SocketTimeoutException) {
            return SourceProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = System.currentTimeMillis() - startedAt,
                errorCode = "timeout",
                errorMessage = "Source request timed out",
            )
        } catch (_: InterruptedIOException) {
            val isCancelled = activeCall?.isCanceled() == true || Thread.currentThread().isInterrupted
            return SourceProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = System.currentTimeMillis() - startedAt,
                errorCode = if (isCancelled) "cancelled" else "timeout",
                errorMessage = if (isCancelled) "Source request cancelled" else "Source request timed out",
            )
        } catch (err: Exception) {
            if (activeCall?.isCanceled() == true) {
                return SourceProxyResponse(
                    ok = false,
                    status = 0,
                    statusText = "",
                    bodyText = "",
                    durationMs = System.currentTimeMillis() - startedAt,
                    errorCode = "cancelled",
                    errorMessage = "Source request cancelled",
                )
            }
            val safeMsg = redactSecrets(err.message ?: err.javaClass.simpleName, savedCookie, policy.requiredCookieName)
            return SourceProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = System.currentTimeMillis() - startedAt,
                errorCode = "network",
                errorMessage = safeMsg,
            )
        }
    }

    /**
     * Opens a streaming cover/image response without auth cookies or 16 MiB heap buffering.
     * Enforces cover allowlists on every redirect hop, NetEase raster MIME validation, 16 MiB size cap
     * on both known-length and chunked bodies, and a concurrency cap so cover grids cannot starve audio streams.
     */
    fun openCoverMedia(
        rawUrl: String,
        isHead: Boolean = false,
        isBackgroundPrefetch: Boolean = false,
    ): SourceStreamResponse {
        val initialUri = registry.parseHttpsUri(rawUrl)
            ?: return SourceStreamResponse(false, 403, "text/plain", ByteArrayInputStream(ByteArray(0)))
        if (!registry.isCoverUrlAllowed(rawUrl)) {
            return SourceStreamResponse(false, 403, "text/plain", ByteArrayInputStream(ByteArray(0)))
        }

        val acquired = if (coverAcquireTimeoutMs <= 0L) {
            coverSemaphore.tryAcquire()
        } else {
            try {
                coverSemaphore.tryAcquire(coverAcquireTimeoutMs, TimeUnit.MILLISECONDS)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                false
            }
        }
        if (!acquired) {
            Log.w(TAG, "[openCoverMedia] Shedding excess cover request host=${initialUri.host} due to concurrency cap")
            return SourceStreamResponse(
                ok = false,
                status = 503,
                contentType = "text/plain",
                stream = ByteArrayInputStream(ByteArray(0)),
                retryAfterSeconds = DEFAULT_COVER_RETRY_AFTER_SECONDS,
            )
        }

        val candidateClient = coverClient ?: baseClient
        val effectiveClient = if (!candidateClient.followRedirects && !candidateClient.followSslRedirects) {
            candidateClient
        } else {
            candidateClient.newBuilder()
                .followRedirects(false)
                .followSslRedirects(false)
                .build()
        }
        val artworkOnly = registry.isNeteaseArtwork(initialUri)
        var currentUri = initialUri
        var permitTransferred = false
        var activeResponse: Response? = null

        fun tryOpenStaleCachedCover(uri: URI): Response? {
            if (effectiveClient.cache == null) return null
            val staleCacheControl = okhttp3.CacheControl.Builder()
                .onlyIfCached()
                .maxStale(Int.MAX_VALUE, TimeUnit.SECONDS)
                .build()
            val cacheReq = buildMediaRequestBuilder(
                uri,
                acceptHeader = "image/*,*/*;q=0.8",
                rangeHeader = null,
                isHead = isHead,
            ).cacheControl(staleCacheControl).build()
            return try {
                val cached = effectiveClient.newCall(cacheReq).execute()
                if (cached.isSuccessful || cached.code == 206) {
                    cached
                } else {
                    cached.close()
                    null
                }
            } catch (_: Exception) {
                null
            }
        }

        return try {
            var hops = 0
            while (hops <= MAX_REDIRECTS) {
                val cacheOnly = !isNetworkOnline() ||
                    (isDataSaverEnabled() && (isBackgroundPrefetch || !isAppInForeground()))
                val res = if (cacheOnly) {
                    tryOpenStaleCachedCover(currentUri)
                        ?: return SourceStreamResponse(false, 504, "text/plain", ByteArrayInputStream(ByteArray(0)))
                } else {
                    val reqBuilder = buildMediaRequestBuilder(
                        currentUri,
                        acceptHeader = "image/*,*/*;q=0.8",
                        rangeHeader = null,
                        isHead = isHead,
                    )
                    try {
                        effectiveClient.newCall(reqBuilder.build()).execute()
                    } catch (ioErr: java.io.IOException) {
                        tryOpenStaleCachedCover(currentUri) ?: throw ioErr
                    }
                }
                activeResponse = res
                if (res.code in setOf(301, 302, 303, 307, 308)) {
                    val location = res.header("Location")?.trim()
                    activeResponse = null
                    res.close()
                    if (!location.isNullOrEmpty() && hops < MAX_REDIRECTS) {
                        val resolved = try {
                            currentUri.resolve(location)
                        } catch (err: Exception) {
                            Log.w(TAG, "[openCoverMedia] Failed to resolve redirect Location host=${currentUri.host} (${err.javaClass.simpleName})")
                            null
                        }
                        val allowed = resolved != null && if (artworkOnly) {
                            registry.isNeteaseArtwork(resolved)
                        } else {
                            registry.isCoverUrlAllowed(resolved.toString())
                        }
                        if (resolved == null || !allowed) {
                            return SourceStreamResponse(false, 403, "text/plain", ByteArrayInputStream(ByteArray(0)))
                        }
                        currentUri = resolved
                        hops += 1
                        continue
                    }
                    return SourceStreamResponse(false, 502, "text/plain", ByteArrayInputStream(ByteArray(0)))
                }

                val rawType = res.header("Content-Type")?.substringBefore(';')?.trim()?.lowercase()
                if (artworkOnly && (res.code != 200 || rawType !in RASTER_CONTENT_TYPES)) {
                    val status = if (res.code in 400..599) res.code else 415
                    activeResponse = null
                    res.close()
                    return SourceStreamResponse(false, status, "text/plain", ByteArrayInputStream(ByteArray(0)))
                }

                val body = res.body
                val headerLength = res.header("Content-Length")?.trim()?.toLongOrNull()?.takeIf { it >= 0L }
                val bodyLength = body?.contentLength()?.takeIf { it >= 0L }
                val declaredLength = headerLength ?: bodyLength
                if (declaredLength != null && declaredLength > MAX_BINARY_BYTES) {
                    activeResponse = null
                    res.close()
                    return SourceStreamResponse(false, 413, "text/plain", ByteArrayInputStream(ByteArray(0)))
                }

                val contentType = resolveMediaContentType(res.header("Content-Type"), "image/jpeg")
                val acceptRanges = res.header("Accept-Ranges")?.trim()?.takeIf { it.isNotEmpty() }
                    ?: if (res.code == 206) "bytes" else null
                if (!(res.isSuccessful || res.code == 206)) {
                    Log.w(TAG, "[openCoverMedia] Non-OK upstream host=${currentUri.host} status=${res.code} contentType=$contentType")
                }

                val stream: InputStream = if (isHead || body == null) {
                    activeResponse = null
                    res.close()
                    ByteArrayInputStream(ByteArray(0))
                } else {
                    val bounded = BoundedProxyInputStream(
                        delegate = body.byteStream(),
                        resource = res,
                        maxBytes = MAX_BINARY_BYTES.toLong(),
                        onClose = { coverSemaphore.release() },
                    )
                    activeResponse = null
                    permitTransferred = true
                    bounded
                }
                return SourceStreamResponse(
                    ok = res.isSuccessful || res.code == 206,
                    status = res.code,
                    contentType = contentType,
                    stream = stream,
                    contentLength = declaredLength,
                    contentRange = res.header("Content-Range"),
                    acceptRanges = acceptRanges,
                )
            }
            SourceStreamResponse(false, 502, "text/plain", ByteArrayInputStream(ByteArray(0)))
        } catch (err: Exception) {
            try {
                activeResponse?.close()
            } catch (closeErr: Exception) {
                // Best-effort cleanup on unexpected proxy exception.
                Log.w(TAG, "[openCoverMedia] Failed to close active response during cleanup (${closeErr.javaClass.simpleName})")
            }
            Log.w(TAG, "[openCoverMedia] Proxy exception host=${currentUri.host}: ${err.javaClass.simpleName}")
            SourceStreamResponse(false, 502, "text/plain", ByteArrayInputStream(ByteArray(0)))
        } finally {
            if (!permitTransferred) {
                coverSemaphore.release()
            }
        }
    }

    /** Streams whitelisted cover/image media without auth cookies for same-origin CORS-safe WebView rendering. */
    fun fetchCoverMedia(rawUrl: String, isHead: Boolean = false): SourceStreamResponse =
        openCoverMedia(rawUrl, isHead = isHead)

    /**
     * Fetches whitelisted streaming media into a bounded byte array (used for small manifests/tests).
     * For progressive audio playback inside WebView, prefer [openStreamMedia] so audio streams directly
     * without buffering the entire file in RAM.
     */
    fun fetchStreamMedia(rawUrl: String, rangeHeader: String? = null): SourceBinaryResponse {
        val uri = registry.parseHttpsUri(rawUrl)
            ?: return SourceBinaryResponse(false, 403, "text/plain", ByteArray(0))
        if (!registry.isMediaUrlAllowed(rawUrl)) {
            return SourceBinaryResponse(false, 403, "text/plain", ByteArray(0))
        }
        val defaultType = inferMediaContentType(uri)
        return fetchBinaryResource(uri, acceptHeader = "*/*", rangeHeader = rangeHeader, defaultContentType = defaultType)
    }

    /**
     * Opens a true streaming binary response for whitelisted audio/HLS/cover media without buffering
     * the full body in memory. Follows allowed HTTPS redirects within a bounded per-hop and total
     * negotiation deadline while keeping total playback duration unbounded (`callTimeout = 0`),
     * forwards Range headers for 206 seeking, attaches source-appropriate Referer, normalizes audio
     * MIME types (e.g. Bandcamp mp3-128), and wraps 206 streams in [RangeAwareProxyInputStream] so
     * Chromium WebView never double-skips past EOF.
     */
    fun openStreamMedia(rawUrl: String, rangeHeader: String? = null, isHead: Boolean = false): SourceStreamResponse {
        val initialUri = registry.parseHttpsUri(rawUrl)
            ?: return SourceStreamResponse(false, 403, "text/plain", ByteArrayInputStream(ByteArray(0)))
        if (!registry.isMediaUrlAllowed(rawUrl)) {
            return SourceStreamResponse(false, 403, "text/plain", ByteArrayInputStream(ByteArray(0)))
        }

        val deadlineMs = nowMs() + streamNegotiationDeadlineMs
        var currentUri = initialUri
        return try {
            var hops = 0
            while (hops <= MAX_REDIRECTS) {
                val remainingMs = deadlineMs - nowMs()
                if (remainingMs <= 0L) {
                    Log.w(TAG, "[openStreamMedia] Redirect negotiation deadline exceeded host=${currentUri.host}")
                    return SourceStreamResponse(false, 504, "text/plain", ByteArrayInputStream(ByteArray(0)))
                }
                val hopTimeoutMs = minOf(streamRedirectHopTimeoutMs, remainingMs).coerceAtLeast(1L)
                val streamClient = baseClient.newBuilder()
                    .connectTimeout(hopTimeoutMs, TimeUnit.MILLISECONDS)
                    .readTimeout(hopTimeoutMs, TimeUnit.MILLISECONDS)
                    .callTimeout(0, TimeUnit.MILLISECONDS)
                    .followRedirects(false)
                    .followSslRedirects(false)
                    .build()

                val reqBuilder = buildMediaRequestBuilder(
                    currentUri,
                    acceptHeader = "*/*",
                    rangeHeader = rangeHeader,
                    isHead = isHead,
                )
                val streamGeneration = currentNetworkGeneration.get()
                val streamNetworkHandle = currentNetworkHandleProvider()
                val call = streamClient.newCall(reqBuilder.build())
                val streamEntry = ActiveMediaStream(
                    id = streamIdSeq.incrementAndGet(),
                    generation = streamGeneration,
                    networkHandle = streamNetworkHandle,
                    call = call,
                )
                activeMediaStreams[streamEntry.id] = streamEntry
                if (currentNetworkGeneration.get() != streamGeneration) {
                    activeMediaStreams.remove(streamEntry.id, streamEntry)
                    streamEntry.abort()
                    return SourceStreamResponse(false, 502, "text/plain", ByteArrayInputStream(ByteArray(0)))
                }

                var handedOffToStream = false
                try {
                    val res = call.execute()
                    if (res.code in setOf(301, 302, 303, 307, 308)) {
                        val location = res.header("Location")?.trim()
                        res.close()
                        if (!location.isNullOrEmpty() && hops < MAX_REDIRECTS) {
                            val resolved = try {
                                currentUri.resolve(location)
                            } catch (err: Exception) {
                                Log.w(TAG, "[openStreamMedia] Failed to resolve redirect Location host=${currentUri.host} (${err.javaClass.simpleName})")
                                null
                            }
                            if (resolved == null || !registry.isMediaUrlAllowed(resolved.toString())) {
                                Log.w(TAG, "[openStreamMedia] Blocked redirect host=${resolved?.host ?: "<invalid>"}")
                                return SourceStreamResponse(false, 403, "text/plain", ByteArrayInputStream(ByteArray(0)))
                            }
                            currentUri = resolved
                            hops += 1
                            continue
                        }
                        return SourceStreamResponse(false, 502, "text/plain", ByteArrayInputStream(ByteArray(0)))
                    }

                    val defaultType = inferMediaContentType(currentUri)
                    val contentType = resolveMediaContentType(res.header("Content-Type"), defaultType)
                    val headerLength = res.header("Content-Length")?.trim()?.toLongOrNull()?.takeIf { it >= 0L }
                    val body = res.body
                    val contentLength = headerLength ?: body?.contentLength()?.takeIf { it >= 0L }
                    val contentRange = res.header("Content-Range")
                    val acceptRanges = res.header("Accept-Ranges")?.trim()?.takeIf { it.isNotEmpty() }
                        ?: if (res.code == 206) "bytes" else null
                    val preSkippedBytes = if (res.code == 206) {
                        parseContentRangeStart(contentRange) ?: parseRequestRangeStart(rangeHeader) ?: 0L
                    } else {
                        0L
                    }
                    if (!(res.isSuccessful || res.code == 206)) {
                        Log.w(
                            TAG,
                            "[openStreamMedia] Non-OK upstream host=${currentUri.host} status=${res.code} range=${rangeHeader ?: "none"} contentType=$contentType",
                        )
                    }
                    val stream: InputStream = if (isHead || body == null) {
                        res.close()
                        ByteArrayInputStream(ByteArray(0))
                    } else {
                        streamEntry.response.set(res)
                        if (streamEntry.closed.get() || currentNetworkGeneration.get() != streamGeneration) {
                            activeMediaStreams.remove(streamEntry.id, streamEntry)
                            streamEntry.abort()
                            res.close()
                            return SourceStreamResponse(false, 502, "text/plain", ByteArrayInputStream(ByteArray(0)))
                        }
                        body.source().timeout().timeout(streamBodyReadTimeoutMs.coerceAtLeast(0L), TimeUnit.MILLISECONDS)
                        handedOffToStream = true
                        RangeAwareProxyInputStream(
                            BufferedInputStream(body.byteStream(), STREAM_READ_BUFFER_BYTES),
                            res,
                            preSkippedBytes = preSkippedBytes,
                            onClose = {
                                streamEntry.closed.set(true)
                                streamEntry.response.set(null)
                                activeMediaStreams.remove(streamEntry.id, streamEntry)
                            },
                        )
                    }
                    return SourceStreamResponse(
                        ok = res.isSuccessful || res.code == 206,
                        status = res.code,
                        contentType = contentType,
                        stream = stream,
                        contentLength = contentLength,
                        contentRange = contentRange,
                        acceptRanges = acceptRanges,
                    )
                } finally {
                    if (!handedOffToStream) {
                        activeMediaStreams.remove(streamEntry.id, streamEntry)
                    }
                }
            }
            SourceStreamResponse(false, 502, "text/plain", ByteArrayInputStream(ByteArray(0)))
        } catch (err: Exception) {
            Log.w(TAG, "[openStreamMedia] Proxy exception host=${currentUri.host}: ${err.javaClass.simpleName}")
            SourceStreamResponse(false, 502, "text/plain", ByteArrayInputStream(ByteArray(0)))
        }
    }

    private fun inferMediaContentType(uri: URI): String {
        val lowerPath = uri.path?.lowercase().orEmpty()
        val lowerHost = uri.host?.lowercase().orEmpty()
        return when {
            lowerPath.endsWith(".m3u8") -> "application/vnd.apple.mpegurl"
            lowerPath.endsWith(".mp3") || lowerPath.contains("/mp3-") -> "audio/mpeg"
            lowerPath.endsWith(".ogg") || lowerPath.endsWith(".opus") -> "audio/ogg"
            lowerPath.endsWith(".m4s") || lowerPath.endsWith(".mp4") || lowerPath.endsWith(".m4a") -> "audio/mp4"
            lowerPath.endsWith(".ts") -> "video/mp2t"
            lowerPath.endsWith(".jpg") || lowerPath.endsWith(".jpeg") -> "image/jpeg"
            lowerPath.endsWith(".png") -> "image/png"
            lowerPath.endsWith(".webp") -> "image/webp"
            (lowerHost.endsWith(".bcbits.com") || lowerHost.endsWith(".bandcamp.com")) && lowerPath.contains("/stream/") -> "audio/mpeg"
            else -> "application/octet-stream"
        }
    }

    private fun resolveMediaContentType(rawHeader: String?, defaultType: String): String {
        val normalized = rawHeader?.substringBefore(';')?.trim().orEmpty()
        if (normalized.isEmpty()) return defaultType
        if (
            (normalized.equals("application/octet-stream", ignoreCase = true) ||
                normalized.equals("binary/octet-stream", ignoreCase = true)) &&
            defaultType != "application/octet-stream"
        ) {
            return defaultType
        }
        return normalized
    }

    private fun resolveMediaReferer(host: String): String? {
        val lower = host.trim().lowercase()
        return when {
            lower == "bandcamp.com" || lower.endsWith(".bandcamp.com") || lower.endsWith(".bcbits.com") -> "https://bandcamp.com/"
            lower == "soundcloud.com" ||
                lower.endsWith(".soundcloud.com") ||
                lower.endsWith(".sndcdn.com") ||
                lower.endsWith(".soundcloud.cloud") -> "https://soundcloud.com/"
            else -> null
        }
    }

    private fun buildMediaRequestBuilder(
        uri: URI,
        acceptHeader: String,
        rangeHeader: String?,
        isHead: Boolean = false,
    ): Request.Builder {
        val reqBuilder = Request.Builder()
            .url(uri.toString())
            .header("User-Agent", SourceProxyRegistry.DEFAULT_USER_AGENT)
            .header("Accept", acceptHeader)
        if (requestTag != null) {
            reqBuilder.tag(requestTag)
        }
        if (isHead) {
            reqBuilder.head()
        } else {
            reqBuilder.get()
        }
        resolveMediaReferer(uri.host.orEmpty())?.let { referer ->
            reqBuilder.header("Referer", referer)
        }
        if (!rangeHeader.isNullOrBlank()) {
            val cleanRange = rangeHeader.replace("\r", "").replace("\n", "").trim()
            if (cleanRange.startsWith("bytes=", ignoreCase = true)) {
                reqBuilder.header("Range", cleanRange)
            }
        }
        return reqBuilder
    }

    private fun fetchBinaryResource(
        initialUri: URI,
        acceptHeader: String,
        rangeHeader: String?,
        defaultContentType: String,
        isHead: Boolean = false,
    ): SourceBinaryResponse {
        var currentUri = initialUri
        val artworkOnly = registry.isNeteaseArtwork(initialUri)
        return try {
            var hops = 0
            while (hops <= MAX_REDIRECTS) {
                val reqBuilder = buildMediaRequestBuilder(currentUri, acceptHeader = acceptHeader, rangeHeader = rangeHeader, isHead = isHead)
                baseClient.newCall(reqBuilder.build()).execute().use { res ->
                    if (res.code in setOf(301, 302, 303, 307, 308)) {
                        val location = res.header("Location")?.trim()
                        if (!location.isNullOrEmpty() && hops < MAX_REDIRECTS) {
                            val resolved = try {
                                currentUri.resolve(location)
                            } catch (err: Exception) {
                                Log.w(TAG, "[fetchBinaryResource] Failed to resolve redirect Location host=${currentUri.host} (${err.javaClass.simpleName})")
                                null
                            }
                            val allowed = resolved != null && if (artworkOnly) registry.isNeteaseArtwork(resolved)
                                else registry.isMediaUrlAllowed(resolved.toString())
                            if (resolved == null || !allowed) {
                                return SourceBinaryResponse(false, 403, "text/plain", ByteArray(0))
                            }
                            currentUri = resolved
                            hops += 1
                            return@use
                        }
                    }
                    val rawType = res.header("Content-Type")?.substringBefore(';')?.trim()?.lowercase()
                    if (artworkOnly && (res.code != 200 || rawType !in RASTER_CONTENT_TYPES)) {
                        val status = if (res.code in 400..599) res.code else 415
                        return SourceBinaryResponse(false, status, "text/plain", ByteArray(0))
                    }
                    val body = res.body
                    if (!isHead && body?.source()?.request(MAX_BINARY_BYTES + 1L) == true) {
                        return SourceBinaryResponse(false, 413, "text/plain", ByteArray(0))
                    }
                    val rawBytes = if (isHead) ByteArray(0) else body?.bytes() ?: ByteArray(0)
                    val contentType = resolveMediaContentType(res.header("Content-Type"), defaultContentType)
                    val contentLength = if (isHead) res.header("Content-Length")?.toLongOrNull() else rawBytes.size.toLong()
                    val acceptRanges = res.header("Accept-Ranges")?.trim()?.takeIf { it.isNotEmpty() }
                        ?: if (res.code == 206) "bytes" else null
                    if (!(res.isSuccessful || res.code == 206)) {
                        Log.w(TAG, "[fetchBinaryResource] Non-OK upstream host=${currentUri.host} status=${res.code} contentType=$contentType")
                    }
                    return SourceBinaryResponse(
                        ok = res.isSuccessful || res.code == 206,
                        status = res.code,
                        contentType = contentType,
                        bytes = rawBytes,
                        contentLength = contentLength,
                        contentRange = res.header("Content-Range"),
                        acceptRanges = acceptRanges,
                    )
                }
            }
            SourceBinaryResponse(false, 502, "text/plain", ByteArray(0))
        } catch (err: Exception) {
            Log.w(TAG, "[fetchBinaryResource] Proxy exception host=${currentUri.host}: ${err.javaClass.simpleName}")
            SourceBinaryResponse(false, 502, "text/plain", ByteArray(0))
        }
    }
}
