package top.izuna.foliamajor.android

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebViewClient
import top.izuna.foliamajor.android.netease.NeteaseBridge
import java.io.ByteArrayInputStream
import java.nio.charset.StandardCharsets

/**
 * Intercepts same-origin `https://localhost/__folia_source_api/netease/...` requests
 * on WebView's IO thread pool and serves them directly through the embedded Kotlin NeteaseBridge.
 * Eliminates external backend servers, CORS issues, cleartext HTTP, and open local ports.
 */
class FoliaBridgeWebViewClient(
    bridge: Bridge,
    private val neteaseBridge: NeteaseBridge,
    private val onPageReady: (() -> Unit)? = null,
) : BridgeWebViewClient(bridge) {

    companion object {
        const val NETEASE_API_PREFIX = "/__folia_source_api/netease"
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
        return super.shouldInterceptRequest(view, request)
    }
}
