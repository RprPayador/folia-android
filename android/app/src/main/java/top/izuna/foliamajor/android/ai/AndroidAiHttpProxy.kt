package top.izuna.foliamajor.android.ai

import android.util.Log
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.ResponseBody
import top.izuna.foliamajor.android.FoliaHttpClients
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import java.net.URI
import java.util.concurrent.TimeUnit

/**
 * Native OkHttp proxy for Android AI provider requests (Gemini, OpenAI-compatible, Anthropic).
 * Injects decrypted keys from AndroidKeystoreSecretStore natively, bypasses WebView CORS,
 * enforces endpoint binding and URL hygiene, and redacts secrets from all returned text/errors.
 */
data class AiProxyRequest(
    val method: String,
    val url: String,
    val headers: Map<String, String> = emptyMap(),
    val body: String? = null,
    val authSlot: String,
    val authScheme: String,
    val endpointUrl: String? = null,
    val draftApiKey: String? = null,
    val timeoutMs: Long = 60_000L,
)

data class AiProxyResponse(
    val ok: Boolean,
    val status: Int,
    val statusText: String,
    val bodyText: String,
    val durationMs: Long,
    val errorCode: String? = null,
    val errorMessage: String? = null,
)

class AndroidAiHttpProxy(
    private val secretStore: AndroidKeystoreSecretStore,
    private val baseClient: OkHttpClient = defaultClient(),
    private val requestTag: Any? = null,
) {
    companion object {
        private const val TAG = "AndroidAiHttpProxy"
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        internal const val MAX_BODY_CHARS = 512_000
        private const val TEXT_READ_BUFFER_CHARS = 8_192

        internal fun defaultClient(): OkHttpClient = FoliaHttpClients.aiProxyClient()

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

        fun isAllowedAiUrl(rawUrl: String): Boolean {
            val trimmed = rawUrl.trim()
            if (trimmed.isEmpty()) return false
            val uri = try {
                URI(trimmed)
            } catch (_: Exception) {
                return false
            }
            val scheme = uri.scheme?.lowercase() ?: return false
            if (scheme != "http" && scheme != "https") return false
            // Reject embedded credentials (e.g. http://user:pass@host/...) to avoid credential leakage.
            if (uri.rawUserInfo != null) return false
            val uriHost = uri.host?.trim().orEmpty()
            if (uriHost.isEmpty()) return false
            val httpUrl = trimmed.toHttpUrlOrNull() ?: return false
            if (httpUrl.scheme != "http" && httpUrl.scheme != "https") return false
            if (httpUrl.username.isNotEmpty() || httpUrl.password.isNotEmpty()) return false
            return httpUrl.host.isNotBlank()
        }

        fun redactSecret(text: String, secret: String?): String {
            if (text.isEmpty() || secret.isNullOrBlank()) return text
            return text.replace(secret, "[REDACTED]")
        }

        internal fun isValidHeaderName(name: String): Boolean =
            name.isNotEmpty() && name.all { it in '\u0021'..'\u007e' && it != ':' }

        internal fun isValidHeaderValue(value: String): Boolean =
            value.all { it == '\t' || it in '\u0020'..'\u007e' }

        private fun redactSecrets(text: String, vararg secrets: String?): String {
            var current = text
            for (secret in secrets) {
                current = redactSecret(current, secret)
            }
            return current
        }
    }

    fun execute(req: AiProxyRequest): AiProxyResponse {
        val startedAt = System.currentTimeMillis()
        val method = req.method.trim().uppercase()
        if (method != "GET" && method != "POST") {
            return AiProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = 0L,
                errorCode = "invalid-method",
                errorMessage = "Unsupported HTTP method",
            )
        }
        if (!isAllowedAiUrl(req.url)) {
            return AiProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = 0L,
                errorCode = "invalid-url",
                errorMessage = "Only valid HTTP or HTTPS AI endpoints without embedded credentials are allowed",
            )
        }

        val apiKey = try {
            resolveApiKey(req)
        } catch (err: Exception) {
            val safeMsg = redactSecrets(
                err.message ?: err.javaClass.simpleName,
                req.draftApiKey,
                req.draftApiKey?.trim(),
            )
            return AiProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = System.currentTimeMillis() - startedAt,
                errorCode = "keystore-error",
                errorMessage = safeMsg,
            )
        }
        if (apiKey.errorCode != null) {
            return AiProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = System.currentTimeMillis() - startedAt,
                errorCode = apiKey.errorCode,
                errorMessage = apiKey.errorMessage,
            )
        }
        val resolvedSecret = apiKey.value!!
        if (!AndroidKeystoreSecretStore.isValidApiKeyValue(resolvedSecret)) {
            return AiProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = System.currentTimeMillis() - startedAt,
                errorCode = "invalid-api-key",
                errorMessage = "API key contains invalid characters. Please re-enter a valid ASCII API key.",
            )
        }

        val validatedHeaders = ArrayList<Pair<String, String>>(req.headers.size)
        for ((rawName, value) in req.headers) {
            val trimmedName = rawName.trim()
            val lower = trimmedName.lowercase()
            // Prevent caller headers from overriding injected auth credentials.
            if (lower == "authorization" || lower == "x-api-key" || lower == "x-goog-api-key" || lower.isEmpty()) {
                continue
            }
            if (!isValidHeaderName(trimmedName) || !isValidHeaderValue(value)) {
                return AiProxyResponse(
                    ok = false,
                    status = 0,
                    statusText = "",
                    bodyText = "",
                    durationMs = System.currentTimeMillis() - startedAt,
                    errorCode = "invalid-header",
                    errorMessage = "Request contains an invalid HTTP header",
                )
            }
            validatedHeaders.add(trimmedName to value)
        }

        val safeTimeout = req.timeoutMs.coerceIn(5_000L, 120_000L)
        var activeCall: okhttp3.Call? = null
        return try {
            val client = baseClient.newBuilder()
                .callTimeout(safeTimeout, TimeUnit.MILLISECONDS)
                .readTimeout(safeTimeout, TimeUnit.MILLISECONDS)
                .build()

            val builder = Request.Builder().url(req.url.trim())
            if (requestTag != null) {
                builder.tag(requestTag)
            }
            for ((name, value) in validatedHeaders) {
                builder.header(name, value)
            }

            when (req.authScheme.trim().lowercase()) {
                "bearer" -> builder.header("Authorization", "Bearer $resolvedSecret")
                "x-api-key" -> builder.header("x-api-key", resolvedSecret)
                "x-goog-api-key" -> builder.header("x-goog-api-key", resolvedSecret)
                else -> return AiProxyResponse(
                    ok = false,
                    status = 0,
                    statusText = "",
                    bodyText = "",
                    durationMs = System.currentTimeMillis() - startedAt,
                    errorCode = "invalid-auth-scheme",
                    errorMessage = "Unsupported authentication scheme",
                )
            }

            if (method == "POST") {
                val bodyStr = req.body ?: "{}"
                builder.post(bodyStr.toRequestBody(JSON_MEDIA_TYPE))
            } else {
                builder.get()
            }

            val call = client.newCall(builder.build())
            activeCall = call
            call.execute().use { response ->
                val bounded = readBoundedText(response.body, MAX_BODY_CHARS)
                AiProxyResponse(
                    ok = response.isSuccessful,
                    status = response.code,
                    statusText = response.message,
                    bodyText = redactSecrets(bounded, resolvedSecret, req.draftApiKey, req.draftApiKey?.trim()),
                    durationMs = System.currentTimeMillis() - startedAt,
                )
            }
        } catch (err: IllegalArgumentException) {
            val msg = redactSecrets(
                err.message ?: "Invalid AI HTTP request",
                resolvedSecret,
                req.draftApiKey,
                req.draftApiKey?.trim(),
            )
            AiProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = System.currentTimeMillis() - startedAt,
                errorCode = "invalid-request",
                errorMessage = msg,
            )
        } catch (err: SocketTimeoutException) {
            Log.w(TAG, "[AndroidAiHttpProxy] AI request timed out", err)
            AiProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = System.currentTimeMillis() - startedAt,
                errorCode = "timeout",
                errorMessage = "AI request timed out",
            )
        } catch (err: InterruptedIOException) {
            val isCancelled = activeCall?.isCanceled() == true || Thread.currentThread().isInterrupted
            Log.w(
                TAG,
                if (isCancelled) "[AndroidAiHttpProxy] AI request cancelled" else "[AndroidAiHttpProxy] AI request timed out",
                err,
            )
            AiProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = System.currentTimeMillis() - startedAt,
                errorCode = if (isCancelled) "cancelled" else "timeout",
                errorMessage = if (isCancelled) "AI request cancelled" else "AI request timed out",
            )
        } catch (err: Exception) {
            if (activeCall?.isCanceled() == true) {
                return AiProxyResponse(
                    ok = false,
                    status = 0,
                    statusText = "",
                    bodyText = "",
                    durationMs = System.currentTimeMillis() - startedAt,
                    errorCode = "cancelled",
                    errorMessage = "AI request cancelled",
                )
            }
            val msg = redactSecrets(
                err.message ?: err.javaClass.simpleName,
                resolvedSecret,
                req.draftApiKey,
                req.draftApiKey?.trim(),
            )
            AiProxyResponse(
                ok = false,
                status = 0,
                statusText = "",
                bodyText = "",
                durationMs = System.currentTimeMillis() - startedAt,
                errorCode = "network",
                errorMessage = msg,
            )
        }
    }

    private data class ResolvedKey(
        val value: String? = null,
        val errorCode: String? = null,
        val errorMessage: String? = null,
    )

    private fun resolveApiKey(req: AiProxyRequest): ResolvedKey {
        val draft = req.draftApiKey?.trim().orEmpty()
        if (draft.isNotEmpty()) {
            return ResolvedKey(value = draft)
        }
        val slot = req.authSlot.trim()
        if (!AndroidKeystoreSecretStore.isValidKeyName(slot)) {
            return ResolvedKey(errorCode = "invalid-slot", errorMessage = "Invalid AI key slot")
        }
        val saved = secretStore.readApiKey(slot)
        if (saved.isNullOrBlank()) {
            return ResolvedKey(
                errorCode = "missing-key",
                errorMessage = "$slot is not configured in settings",
            )
        }
        if (slot == AndroidKeystoreSecretStore.KEY_OPENAI) {
            val boundEndpoint = secretStore.readOpenAiBoundEndpoint()
            val targetEndpoint = AndroidKeystoreSecretStore.normalizeEndpoint(req.url)
            if (boundEndpoint == null || targetEndpoint == null || boundEndpoint != targetEndpoint) {
                val message = if (boundEndpoint != null) {
                    "Saved API key is bound to another endpoint ($boundEndpoint). Re-enter your API key for this endpoint."
                } else {
                    "Saved API key is not bound to an endpoint. Re-enter your API key for this endpoint."
                }
                return ResolvedKey(
                    errorCode = "endpoint-mismatch",
                    errorMessage = message,
                )
            }
        }
        if (slot == AndroidKeystoreSecretStore.KEY_GEMINI) {
            val httpUrl = req.url.trim().toHttpUrlOrNull()
            if (
                httpUrl == null ||
                httpUrl.scheme != "https" ||
                httpUrl.host.lowercase() != "generativelanguage.googleapis.com" ||
                httpUrl.port != 443
            ) {
                return ResolvedKey(
                    errorCode = "endpoint-mismatch",
                    errorMessage = "Gemini API key can only be sent over HTTPS to generativelanguage.googleapis.com.",
                )
            }
        }
        return ResolvedKey(value = saved)
    }
}
