package top.izuna.foliamajor.android

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebViewClient
import top.izuna.foliamajor.android.netease.NeteaseBridge
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import java.io.ByteArrayInputStream
import java.nio.charset.StandardCharsets

/**
 * Intercepts same-origin `https://localhost/__folia_source_api/netease/...` requests
 * on WebView's IO thread pool and serves them directly through the embedded Kotlin NeteaseBridge,
 * and proxies whitelisted source cover artwork (`/api/lyric-proxy` / `/__folia_source_media`)
 * with CORS headers for Canvas color extraction and visualization.
 */
class FoliaBridgeWebViewClient(
    bridge: Bridge,
    private val neteaseBridge: NeteaseBridge,
    private val sourceHttpProxy: AndroidSourceHttpProxy? = null,
    private val onPageReady: (() -> Unit)? = null,
) : BridgeWebViewClient(bridge) {

    companion object {
        const val NETEASE_API_PREFIX = "/__folia_source_api/netease"
        const val LYRIC_PROXY_PATH = "/api/lyric-proxy"
        const val SOURCE_MEDIA_PROXY_PATH = "/__folia_source_media"
    }

    override fun onPageFinished(view: WebView, url: String) {
        super.onPageFinished(view, url)
        onPageReady?.invoke()
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        val uri = request.url
        val host = uri.host
        val path = uri.path
        if (
            (host == "localhost" || host == "127.0.0.1") &&
            path != null &&
            path.startsWith(NETEASE_API_PREFIX)
        ) {
            val routePath = path.removePrefix(NETEASE_API_PREFIX).ifEmpty { "/" }
            val extraCookie = request.requestHeaders["Cookie"] ?: request.requestHeaders["cookie"]
            val result = neteaseBridge.handleRequest(routePath, uri.encodedQuery, extraCookie)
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
            return WebResourceResponse(
                "application/json",
                "utf-8",
                result.statusCode,
                reasonPhrase,
                headers,
                ByteArrayInputStream(bytes),
            )
        }
        if (
            sourceHttpProxy != null &&
            (host == "localhost" || host == "127.0.0.1") &&
            (path == LYRIC_PROXY_PATH || path == SOURCE_MEDIA_PROXY_PATH)
        ) {
            if (request.method.equals("OPTIONS", ignoreCase = true)) {
                val preflightHeaders = mapOf(
                    "Access-Control-Allow-Origin" to "https://localhost",
                    "Access-Control-Allow-Methods" to "GET, OPTIONS",
                    "Access-Control-Allow-Headers" to "Range, Accept, Content-Type",
                    "Access-Control-Max-Age" to "3600",
                )
                return WebResourceResponse("text/plain", "utf-8", 204, "No Content", preflightHeaders, ByteArrayInputStream(ByteArray(0)))
            }
            val targetUrl = uri.getQueryParameter("url")?.trim().orEmpty()
            val isMediaEndpoint = path == SOURCE_MEDIA_PROXY_PATH
            val allowed = targetUrl.isNotEmpty() && if (isMediaEndpoint) {
                sourceHttpProxy.registry.isMediaUrlAllowed(targetUrl)
            } else {
                sourceHttpProxy.registry.isCoverUrlAllowed(targetUrl)
            }
            if (allowed) {
                val rangeHeader = request.requestHeaders["Range"] ?: request.requestHeaders["range"]
                val media = if (isMediaEndpoint) {
                    sourceHttpProxy.fetchStreamMedia(targetUrl, rangeHeader)
                } else {
                    sourceHttpProxy.fetchCoverMedia(targetUrl)
                }
                val isPlaylist = media.contentType.contains("mpegurl", ignoreCase = true) ||
                    targetUrl.substringBefore('?').endsWith(".m3u8", ignoreCase = true)
                val headers = LinkedHashMap<String, String>().apply {
                    put("Cache-Control", if (media.ok && !isPlaylist) "public, max-age=86400" else "no-store")
                    put("Access-Control-Allow-Origin", "https://localhost")
                    put("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges")
                    if (!media.contentRange.isNullOrBlank()) {
                        put("Content-Range", media.contentRange)
                    }
                    if (!media.acceptRanges.isNullOrBlank()) {
                        put("Accept-Ranges", media.acceptRanges)
                    }
                }
                val reasonPhrase = when (media.status) {
                    200 -> "OK"
                    206 -> "Partial Content"
                    403 -> "Forbidden"
                    404 -> "Not Found"
                    413 -> "Payload Too Large"
                    502 -> "Bad Gateway"
                    else -> "Response"
                }
                return WebResourceResponse(
                    media.contentType,
                    if (isPlaylist) "utf-8" else null,
                    media.status,
                    reasonPhrase,
                    headers,
                    ByteArrayInputStream(media.bytes),
                )
            }
        }
        return super.shouldInterceptRequest(view, request)
    }
}
