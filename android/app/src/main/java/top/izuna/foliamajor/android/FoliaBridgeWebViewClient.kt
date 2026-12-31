package top.izuna.foliamajor.android

import android.graphics.Bitmap
import android.os.Build
import android.util.Log
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebViewClient
import org.json.JSONObject
import top.izuna.foliamajor.android.local.AndroidLocalCoverStore
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.local.AndroidLocalMediaProxy
import top.izuna.foliamajor.android.netease.NeteaseBridge
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.net.URI
import java.nio.charset.StandardCharsets
import java.util.Locale

internal enum class PageLifecycleEvent {
    PAGE_STARTED,
    PAGE_COMMIT_VISIBLE,
    PAGE_FINISHED,
}

/**
 * Pure-Kotlin representation of an intercepted local-proxy response so error fallback, streaming,
 * and routing logic can be verified directly in JVM unit tests without Android WebResourceResponse stubs.
 */
internal data class LocalInterceptResponse(
    val mimeType: String,
    val encoding: String?,
    val statusCode: Int,
    val reasonPhrase: String,
    val headers: Map<String, String>,
    val body: ByteArray = ByteArray(0),
    val stream: InputStream? = null,
) {
    fun toWebResourceResponse(): WebResourceResponse = WebResourceResponse(
        mimeType,
        encoding,
        statusCode,
        reasonPhrase,
        headers,
        stream ?: ByteArrayInputStream(body),
    )
}

/**
 * Intercepts same-origin `https://localhost/__folia_source_api/netease/...` requests
 * on WebView's IO thread pool and serves them directly through the embedded Kotlin NeteaseBridge,
 * and proxies whitelisted source cover artwork and streaming audio (`/api/lyric-proxy`,
 * `/__folia_source_media`, `/__folia_source_api/media`) with CORS headers for playback,
 * Canvas color extraction, and visualization.
 */
open class FoliaBridgeWebViewClient(
    bridge: Bridge,
    private val neteaseBridge: NeteaseBridge,
    private val sourceHttpProxy: AndroidSourceHttpProxy? = null,
    private val localMediaProxy: AndroidLocalMediaProxy? = null,
    private val localCoverStore: AndroidLocalCoverStore? = null,
    private val sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
    private val onPageReloadStarted: (() -> Unit)? = null,
    private val onPageReady: (() -> Unit)? = null,
    private val onPageCommitVisibleCallback: (() -> Unit)? = null,
) : BridgeWebViewClient(bridge) {

    companion object {
        private const val TAG = "FoliaBridgeWebView"
        const val NETEASE_API_PREFIX = "/__folia_source_api/netease"
        const val LYRIC_PROXY_PATH = "/api/lyric-proxy"
        const val SOURCE_MEDIA_PROXY_PATH = "/__folia_source_media"
        const val SOURCE_API_MEDIA_PROXY_PATH = "/__folia_source_api/media"
        const val LOCAL_MEDIA_PROXY_PATH = AndroidLocalLibraryHelper.LOCAL_MEDIA_PROXY_PATH
        const val LOCAL_COVER_PATH_PREFIX = AndroidLocalCoverStore.LOCAL_COVER_PATH_PREFIX

        // Mirror WebView.RENDERER_PRIORITY_* values (API 26+) so log formatting stays API 24-safe.
        private const val PRIORITY_WAIVED = 0
        private const val PRIORITY_BOUND = 1
        private const val PRIORITY_IMPORTANT = 2

        internal fun extractEncodedQueryParam(encodedQuery: String?, key: String): String? {
            if (encodedQuery.isNullOrBlank() || key.isBlank()) return null
            val prefix = "$key="
            for (part in encodedQuery.split('&')) {
                if (!part.startsWith(prefix)) continue
                val rawValue = part.substring(prefix.length)
                // Decode RFC-3986 percent-escapes WITHOUT turning literal '+' into spaces (which corrupts signed CDN URLs).
                return decodePercentPreservingPlus(rawValue)
            }
            return null
        }

        private fun decodePercentPreservingPlus(encoded: String): String {
            val out = java.io.ByteArrayOutputStream(encoded.length)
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
                val bytes = ch.toString().toByteArray(StandardCharsets.UTF_8)
                out.write(bytes)
                i += 1
            }
            return String(out.toByteArray(), StandardCharsets.UTF_8)
        }

        private fun findHeaderIgnoreCase(headers: Map<String, String>?, name: String): String? =
            headers?.entries?.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value

        private fun resolveAllowedCorsOrigin(requestHeaders: Map<String, String>?): String {
            val origin = findHeaderIgnoreCase(requestHeaders, "Origin")?.trim().orEmpty()
            return if (origin == "https://localhost" || origin == "http://localhost" || origin == "https://127.0.0.1") {
                origin
            } else {
                "https://localhost"
            }
        }

        internal fun buildMediaCorsHeaders(
            ok: Boolean,
            isPlaylist: Boolean,
            contentLength: Long?,
            contentRange: String?,
            acceptRanges: String?,
            cacheMaxAgeSeconds: Int = 86400,
            contentType: String? = null,
            corsOrigin: String = "https://localhost",
            retryAfterSeconds: Int? = null,
        ): Map<String, String> = LinkedHashMap<String, String>().apply {
            val hasRetryAfter = retryAfterSeconds != null && retryAfterSeconds > 0
            put("Cache-Control", if (ok && !isPlaylist) "public, max-age=$cacheMaxAgeSeconds" else "no-store")
            put("Access-Control-Allow-Origin", corsOrigin)
            put("Access-Control-Allow-Credentials", "true")
            put(
                "Access-Control-Expose-Headers",
                if (hasRetryAfter) {
                    "Content-Range, Content-Length, Accept-Ranges, Retry-After"
                } else {
                    "Content-Range, Content-Length, Accept-Ranges"
                },
            )
            put("Cross-Origin-Resource-Policy", "cross-origin")
            put("Vary", "Origin")
            if (hasRetryAfter) {
                put("Retry-After", retryAfterSeconds.toString())
            }
            if (!contentType.isNullOrBlank()) {
                put("Content-Type", contentType)
            }
            if (contentLength != null && contentLength >= 0L) {
                put("Content-Length", contentLength.toString())
            }
            if (!contentRange.isNullOrBlank()) {
                put("Content-Range", contentRange)
            }
            if (!acceptRanges.isNullOrBlank()) {
                put("Accept-Ranges", acceptRanges)
            }
        }

        internal fun buildProxyErrorResponse(err: Throwable): LocalInterceptResponse {
            val errorJson = JSONObject().apply {
                put("code", 502)
                put("msg", err.javaClass.simpleName)
            }.toString()
            val headers = mapOf(
                "Cache-Control" to "no-store",
                "Access-Control-Allow-Origin" to "https://localhost",
                "Access-Control-Allow-Credentials" to "true",
            )
            return LocalInterceptResponse(
                mimeType = "application/json",
                encoding = "utf-8",
                statusCode = 502,
                reasonPhrase = "Bad Gateway",
                headers = headers,
                body = errorJson.toByteArray(StandardCharsets.UTF_8),
            )
        }

        internal fun runLocalInterceptSafely(
            endpointLabel: String,
            block: () -> LocalInterceptResponse?,
        ): LocalInterceptResponse? {
            return try {
                block()
            } catch (err: Throwable) {
                if (err is VirtualMachineError) throw err
                Log.e(TAG, "[FoliaBridgeWebViewClient] Unhandled error in local proxy ($endpointLabel)", err)
                buildProxyErrorResponse(err)
            }
        }

        internal fun interceptLocalRequest(
            host: String?,
            path: String?,
            method: String?,
            encodedQuery: String?,
            targetUrlParam: String?,
            requestHeaders: Map<String, String>?,
            neteaseBridge: NeteaseBridge,
            sourceHttpProxy: AndroidSourceHttpProxy?,
            localMediaProxy: AndroidLocalMediaProxy? = null,
            localCoverStore: AndroidLocalCoverStore? = null,
        ): LocalInterceptResponse? {
            if (
                localCoverStore != null &&
                (host == "localhost" || host == "127.0.0.1") &&
                path != null &&
                path.startsWith(LOCAL_COVER_PATH_PREFIX)
            ) {
                return runLocalInterceptSafely(LOCAL_COVER_PATH_PREFIX) {
                    localCoverStore.handleRequest(
                        path = path,
                        method = method,
                        encodedQuery = encodedQuery,
                        requestHeaders = requestHeaders,
                    )
                }
            }
            if (
                localMediaProxy != null &&
                (host == "localhost" || host == "127.0.0.1") &&
                path == LOCAL_MEDIA_PROXY_PATH
            ) {
                return runLocalInterceptSafely(LOCAL_MEDIA_PROXY_PATH) {
                    localMediaProxy.handleRequest(
                        method = method,
                        encodedQuery = encodedQuery,
                        requestHeaders = requestHeaders,
                    )
                }
            }
            if (
                (host == "localhost" || host == "127.0.0.1") &&
                path != null &&
                path.startsWith(NETEASE_API_PREFIX)
            ) {
                val routePath = path.removePrefix(NETEASE_API_PREFIX).ifEmpty { "/" }
                return runLocalInterceptSafely(routePath) {
                    val extraCookie = requestHeaders?.get("Cookie") ?: requestHeaders?.get("cookie")
                    val result = neteaseBridge.handleRequest(routePath, encodedQuery, extraCookie)
                    val bytes = result.bodyJson.toByteArray(StandardCharsets.UTF_8)
                    val headers = mapOf(
                        "Cache-Control" to "no-store",
                        "Access-Control-Allow-Origin" to "https://localhost",
                        "Access-Control-Allow-Credentials" to "true",
                    )
                    val reasonPhrase = when (result.statusCode) {
                        200 -> "OK"
                        400 -> "Bad Request"
                        404 -> "Not Found"
                        502 -> "Bad Gateway"
                        else -> "Response"
                    }
                    LocalInterceptResponse(
                        mimeType = "application/json",
                        encoding = "utf-8",
                        statusCode = result.statusCode,
                        reasonPhrase = reasonPhrase,
                        headers = headers,
                        body = bytes,
                    )
                }
            }
            if (
                sourceHttpProxy != null &&
                (host == "localhost" || host == "127.0.0.1") &&
                (path == LYRIC_PROXY_PATH || path == SOURCE_MEDIA_PROXY_PATH || path == SOURCE_API_MEDIA_PROXY_PATH)
            ) {
                return runLocalInterceptSafely(path) {
                    val corsOrigin = resolveAllowedCorsOrigin(requestHeaders)
                    if (method.equals("OPTIONS", ignoreCase = true)) {
                        val preflightHeaders = mapOf(
                            "Access-Control-Allow-Origin" to corsOrigin,
                            "Access-Control-Allow-Credentials" to "true",
                            "Access-Control-Allow-Methods" to "GET, HEAD, OPTIONS",
                            "Access-Control-Allow-Headers" to "Range, Accept, Content-Type, X-Folia-Cover-Priority",
                            "Access-Control-Expose-Headers" to "Content-Range, Content-Length, Accept-Ranges",
                            "Access-Control-Max-Age" to "3600",
                            "Vary" to "Origin",
                        )
                        return@runLocalInterceptSafely LocalInterceptResponse(
                            mimeType = "text/plain",
                            encoding = "utf-8",
                            statusCode = 204,
                            reasonPhrase = "No Content",
                            headers = preflightHeaders,
                            body = ByteArray(0),
                        )
                    }
                    val targetUrl = (extractEncodedQueryParam(encodedQuery, "url") ?: targetUrlParam)?.trim().orEmpty()
                    val isMediaEndpoint = path == SOURCE_MEDIA_PROXY_PATH || path == SOURCE_API_MEDIA_PROXY_PATH
                    val allowed = targetUrl.isNotEmpty() && if (isMediaEndpoint) {
                        sourceHttpProxy.registry.isMediaUrlAllowed(targetUrl)
                    } else {
                        sourceHttpProxy.registry.isCoverUrlAllowed(targetUrl)
                    }
                    if (!allowed) {
                        return@runLocalInterceptSafely null
                    }
                    if (isMediaEndpoint) {
                        val rangeHeader = findHeaderIgnoreCase(requestHeaders, "Range")
                        val isHead = method.equals("HEAD", ignoreCase = true)
                        val media = sourceHttpProxy.openStreamMedia(targetUrl, rangeHeader, isHead = isHead)
                        val isPlaylist = media.contentType.contains("mpegurl", ignoreCase = true) ||
                            targetUrl.substringBefore('?').endsWith(".m3u8", ignoreCase = true)
                        val headers = buildMediaCorsHeaders(
                            ok = media.ok,
                            isPlaylist = isPlaylist,
                            contentLength = media.contentLength,
                            contentRange = media.contentRange,
                            acceptRanges = media.acceptRanges,
                            cacheMaxAgeSeconds = 3600,
                            contentType = media.contentType,
                            corsOrigin = corsOrigin,
                        )
                        val reasonPhrase = when (media.status) {
                            200 -> "OK"
                            206 -> "Partial Content"
                            403 -> "Forbidden"
                            404 -> "Not Found"
                            413 -> "Payload Too Large"
                            416 -> "Range Not Satisfiable"
                            502 -> "Bad Gateway"
                            else -> "Response"
                        }
                        return@runLocalInterceptSafely LocalInterceptResponse(
                            mimeType = media.contentType,
                            encoding = if (isPlaylist) "utf-8" else null,
                            statusCode = media.status,
                            reasonPhrase = reasonPhrase,
                            headers = headers,
                            stream = media.stream,
                        )
                    }

                    val isHead = method.equals("HEAD", ignoreCase = true)
                    if (!isHead && !method.equals("GET", ignoreCase = true)) {
                        return@runLocalInterceptSafely LocalInterceptResponse(
                            mimeType = "text/plain", encoding = null, statusCode = 405, reasonPhrase = "Method Not Allowed",
                            headers = mapOf("Allow" to "GET, HEAD, OPTIONS", "Access-Control-Allow-Origin" to corsOrigin),
                            body = ByteArray(0),
                        )
                    }
                    val isBackgroundPrefetch = isBackgroundCoverRequest(encodedQuery, requestHeaders)
                    val cover = sourceHttpProxy.openCoverMedia(
                        rawUrl = targetUrl,
                        isHead = isHead,
                        isBackgroundPrefetch = isBackgroundPrefetch,
                    )
                    val headers = buildMediaCorsHeaders(
                        ok = cover.ok,
                        isPlaylist = false,
                        contentLength = cover.contentLength,
                        contentRange = cover.contentRange,
                        acceptRanges = cover.acceptRanges,
                        cacheMaxAgeSeconds = 86400,
                        contentType = cover.contentType,
                        corsOrigin = corsOrigin,
                        retryAfterSeconds = cover.retryAfterSeconds,
                    )
                    val reasonPhrase = when (cover.status) {
                        200 -> "OK"
                        403 -> "Forbidden"
                        404 -> "Not Found"
                        413 -> "Payload Too Large"
                        415 -> "Unsupported Media Type"
                        502 -> "Bad Gateway"
                        503 -> "Service Unavailable"
                        504 -> "Gateway Timeout"
                        else -> "Response"
                    }
                    LocalInterceptResponse(
                        mimeType = cover.contentType,
                        encoding = null,
                        statusCode = cover.status,
                        reasonPhrase = reasonPhrase,
                        headers = headers,
                        stream = cover.stream,
                    )
                }
            }
            return null
        }

        internal fun isBackgroundCoverRequest(
            encodedQuery: String?,
            requestHeaders: Map<String, String>?,
        ): Boolean {
            val bgParam = extractEncodedQueryParam(encodedQuery, "bg")?.trim()?.lowercase(Locale.US)
            if (bgParam == "1" || bgParam == "true") {
                return true
            }
            val priorityParam = extractEncodedQueryParam(encodedQuery, "priority")?.trim()?.lowercase(Locale.US)
            if (priorityParam == "low") {
                return true
            }
            val priorityHeader = findHeaderIgnoreCase(requestHeaders, "X-Folia-Cover-Priority")
                ?.trim()
                ?.lowercase(Locale.US)
            return priorityHeader == "low"
        }

        internal fun shouldTriggerPageReloadStarted(url: String?): Boolean {
            val trimmed = url?.trim()?.lowercase(Locale.US) ?: return false
            if (
                trimmed.isEmpty() ||
                trimmed == "about:blank" ||
                trimmed.startsWith("javascript:") ||
                trimmed.startsWith("data:")
            ) {
                return false
            }
            val baseUrl = trimmed.substringBefore('?').substringBefore('#')
            val uri = try {
                URI(baseUrl)
            } catch (_: Exception) {
                return false
            }
            val scheme = uri.scheme?.lowercase(Locale.US) ?: return false
            if (scheme == "capacitor") {
                return true
            }
            if (scheme != "https" && scheme != "http") {
                return false
            }
            val host = uri.host?.lowercase(Locale.US) ?: return false
            return host == "localhost" || host == "127.0.0.1"
        }

        internal fun dispatchPageLifecycleCallback(
            event: PageLifecycleEvent,
            onPageReloadStarted: (() -> Unit)? = null,
            onPageCommitVisibleCallback: (() -> Unit)? = null,
            onPageReady: (() -> Unit)? = null,
        ) {
            when (event) {
                PageLifecycleEvent.PAGE_STARTED -> onPageReloadStarted?.invoke()
                PageLifecycleEvent.PAGE_COMMIT_VISIBLE -> onPageCommitVisibleCallback?.invoke()
                PageLifecycleEvent.PAGE_FINISHED -> onPageReady?.invoke()
            }
        }

        internal fun formatRenderProcessGoneLog(
            didCrash: Boolean?,
            priorityAtExit: Int?,
            rawUrl: String?,
        ): String {
            val priorityLabel = when (priorityAtExit) {
                PRIORITY_WAIVED -> "WAIVED(0)"
                PRIORITY_BOUND -> "BOUND(1)"
                PRIORITY_IMPORTANT -> "IMPORTANT(2)"
                null -> "unknown"
                else -> "OTHER($priorityAtExit)"
            }
            val safeUrl = rawUrl
                ?.substringBefore('?')
                ?.substringBefore('#')
                ?.ifBlank { "<empty>" }
                ?: "<null>"
            return "[FoliaBridgeWebViewClient] WebView render process gone: " +
                "didCrash=$didCrash, rendererPriorityAtExit=$priorityLabel, url=$safeUrl"
        }
    }

    internal open fun callSuperOnPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
        super.onPageStarted(view, url, favicon)
    }

    internal open fun callSuperOnPageCommitVisible(view: WebView?, url: String?) {
        super.onPageCommitVisible(view, url)
    }

    internal open fun callSuperOnPageFinished(view: WebView, url: String) {
        super.onPageFinished(view, url)
    }

    internal open fun callSuperShouldInterceptRequest(
        view: WebView,
        request: WebResourceRequest,
    ): WebResourceResponse? = super.shouldInterceptRequest(view, request)

    internal open fun convertToWebResourceResponse(
        localResponse: LocalInterceptResponse,
    ): WebResourceResponse = localResponse.toWebResourceResponse()

    override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
        callSuperOnPageStarted(view, url, favicon)
        if (shouldTriggerPageReloadStarted(url)) {
            dispatchPageLifecycleCallback(
                event = PageLifecycleEvent.PAGE_STARTED,
                onPageReloadStarted = onPageReloadStarted,
            )
        }
    }

    override fun onPageCommitVisible(view: WebView?, url: String?) {
        callSuperOnPageCommitVisible(view, url)
        dispatchPageLifecycleCallback(
            event = PageLifecycleEvent.PAGE_COMMIT_VISIBLE,
            onPageCommitVisibleCallback = onPageCommitVisibleCallback,
        )
    }

    override fun onPageFinished(view: WebView, url: String) {
        callSuperOnPageFinished(view, url)
        dispatchPageLifecycleCallback(
            event = PageLifecycleEvent.PAGE_FINISHED,
            onPageReady = onPageReady,
        )
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        val uri = request.url
        val host = uri?.host
        val path = uri?.path
        val isLocalHost = host == "localhost" || host == "127.0.0.1"
        val isLocalCoverRoute = localCoverStore != null && isLocalHost && path != null && path.startsWith(LOCAL_COVER_PATH_PREFIX)
        val isNeteaseRoute = isLocalHost && path != null && path.startsWith(NETEASE_API_PREFIX)
        val isLocalMediaRoute = localMediaProxy != null && isLocalHost && path == LOCAL_MEDIA_PROXY_PATH
        val isSourceProxyRoute = sourceHttpProxy != null && isLocalHost &&
            (path == LYRIC_PROXY_PATH || path == SOURCE_MEDIA_PROXY_PATH || path == SOURCE_API_MEDIA_PROXY_PATH)

        if (isLocalCoverRoute || isLocalMediaRoute || isNeteaseRoute || isSourceProxyRoute) {
            val localResponse = runLocalInterceptSafely(path ?: "unknown") {
                val targetUrlParam = if (isSourceProxyRoute) uri.getQueryParameter("url") else null
                interceptLocalRequest(
                    host = host,
                    path = path,
                    method = request.method,
                    encodedQuery = uri.encodedQuery,
                    targetUrlParam = targetUrlParam,
                    requestHeaders = request.requestHeaders,
                    neteaseBridge = neteaseBridge,
                    sourceHttpProxy = sourceHttpProxy,
                    localMediaProxy = localMediaProxy,
                    localCoverStore = localCoverStore,
                )
            }
            if (localResponse != null) {
                return convertToWebResourceResponse(localResponse)
            }
        }
        return callSuperShouldInterceptRequest(view, request)
    }

    /**
     * Logs detailed renderer-exit diagnostics without reusing a dead WebView or triggering an
     * unconditional Activity recreation loop.
     *
     * Design trade-off: Capacitor's `Bridge` binds its `MessageHandler`, plugins, and `R.id.webview`
     * once in `BridgeActivity.onCreate()` and does not support hot-swapping a destroyed `WebView`.
     * Per Android's `WebViewClient.onRenderProcessGone` contract, returning `true` forbids reusing
     * the crashed `WebView` (`reload()` is invalid) and would leave a dead blank screen unless a
     * brand-new `WebView` replaces it; conversely, unconditionally calling `Activity.recreate()`
     * risks an infinite crash loop if a device GPU driver fails deterministically during rendering.
     * Delegating to `super.onRenderProcessGone(view, detail)` preserves Capacitor `WebViewListener`
     * dispatch and defaults to `false` when no listener handles WebView replacement.
     */
    internal open fun callSuperOnRenderProcessGone(
        view: WebView?,
        detail: RenderProcessGoneDetail?,
    ): Boolean = if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
        super.onRenderProcessGone(view, detail)
    } else {
        false
    }

    override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
        val didCrash: Boolean?
        val priorityAtExit: Int?
        if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider) && detail != null) {
            didCrash = detail.didCrash()
            priorityAtExit = detail.rendererPriorityAtExit()
        } else {
            didCrash = null
            priorityAtExit = null
        }
        val safeUrl = try {
            view?.url
        } catch (_: Exception) {
            null
        }
        Log.e(TAG, formatRenderProcessGoneLog(didCrash, priorityAtExit, safeUrl))
        return if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
            callSuperOnRenderProcessGone(view, detail)
        } else {
            false
        }
    }
}
