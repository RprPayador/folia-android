package top.izuna.foliamajor.android.source

import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import java.net.URI
import java.util.concurrent.TimeUnit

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
    val coverHosts: Set<String> = emptySet(),
    val coverHostSuffixes: Set<String> = emptySet(),
    val loginUrl: String,
    val loginCookieDomain: String,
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

    fun isCoverHostAllowed(host: String): Boolean {
        val lower = host.trim().lowercase()
        if (lower.isEmpty()) return false
        return coverHosts.contains(lower) || coverHostSuffixes.any { suffix -> lower.endsWith(suffix) }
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
                coverHosts = emptySet(),
                coverHostSuffixes = setOf(".bcbits.com"),
                loginUrl = "https://bandcamp.com/login",
                loginCookieDomain = "https://bandcamp.com",
                requiredCookieName = "identity",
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

    fun isCoverUrlAllowed(rawUrl: String): Boolean {
        val uri = parseHttpsUri(rawUrl) ?: return false
        val host = uri.host?.lowercase() ?: return false
        return policies.values.any { it.isCoverHostAllowed(host) }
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
)

/**
 * Generic OkHttp proxy for Android streaming sources.
 * Enforces per-source HTTPS domain allowlists (including redirect targets), injects Keystore-stored cookies
 * strictly onto authenticated hosts, allows only safe request headers, and redacts cookie tokens from all outputs.
 */
class AndroidSourceHttpProxy(
    private val secretStore: AndroidSourceSecretStore,
    val registry: SourceProxyRegistry = SourceProxyRegistry(),
    private val baseClient: OkHttpClient = defaultClient(),
) {
    companion object {
        private const val MAX_BODY_CHARS = 2_000_000
        private const val MAX_BINARY_BYTES = 12 * 1024 * 1024
        private const val MAX_REDIRECTS = 5

        private val SAFE_CALLER_HEADERS = setOf(
            "accept",
            "accept-language",
            "content-type",
            "referer",
            "origin",
            "user-agent",
            "x-requested-with",
        )

        private fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .build()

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

        fun redactSecrets(text: String, savedCookie: String?, requiredCookieName: String? = null): String {
            if (text.isEmpty()) return text
            var redacted = text
            if (!savedCookie.isNullOrBlank()) {
                redacted = redacted.replace(savedCookie, "[REDACTED]")
                for (pair in savedCookie.split(';')) {
                    val idx = pair.indexOf('=')
                    if (idx > 0) {
                        val value = pair.substring(idx + 1).trim()
                        if (value.length >= 6) {
                            redacted = redacted.replace(value, "[REDACTED]")
                        }
                    }
                }
            }
            if (!requiredCookieName.isNullOrBlank()) {
                val pattern = Regex("(?i)\\b${Regex.escape(requiredCookieName)}=[^;\\s\"'&]+")
                redacted = pattern.replace(redacted, "$requiredCookieName=[REDACTED]")
            }
            return redacted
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

        val savedCookie = if (req.includeAuth) secretStore.readCookie(policy.sourceId) else null
        val safeTimeout = req.timeoutMs.coerceIn(5_000L, 60_000L)
        val client = baseClient.newBuilder()
            .callTimeout(safeTimeout, TimeUnit.MILLISECONDS)
            .readTimeout(safeTimeout, TimeUnit.MILLISECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .build()

        var method = initialMethod
        var body = req.body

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

                // Inject Keystore-managed cookie strictly for authenticated hosts (never for CDN hosts).
                if (!savedCookie.isNullOrBlank() && policy.shouldAttachCookie(host)) {
                    builder.header("Cookie", savedCookie)
                }

                if (method == "POST") {
                    val mediaType = (explicitContentType ?: "application/json; charset=utf-8").toMediaTypeOrNull()
                    builder.post((body ?: "").toRequestBody(mediaType))
                } else {
                    builder.get()
                }

                val response = client.newCall(builder.build()).execute()
                try {
                    if (response.code in setOf(301, 302, 303, 307, 308)) {
                        val location = response.header("Location")?.trim()
                        if (!location.isNullOrEmpty() && hops < MAX_REDIRECTS) {
                            val resolved = try {
                                uri.resolve(location)
                            } catch (_: Exception) {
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

                    val rawBody = response.body?.string().orEmpty()
                    val bounded = if (rawBody.length > MAX_BODY_CHARS) rawBody.substring(0, MAX_BODY_CHARS) else rawBody
                    return SourceProxyResponse(
                        ok = response.isSuccessful,
                        status = response.code,
                        statusText = response.message,
                        bodyText = redactSecrets(bounded, savedCookie, policy.requiredCookieName),
                        contentType = response.header("Content-Type").orEmpty(),
                        finalUrl = uri.toString(),
                        durationMs = System.currentTimeMillis() - startedAt,
                    )
                } finally {
                    response.close()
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
            return SourceProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = System.currentTimeMillis() - startedAt,
                errorCode = "timeout",
                errorMessage = "Source request timed out",
            )
        } catch (err: Exception) {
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

    /** Fetches whitelisted cover/image media bytes without auth cookies for same-origin CORS-safe WebView rendering. */
    fun fetchCoverMedia(rawUrl: String): SourceBinaryResponse {
        val uri = registry.parseHttpsUri(rawUrl)
            ?: return SourceBinaryResponse(false, 403, "text/plain", ByteArray(0))
        if (!registry.isCoverUrlAllowed(rawUrl)) {
            return SourceBinaryResponse(false, 403, "text/plain", ByteArray(0))
        }
        val req = Request.Builder()
            .url(uri.toString())
            .header("User-Agent", SourceProxyRegistry.DEFAULT_USER_AGENT)
            .header("Accept", "image/*,*/*;q=0.8")
            .get()
            .build()
        return try {
            baseClient.newCall(req).execute().use { res ->
                val rawBytes = res.body?.bytes() ?: ByteArray(0)
                if (rawBytes.size > MAX_BINARY_BYTES) {
                    return SourceBinaryResponse(false, 413, "text/plain", ByteArray(0))
                }
                val contentType = res.header("Content-Type")?.substringBefore(';')?.trim().orEmpty()
                    .ifEmpty { "image/jpeg" }
                SourceBinaryResponse(
                    ok = res.isSuccessful,
                    status = res.code,
                    contentType = contentType,
                    bytes = rawBytes,
                )
            }
        } catch (_: Exception) {
            SourceBinaryResponse(false, 502, "text/plain", ByteArray(0))
        }
    }
}
