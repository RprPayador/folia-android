package top.izuna.foliamajor.android.source

// 音源登录 WebView 实例工厂、客户端事件桥接与安全销毁协作者。
import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Bitmap
import android.os.Message
import android.util.Log
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature

/** WebView 客户端与弹窗控制器之间的强类型事件回调。 */
internal interface SourceWebLoginWebViewCallbacks {
    fun isActiveForWork(): Boolean
    fun isZh(): Boolean
    fun onProgressChanged(newProgress: Int)
    fun onOpenOAuthPopupWindow(resultMsg: Message?): Boolean
    fun onCloseOAuthPopupWindow(window: WebView?, isPopup: Boolean)
    fun onSyncBackInterceptionState()
    fun onCheckCookies(targetUrl: String)
    fun onUpdateContextualGuidance(url: String)
    fun onShowInlineErrorBanner(message: String)
    fun onShowGoogleBlockedBanner()
    fun onProbeGoogleWebViewBlock(view: WebView)
    fun onScheduleGoogleWebViewBlockCheck(view: WebView, url: String)
    fun onScheduleSoundCloudUpsellWatchdog(view: WebView, url: String)
    fun onInjectSoundCloudSigninFitScript(view: WebView)
    fun onLoadFallbackUrl(view: WebView?, fallbackUrl: String)
    fun onClassifyRenderProcessTarget(view: WebView?): RenderProcessGoneTarget
    fun onExtractRenderProcessGoneDetails(detail: RenderProcessGoneDetail?): Pair<Boolean?, Int?>
    fun onRenderProcessGone(
        target: RenderProcessGoneTarget,
        currentUrl: String?,
        didCrash: Boolean?,
        priorityAtExit: Int?,
    ): Boolean
}

/** 负责创建配置化登录 WebView、桥接 WebChromeClient/WebViewClient 及安全销毁实例。 */
internal class SourceWebLoginWebViewFactory(
    private val policy: SourceProxyPolicy,
    private val callbacks: SourceWebLoginWebViewCallbacks,
    private val warningLogger: (String, Throwable?) -> Unit,
) {
    @SuppressLint("SetJavaScriptEnabled")
    fun createConfiguredWebView(
        activity: Activity,
        isDaylight: Boolean,
        isPopup: Boolean,
    ): WebView {
        val wv = WebView(activity)
        configureWebViewAppearanceAndSettings(wv, isDaylight, isPopup)
        disableRequestedWithHeader(wv.settings)
        enableWebViewCookies(wv)
        wv.webChromeClient = createWebChromeClient(isPopup)
        wv.webViewClient = createWebViewClient(isPopup)
        return wv
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebViewAppearanceAndSettings(
        wv: WebView,
        isDaylight: Boolean,
        isPopup: Boolean,
    ) {
        wv.isVerticalScrollBarEnabled = false
        wv.isHorizontalScrollBarEnabled = false
        wv.setBackgroundColor(
            SourceWebLoginPolicy.resolveMainWebViewBackgroundColorInt(
                sourceId = policy.sourceId,
                isDaylight = isDaylight,
                isPopup = isPopup,
            ),
        )
        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            @Suppress("DEPRECATION")
            databaseEnabled = true
            javaScriptCanOpenWindowsAutomatically = true
            setSupportMultipleWindows(true)
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = SourceWebLoginPolicy.resolveLoginUserAgent(policy.sourceId, userAgentString)
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
        }
    }

    private fun enableWebViewCookies(wv: WebView) {
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(wv, true)
    }

    private fun createWebChromeClient(isPopup: Boolean): WebChromeClient = object : WebChromeClient() {
        override fun onProgressChanged(view: WebView?, newProgress: Int) {
            callbacks.onProgressChanged(newProgress)
        }

        override fun onCreateWindow(
            view: WebView?,
            isDialog: Boolean,
            isUserGesture: Boolean,
            resultMsg: Message?,
        ): Boolean = callbacks.onOpenOAuthPopupWindow(resultMsg)

        override fun onCloseWindow(window: WebView?) {
            callbacks.onCloseOAuthPopupWindow(window, isPopup)
        }
    }

    private fun createWebViewClient(isPopup: Boolean): WebViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
            return handleNavigationUrl(view, request?.url?.toString().orEmpty())
        }

        override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
            super.onPageStarted(view, url, favicon)
            callbacks.onSyncBackInterceptionState()
        }

        override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
            super.doUpdateVisitedHistory(view, url, isReload)
            handleVisitedHistory(view, url)
        }

        override fun onPageFinished(view: WebView?, url: String?) {
            super.onPageFinished(view, url)
            handlePageFinished(view, url, isPopup)
        }

        override fun onReceivedError(
            view: WebView?,
            request: WebResourceRequest?,
            error: WebResourceError?,
        ) {
            super.onReceivedError(view, request, error)
            handleMainFrameError(
                isForMainFrame = request?.isForMainFrame == true,
                failingUrl = request?.url?.toString(),
                description = error?.description?.toString(),
            )
        }

        override fun onReceivedHttpError(
            view: WebView?,
            request: WebResourceRequest?,
            errorResponse: WebResourceResponse?,
        ) {
            super.onReceivedHttpError(view, request, errorResponse)
            handleMainFrameHttpError(
                isForMainFrame = request?.isForMainFrame == true,
                statusCode = errorResponse?.statusCode,
                failingUrl = request?.url?.toString(),
            )
        }

        override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
            return handleRenderProcessGoneEvent(
                view = view,
                detail = detail,
                urlReader = { view?.url },
            )
        }
    }

    internal fun handleNavigationUrl(view: WebView?, targetUrl: String): Boolean {
        return when (val handling = SourceWebLoginPolicy.resolveWebViewNavigationHandling(targetUrl, policy)) {
            is WebViewNavigationHandling.AllowAndCheckCookies -> {
                callbacks.onCheckCookies(handling.targetUrl)
                false
            }
            is WebViewNavigationHandling.LoadFallbackUrl -> {
                callbacks.onLoadFallbackUrl(view, handling.fallbackUrl)
                true
            }
            is WebViewNavigationHandling.BlockScheme -> {
                // Intercept intent:// or custom app schemes so WebView never flashes ERR_UNKNOWN_URL_SCHEME.
                Log.d(TAG, "[SourceWebViewLoginDialog] Blocked non-web scheme=${handling.scheme} during ${policy.sourceId} login")
                true
            }
        }
    }

    internal fun handleVisitedHistory(view: WebView?, url: String?) {
        callbacks.onSyncBackInterceptionState()
        if (view == null) return
        val safeUrl = url.orEmpty()
        dispatchGoogleOAuthAction(
            action = SourceWebLoginPolicy.resolveVisitedHistoryGoogleOAuthAction(safeUrl),
            view = view,
            safeUrl = safeUrl,
        )
    }

    internal fun handlePageFinished(view: WebView?, url: String?, isPopup: Boolean) {
        callbacks.onSyncBackInterceptionState()
        val safeUrl = url.orEmpty()
        val decision = SourceWebLoginPolicy.resolvePageFinishedDecision(
            url = safeUrl,
            sourceId = policy.sourceId,
            isPopup = isPopup,
        )
        if (decision.updateContextualGuidance) {
            callbacks.onUpdateContextualGuidance(safeUrl)
        }
        if (view != null) {
            if (decision.injectSoundCloudSigninFitScript) {
                callbacks.onInjectSoundCloudSigninFitScript(view)
            }
            if (decision.scheduleSoundCloudUpsellWatchdog) {
                callbacks.onScheduleSoundCloudUpsellWatchdog(view, safeUrl)
            }
            // Google serves disallowed_useragent / "This browser or app may not be secure" with HTTP 200
            // (often rendered asynchronously by the accounts.google.com SPA in the user's locale).
            dispatchGoogleOAuthAction(decision.googleOAuthCheckAction, view, safeUrl)
        }
        callbacks.onCheckCookies(safeUrl)
    }

    internal fun handleMainFrameError(
        isForMainFrame: Boolean,
        failingUrl: String?,
        description: String?,
    ) {
        val message = SourceWebLoginPolicy.resolveMainFrameErrorBannerMessage(
            isForMainFrame = isForMainFrame,
            failingUrl = failingUrl,
            description = description,
            isZh = callbacks.isZh(),
        ) ?: return
        callbacks.onShowInlineErrorBanner(message)
    }

    internal fun handleMainFrameHttpError(
        isForMainFrame: Boolean,
        statusCode: Int?,
        failingUrl: String?,
    ) {
        if (
            SourceWebLoginPolicy.shouldShowGoogleBlockedBannerOnHttpError(
                isForMainFrame = isForMainFrame,
                statusCode = statusCode,
                failingUrl = failingUrl,
            )
        ) {
            callbacks.onShowGoogleBlockedBanner()
        }
    }

    internal fun handleRenderProcessGoneEvent(
        view: WebView?,
        detail: RenderProcessGoneDetail?,
        urlReader: () -> String?,
    ): Boolean {
        val target = callbacks.onClassifyRenderProcessTarget(view)
        val currentUrl = runCatching(urlReader)
            .onFailure { err ->
                warningLogger(
                    "[SourceWebViewLoginDialog] Failed to read WebView url on renderProcessGone " +
                        "for source=${policy.sourceId}: ${err.javaClass.simpleName}",
                    err,
                )
            }
            .getOrNull()
        val (didCrash, priorityAtExit) = callbacks.onExtractRenderProcessGoneDetails(detail)
        return callbacks.onRenderProcessGone(
            target = target,
            currentUrl = currentUrl,
            didCrash = didCrash,
            priorityAtExit = priorityAtExit,
        )
    }

    private fun dispatchGoogleOAuthAction(
        action: GoogleOAuthCheckAction,
        view: WebView,
        safeUrl: String,
    ) {
        when (action) {
            GoogleOAuthCheckAction.SHOW_BLOCKED_BANNER -> callbacks.onShowGoogleBlockedBanner()
            GoogleOAuthCheckAction.SCHEDULE_CHECK_ONLY -> callbacks.onScheduleGoogleWebViewBlockCheck(view, safeUrl)
            GoogleOAuthCheckAction.PROBE_AND_SCHEDULE_CHECK -> {
                callbacks.onProbeGoogleWebViewBlock(view)
                callbacks.onScheduleGoogleWebViewBlockCheck(view, safeUrl)
            }
            GoogleOAuthCheckAction.NONE -> Unit
        }
    }

    // AndroidX WebKit restricts REQUESTED_WITH_HEADER_ALLOW_LIST to library-group visibility,
    // but it is the supported runtime-checked API for clearing the X-Requested-With header on auth WebViews.
    @SuppressLint("RestrictedApi")
    internal fun disableRequestedWithHeader(settings: WebSettings) {
        runDisableRequestedWithHeader {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
                WebSettingsCompat.setRequestedWithHeaderOriginAllowList(settings, emptySet())
            }
        }
    }

    internal fun runDisableRequestedWithHeader(action: () -> Unit) {
        runCatching(action).onFailure { err ->
            warningLogger(
                "[SourceWebViewLoginDialog] disableRequestedWithHeader failed " +
                    "for source=${policy.sourceId}: ${err.javaClass.simpleName}",
                err,
            )
        }
    }

    /** 安全释放主/弹窗 WebView，屏蔽已销毁或分离状态下的平台异常并记录脱敏告警。 */
    internal fun destroyWebView(
        webView: WebView,
        stage: String,
        teardown: (WebView) -> Unit = ::defaultWebViewTeardown,
    ) {
        runCatching {
            teardown(webView)
        }.onFailure { err ->
            warningLogger(
                "[SourceWebViewLoginDialog] $stage teardown failed " +
                    "for source=${policy.sourceId}: ${err.javaClass.simpleName}",
                err,
            )
        }
    }

    companion object {
        private const val TAG = "FoliaSourceLogin"

        private fun defaultWebViewTeardown(wv: WebView) {
            wv.stopLoading()
            wv.webViewClient = WebViewClient()
            wv.webChromeClient = null
            (wv.parent as? ViewGroup)?.removeView(wv)
            wv.destroy()
        }
    }
}
